// 互关雷达 for X - 页面主环境桥接脚本 (MAIN world)
// 职责：
// 1. 只读监听 X 页面自身的 fetch / XHR，获取 Bearer Token 与 Following GraphQL 模板
// 2. 高速分页读取当前账号 Following 列表，不可用时降级到页面滚动采集
// 3. 执行取关请求、按需读取个人资料与共同关注者
(() => {
  'use strict';

  if (window.__xmrPageBridge) return;
  window.__xmrPageBridge = true;

  const SRC_IN = 'xmr-content';
  const SRC_OUT = 'xmr-page';
  // X Web 公开通用 Bearer Token（仅当未捕获到页面自身请求头时兜底使用）
  const FALLBACK_BEARER =
    'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
  const FALLBACK_FOLLOWING_QID = 'ath0FIohYC_c3Hj3SsxoCg';
  const QID_FOLLOWING_KEY = 'xmr_qid_following';
  const QID_PROFILE_KEY = 'xmr_qid_user_profile';
  const QID_USER_BY_ID_KEY = 'xmr_qid_user_by_rest_id';
  const FOLLOWING_RE = /\/graphql\/([^/]+)\/Following(?:\?|$)/;

  let capturedBearer = null;
  let followingTemplateUrl = null;
  const scrollBuckets = new Map();
  const lastPageEmpty = {};
  let respSeq = 0;
  let rateLimitedUntil = 0;
  let scanning = false;
  let stopFlag = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function nap(ms) {
    const end = Date.now() + ms;
    while (!stopFlag && Date.now() < end) {
      await sleep(Math.min(100, end - Date.now()));
    }
  }

  function post(type, data) {
    window.postMessage({ source: SRC_OUT, type, ...(data || {}) }, location.origin);
  }

  function getCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
    return m ? m[1] : '';
  }

  function readAuthHeader(headers) {
    if (!headers) return;
    let val = '';
    try {
      if (headers instanceof Headers) {
        val = headers.get('authorization') || '';
      } else if (Array.isArray(headers)) {
        const pair = headers.find(([k]) => String(k).toLowerCase() === 'authorization');
        val = pair ? pair[1] : '';
      } else if (typeof headers === 'object') {
        for (const k of Object.keys(headers)) {
          if (k.toLowerCase() === 'authorization') {
            val = headers[k];
            break;
          }
        }
      }
    } catch {}
    if (val && /^Bearer /i.test(val)) {
      capturedBearer = val;
    }
  }

  function markRateLimited(resetHeader) {
    const ts = Number(resetHeader) * 1000;
    const now = Date.now();
    rateLimitedUntil = ts > now ? Math.min(ts, now + 15 * 60 * 1000) : now + 60 * 1000;
  }

  // ---------- 解析 X 返回数据 ----------
  function parseQueryVariables(url) {
    try {
      return JSON.parse(new URL(url, location.origin).searchParams.get('variables') || '{}');
    } catch {
      return {};
    }
  }

  function collectUserResults(node, out) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) collectUserResults(item, out);
      return;
    }
    if (node.user_results && node.user_results.result) {
      out.push(node.user_results.result);
    }
    for (const key of Object.keys(node)) {
      collectUserResults(node[key], out);
    }
  }

  function extractBottomCursor(node) {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const c = extractBottomCursor(item);
        if (c) return c;
      }
      return null;
    }
    if (node.cursorType === 'Bottom' && node.value) return node.value;
    for (const key of Object.keys(node)) {
      const c = extractBottomCursor(node[key]);
      if (c) return c;
    }
    return null;
  }

  function normalizeUser(raw) {
    let r = raw;
    if (r && r.__typename === 'UserWithVisibilityResults' && r.user) {
      r = r.user;
    }
    if (!r || !r.rest_id) return null;

    const L = r.legacy || {};
    const C = r.core || {};
    const RP = r.relationship_perspectives || {};
    const RC = r.relationship_counts || {};

    let fb = RP.followed_by !== undefined ? RP.followed_by : L.followed_by;
    if (fb === undefined && (r.legacy || r.relationship_perspectives)) {
      fb = false;
    }

    const followers =
      typeof RC.followers === 'number'
        ? RC.followers
        : typeof L.followers_count === 'number'
        ? L.followers_count
        : null;

    const followingCount =
      typeof RC.following === 'number'
        ? RC.following
        : typeof L.friends_count === 'number'
        ? L.friends_count
        : null;

    const statusesCount =
      typeof L.statuses_count === 'number'
        ? L.statuses_count
        : typeof r.statuses_count === 'number'
        ? r.statuses_count
        : null;

    const avatar = (r.avatar && r.avatar.image_url) || L.profile_image_url_https || '';
    const defaultAvatar =
      !!L.default_profile_image || /default_profile_images/i.test(avatar);

    return {
      id: String(r.rest_id),
      screen_name: C.screen_name || L.screen_name || '',
      name: C.name || L.name || '',
      avatar,
      blue: !!r.is_blue_verified,
      verifiedType: (r.verification && r.verification.verified_type) || L.verified_type || '',
      followers,
      followingCount,
      statusesCount,
      protected: !!((r.privacy && r.privacy.protected) || L.protected),
      defaultAvatar,
      followedBy: fb === undefined || fb === null ? null : !!fb,
      interstitial: (r.profile_metadata && r.profile_metadata.profile_interstitial_type) || '',
      suspended: r.__typename === 'UserUnavailable' || !!L.suspended,
      bio: String((r.profile_bio && r.profile_bio.description) || L.description || '').slice(0, 220),
      createdAt: C.created_at || L.created_at || '',
    };
  }

  function mergeIntoMap(map, ownerId, payload) {
    const rawList = [];
    collectUserResults(payload, rawList);
    let added = 0;
    for (const raw of rawList) {
      const u = normalizeUser(raw);
      if (!u || u.id === ownerId) continue;
      const prev = map.get(u.id);
      if (!prev) added++;
      map.set(
        u.id,
        prev
          ? {
              ...prev,
              ...u,
              followedBy: prev.followedBy || u.followedBy,
              followers: u.followers != null ? u.followers : prev.followers,
              followingCount: u.followingCount != null ? u.followingCount : prev.followingCount,
              statusesCount: u.statusesCount != null ? u.statusesCount : prev.statusesCount,
            }
          : u
      );
    }
    return { raw: rawList.length, added };
  }

  function handleCapturedFollowing(url, data) {
    const owner = parseQueryVariables(url).userId;
    if (!owner) return;
    if (!scrollBuckets.has(owner)) scrollBuckets.set(owner, new Map());
    const { raw } = mergeIntoMap(scrollBuckets.get(owner), owner, data);
    lastPageEmpty[owner] = raw === 0;
    respSeq++;
  }

  // ---------- 拦截页面原生请求（只读监听） ----------
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    let url = '';
    try {
      url = typeof input === 'string' ? input : (input && input.url) || String(input || '');
      readAuthHeader(init && init.headers);
      if (input instanceof Request) readAuthHeader(input.headers);
    } catch {}

    const res = await origFetch.apply(this, arguments);
    try {
      if (FOLLOWING_RE.test(url)) {
        followingTemplateUrl = url;
        if (res.status === 429) {
          markRateLimited(res.headers.get('x-rate-limit-reset'));
        } else {
          res
            .clone()
            .json()
            .then((data) => handleCapturedFollowing(url, data))
            .catch(() => {});
        }
      }
    } catch {}
    return res;
  };

  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origXhrSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (_method, url) {
    this.__xmrUrl = String(url || '');
    return origXhrOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, val) {
    if (String(name).toLowerCase() === 'authorization' && /^Bearer /i.test(String(val))) {
      capturedBearer = String(val);
    }
    return origXhrHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const url = this.__xmrUrl;
    if (url && FOLLOWING_RE.test(url)) {
      followingTemplateUrl = url;
      this.addEventListener('load', () => {
        try {
          if (this.status === 429) {
            markRateLimited(this.getResponseHeader('x-rate-limit-reset'));
            return;
          }
          const data = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
          if (data) handleCapturedFollowing(url, data);
        } catch {}
      });
    }
    return origXhrSend.apply(this, arguments);
  };

  // ---------- GraphQL Query ID 动态探针 ----------
  async function discoverQueryId(opName) {
    const scriptUrls = [...document.scripts]
      .map((s) => s.src)
      .filter((src) => /client-web/i.test(src));

    const pattern = new RegExp(`queryId:"([^"]+)",operationName:"${opName}"`);
    for (const src of scriptUrls) {
      try {
        const res = await origFetch(src);
        if (!res.ok) continue;
        const text = await res.text();
        const m = text.match(pattern);
        if (m && m[1]) return m[1];
      } catch {}
    }
    return null;
  }

  async function resolveFollowingQid(forceFresh) {
    if (!forceFresh) {
      if (followingTemplateUrl) {
        const m = followingTemplateUrl.match(FOLLOWING_RE);
        if (m && m[1]) return m[1];
      }
      try {
        const cached = localStorage.getItem(QID_FOLLOWING_KEY);
        if (cached) return cached;
      } catch {}
    }
    const discovered = await discoverQueryId('Following');
    if (discovered) {
      try {
        localStorage.setItem(QID_FOLLOWING_KEY, discovered);
      } catch {}
      return discovered;
    }
    return FALLBACK_FOLLOWING_QID;
  }

  async function resolveProfileQid(forceFresh) {
    if (!forceFresh) {
      try {
        const cached = localStorage.getItem(QID_PROFILE_KEY);
        if (cached) return cached;
      } catch {}
    }
    const discovered = await discoverQueryId('UserByScreenName');
    if (discovered) {
      try {
        localStorage.setItem(QID_PROFILE_KEY, discovered);
      } catch {}
    }
    return discovered;
  }

  async function resolveUserByRestIdQid(forceFresh) {
    if (!forceFresh) {
      try {
        const cached = localStorage.getItem(QID_USER_BY_ID_KEY);
        if (cached) return cached;
      } catch {}
    }
    const discovered = await discoverQueryId('UserByRestId');
    if (discovered) {
      try {
        localStorage.setItem(QID_USER_BY_ID_KEY, discovered);
      } catch {}
    }
    return discovered;
  }

  function buildApiHeaders() {
    return {
      authorization: capturedBearer || FALLBACK_BEARER,
      'x-csrf-token': getCookie('ct0'),
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-active-user': 'yes',
      'x-twitter-client-language': document.documentElement.lang || 'en',
    };
  }

  // ---------- 高速分页扫描 ----------
  async function fastScan(viewerId, map, expectTotal) {
    let qid = await resolveFollowingQid(false);
    let rediscovered = false;
    let features = {};

    if (followingTemplateUrl) {
      try {
        features = JSON.parse(
          new URL(followingTemplateUrl, location.origin).searchParams.get('features') || '{}'
        );
      } catch {}
    }

    let cursor = null;
    let errors = 0;

    while (!stopFlag) {
      if (Date.now() < rateLimitedUntil) {
        const waitSec = Math.ceil((rateLimitedUntil - Date.now()) / 1000);
        post('progress', {
          count: map.size,
          total: expectTotal,
          note: `触发 X 接口限流，将在 ${waitSec} 秒后自动继续…`,
        });
        await nap(2000);
        continue;
      }

      const variables = {
        userId: viewerId,
        count: 100,
        includePromotedContent: false,
      };
      if (cursor) variables.cursor = cursor;

      const url =
        `${location.origin}/i/api/graphql/${qid}/Following?variables=` +
        encodeURIComponent(JSON.stringify(variables)) +
        `&features=${encodeURIComponent(JSON.stringify(features))}`;

      const ac = new AbortController();
      const startedAt = Date.now();
      const watcher = setInterval(() => {
        if (stopFlag || Date.now() - startedAt > 20000) ac.abort();
      }, 100);

      let res = null;
      try {
        res = await origFetch(url, {
          credentials: 'include',
          headers: buildApiHeaders(),
          signal: ac.signal,
        });
      } catch {
        res = null;
      } finally {
        clearInterval(watcher);
      }

      if (stopFlag) break;

      if (!res) {
        errors++;
        if (errors >= 3) return { ok: false, err: '网络请求连续超时或中断' };
        await nap(1500);
        continue;
      }

      if (res.status === 429) {
        markRateLimited(res.headers.get('x-rate-limit-reset'));
        continue;
      }

      let data = null;
      try {
        data = await res.json();
      } catch {}

      if (!res.ok || !data || !data.data) {
        if ((res.status === 400 || res.status === 404) && !rediscovered) {
          rediscovered = true;
          qid = await resolveFollowingQid(true);
          continue;
        }
        const msg = (data && data.errors && data.errors[0] && data.errors[0].message) || '';
        const missing = msg.match(/cannot be null:\s*(.+)$/);
        if (missing && errors < 4) {
          errors++;
          missing[1].split(',').forEach((k) => {
            const key = k.trim();
            if (key) features[key] = true;
          });
          continue;
        }
        return {
          ok: false,
          err: 'HTTP ' + res.status + (msg ? ' ' + msg.slice(0, 60) : ''),
        };
      }

      errors = 0;
      const { raw, added } = mergeIntoMap(map, viewerId, data);
      post('progress', {
        count: map.size,
        total: expectTotal,
        note: '雷达高速扫描中…',
      });

      const nextCursor = extractBottomCursor(data);
      if (!raw || !nextCursor || nextCursor === cursor || !added) {
        return { ok: true, end: true };
      }
      cursor = nextCursor;
    }

    return { ok: true, end: false };
  }

  // ---------- 滚动兜底扫描 ----------
  async function scrollScan(viewerId, expectTotal) {
    if (!scrollBuckets.has(viewerId)) scrollBuckets.set(viewerId, new Map());
    const map = scrollBuckets.get(viewerId);
    lastPageEmpty[viewerId] = false;

    let lastSize = -1;
    let idleRounds = 0;

    while (!stopFlag) {
      if (Date.now() < rateLimitedUntil) {
        post('progress', {
          count: map.size,
          total: expectTotal,
          note: '触发 X 限流，等待冷却后继续…',
        });
        await nap(2000);
        idleRounds = 0;
        continue;
      }

      if (idleRounds > 0 && idleRounds % 3 === 0) {
        window.scrollBy(0, -1200);
        await nap(300);
      }

      const seqBefore = respSeq;
      const se = document.scrollingElement || document.documentElement;
      window.scrollTo(0, se.scrollHeight);

      const waitEnd = Date.now() + 2600;
      while (!stopFlag && respSeq === seqBefore && Date.now() < waitEnd) {
        await sleep(100);
      }
      await nap(200);

      const currentSize = map.size;
      post('progress', {
        count: currentSize,
        total: expectTotal,
        note: '页面滚动兜底采集中…',
      });

      if (currentSize !== lastSize) {
        lastSize = currentSize;
        idleRounds = 0;
      } else {
        idleRounds++;
      }

      if (lastPageEmpty[viewerId] && idleRounds >= 2) break;
      if (idleRounds >= 5) break;
    }

    return map;
  }

  async function runScan({ viewerId, reqId, allowScroll, expectTotal }) {
    if (scanning) {
      post('scanDone', { reqId, error: '当前已有扫描任务正在进行' });
      return;
    }
    scanning = true;
    stopFlag = false;

    const map = new Map();
    let mode = 'fast';
    let fastErr = null;
    let endReached = false;

    const fastRes = await fastScan(viewerId, map, expectTotal);
    if (fastRes.ok) {
      endReached = fastRes.end;
    } else {
      fastErr = fastRes.err;
      if (!allowScroll || stopFlag) {
        scanning = false;
        post('scanDone', {
          reqId,
          needScroll: !stopFlag,
          fastErr,
          users: [...map.values()],
          aborted: stopFlag,
        });
        return;
      }

      mode = 'scroll';
      post('progress', {
        count: map.size,
        total: expectTotal,
        note: '高速接口暂不可用，自动切换滚动读取…',
      });
      const sm = await scrollScan(viewerId, expectTotal);
      for (const [id, u] of sm) {
        if (!map.has(id)) map.set(id, u);
      }
      endReached = !!lastPageEmpty[viewerId];
    }

    scanning = false;
    post('scanDone', {
      reqId,
      users: [...map.values()],
      mode,
      fastErr,
      endReached,
      aborted: stopFlag,
    });
  }

  // ---------- 取关动作 ----------
  async function performUnfollow(userId) {
    const ct0 = getCookie('ct0');
    if (!ct0) {
      return { ok: false, error: '未检测到登录凭据（缺少 ct0）' };
    }
    try {
      const res = await origFetch(location.origin + '/i/api/1.1/friendships/destroy.json', {
        method: 'POST',
        credentials: 'include',
        headers: {
          ...buildApiHeaders(),
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ user_id: userId }).toString(),
      });

      if (res.status === 429) {
        markRateLimited(res.headers.get('x-rate-limit-reset'));
        return {
          ok: false,
          status: 429,
          rateLimited: true,
          error: '触发 X 频率限制 (429)',
        };
      }

      let body = null;
      try {
        body = await res.json();
      } catch {}

      if (res.ok && body && (body.id_str === userId || body.screen_name)) {
        return { ok: true };
      }

      const msg = (body && body.errors && body.errors[0] && body.errors[0].message) || '';
      return {
        ok: false,
        status: res.status,
        error: msg || 'HTTP ' + res.status,
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  // ---------- 悬停卡片资料与共同关注 ----------
  async function fetchUserProfile(screenName) {
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const qid = await resolveProfileQid(attempt > 0);
        if (!qid) return { ok: false, error: '未能定位资料接口' };

        const url =
          `${location.origin}/i/api/graphql/${qid}/UserByScreenName?variables=` +
          encodeURIComponent(JSON.stringify({ screen_name: screenName })) +
          '&features=%7B%7D';

        const res = await origFetch(url, {
          credentials: 'include',
          headers: buildApiHeaders(),
        });

        if (res.status === 400 || res.status === 404) continue;
        if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };

        const json = await res.json();
        const user = normalizeUser(json && json.data && json.data.user && json.data.user.result);
        return user ? { ok: true, user } : { ok: false, error: '未返回用户资料' };
      }
      return { ok: false, error: '资料接口暂不可用' };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  async function fetchKnownFollowers(userId) {
    try {
      const qs = new URLSearchParams({
        include_ext_is_blue_verified: 1,
        skip_status: 1,
        cursor: -1,
        user_id: userId,
        count: 3,
        with_total_count: true,
      });
      const res = await origFetch(
        location.origin + '/i/api/1.1/friends/following/list.json?' + qs.toString(),
        {
          credentials: 'include',
          headers: buildApiHeaders(),
        }
      );
      if (!res.ok) return { ok: false, error: 'HTTP ' + res.status };
      const json = await res.json();
      const users = (json.users || []).slice(0, 3).map((u) => ({
        name: u.name,
        screen_name: u.screen_name,
        avatar: u.profile_image_url_https,
      }));
      return {
        ok: true,
        total: typeof json.total_count === 'number' ? json.total_count : users.length,
        users,
      };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  // ---------- 读取当前登录账号信息 ----------
  async function getViewerInfo(viewerId) {
    let screenName = '';
    let followingCount = 0;

    try {
      const state = window.__INITIAL_STATE__;
      if (state && typeof state === 'object') {
        const usersMap =
          state.entities && state.entities.users && state.entities.users.entities;
        const uById = viewerId && usersMap ? usersMap[viewerId] : null;
        const sessUser = state.session && state.session.user;
        const candidate = uById || sessUser || null;
        if (candidate && typeof candidate === 'object') {
          if (candidate.screen_name) screenName = String(candidate.screen_name);
          if (typeof candidate.friends_count === 'number') {
            followingCount = candidate.friends_count;
          }
        }
      }
    } catch {}

    if (!screenName) {
      try {
        const res = await origFetch(
          location.origin + '/i/api/1.1/account/settings.json',
          {
            credentials: 'include',
            headers: buildApiHeaders(),
          }
        );
        if (res.ok) {
          const json = await res.json();
          if (json && json.screen_name) {
            screenName = String(json.screen_name);
          }
        }
      } catch {}
    }

    return {
      ok: !!screenName,
      screen_name: screenName,
      followingCount: typeof followingCount === 'number' ? followingCount : 0,
    };
  }

  // ---------- 按数字 ID 核查失联账号状态（封禁 / 注销 / 拉黑 / 双向断开） ----------
  async function probeUserById(userId) {
    const uid = String(userId || '').trim();
    if (!uid) return { ok: false, error: '缺少用户 ID' };

    const features = {};
    let rediscovered = false;
    let qid = await resolveUserByRestIdQid(false);

    for (let attempt = 0; attempt < 5; attempt++) {
      if (!qid) {
        qid = await resolveUserByRestIdQid(true);
        if (!qid) return { ok: false, error: '未能定位 UserByRestId 接口' };
      }

      const url =
        `${location.origin}/i/api/graphql/${qid}/UserByRestId?variables=` +
        encodeURIComponent(JSON.stringify({ userId: uid, withSafetyModeUserFields: true })) +
        `&features=${encodeURIComponent(JSON.stringify(features))}`;

      let res = null;
      try {
        res = await origFetch(url, {
          credentials: 'include',
          headers: buildApiHeaders(),
        });
      } catch (err) {
        return { ok: false, error: '网络请求失败：' + String(err) };
      }

      if (res.status === 429) {
        markRateLimited(res.headers.get('x-rate-limit-reset'));
        return {
          ok: false,
          status: 429,
          rateLimited: true,
          error: '触发 X 频率限制 (429)',
        };
      }

      let json = null;
      try {
        json = await res.json();
      } catch {}

      if ((res.status === 400 || res.status === 404) && !rediscovered) {
        const msg = (json && json.errors && json.errors[0] && json.errors[0].message) || '';
        const missing = msg.match(/cannot be null:\s*(.+)$/);
        if (missing) {
          missing[1].split(',').forEach((k) => {
            const key = k.trim();
            if (key) features[key] = true;
          });
          continue;
        }
        rediscovered = true;
        qid = await resolveUserByRestIdQid(true);
        continue;
      }

      if (!res.ok) {
        const msg = (json && json.errors && json.errors[0] && json.errors[0].message) || '';
        const missing = msg.match(/cannot be null:\s*(.+)$/);
        if (missing) {
          missing[1].split(',').forEach((k) => {
            const key = k.trim();
            if (key) features[key] = true;
          });
          continue;
        }
        return { ok: false, status: res.status, error: msg || 'HTTP ' + res.status };
      }

      const rawResult = json && json.data && json.data.user && json.data.user.result;
      if (!rawResult) {
        return {
          ok: true,
          status: 'deactivated',
          detail: '账号不存在或已注销',
        };
      }

      if (rawResult.__typename === 'UserUnavailable') {
        const reason = String(rawResult.reason || '');
        const msg = String(rawResult.message || '');
        if (/suspend/i.test(reason) || /suspend/i.test(msg)) {
          return {
            ok: true,
            status: 'suspended',
            detail: msg || '账号已被 X 封禁',
          };
        }
        return {
          ok: true,
          status: 'deactivated',
          detail: msg || reason || '账号已停用或不可用',
        };
      }

      const node =
        rawResult.__typename === 'UserWithVisibilityResults' && rawResult.user
          ? rawResult.user
          : rawResult;

      if (!node || !node.rest_id) {
        return {
          ok: true,
          status: 'deactivated',
          detail: '账号已不可访问或已停用',
        };
      }

      const L = node.legacy || {};
      const C = node.core || {};
      const RP = node.relationship_perspectives || {};
      const blockedBy = !!(RP.blocked_by !== undefined ? RP.blocked_by : L.blocked_by);
      const following = !!(RP.following !== undefined ? RP.following : L.following);
      const followedBy = !!(RP.followed_by !== undefined ? RP.followed_by : L.followed_by);

      let detail = '';
      if (blockedBy) detail = '对方拉黑了你';
      else if (!following && !followedBy) detail = '双方已解除关注（手动取关或软拉黑）';

      return {
        ok: true,
        status: 'active',
        blockedBy,
        following,
        followedBy,
        screen_name: C.screen_name || L.screen_name || '',
        name: C.name || L.name || '',
        avatar: (node.avatar && node.avatar.image_url) || L.profile_image_url_https || '',
        detail,
      };
    }

    return { ok: false, error: '接口重试次数已耗尽' };
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== SRC_IN) return;
    const msg = event.data;
    if (msg.type === 'scan') {
      runScan({ ...msg, viewerId: String(msg.viewerId) });
    } else if (msg.type === 'stopScan') {
      stopFlag = true;
    } else if (msg.type === 'unfollow') {
      performUnfollow(String(msg.id)).then((res) =>
        post('unfollowResult', { reqId: msg.reqId, ...res })
      );
    } else if (msg.type === 'userProfile') {
      fetchUserProfile(String(msg.screenName)).then((res) =>
        post('userProfileResult', { reqId: msg.reqId, ...res })
      );
    } else if (msg.type === 'knownFollowers') {
      fetchKnownFollowers(String(msg.id)).then((res) =>
        post('knownFollowersResult', { reqId: msg.reqId, ...res })
      );
    } else if (msg.type === 'viewerInfo') {
      getViewerInfo(String(msg.viewerId || '')).then((res) =>
        post('viewerInfoResult', { reqId: msg.reqId, ...res })
      );
    } else if (msg.type === 'probeUserById') {
      probeUserById(String(msg.id || '')).then((res) =>
        post('probeUserByIdResult', { reqId: msg.reqId, ...res })
      );
    }
  });
})();
