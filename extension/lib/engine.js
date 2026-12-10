// 互关雷达 for X - 核心业务引擎（纯函数，无 DOM / chrome.* 依赖）
// 同时兼容浏览器经典脚本（globalThis.XMR_ENGINE）与 Node.js（module.exports）
(function (root) {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    delayMinSec: 5,
    delayMaxSec: 12,
    dailyLimit: 50,
    batchSuggest: 20,
    maxConsecutiveErrors: 3,
  });

  const COUNT_TTL_MS = 7 * 24 * 3600 * 1000;
  const MAX_ACTION_LOG = 300;
  const RESTRICTED_INTERSTITIALS = new Set([
    'fake_account',
    'timeout',
    'offensive_profile_content',
  ]);

  function clampInt(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const delayMinSec = clampInt(src.delayMinSec, 3, 60, DEFAULT_SETTINGS.delayMinSec);
    const delayMaxSec = Math.max(
      delayMinSec,
      clampInt(src.delayMaxSec, 3, 120, DEFAULT_SETTINGS.delayMaxSec)
    );
    const dailyLimit = clampInt(src.dailyLimit, 5, 500, DEFAULT_SETTINGS.dailyLimit);
    const batchSuggest = clampInt(src.batchSuggest, 5, 100, DEFAULT_SETTINGS.batchSuggest);
    const maxConsecutiveErrors = clampInt(
      src.maxConsecutiveErrors,
      1,
      10,
      DEFAULT_SETTINGS.maxConsecutiveErrors
    );
    return {
      delayMinSec,
      delayMaxSec,
      dailyLimit,
      batchSuggest,
      maxConsecutiveErrors,
    };
  }

  function createEmptyState() {
    return {
      version: 2,
      mutual: {},
      unfollowers: {},
      whitelist: {},
      nonFollowback: [],
      mutualList: [],
      counts: {},
      dailyUnfollow: { date: '', count: 0 },
      actionLog: [],
      lastDelta: null,
      lastScanAt: 0,
      lastCount: 0,
      unknown: 0,
      settings: { ...DEFAULT_SETTINGS },
    };
  }

  function normalizeState(raw) {
    const base = createEmptyState();
    if (!raw || typeof raw !== 'object') return base;
    const st = {
      version: 2,
      mutual: raw.mutual && typeof raw.mutual === 'object' && !Array.isArray(raw.mutual) ? { ...raw.mutual } : {},
      unfollowers:
        raw.unfollowers && typeof raw.unfollowers === 'object' && !Array.isArray(raw.unfollowers)
          ? { ...raw.unfollowers }
          : {},
      whitelist:
        raw.whitelist && typeof raw.whitelist === 'object' && !Array.isArray(raw.whitelist)
          ? { ...raw.whitelist }
          : {},
      nonFollowback: Array.isArray(raw.nonFollowback) ? raw.nonFollowback.slice() : [],
      mutualList: Array.isArray(raw.mutualList) ? raw.mutualList.slice() : [],
      counts: raw.counts && typeof raw.counts === 'object' && !Array.isArray(raw.counts) ? { ...raw.counts } : {},
      dailyUnfollow:
        raw.dailyUnfollow && typeof raw.dailyUnfollow === 'object'
          ? {
              date: typeof raw.dailyUnfollow.date === 'string' ? raw.dailyUnfollow.date : '',
              count: Math.max(0, Number(raw.dailyUnfollow.count) || 0),
            }
          : { date: '', count: 0 },
      actionLog: Array.isArray(raw.actionLog) ? raw.actionLog.slice(0, MAX_ACTION_LOG) : [],
      lastDelta: raw.lastDelta && typeof raw.lastDelta === 'object' ? { ...raw.lastDelta } : null,
      lastScanAt: Number(raw.lastScanAt) || 0,
      lastCount: Math.max(0, Number(raw.lastCount) || 0),
      unknown: Math.max(0, Number(raw.unknown) || 0),
      settings: normalizeSettings(raw.settings),
    };
    return st;
  }

  function localDateKey(ts) {
    const d = new Date(ts == null ? Date.now() : ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function classifyAccountState(u) {
    if (!u || typeof u !== 'object') return 'real';
    if (RESTRICTED_INTERSTITIALS.has(u.interstitial) || u.suspended) return 'restricted';
    if (u.followingCount === 0) return 'cleared';
    return 'real';
  }

  function extractAccountFlags(u) {
    const obj = u || {};
    const following = typeof obj.followingCount === 'number' ? obj.followingCount : null;
    const followers = typeof obj.followers === 'number' ? obj.followers : null;
    return {
      defaultAvatar: !!obj.defaultAvatar || /default_profile_images/i.test(obj.avatar || ''),
      noBio: !String(obj.bio || '').trim(),
      zeroTweets: obj.statusesCount === 0,
      isProtected: !!obj.protected,
      highRatio: following !== null && followers !== null && following >= 500 && following > (followers + 1) * 5,
      state: classifyAccountState(obj),
    };
  }

  function formatFlagsText(u) {
    const flags = extractAccountFlags(u);
    const labels = [];
    if (flags.state === 'restricted') labels.push('账号受限');
    if (flags.state === 'cleared') labels.push('关注数为0');
    if (flags.zeroTweets) labels.push('0推文');
    if (flags.defaultAvatar) labels.push('默认头像');
    if (flags.noBio) labels.push('无简介');
    if (flags.isProtected) labels.push('锁推');
    if (flags.highRatio) labels.push('高关粉比');
    return labels;
  }

  function mergeUserSnapshot(prev, next) {
    return {
      ...(prev || {}),
      ...(next || {}),
      followers: next && next.followers != null ? next.followers : prev ? prev.followers : null,
      followingCount:
        next && next.followingCount != null ? next.followingCount : prev ? prev.followingCount : null,
      statusesCount:
        next && next.statusesCount != null ? next.statusesCount : prev ? prev.statusesCount : null,
    };
  }

  function reconcileScan(prevState, users, opts) {
    const options = opts || {};
    const now = typeof options.now === 'number' ? options.now : Date.now();
    const endReached = !!options.endReached;
    const partial = !!options.partial;

    const st = normalizeState(prevState);
    const list = Array.isArray(users) ? users : [];

    // 1. 更新并清理 7 天粉丝数缓存
    for (const id of Object.keys(st.counts)) {
      const entry = st.counts[id];
      if (!Array.isArray(entry) || now - Number(entry[1] || 0) > COUNT_TTL_MS) {
        delete st.counts[id];
      }
    }
    const normalizedUsers = list.map((raw) => {
      const u = { ...raw };
      if (u.followers != null) {
        st.counts[u.id] = [u.followers, now];
      } else if (st.counts[u.id]) {
        u.followers = st.counts[u.id][0];
      }
      return u;
    });

    const curMap = new Map(normalizedUsers.map((u) => [u.id, u]));
    const isBaseline = !st.lastScanAt && Object.keys(st.mutual).length === 0;

    let newUnfollowers = 0;
    let refollowed = 0;
    let newMutuals = 0;

    // 2. 曾经互关，现在仍在我的关注里但已不关注我 => 新取关
    for (const id of Object.keys(st.mutual)) {
      const u = curMap.get(id);
      if (u && u.followedBy === false && !st.unfollowers[id]) {
        st.unfollowers[id] = { ...u, detectedAt: now };
        newUnfollowers++;
      }
    }

    // 3. 更新现有取关记录（回关 / 快照刷新 / 我已取关清理）
    for (const id of Object.keys(st.unfollowers)) {
      const u = curMap.get(id);
      if (u) {
        if (u.followedBy === true) {
          delete st.unfollowers[id];
          refollowed++;
        } else {
          st.unfollowers[id] = {
            ...mergeUserSnapshot(st.unfollowers[id], u),
            detectedAt: st.unfollowers[id].detectedAt || now,
          };
        }
      } else if (endReached && !partial) {
        delete st.unfollowers[id];
      }
    }

    // 4. 更新历史互关基线
    for (const u of normalizedUsers) {
      if (u.followedBy === true) {
        if (!st.mutual[u.id]) {
          st.mutual[u.id] = now;
          if (!isBaseline) newMutuals++;
        }
      }
    }

    const freshNonFollowback = normalizedUsers.filter((u) => u.followedBy === false);
    const freshMutualList = normalizedUsers.filter((u) => u.followedBy === true);

    if (partial) {
      st.nonFollowback = st.nonFollowback
        .filter((u) => !curMap.has(u.id))
        .concat(freshNonFollowback);
      st.mutualList = st.mutualList
        .filter((u) => !curMap.has(u.id))
        .concat(freshMutualList);
    } else {
      st.nonFollowback = freshNonFollowback;
      st.mutualList = freshMutualList;
      st.unknown = normalizedUsers.filter((u) => u.followedBy == null).length;
      st.lastScanAt = now;
      st.lastCount = normalizedUsers.length;
    }

    const delta = {
      at: now,
      isBaseline,
      totalFollowing: normalizedUsers.length,
      mutualCount: freshMutualList.length,
      nonFollowbackCount: freshNonFollowback.length,
      newMutuals,
      newUnfollowers,
      refollowed,
      partial,
    };
    st.lastDelta = delta;

    return { nextState: st, delta };
  }

  function getDailyQuota(state, now) {
    const st = normalizeState(state);
    const date = localDateKey(now);
    const limit = st.settings.dailyLimit;
    const used = st.dailyUnfollow.date === date ? st.dailyUnfollow.count : 0;
    const remaining = Math.max(0, limit - used);
    return {
      date,
      used,
      limit,
      remaining,
      reached: remaining <= 0,
    };
  }

  function addToWhitelist(state, user, note, now) {
    if (!user || !user.id) return normalizeState(state);
    const st = normalizeState(state);
    const ts = typeof now === 'number' ? now : Date.now();
    st.whitelist[user.id] = {
      id: String(user.id),
      screen_name: user.screen_name || '',
      name: user.name || user.screen_name || '',
      avatar: user.avatar || '',
      blue: !!user.blue,
      verifiedType: user.verifiedType || '',
      followers: user.followers != null ? user.followers : null,
      followingCount: user.followingCount != null ? user.followingCount : null,
      statusesCount: user.statusesCount != null ? user.statusesCount : null,
      bio: user.bio || '',
      addedAt: ts,
      note: String(note || '').trim().slice(0, 100),
    };
    return st;
  }

  function removeFromWhitelist(state, userId) {
    const st = normalizeState(state);
    delete st.whitelist[String(userId)];
    return st;
  }

  function recordUnfollow(state, user, now) {
    const st = normalizeState(state);
    const ts = typeof now === 'number' ? now : Date.now();
    const date = localDateKey(ts);
    const currentCount = st.dailyUnfollow.date === date ? st.dailyUnfollow.count : 0;
    st.dailyUnfollow = {
      date,
      count: currentCount + 1,
    };

    if (user && user.id) {
      const id = String(user.id);
      delete st.unfollowers[id];
      delete st.mutual[id];
      st.nonFollowback = st.nonFollowback.filter((u) => u.id !== id);
      st.mutualList = st.mutualList.filter((u) => u.id !== id);
      st.lastCount = Math.max(0, st.lastCount - 1);
      st.actionLog = [
        {
          type: 'unfollow',
          id,
          screen_name: user.screen_name || '',
          name: user.name || user.screen_name || '',
          avatar: user.avatar || '',
          at: ts,
        },
        ...st.actionLog,
      ].slice(0, MAX_ACTION_LOG);
    }
    return st;
  }

  function matchFollowerRange(u, range) {
    if (!range || range === 'all') return true;
    const f = u && typeof u.followers === 'number' ? u.followers : null;
    if (f === null) return false;
    if (range === 'lt1k') return f < 1000;
    if (range === '1k_10k') return f >= 1000 && f < 10000;
    if (range === '10k_100k') return f >= 10000 && f < 100000;
    if (range === 'gt100k') return f >= 100000;
    return true;
  }

  function matchFlagFilter(u, flagFilter) {
    if (!flagFilter || flagFilter === 'all') return true;
    const flags = extractAccountFlags(u);
    if (flagFilter === 'zeroTweets') return flags.zeroTweets;
    if (flagFilter === 'noBio') return flags.noBio;
    if (flagFilter === 'defaultAvatar') return flags.defaultAvatar;
    if (flagFilter === 'protected') return flags.isProtected;
    if (flagFilter === 'highRatio') return flags.highRatio;
    if (flagFilter === 'restricted') return flags.state === 'restricted';
    return true;
  }

  function filterAndSortUsers(list, state, opts) {
    const st = normalizeState(state);
    const o = opts || {};
    const tab = o.tab || 'unf';
    const kind = o.kind || 'real';
    const blueFilter = o.blueFilter || 'all';
    const followerRange = o.followerRange || 'all';
    const flagFilter = o.flagFilter || 'all';
    const query = String(o.query || '').trim().toLowerCase();
    const sortBy = o.sortBy || (tab === 'unf' ? 'detected_desc' : 'followers_desc');

    let out = (Array.isArray(list) ? list : []).filter((u) => {
      if (!u || !u.id) return false;
      if (tab !== 'wl' && st.whitelist[u.id]) return false;
      if (tab === 'unf') {
        const isReal = classifyAccountState(u) === 'real';
        if (kind === 'real' && !isReal) return false;
        if (kind === 'odd' && isReal) return false;
      }
      if (blueFilter === 'blue' && !u.blue) return false;
      if (blueFilter === 'nonblue' && u.blue) return false;
      if (!matchFollowerRange(u, followerRange)) return false;
      if (!matchFlagFilter(u, flagFilter)) return false;
      if (query) {
        const hay = `${u.name || ''} ${u.screen_name || ''} ${u.bio || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    out = out.slice();
    out.sort((a, b) => {
      if (sortBy === 'detected_desc') {
        const diff = (b.detectedAt || b.addedAt || 0) - (a.detectedAt || a.addedAt || 0);
        return diff !== 0 ? diff : (b.followers || 0) - (a.followers || 0);
      }
      if (sortBy === 'followers_asc') return (a.followers ?? Infinity) - (b.followers ?? Infinity);
      if (sortBy === 'followers_desc') return (b.followers ?? -1) - (a.followers ?? -1);
      if (sortBy === 'tweets_asc') return (a.statusesCount ?? Infinity) - (b.statusesCount ?? Infinity);
      if (sortBy === 'following_desc') return (b.followingCount ?? -1) - (a.followingCount ?? -1);
      return 0;
    });

    return out;
  }

  function formatDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function csvCell(val) {
    const s = String(val == null ? '' : val);
    return `"${s.replace(/"/g, '""')}"`;
  }

  function buildCsv(list, tab, origin) {
    const base = origin || 'https://x.com';
    const STATE_LABEL = {
      real: '真的取关',
      restricted: '账号受限',
      cleared: '关注数为0',
    };
    const TAB_LABEL = {
      nfb: '未回关',
      mut: '互相关注',
      wl: '白名单保护',
    };
    const header = [
      '名称',
      '用户名',
      '主页链接',
      '粉丝数',
      '关注数',
      '推文数',
      '蓝V',
      '状态',
      '特征标签',
      '个人简介',
      '发现/加入时间',
    ];
    const rows = [header].concat(
      (Array.isArray(list) ? list : []).map((u) => {
        const status = tab === 'unf' ? STATE_LABEL[classifyAccountState(u)] : TAB_LABEL[tab] || '未知';
        const flags = formatFlagsText(u).join(' / ');
        const ts = u.detectedAt || u.addedAt || 0;
        return [
          u.name || '',
          '@' + (u.screen_name || ''),
          `${base}/${u.screen_name || ''}`,
          u.followers == null ? '' : u.followers,
          u.followingCount == null ? '' : u.followingCount,
          u.statusesCount == null ? '' : u.statusesCount,
          u.blue ? '是' : '否',
          status,
          flags,
          String(u.bio || '').replace(/[\r\n]+/g, ' '),
          ts ? formatDateTime(ts) : '',
        ];
      })
    );
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\n');
  }

  function exportBackup(state, meta) {
    const st = normalizeState(state);
    return {
      app: 'x-mutual-radar',
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      meta: meta && typeof meta === 'object' ? { ...meta } : {},
      state: st,
    };
  }

  function importBackup(currentState, parsedJson, mode) {
    if (!parsedJson || typeof parsedJson !== 'object') {
      throw new Error('备份文件不是有效的 JSON 对象');
    }
    const rawState =
      parsedJson.app === 'x-mutual-radar' && parsedJson.state
        ? parsedJson.state
        : parsedJson.mutual || parsedJson.whitelist || parsedJson.unfollowers
        ? parsedJson
        : null;
    if (!rawState || typeof rawState !== 'object') {
      throw new Error('未识别到互关雷达有效备份数据结构');
    }
    const incoming = normalizeState(rawState);
    if (mode === 'replace') {
      return incoming;
    }

    // merge 模式：合并历史互关基线、取关记录、白名单与最新统计
    const cur = normalizeState(currentState);
    const mergedMutual = { ...cur.mutual };
    for (const [id, ts] of Object.entries(incoming.mutual)) {
      if (!mergedMutual[id] || Number(ts) < Number(mergedMutual[id])) {
        mergedMutual[id] = ts;
      }
    }

    const mergedUnfollowers = { ...cur.unfollowers };
    for (const [id, u] of Object.entries(incoming.unfollowers)) {
      if (!mergedUnfollowers[id]) {
        mergedUnfollowers[id] = u;
      } else {
        mergedUnfollowers[id] = {
          ...mergeUserSnapshot(u, mergedUnfollowers[id]),
          detectedAt: Math.min(
            Number(u.detectedAt) || Infinity,
            Number(mergedUnfollowers[id].detectedAt) || Infinity
          ),
        };
      }
    }

    const mergedWhitelist = { ...incoming.whitelist, ...cur.whitelist };
    const mergedCounts = { ...incoming.counts, ...cur.counts };

    const seenLogs = new Set();
    const mergedLogs = [...cur.actionLog, ...incoming.actionLog]
      .sort((a, b) => (b.at || 0) - (a.at || 0))
      .filter((item) => {
        const key = `${item.type || ''}_${item.id || ''}_${item.at || 0}`;
        if (seenLogs.has(key)) return false;
        seenLogs.add(key);
        return true;
      })
      .slice(0, MAX_ACTION_LOG);

    const preferIncomingLists = incoming.lastScanAt > cur.lastScanAt;
    return {
      ...cur,
      mutual: mergedMutual,
      unfollowers: mergedUnfollowers,
      whitelist: mergedWhitelist,
      counts: mergedCounts,
      nonFollowback: preferIncomingLists ? incoming.nonFollowback : cur.nonFollowback,
      mutualList: preferIncomingLists ? incoming.mutualList : cur.mutualList,
      lastScanAt: Math.max(cur.lastScanAt, incoming.lastScanAt),
      lastCount: preferIncomingLists ? incoming.lastCount : cur.lastCount,
      unknown: preferIncomingLists ? incoming.unknown : cur.unknown,
      lastDelta: preferIncomingLists ? incoming.lastDelta : cur.lastDelta,
      actionLog: mergedLogs,
      settings: cur.lastScanAt >= incoming.lastScanAt ? cur.settings : incoming.settings,
    };
  }

  const api = {
    DEFAULT_SETTINGS,
    COUNT_TTL_MS,
    MAX_ACTION_LOG,
    createEmptyState,
    normalizeState,
    normalizeSettings,
    localDateKey,
    classifyAccountState,
    extractAccountFlags,
    formatFlagsText,
    reconcileScan,
    getDailyQuota,
    addToWhitelist,
    removeFromWhitelist,
    recordUnfollow,
    filterAndSortUsers,
    buildCsv,
    exportBackup,
    importBackup,
    formatDateTime,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.XMR_ENGINE = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
