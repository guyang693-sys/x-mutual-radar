// 互关雷达 for X - 内容脚本主面板（运行在扩展隔离环境）
(() => {
  'use strict';

  if (window.top !== window) return;

  const E = globalThis.XMR_ENGINE;
  if (!E) return;

  const SRC_IN = 'xmr-content';
  const SRC_OUT = 'xmr-page';
  const ENABLE_KEY = 'xmr_enabled';
  const DOCK_Y_KEY = 'xmr_dock_y';
  const DOCK_POS_KEY = 'xmr_dock_pos';
  const PANEL_POS_KEY = 'xmr_panel_pos';
  const PANEL_OPEN_KEY = 'xmr_panel_open';
  const PAGE_SIZE = 100;
  let radarEnabled = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- 兜底后台取关标签页逻辑 ----------
  const autoUnfollowId = new URLSearchParams(location.search).get('xmr_unfollow');
  if (autoUnfollowId) {
    runAutoUnfollowTab(autoUnfollowId);
    return;
  }

  async function waitForSelector(sel, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const el = document.querySelector(sel);
      if (el) return el;
      await sleep(250);
    }
    return null;
  }

  async function runAutoUnfollowTab(id) {
    const key = 'xmr_tab_' + String(id);
    let result;
    try {
      const btn = await waitForSelector(`[data-testid="${id}-unfollow"]`, 15000);
      if (!btn) {
        result = document.querySelector(`[data-testid="${id}-follow"]`)
          ? { ok: true, note: '原本未关注' }
          : { ok: false, error: '页面上未找到取消关注按钮' };
      } else {
        btn.click();
        const confirmBtn = await waitForSelector('[data-testid="confirmationSheetConfirm"]', 5000);
        if (confirmBtn) confirmBtn.click();
        const done = await waitForSelector(`[data-testid="${id}-follow"]`, 8000);
        result = done ? { ok: true } : { ok: false, error: '点击取消关注后未生效' };
      }
    } catch (err) {
      result = { ok: false, error: String(err) };
    }
    await chrome.storage.local.set({ [key]: result });
  }

  // ---------- 工具函数 ----------
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'disabled') el.disabled = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return el;
  }

  function svg(tag, attrs, ...children) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      el.setAttribute(k, String(v));
    }
    for (const c of children) el.append(c);
    return el;
  }

  const fmtNum = (n) => {
    if (typeof n !== 'number') return '未知';
    if (n >= 10000) return (n / 10000).toFixed(1) + '万';
    return String(n);
  };
  const fmtFull = (n) => (typeof n === 'number' ? n.toLocaleString('en-US') : '—');
  const fmtDur = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s >= 60 ? `${Math.floor(s / 60)}分${String(s % 60).padStart(2, '0')}秒` : `${s}秒`;
  };

  function getViewerId() {
    const m = document.cookie.match(/(?:^|;\s*)twid=([^;]+)/);
    if (!m) return null;
    const mm = decodeURIComponent(m[1]).match(/u=(\d+)/);
    return mm ? mm[1] : null;
  }

  const RESERVED_PATHS = new Set([
    'home',
    'explore',
    'notifications',
    'messages',
    'bookmarks',
    'lists',
    'settings',
    'search',
    'compose',
    'i',
  ]);

  function extractHandleFromHref(href) {
    if (!href) return '';
    const m = href.match(/^\/([A-Za-z0-9_]{1,20})\/?$/);
    if (!m) return '';
    return RESERVED_PATHS.has(m[1].toLowerCase()) ? '' : m[1];
  }

  function getMyHandle() {
    if (S.myHandle) return S.myHandle;

    const profileLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const fromProfile = extractHandleFromHref(profileLink && profileLink.getAttribute('href'));
    if (fromProfile) {
      S.myHandle = fromProfile;
      return fromProfile;
    }

    const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    if (switcher && switcher.textContent) {
      const m = switcher.textContent.match(/@([A-Za-z0-9_]{1,20})/);
      if (m && m[1]) {
        S.myHandle = m[1];
        return m[1];
      }
    }

    const navLinks = document.querySelectorAll('header nav a[role="link"]');
    for (const link of navLinks) {
      const label = link.getAttribute('aria-label') || '';
      if (/profile|个人资料/i.test(label)) {
        const hdl = extractHandleFromHref(link.getAttribute('href'));
        if (hdl) {
          S.myHandle = hdl;
          return hdl;
        }
      }
    }

    return '';
  }

  async function resolveMyHandle() {
    const localHandle = getMyHandle();
    if (localHandle) return localHandle;
    if (!viewerId) return '';
    try {
      const res = await callPage('viewerInfo', { viewerId });
      if (res && res.ok && res.screen_name) {
        S.myHandle = res.screen_name;
      }
      if (res && typeof res.followingCount === 'number' && res.followingCount > 0) {
        S.myFollowingCount = res.followingCount;
      }
    } catch {}
    return S.myHandle || '';
  }

  function readFollowingCountFromDom(handle) {
    if (!handle) return 0;
    const a = document.querySelector(`a[href="/${handle}/following" i]`);
    const m = a && a.textContent.replace(/[,\s]/g, '').match(/^(\d+)/);
    return m ? Number(m[1]) : 0;
  }

  // ---------- 页面桥接通信 ----------
  const pendingCalls = new Map();
  let callSeq = 0;

  function callPage(type, payload) {
    return new Promise((resolve) => {
      const reqId = ++callSeq;
      pendingCalls.set(reqId, resolve);
      window.postMessage({ source: SRC_IN, type, reqId, ...(payload || {}) }, location.origin);
    });
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== SRC_OUT) return;
    const msg = event.data;
    if (msg.reqId && pendingCalls.has(msg.reqId)) {
      const resolve = pendingCalls.get(msg.reqId);
      pendingCalls.delete(msg.reqId);
      resolve(msg);
    } else if (msg.type === 'progress') {
      onScanProgress(msg);
    }
  });

  // ---------- 存储层 ----------
  let viewerId = null;
  const storageKey = () => 'xmr_' + viewerId;

  async function loadState() {
    const res = await chrome.storage.local.get(storageKey());
    return E.normalizeState(res[storageKey()]);
  }

  async function saveState() {
    if (!viewerId || !S.st) return;
    await chrome.storage.local.set({ [storageKey()]: S.st });
  }

  // ---------- 运行时状态 ----------
  const S = {
    st: null,
    myHandle: '',
    myFollowingCount: 0,
    tab: 'unf', // 'unf' | 'nfb' | 'mut' | 'wl' | 'set'
    kind: 'real', // 'real' | 'odd' | 'missing' | 'renamed'
    blueFilter: 'all', // 'all' | 'blue' | 'nonblue'
    followerRange: 'all',
    flagFilter: 'all',
    query: '',
    sortBy: 'detected_desc',
    sel: new Set(),
    rowStatus: {},
    limit: PAGE_SIZE,
    shownList: [],
    scanning: false,
    probing: false,
    stopProbe: false,
    bulk: false,
    stopBulk: false,
    progressMsg: '',
    progressErr: false,
  };

  const R = {};
  const ref = (name, el) => {
    R[name] = el;
    return el;
  };

  // ---------- 悬浮雷达球 ----------
  const RING_R = 25;
  const RING_C = 2 * Math.PI * RING_R;
  const DOCK = { x: null, y: null };
  const PANEL_POS = { x: null, y: null, custom: false };

  function disableRadar() {
    radarEnabled = false;
    if (S.scanning) stopScan();
    if (S.bulk) S.stopBulk = true;
    if (R.card) hideCard(true);
    if (R.panel) R.panel.hidden = true;
    if (R.dock) R.dock.classList.remove('open');
    chrome.storage.local.set({ [ENABLE_KEY]: false, [PANEL_OPEN_KEY]: false }).catch(() => {});
    root.remove();
  }

  function buildDock() {
    const icon = svg(
      'svg',
      { class: 'xmr-ico', viewBox: '0 0 24 24', width: '22', height: '22', 'aria-hidden': 'true' },
      svg('path', { d: 'M4 8h13m0 0-3.5-3.5M17 8l-3.5 3.5M20 16H7m0 0 3.5-3.5M7 16l3.5 3.5' })
    );
    R.ringFg = svg('circle', { class: 'xmr-ring-fg', cx: '28', cy: '28', r: String(RING_R) });
    R.ringFg.style.strokeDasharray = RING_C;
    R.ringFg.style.strokeDashoffset = RING_C;

    const ring = svg(
      'svg',
      { class: 'xmr-ring', viewBox: '0 0 56 56', 'aria-hidden': 'true' },
      svg('circle', { class: 'xmr-ring-bg', cx: '28', cy: '28', r: String(RING_R) }),
      R.ringFg
    );

    R.fabPct = h('span', { class: 'xmr-fab-pct' });
    R.fabBadge = h('span', { class: 'xmr-fab-badge', hidden: true });
    R.fabTip = h('span', { class: 'xmr-fab-tip' }, '互关雷达（可拖动）');
    R.fabClose = h(
      'button',
      {
        class: 'xmr-fab-close',
        type: 'button',
        title: '关闭悬浮雷达',
        'aria-label': '关闭悬浮雷达',
        onpointerdown: (e) => e.stopPropagation(),
        onclick: (e) => {
          e.stopPropagation();
          disableRadar();
        },
      },
      '×'
    );
    R.fab = h('button', { class: 'xmr-fab', type: 'button', 'aria-label': '互关雷达 for X' }, ring, icon, R.fabPct);
    R.dock = h('div', { class: 'xmr-dock' }, R.fabTip, R.fab, R.fabBadge, R.fabClose);

    bindDockDrag();
    return R.dock;
  }

  function placeDock(x, y) {
    if (!R.dock) return;
    const maxX = Math.max(8, window.innerWidth - 56 - 8);
    const maxY = Math.max(8, window.innerHeight - 56 - 8);
    const defX = window.innerWidth - 56 - 20;
    const defY = window.innerHeight - 56 - 136;
    DOCK.x = Math.max(8, Math.min(maxX, x == null ? defX : x));
    DOCK.y = Math.max(8, Math.min(maxY, y == null ? defY : y));
    R.dock.style.left = DOCK.x + 'px';
    R.dock.style.top = DOCK.y + 'px';
    R.dock.classList.toggle('left-side', DOCK.x < window.innerWidth / 2);
    placePanel();
  }

  function placePanel() {
    if (!R.panel || R.panel.hidden) return;
    const margin = 8;
    const pw = R.panel.offsetWidth || 440;
    const ph = R.panel.offsetHeight || 640;
    const maxX = Math.max(margin, window.innerWidth - pw - margin);
    const maxY = Math.max(margin, window.innerHeight - ph - margin);

    let left;
    let top;
    if (PANEL_POS.custom && PANEL_POS.x != null && PANEL_POS.y != null) {
      left = PANEL_POS.x;
      top = PANEL_POS.y;
    } else {
      const dockX = DOCK.x == null ? window.innerWidth - 56 - 20 : DOCK.x;
      const dockY = DOCK.y == null ? window.innerHeight - 56 - 136 : DOCK.y;
      if (dockX > window.innerWidth / 2) {
        left = dockX - pw - 12;
      } else {
        left = dockX + 56 + 12;
      }
      if (left < margin || left > maxX) {
        left = dockX > window.innerWidth / 2 ? margin : maxX;
      }
      top = dockY + 56 - ph;
    }

    PANEL_POS.x = Math.max(margin, Math.min(maxX, left));
    PANEL_POS.y = Math.max(margin, Math.min(maxY, top));
    R.panel.style.left = PANEL_POS.x + 'px';
    R.panel.style.top = PANEL_POS.y + 'px';
  }

  function bindDockDrag() {
    let drag = null;
    R.fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { sx: e.clientX, sy: e.clientY, left: DOCK.x, top: DOCK.y, moved: false };
      R.fab.setPointerCapture(e.pointerId);
    });
    R.fab.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      R.dock.classList.add('dragging');
      placeDock(drag.left + dx, drag.top + dy);
    });
    R.fab.addEventListener('pointerup', () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      R.dock.classList.remove('dragging');
      if (moved) {
        chrome.storage.local
          .set({
            [DOCK_POS_KEY]: {
              xRatio: DOCK.x / Math.max(1, window.innerWidth),
              yRatio: DOCK.y / Math.max(1, window.innerHeight),
            },
          })
          .catch(() => {});
      } else {
        togglePanel();
      }
    });
    R.fab.addEventListener('pointercancel', () => {
      drag = null;
      R.dock.classList.remove('dragging');
    });
    window.addEventListener('resize', () => {
      if (DOCK.x != null && DOCK.y != null) placeDock(DOCK.x, DOCK.y);
      else placePanel();
    });
  }

  function bindPanelDrag(headEl) {
    let drag = null;
    headEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button')) return;
      drag = {
        sx: e.clientX,
        sy: e.clientY,
        left: PANEL_POS.x != null ? PANEL_POS.x : R.panel.offsetLeft,
        top: PANEL_POS.y != null ? PANEL_POS.y : R.panel.offsetTop,
        moved: false,
      };
      headEl.setPointerCapture(e.pointerId);
    });
    headEl.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      PANEL_POS.custom = true;
      PANEL_POS.x = drag.left + dx;
      PANEL_POS.y = drag.top + dy;
      R.panel.classList.add('dragging');
      placePanel();
    });
    const finishDrag = () => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      R.panel.classList.remove('dragging');
      if (moved) {
        chrome.storage.local
          .set({ [PANEL_POS_KEY]: { x: PANEL_POS.x, y: PANEL_POS.y } })
          .catch(() => {});
      }
    };
    headEl.addEventListener('pointerup', finishDrag);
    headEl.addEventListener('pointercancel', finishDrag);
  }

  function updateBadge() {
    if (!R.fabBadge || !S.st) return;
    const realUnfCount = Object.values(S.st.unfollowers).filter(
      (u) => !S.st.whitelist[u.id] && E.classifyAccountState(u) === 'real'
    ).length;
    const missCount = Object.keys(S.st.missingMutuals || {}).length;
    const renCount = (S.st.renamedAccounts || []).length;
    R.fabBadge.hidden = !realUnfCount || S.scanning;
    R.fabBadge.textContent = realUnfCount > 99 ? '99+' : String(realUnfCount);
    if (S.scanning) {
      R.fabTip.textContent = '扫描中…';
    } else if (realUnfCount || missCount || renCount) {
      const tips = [];
      if (realUnfCount) tips.push(`${realUnfCount} 真取关`);
      if (missCount) tips.push(`${missCount} 失联`);
      if (renCount) tips.push(`${renCount} 改名`);
      R.fabTip.textContent = tips.join(' · ');
    } else {
      R.fabTip.textContent = '互关雷达（可拖动）';
    }
  }

  function setFabProgress(pct, count) {
    const busy = pct != null || count != null;
    R.dock.classList.toggle('busy', busy);
    R.dock.classList.toggle('indet', busy && pct == null);
    R.ringFg.style.strokeDashoffset = pct == null ? RING_C * 0.75 : RING_C * (1 - pct / 100);
    R.fabPct.textContent = !busy ? '' : pct != null ? pct + '%' : String(count || 0);
    updateBadge();
  }

  // ---------- 跟随 X 浅色 / 暗蓝 / 纯黑主题 ----------
  function parseRgb(colorStr) {
    if (!colorStr) return null;
    if (colorStr[0] === '#') {
      const hex =
        colorStr.length === 4
          ? colorStr.replace(/\w/g, (c) => c + c).slice(1)
          : colorStr.slice(1, 7);
      const n = parseInt(hex, 16);
      return Number.isNaN(n) ? null : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = colorStr.match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    if (m.length >= 4 && Number(m[3]) < 0.5) return null;
    return m.slice(0, 3).map(Number);
  }

  function detectThemeMode() {
    const meta = document.querySelector('meta[name="theme-color"]');
    for (const c of [getComputedStyle(document.body).backgroundColor, meta && meta.content]) {
      const rgb = parseRgb(c);
      if (rgb) {
        const lum = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
        if (lum < 15) return 'lightsout';
        if (lum < 128) return 'dim';
        return 'light';
      }
    }
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dim' : 'light';
  }

  function applyTheme() {
    const mode = detectThemeMode();
    root.classList.toggle('xmr-dark', mode !== 'light');
    root.classList.toggle('xmr-lightsout', mode === 'lightsout');
  }

  let themeRaf = 0;
  const scheduleTheme = () => {
    if (themeRaf) return;
    themeRaf = requestAnimationFrame(() => {
      themeRaf = 0;
      applyTheme();
    });
  };
  new MutationObserver(scheduleTheme).observe(document.body, {
    attributes: true,
    attributeFilter: ['style', 'class'],
  });
  new MutationObserver(scheduleTheme).observe(document.head, {
    subtree: true,
    attributes: true,
    attributeFilter: ['content'],
  });

  // ---------- 主面板 DOM 骨架 ----------
  const root = h('div', { id: 'xmr-root' });

  const panelHead = h(
    'div',
    { class: 'xmr-head', title: '按住此处可自由拖动面板位置' },
    h(
      'div',
      null,
      h('div', { class: 'xmr-title' }, '互关雷达 for X', h('span', { class: 'xmr-ver' }, 'v1.1')),
      ref('sub', h('div', { class: 'xmr-sub' }))
    ),
    h(
      'div',
      { class: 'xmr-head-acts' },
      h(
        'button',
        {
          class: 'xmr-x',
          type: 'button',
          title: '收起为悬浮球 (Esc)',
          onclick: () => togglePanel(false),
        },
        '—'
      ),
      h(
        'button',
        {
          class: 'xmr-x close',
          type: 'button',
          title: '彻底关闭悬浮雷达（可在浏览器工具栏重新开启）',
          onclick: () => disableRadar(),
        },
        '×'
      )
    )
  );
  bindPanelDrag(panelHead);

  const panel = h(
    'div',
    { class: 'xmr-panel', hidden: true },
    panelHead,
    // 仪表盘概览
    ref('statsBar', h('div', { class: 'xmr-stats' })),
    // 扫描控制栏
    h(
      'div',
      { class: 'xmr-bar' },
      ref(
        'scanBtn',
        h('button', { class: 'xmr-btn pri', type: 'button', onclick: () => startScan() }, '开始扫描')
      ),
      ref(
        'stopBtn',
        h(
          'button',
          { class: 'xmr-btn danger', type: 'button', hidden: true, onclick: () => stopScan() },
          '停止扫描'
        )
      ),
      ref('prog', h('span', { class: 'xmr-prog' }))
    ),
    // 扫描进度条
    ref(
      'pwrap',
      h(
        'div',
        { class: 'xmr-pwrap', hidden: true },
        ref('pbar', h('div', { class: 'xmr-pbar' }, ref('pfill', h('div', { class: 'xmr-pfill' })))),
        ref('ptext', h('div', { class: 'xmr-ptext' }))
      )
    ),
    // 本次变化横幅
    ref('deltaBanner', h('div', { class: 'xmr-delta', hidden: true })),
    // 主标签页
    h(
      'div',
      { class: 'xmr-tabs' },
      ref(
        'tabUnf',
        h(
          'button',
          { type: 'button', class: 'on', onclick: () => setTab('unf') },
          '取关了我 ',
          ref('cUnf', h('b', null, '0'))
        )
      ),
      ref(
        'tabNfb',
        h(
          'button',
          { type: 'button', onclick: () => setTab('nfb') },
          '未回关 ',
          ref('cNfb', h('b', null, '0'))
        )
      ),
      ref(
        'tabMut',
        h(
          'button',
          { type: 'button', onclick: () => setTab('mut') },
          '全部互关 ',
          ref('cMut', h('b', null, '0'))
        )
      ),
      ref(
        'tabWl',
        h(
          'button',
          { type: 'button', onclick: () => setTab('wl') },
          '白名单 ',
          ref('cWl', h('b', null, '0'))
        )
      ),
      ref(
        'tabSet',
        h('button', { type: 'button', onclick: () => setTab('set') }, '设置与日志')
      )
    ),
    // 取关子切换：真取关 / 账号异常 / 已失联 / 已改名
    ref(
      'kinds',
      h(
        'div',
        { class: 'xmr-kinds' },
        ref(
          'kindReal',
          h(
            'button',
            { type: 'button', class: 'on', onclick: () => setKind('real') },
            '真取关 ',
            ref('cReal', h('b', null, '0'))
          )
        ),
        ref(
          'kindOdd',
          h(
            'button',
            {
              type: 'button',
              title: '对方被 X 限制或清空了关注列表，并非主动取消关注你',
              onclick: () => setKind('odd'),
            },
            '账号异常 ',
            ref('cOdd', h('b', null, '0'))
          )
        ),
        ref(
          'kindMissing',
          h(
            'button',
            {
              type: 'button',
              title: '曾经互关但从关注列表中消失的账号（可按 ID 核查封禁 / 注销 / 拉黑 / 双向断开）',
              onclick: () => setKind('missing'),
            },
            '已失联 ',
            ref('cMissing', h('b', null, '0'))
          )
        ),
        ref(
          'kindRenamed',
          h(
            'button',
            {
              type: 'button',
              title: '未取关但更换了 @用户名 的互关账号',
              onclick: () => setKind('renamed'),
            },
            '已改名 ',
            ref('cRenamed', h('b', null, '0'))
          )
        )
      )
    ),
    // 已失联核查操作栏
    ref(
      'missingBar',
      h(
        'div',
        { class: 'xmr-missing-bar', hidden: true },
        ref('missingNote', h('span', null, '点击按钮按数字 ID 核查真实失联原因')),
        ref(
          'probeAllBtn',
          h(
            'button',
            { class: 'xmr-btn sm pri', type: 'button', onclick: () => probeAllMissing() },
            '一键核查失联原因'
          )
        )
      )
    ),
    // 多维筛选条
    ref(
      'filtersWrap',
      h(
        'div',
        { class: 'xmr-filters' },
        h(
          'div',
          { class: 'xmr-filter-row' },
          ref(
            'qInput',
            h('input', {
              class: 'xmr-q',
              type: 'search',
              placeholder: '搜索昵称 / @用户名 / 简介…',
              oninput: (e) => {
                S.query = e.target.value;
                resetPaging();
                render();
              },
            })
          )
        ),
        ref(
          'selectsRow',
          h(
            'div',
            { class: 'xmr-filter-row xmr-selects' },
            ref(
              'blueSel',
              h(
                'select',
                {
                  class: 'xmr-sel',
                  onchange: (e) => {
                    S.blueFilter = e.target.value;
                    resetPaging();
                    render();
                  },
                },
                h('option', { value: 'all' }, '认证：全部'),
                h('option', { value: 'blue' }, '仅看蓝V'),
                h('option', { value: 'nonblue' }, '仅非蓝V')
              )
            ),
            ref(
              'followerSel',
              h(
                'select',
                {
                  class: 'xmr-sel',
                  onchange: (e) => {
                    S.followerRange = e.target.value;
                    resetPaging();
                    render();
                  },
                },
                h('option', { value: 'all' }, '粉丝：不限'),
                h('option', { value: 'lt1k' }, '< 1千粉丝'),
                h('option', { value: '1k_10k' }, '1千 - 1万'),
                h('option', { value: '10k_100k' }, '1万 - 10万'),
                h('option', { value: 'gt100k' }, '> 10万大V')
              )
            ),
            ref(
              'flagSel',
              h(
                'select',
                {
                  class: 'xmr-sel',
                  onchange: (e) => {
                    S.flagFilter = e.target.value;
                    resetPaging();
                    render();
                  },
                },
                h('option', { value: 'all' }, '特征：全部'),
                h('option', { value: 'zeroTweets' }, '0 推文'),
                h('option', { value: 'noBio' }, '无简介'),
                h('option', { value: 'defaultAvatar' }, '默认头像'),
                h('option', { value: 'protected' }, '锁推账号'),
                h('option', { value: 'highRatio' }, '高关粉比'),
                h('option', { value: 'restricted' }, '账号受限')
              )
            ),
            ref(
              'sortSel',
              h(
                'select',
                {
                  class: 'xmr-sel',
                  onchange: (e) => {
                    S.sortBy = e.target.value;
                    resetPaging();
                    render();
                  },
                },
                h('option', { value: 'detected_desc' }, '按发现时间'),
                h('option', { value: 'followers_desc' }, '粉丝从高到低'),
                h('option', { value: 'followers_asc' }, '粉丝从低到高'),
                h('option', { value: 'tweets_asc' }, '推文从少到多'),
                h('option', { value: 'following_desc' }, '关注数从高到低')
              )
            )
          )
        )
      )
    ),
    ref('hint', h('div', { class: 'xmr-hint' })),
    ref('list', h('div', { class: 'xmr-list' })),
    ref('settingsView', h('div', { class: 'xmr-settings', hidden: true })),
    // 底部防风控操作栏
    ref(
      'foot',
      h(
        'div',
        { class: 'xmr-foot' },
        h(
          'div',
          { class: 'xmr-foot-left' },
          ref(
            'pickSuggestBtn',
            h(
              'button',
              { class: 'xmr-btn sm', type: 'button', onclick: () => selectFirstN(getBatchSuggest()) },
              '选前20'
            )
          ),
          h(
            'button',
            { class: 'xmr-btn sm', type: 'button', onclick: () => selectFirstN(50) },
            '选前50'
          ),
          h(
            'button',
            { class: 'xmr-btn sm', type: 'button', onclick: () => clearSelection() },
            '清空'
          ),
          ref('selN', h('span', { class: 'xmr-seln' }))
        ),
        h(
          'div',
          { class: 'xmr-foot-right' },
          h('button', { class: 'xmr-btn sm', type: 'button', onclick: () => exportCsv() }, '导出CSV'),
          ref(
            'bulkBtn',
            h(
              'button',
              { class: 'xmr-btn sm danger', type: 'button', onclick: () => bulkUnfollow() },
              '取关选中'
            )
          )
        )
      )
    )
  );

  R.panel = panel;
  root.append(buildDock(), panel);

  // ---------- 辅助交互方法 ----------
  function getBatchSuggest() {
    return (S.st && S.st.settings && S.st.settings.batchSuggest) || 20;
  }

  function setProg(msg, isErr) {
    S.progressMsg = msg || '';
    S.progressErr = !!isErr;
    R.prog.textContent = S.progressMsg;
    R.prog.classList.toggle('err', S.progressErr);
  }

  function togglePanel(force, persist = true) {
    const show = force === undefined ? R.panel.hidden : force;
    R.panel.hidden = !show;
    if (!show && R.card) hideCard(true);
    R.dock.classList.toggle('open', show);
    if (persist) {
      chrome.storage.local.set({ [PANEL_OPEN_KEY]: show }).catch(() => {});
    }
    if (show) {
      applyTheme();
      render();
      placePanel();
    }
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && radarEnabled && R.panel && !R.panel.hidden) {
      togglePanel(false);
    }
  });

  function resetPaging() {
    S.limit = PAGE_SIZE;
    if (R.list) R.list.scrollTop = 0;
  }

  function setTab(tab) {
    S.tab = tab;
    S.sel.clear();
    if (tab === 'unf') S.sortBy = 'detected_desc';
    else if (tab === 'nfb' || tab === 'mut') S.sortBy = 'followers_desc';
    else if (tab === 'wl') S.sortBy = 'detected_desc';
    if (R.sortSel) R.sortSel.value = S.sortBy;

    R.tabUnf.classList.toggle('on', tab === 'unf');
    R.tabNfb.classList.toggle('on', tab === 'nfb');
    R.tabMut.classList.toggle('on', tab === 'mut');
    R.tabWl.classList.toggle('on', tab === 'wl');
    R.tabSet.classList.toggle('on', tab === 'set');

    resetPaging();
    render();
  }

  function setKind(kind) {
    S.kind = kind;
    S.sel.clear();
    R.kindReal.classList.toggle('on', kind === 'real');
    R.kindOdd.classList.toggle('on', kind === 'odd');
    R.kindMissing.classList.toggle('on', kind === 'missing');
    R.kindRenamed.classList.toggle('on', kind === 'renamed');
    resetPaging();
    render();
  }

  function sourceListForTab(tab) {
    const st = S.st;
    if (!st) return [];
    if (tab === 'unf') {
      if (S.kind === 'missing') return Object.values(st.missingMutuals || {});
      if (S.kind === 'renamed') return st.renamedAccounts || [];
      return Object.values(st.unfollowers);
    }
    if (tab === 'nfb') return st.nonFollowback;
    if (tab === 'mut') return st.mutualList;
    if (tab === 'wl') return Object.values(st.whitelist);
    return [];
  }

  function currentFilteredList() {
    if (S.tab === 'unf' && (S.kind === 'missing' || S.kind === 'renamed')) {
      const q = String(S.query || '').trim().toLowerCase();
      let list = sourceListForTab('unf').slice();
      if (q) {
        list = list.filter((u) => {
          const hay = `${u.name || ''} ${u.oldName || ''} ${u.newName || ''} ${u.screen_name || ''} ${
            u.oldScreenName || ''
          } ${u.newScreenName || ''} ${u.reasonDetail || ''}`.toLowerCase();
          return hay.includes(q);
        });
      }
      return list.sort((a, b) => (b.detectedAt || 0) - (a.detectedAt || 0));
    }
    return E.filterAndSortUsers(sourceListForTab(S.tab), S.st, {
      tab: S.tab,
      kind: S.kind,
      blueFilter: S.blueFilter,
      followerRange: S.followerRange,
      flagFilter: S.flagFilter,
      query: S.query,
      sortBy: S.sortBy,
    });
  }

  function selectFirstN(n) {
    if (S.bulk) return;
    const list = S.shownList || currentFilteredList();
    S.sel.clear();
    for (let i = 0; i < Math.min(n, list.length); i++) {
      S.sel.add(list[i].id);
    }
    render();
  }

  function clearSelection() {
    if (S.bulk) return;
    S.sel.clear();
    render();
  }

  // ---------- 渲染统计条 / 列表 / 设置与日志 ----------
  const rowMeta = new Map();

  function renderStatsBar() {
    const st = S.st;
    const total = st.lastCount || 0;
    const mutualN = st.mutualList.length;
    const nfbN = st.nonFollowback.length;
    const ratio = total > 0 ? Math.round((mutualN / total) * 100) : 0;
    const quota = E.getDailyQuota(st, Date.now());
    const quotaClass = quota.reached ? 'danger' : quota.used >= quota.limit * 0.8 ? 'warn' : '';

    R.statsBar.replaceChildren(
      h('div', { class: 'xmr-stat' }, h('span', { class: 'k' }, '关注总数'), h('b', null, String(total))),
      h(
        'div',
        { class: 'xmr-stat' },
        h('span', { class: 'k' }, '互关率'),
        h('b', null, total ? `${ratio}%` : '—')
      ),
      h('div', { class: 'xmr-stat' }, h('span', { class: 'k' }, '未回关'), h('b', null, String(nfbN))),
      h(
        'div',
        { class: 'xmr-stat ' + quotaClass, title: '今日通过本插件取消关注的清理配额，可在「设置与日志」修改上限' },
        h('span', { class: 'k' }, '今日清理配额'),
        h('b', null, `${quota.used}/${quota.limit}`)
      )
    );
  }

  function renderDeltaBanner() {
    const d = S.st && S.st.lastDelta;
    if (!d) {
      R.deltaBanner.hidden = true;
      return;
    }
    R.deltaBanner.hidden = false;
    if (d.isBaseline) {
      R.deltaBanner.textContent = `首次基线已建立：记录 ${d.mutualCount} 个互关账号，后续再次扫描即可捕捉新取关。`;
      return;
    }
    const parts = [
      `本次对比：新取关 +${d.newUnfollowers}`,
      `新增互关 +${d.newMutuals}`,
      `重新回关 +${d.refollowed}`,
    ];
    if (d.newMissing) parts.push(`已失联 +${d.newMissing}`);
    if (d.renamedCount) parts.push(`已改名 +${d.renamedCount}`);
    if (d.partial) parts.push('（部分扫描）');
    R.deltaBanner.textContent = parts.join(' · ');
  }

  function renderTagChips(u) {
    const chips = [];
    const flags = E.extractAccountFlags(u);
    if (S.tab === 'unf') {
      if (flags.state === 'restricted') {
        chips.push(
          h('span', { class: 'xmr-tag warn', title: 'X 对该账号施加了限制，并非主动取关' }, '受限')
        );
      } else if (flags.state === 'cleared') {
        chips.push(
          h('span', { class: 'xmr-tag', title: '对方当前关注数为 0，可能账号异常或清空' }, '关注为0')
        );
      }
    }
    if (flags.zeroTweets) chips.push(h('span', { class: 'xmr-tag muted' }, '0推文'));
    if (flags.defaultAvatar) chips.push(h('span', { class: 'xmr-tag muted' }, '默认头像'));
    if (flags.isProtected) chips.push(h('span', { class: 'xmr-tag muted' }, '锁推'));
    if (flags.highRatio) chips.push(h('span', { class: 'xmr-tag warn' }, '高关粉比'));
    return chips;
  }

  const MISSING_REASON_META = {
    pending: { label: '待核查', cls: 'warn', tip: '尚未按 ID 核查原因，可点击「核查」' },
    suspended: { label: '被封禁', cls: 'danger', tip: '该账号已被 X 平台封禁' },
    deactivated: { label: '已注销', cls: 'muted', tip: '该账号已注销/停用或不存在' },
    blocked: { label: '被拉黑', cls: 'blocked', tip: '对方拉黑了你，系统自动解除双方关注' },
    disconnected: {
      label: '双向已断开',
      cls: '',
      tip: '账号正常存在但双方已无关注关系（你在网页手动取关或对方软拉黑）',
    },
    unknown: { label: '暂无法判定', cls: 'muted', tip: '接口未返回明确状态，可稍后再核查' },
  };

  function renderMissingRow(u) {
    const meta = MISSING_REASON_META[u.reason] || MISSING_REASON_META.pending;
    const status = S.rowStatus[u.id];
    const subParts = [
      u.followers != null ? fmtNum(u.followers) + ' 粉' : null,
      u.detectedAt ? '发现 ' + E.formatDateTime(u.detectedAt).slice(5) : null,
      u.reasonDetail ? u.reasonDetail : null,
    ].filter(Boolean);

    const handleHref = u.screen_name ? '/' + u.screen_name : '/i/user/' + u.id;
    const handleText = u.screen_name ? '@' + u.screen_name : 'ID: ' + u.id;

    return h(
      'div',
      { class: 'xmr-row' },
      h('img', {
        class: 'xmr-av',
        src: u.avatar || '',
        loading: 'lazy',
        decoding: 'async',
        alt: '',
      }),
      h(
        'div',
        { class: 'xmr-info' },
        h(
          'div',
          { class: 'xmr-name' },
          h('span', { class: 'xmr-nm' }, u.name || u.screen_name || 'ID:' + u.id),
          u.blue
            ? h(
                'span',
                {
                  class: 'xmr-badge' + (u.verifiedType === 'Business' ? ' gold' : ''),
                  title: '已认证',
                },
                '✓'
              )
            : null,
          h('span', { class: 'xmr-tag ' + meta.cls, title: meta.tip }, meta.label)
        ),
        h(
          'a',
          { class: 'xmr-handle', href: handleHref, target: '_blank', rel: 'noopener' },
          handleText
        ),
        h(
          'div',
          { class: 'xmr-meta' },
          h('span', null, subParts.join(' · ') || '点击右侧按钮核查状态'),
          status
            ? h('span', { class: 'xmr-rs' + (status.err ? ' err' : '') }, ' · ' + status.text)
            : null
        )
      ),
      h(
        'div',
        { class: 'xmr-acts' },
        h(
          'button',
          {
            class: 'xmr-btn sm pri',
            type: 'button',
            disabled: S.probing,
            onclick: () => probeSingleMissing(u),
          },
          u.reason === 'pending' ? '核查' : '重查'
        ),
        h(
          'button',
          {
            class: 'xmr-btn sm',
            type: 'button',
            title: '从列表移除并清除该条失联提醒',
            onclick: () => dismissMissing(u),
          },
          '知道了'
        )
      )
    );
  }

  function renderRenamedRow(r) {
    const stillMutual = r.followedBy === true;
    const subParts = [
      r.followers != null ? fmtNum(r.followers) + ' 粉' : null,
      r.detectedAt ? '发现 ' + E.formatDateTime(r.detectedAt).slice(5) : null,
    ].filter(Boolean);

    return h(
      'div',
      { class: 'xmr-row' },
      h('img', {
        class: 'xmr-av',
        src: r.avatar || '',
        loading: 'lazy',
        decoding: 'async',
        alt: '',
      }),
      h(
        'div',
        { class: 'xmr-info' },
        h(
          'div',
          { class: 'xmr-name' },
          h('span', { class: 'xmr-nm' }, r.newName || r.oldName || r.newScreenName),
          r.blue ? h('span', { class: 'xmr-badge', title: '已认证' }, '✓') : null,
          h(
            'span',
            { class: 'xmr-tag ' + (stillMutual ? 'ok' : 'warn') },
            stillMutual ? '仍在互关' : '已未回关'
          )
        ),
        h(
          'div',
          { class: 'xmr-rename-diff' },
          h('span', { class: 'xmr-rename-old' }, '@' + (r.oldScreenName || '')),
          h('span', { class: 'xmr-rename-arrow' }, '→'),
          h(
            'a',
            {
              class: 'xmr-handle',
              href: '/' + (r.newScreenName || ''),
              target: '_blank',
              rel: 'noopener',
            },
            '@' + (r.newScreenName || '')
          )
        ),
        h('div', { class: 'xmr-meta' }, subParts.join(' · '))
      ),
      h(
        'div',
        { class: 'xmr-acts' },
        h(
          'button',
          {
            class: 'xmr-btn sm',
            type: 'button',
            title: '已知晓改名，从提醒列表移除',
            onclick: () => dismissRenamed(r),
          },
          '知道了'
        )
      )
    );
  }

  function renderUserRow(u) {
    if (S.tab === 'unf' && S.kind === 'missing') return renderMissingRow(u);
    if (S.tab === 'unf' && S.kind === 'renamed') return renderRenamedRow(u);
    const status = S.rowStatus[u.id];
    const metaParts = [
      u.followers != null ? fmtNum(u.followers) + ' 粉' : '粉丝未知',
      u.statusesCount != null ? fmtNum(u.statusesCount) + ' 推文' : null,
      u.detectedAt ? '发现 ' + E.formatDateTime(u.detectedAt).slice(5) : null,
      u.addedAt ? '保护于 ' + E.formatDateTime(u.addedAt).slice(5) : null,
    ].filter(Boolean);

    const metaSpan = h('span', null, metaParts.join(' · '));
    rowMeta.set(u.id, { el: metaSpan, u });

    const actions = [];
    if (S.tab === 'wl') {
      actions.push(
        h(
          'button',
          {
            class: 'xmr-btn sm',
            type: 'button',
            onclick: () => removeWhitelistItem(u),
          },
          '移出'
        )
      );
    } else {
      actions.push(
        h(
          'button',
          {
            class: 'xmr-btn sm danger',
            type: 'button',
            disabled: S.bulk,
            onclick: () => unfollowSingle(u),
          },
          '取关'
        ),
        h(
          'button',
          {
            class: 'xmr-btn sm',
            type: 'button',
            title: '加入白名单保护，后续扫描与批量操作将自动跳过',
            onclick: () => whitelistUser(u),
          },
          '白名单'
        )
      );
    }

    return h(
      'div',
      { class: 'xmr-row' },
      S.tab !== 'wl'
        ? h('input', {
            type: 'checkbox',
            checked: S.sel.has(u.id),
            onchange: (e) => {
              if (e.target.checked) S.sel.add(u.id);
              else S.sel.delete(u.id);
              updateFoot();
            },
          })
        : null,
      h('img', {
        class: 'xmr-av',
        'data-uid': u.id,
        src: u.avatar || '',
        loading: 'lazy',
        decoding: 'async',
        alt: '',
      }),
      h(
        'div',
        { class: 'xmr-info' },
        h(
          'div',
          { class: 'xmr-name' },
          h('span', { class: 'xmr-nm', 'data-uid': u.id }, u.name || u.screen_name),
          u.blue
            ? h(
                'span',
                {
                  class: 'xmr-badge' + (u.verifiedType === 'Business' ? ' gold' : ''),
                  title: '已认证',
                },
                '✓'
              )
            : null,
          ...renderTagChips(u)
        ),
        h(
          'a',
          {
            class: 'xmr-handle',
            'data-uid': u.id,
            href: '/' + u.screen_name,
            target: '_blank',
            rel: 'noopener',
          },
          '@' + u.screen_name
        ),
        h(
          'div',
          { class: 'xmr-meta' },
          metaSpan,
          status
            ? h('span', { class: 'xmr-rs' + (status.err ? ' err' : '') }, ' · ' + status.text)
            : null
        )
      ),
      h('div', { class: 'xmr-acts' }, ...actions)
    );
  }

  function renderSettingsView() {
    const st = S.st;
    const cfg = st.settings;

    const minInp = h('input', { class: 'xmr-inp', type: 'number', min: 3, max: 60, value: cfg.delayMinSec });
    const maxInp = h('input', { class: 'xmr-inp', type: 'number', min: 3, max: 120, value: cfg.delayMaxSec });
    const limitInp = h('input', { class: 'xmr-inp', type: 'number', min: 5, max: 500, value: cfg.dailyLimit });
    const batchInp = h('input', { class: 'xmr-inp', type: 'number', min: 5, max: 100, value: cfg.batchSuggest });
    const errInp = h('input', { class: 'xmr-inp', type: 'number', min: 1, max: 10, value: cfg.maxConsecutiveErrors });

    const importFileInput = h('input', {
      type: 'file',
      accept: 'application/json,.json',
      hidden: true,
      onchange: async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        try {
          const text = await file.text();
          const parsed = JSON.parse(text);
          const replaceMode = confirm(
            '请选择导入方式：\n点【确定】= 合并模式（保留当前基线并补充备份中的记录，推荐）\n点【取消】= 放弃本次导入'
          );
          if (!replaceMode) return;
          S.st = E.importBackup(S.st, parsed, 'merge');
          await saveState();
          setProg('备份合并导入成功');
          render();
        } catch (err) {
          setProg('导入失败：' + (err.message || String(err)), true);
        }
      },
    });

    const saveBtn = h(
      'button',
      {
        class: 'xmr-btn pri sm',
        type: 'button',
        onclick: async () => {
          S.st.settings = E.normalizeSettings({
            delayMinSec: minInp.value,
            delayMaxSec: maxInp.value,
            dailyLimit: limitInp.value,
            batchSuggest: batchInp.value,
            maxConsecutiveErrors: errInp.value,
          });
          await saveState();
          setProg('防风控参数已保存');
          render();
        },
      },
      '保存参数'
    );

    const logRows = st.actionLog.length
      ? st.actionLog.slice(0, 60).map((item) =>
          h(
            'div',
            { class: 'xmr-log-item' },
            h(
              'div',
              { class: 'xmr-log-main' },
              h('span', { class: 'xmr-log-name' }, item.name || item.screen_name || item.id),
              h(
                'a',
                {
                  class: 'xmr-handle',
                  href: '/' + item.screen_name,
                  target: '_blank',
                  rel: 'noopener',
                },
                '@' + item.screen_name
              )
            ),
            h(
              'div',
              { class: 'xmr-log-side' },
              h('span', { class: 'xmr-log-time' }, E.formatDateTime(item.at).slice(5)),
              h(
                'a',
                {
                  class: 'xmr-btn sm',
                  href: '/' + item.screen_name,
                  target: '_blank',
                  rel: 'noopener',
                },
                '主页'
              )
            )
          )
        )
      : [h('div', { class: 'xmr-empty' }, '暂无取关操作记录')];

    R.settingsView.replaceChildren(
      h(
        'div',
        { class: 'xmr-card' },
        h('div', { class: 'xmr-card-title' }, '防风控安全设置'),
        h(
          'div',
          { class: 'xmr-form-grid' },
          h('label', null, '最小间隔(秒)', minInp),
          h('label', null, '最大间隔(秒)', maxInp),
          h('label', null, '每日取关上限', limitInp),
          h('label', null, '快捷勾选数量', batchInp),
          h('label', null, '连续失败熔断', errInp)
        ),
        h('div', { class: 'xmr-card-actions' }, saveBtn)
      ),
      h(
        'div',
        { class: 'xmr-card' },
        h('div', { class: 'xmr-card-title' }, '基线备份与数据迁移（JSON）'),
        h(
          'div',
          { class: 'xmr-card-desc' },
          '导出包含历史互关基线、取关记录、白名单与安全参数，换电脑或重装浏览器可随时合并恢复。'
        ),
        h(
          'div',
          { class: 'xmr-card-actions' },
          h(
            'button',
            {
              class: 'xmr-btn sm pri',
              type: 'button',
              onclick: () => exportJsonBackup(),
            },
            '导出 JSON 备份'
          ),
          h(
            'button',
            {
              class: 'xmr-btn sm',
              type: 'button',
              onclick: () => importFileInput.click(),
            },
            '合并导入备份'
          ),
          importFileInput
        )
      ),
      h(
        'div',
        { class: 'xmr-card' },
        h(
          'div',
          { class: 'xmr-card-head' },
          h('div', { class: 'xmr-card-title' }, `最近取关日志（${st.actionLog.length}）`),
          st.actionLog.length
            ? h(
                'button',
                {
                  class: 'xmr-btn sm',
                  type: 'button',
                  onclick: async () => {
                    if (!confirm('清空全部取关日志？')) return;
                    S.st.actionLog = [];
                    await saveState();
                    render();
                  },
                },
                '清空日志'
              )
            : null
        ),
        h('div', { class: 'xmr-log-list' }, ...logRows)
      )
    );
  }

  function render() {
    updateBadge();
    if (!S.st || R.panel.hidden) return;
    const st = S.st;

    const handle = getMyHandle();
    R.sub.textContent =
      (handle ? '@' + handle + ' · ' : '') +
      (st.lastScanAt ? `上次扫描 ${E.formatDateTime(st.lastScanAt)}` : '尚未建立基线');

    renderStatsBar();
    renderDeltaBanner();

    const unfNoWl = Object.values(st.unfollowers).filter((u) => !st.whitelist[u.id]);
    const realCount = unfNoWl.filter((u) => E.classifyAccountState(u) === 'real').length;
    const oddCount = unfNoWl.length - realCount;
    const missingList = Object.values(st.missingMutuals || {});
    const missingCount = missingList.length;
    const renamedCount = (st.renamedAccounts || []).length;

    R.cUnf.textContent = String(realCount);
    R.cReal.textContent = String(realCount);
    R.cOdd.textContent = String(oddCount);
    R.cMissing.textContent = String(missingCount);
    R.cRenamed.textContent = String(renamedCount);
    R.cNfb.textContent = String(st.nonFollowback.filter((u) => !st.whitelist[u.id]).length);
    R.cMut.textContent = String(st.mutualList.filter((u) => !st.whitelist[u.id]).length);
    R.cWl.textContent = String(Object.keys(st.whitelist).length);

    const isSettings = S.tab === 'set';
    const isSpecialUnf = S.tab === 'unf' && (S.kind === 'missing' || S.kind === 'renamed');
    R.kinds.hidden = S.tab !== 'unf';
    R.kindReal.classList.toggle('on', S.kind === 'real');
    R.kindOdd.classList.toggle('on', S.kind === 'odd');
    R.kindMissing.classList.toggle('on', S.kind === 'missing');
    R.kindRenamed.classList.toggle('on', S.kind === 'renamed');
    R.missingBar.hidden = !(S.tab === 'unf' && S.kind === 'missing' && missingCount > 0);
    if (!R.missingBar.hidden) {
      const pendingCount = missingList.filter((m) => m.reason === 'pending' || m.reason === 'unknown').length;
      R.missingNote.textContent = S.probing
        ? '正在逐个核查失联原因…'
        : pendingCount > 0
        ? `有 ${pendingCount} 个账号待核查（按数字 ID 查询，安全低频）`
        : `共 ${missingCount} 个失联记录已全部核查`;
      R.probeAllBtn.textContent = S.probing ? '停止核查' : pendingCount > 0 ? '一键核查失联原因' : '全部重新核查';
    }

    R.filtersWrap.hidden = isSettings;
    R.selectsRow.hidden = isSpecialUnf;
    R.list.hidden = isSettings;
    R.foot.hidden = isSettings;
    R.settingsView.hidden = !isSettings;

    if (isSettings) {
      R.hint.hidden = true;
      renderSettingsView();
      return;
    }

    let hint = '';
    if (S.tab === 'unf') {
      if (!st.lastScanAt) {
        hint = '首次使用请先点击「开始扫描」建立互关基线；以后再次扫描即可精准揪出新取关、失联或改名的账号。';
      } else if (S.kind === 'missing') {
        hint = missingCount
          ? '曾互关但从你关注列表消失的账号：可能是被封禁、注销、拉黑或你在网页手动取关。点击「核查」即可按数字 ID 区分。'
          : '暂无失联消失的互关账号。';
      } else if (S.kind === 'renamed') {
        hint = renamedCount
          ? '这些好友只是修改了 @用户名，并未取关或消失，不用担心误清。'
          : '暂未检测到互关好友改名记录。';
      } else if (!unfNoWl.length) {
        hint = `当前互关基线 ${Object.keys(st.mutual).length} 人，暂未发现主动取关你的账号。`;
      } else if (S.kind === 'odd') {
        hint = '账号异常包含「受限」与「关注数为 0」：多为对方账号异常或被限制，通常不必急着取关。';
      }
    } else if (S.tab === 'wl') {
      hint = '白名单中的账号在扫描和批量取关时会自动跳过保护，点击「移出」即可恢复。';
    } else if (S.tab === 'mut') {
      hint = '当前和你双向互关的所有账号，可提前将重要好友加入白名单。';
    }
    if (st.lastCount && st.unknown > st.lastCount * 0.5) {
      hint += ' ⚠ 本次扫描有较多账号未返回关注状态，请留意 X 接口变更。';
    }
    R.hint.textContent = hint;
    R.hint.hidden = !hint;

    const filtered = currentFilteredList();
    S.shownList = filtered;

    const validIds = new Set(filtered.map((u) => u.id));
    for (const id of [...S.sel]) {
      if (!validIds.has(id)) S.sel.delete(id);
    }

    const slice = filtered.slice(0, S.limit);
    rowMeta.clear();

    const rows = slice.length
      ? slice.map(renderUserRow)
      : [
          h(
            'div',
            { class: 'xmr-empty' },
            st.lastScanAt ? '当前筛选条件下没有匹配账号' : '点击上方「开始扫描」开始检测'
          ),
        ];

    if (filtered.length > slice.length) {
      rows.push(
        h(
          'button',
          {
            class: 'xmr-more',
            type: 'button',
            onclick: () => {
              S.limit += PAGE_SIZE;
              render();
            },
          },
          `加载更多（剩余 ${filtered.length - slice.length} 个）`
        )
      );
    }

    const prevTop = R.list.scrollTop;
    R.list.replaceChildren(...rows);
    R.list.scrollTop = prevTop;

    R.pickSuggestBtn.textContent = `选前${getBatchSuggest()}`;
    updateFoot();
  }

  function updateFoot() {
    const hideBatch =
      S.tab === 'wl' || (S.tab === 'unf' && (S.kind === 'missing' || S.kind === 'renamed'));
    R.selN.textContent = !hideBatch && S.sel.size ? `已选 ${S.sel.size}` : '';
    R.foot.querySelector('.xmr-foot-left').hidden = hideBatch;
    R.bulkBtn.hidden = hideBatch;
    R.pickSuggestBtn.hidden = hideBatch;
  }

  // ---------- 失联核查 & 改名处理 ----------
  async function probeSingleMissing(u) {
    if (S.probing) return;
    S.rowStatus[u.id] = { text: '核查中…' };
    render();
    const res = await callPage('probeUserById', { id: u.id });
    if (res && res.rateLimited) {
      S.rowStatus[u.id] = { text: res.error, err: true };
      setProg('核查触发 X 限流 (429)，请稍后再试', true);
      render();
      return;
    }
    S.st = E.applyMissingProbeResult(S.st, u.id, res, Date.now());
    delete S.rowStatus[u.id];
    await saveState();
    setProg(`@${u.screen_name || u.id} 核查完成`);
    render();
  }

  async function probeAllMissing() {
    if (S.probing) {
      S.stopProbe = true;
      R.probeAllBtn.textContent = '正在停止…';
      return;
    }
    const all = Object.values(S.st.missingMutuals || {});
    const pending = all.filter((m) => m.reason === 'pending' || m.reason === 'unknown');
    const targets = pending.length ? pending : all;
    if (!targets.length) return;

    S.probing = true;
    S.stopProbe = false;
    render();

    let done = 0;
    for (let i = 0; i < targets.length && !S.stopProbe; i++) {
      const u = targets[i];
      S.rowStatus[u.id] = { text: '核查中…' };
      setProg(`核查失联原因 ${i + 1}/${targets.length}…`);
      render();

      const res = await callPage('probeUserById', { id: u.id });
      if (res && res.rateLimited) {
        S.rowStatus[u.id] = { text: res.error, err: true };
        setProg(`核查第 ${i + 1} 个时触发 X 限流 (429)，已自动停止`, true);
        break;
      }
      S.st = E.applyMissingProbeResult(S.st, u.id, res, Date.now());
      delete S.rowStatus[u.id];
      done++;
      await saveState();
      render();

      if (i < targets.length - 1 && !S.stopProbe) {
        await sleep(1200);
      }
    }

    S.probing = false;
    if (!S.progressErr) {
      setProg(`失联核查完成：共核查 ${done} 个账号${S.stopProbe ? '（已手动停止）' : ''}`);
    }
    render();
  }

  async function dismissMissing(u) {
    S.st = E.dismissMissingMutual(S.st, u.id);
    delete S.rowStatus[u.id];
    await saveState();
    setProg(`已移出 @${u.screen_name || u.id} 的失联记录`);
    render();
  }

  async function dismissRenamed(r) {
    S.st = E.dismissRenamedAccount(S.st, r.id);
    await saveState();
    setProg(`已确认 @${r.newScreenName || r.oldScreenName} 改名记录`);
    render();
  }

  // ---------- 仿 X 悬停信息名片 ----------
  const HOVER = { timer: 0, hideTimer: 0, uid: null, anchor: null };
  const KNOWN_CACHE = new Map();
  const PROFILE_CACHE = new Map();
  let profileSaveTimer = 0;

  function bigAvatar(url) {
    return (url || '').replace(/_(normal|bigger|mini)\.(\w+)$/, '_200x200.$2');
  }

  function knownLine(k) {
    const names = k.users.map((x) => x.name || '@' + x.screen_name);
    if (!k.total) return '暂无你关注的人关注此账号';
    if (k.total === 1) return `${names[0]} 关注了此账号`;
    if (k.total === 2) return `${names[0]} 和 ${names[1]} 关注了此账号`;
    return `${names.slice(0, 2).join('、')} 等 ${k.total} 位关注者也关注了TA`;
  }

  function loadKnownInto(u, box) {
    const hit = KNOWN_CACHE.get(u.id);
    if (hit && !(hit instanceof Promise)) {
      if (!hit.ok) return box.remove();
      box.replaceChildren(
        hit.users.length
          ? h(
              'span',
              { class: 'xmr-hc-kav' },
              hit.users.map((x) => h('img', { src: x.avatar || '', alt: '' }))
            )
          : null,
        h('span', { class: 'xmr-hc-ktxt' }, knownLine(hit))
      );
      box.classList.remove('loading');
      return;
    }
    const p = hit || callPage('knownFollowers', { id: u.id });
    KNOWN_CACHE.set(u.id, p);
    p.then((res) => {
      KNOWN_CACHE.set(u.id, res && res.ok ? res : { ok: false });
      if (box.isConnected) loadKnownInto(u, box);
    });
  }

  function ensureProfile(u) {
    if (u.bio !== undefined && u.statusesCount !== undefined) return;
    if (PROFILE_CACHE.has(u.id)) return;
    const p = callPage('userProfile', { screenName: u.screen_name });
    PROFILE_CACHE.set(u.id, p);
    p.then((res) => {
      if (!res || !res.ok || !res.user) return;
      const f = res.user;
      const targets = [
        S.st.unfollowers[u.id],
        S.st.whitelist[u.id],
        ...S.st.nonFollowback.filter((x) => x.id === u.id),
        ...S.st.mutualList.filter((x) => x.id === u.id),
        u,
      ];
      for (const item of targets) {
        if (!item) continue;
        item.bio = f.bio || '';
        if (f.followers != null) item.followers = f.followers;
        if (f.followingCount != null) item.followingCount = f.followingCount;
        if (f.statusesCount != null) item.statusesCount = f.statusesCount;
        if (f.avatar) item.avatar = f.avatar;
      }
      clearTimeout(profileSaveTimer);
      profileSaveTimer = setTimeout(() => saveState().catch(() => {}), 2000);
      if (HOVER.uid === u.id && !R.card.hidden && HOVER.anchor && HOVER.anchor.isConnected) {
        showCard(HOVER.anchor, u);
      }
    });
  }

  function showCard(anchor, u) {
    clearTimeout(HOVER.hideTimer);
    HOVER.uid = u.id;
    HOVER.anchor = anchor;
    ensureProfile(u);

    const url = '/' + u.screen_name;
    const knownBox = h('div', { class: 'xmr-hc-known loading' });
    loadKnownInto(u, knownBox);
    const isWl = !!(S.st && S.st.whitelist[u.id]);

    R.card.replaceChildren(
      h(
        'div',
        { class: 'xmr-hc-top' },
        h(
          'a',
          { href: url, target: '_blank', rel: 'noopener' },
          h('img', { class: 'xmr-hc-av', src: bigAvatar(u.avatar), alt: '' })
        ),
        h(
          'div',
          { class: 'xmr-hc-btns' },
          h(
            'button',
            {
              class: 'xmr-btn sm',
              type: 'button',
              onclick: () => {
                hideCard(true);
                isWl ? removeWhitelistItem(u) : whitelistUser(u);
              },
            },
            isWl ? '移出白名单' : '白名单保护'
          ),
          h(
            'button',
            {
              class: 'xmr-btn sm danger',
              type: 'button',
              disabled: S.bulk,
              onclick: () => {
                hideCard(true);
                unfollowSingle(u);
              },
            },
            '取消关注'
          )
        )
      ),
      h(
        'div',
        { class: 'xmr-hc-name' },
        h('a', { href: url, target: '_blank', rel: 'noopener' }, u.name || u.screen_name),
        u.blue
          ? h('span', { class: 'xmr-badge' + (u.verifiedType === 'Business' ? ' gold' : '') }, '✓')
          : null
      ),
      h(
        'div',
        { class: 'xmr-hc-handle' },
        h('a', { href: url, target: '_blank', rel: 'noopener' }, '@' + u.screen_name),
        u.followedBy ? h('span', { class: 'xmr-hc-fy' }, '关注了你') : null
      ),
      u.bio ? h('div', { class: 'xmr-hc-bio' }, u.bio) : null,
      h(
        'div',
        { class: 'xmr-hc-counts' },
        h(
          'a',
          { href: url + '/following', target: '_blank', rel: 'noopener' },
          h('b', null, fmtFull(u.followingCount)),
          ' 正在关注'
        ),
        h(
          'a',
          { href: url + '/verified_followers', target: '_blank', rel: 'noopener' },
          h('b', null, fmtFull(u.followers)),
          ' 关注者'
        ),
        h('span', null, h('b', null, fmtFull(u.statusesCount)), ' 推文')
      ),
      knownBox,
      h('a', { class: 'xmr-hc-profile', href: url, target: '_blank', rel: 'noopener' }, '查看 X 主页')
    );

    R.card.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const w = R.card.offsetWidth;
    const ch = R.card.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.left - 12));
    let top = rect.bottom + 8;
    if (top + ch > window.innerHeight - 8) top = Math.max(8, rect.top - ch - 8);
    R.card.style.left = left + 'px';
    R.card.style.top = top + 'px';
  }

  function hideCard(now) {
    clearTimeout(HOVER.timer);
    clearTimeout(HOVER.hideTimer);
    const go = () => {
      if (R.card) R.card.hidden = true;
      HOVER.uid = null;
    };
    if (now) go();
    else HOVER.hideTimer = setTimeout(go, 240);
  }

  R.card = h('div', { class: 'xmr-hcard', hidden: true });
  R.card.addEventListener('mouseenter', () => clearTimeout(HOVER.hideTimer));
  R.card.addEventListener('mouseleave', () => hideCard());
  root.append(R.card);

  R.list.addEventListener('mouseover', (e) => {
    const t = e.target.closest && e.target.closest('[data-uid]');
    if (!t || t.contains(e.relatedTarget)) return;
    const m = rowMeta.get(t.dataset.uid);
    if (!m) return;
    clearTimeout(HOVER.timer);
    clearTimeout(HOVER.hideTimer);
    if (HOVER.uid === m.u.id && !R.card.hidden) return;
    HOVER.timer = setTimeout(() => showCard(t, m.u), 380);
  });
  R.list.addEventListener('mouseout', (e) => {
    const t = e.target.closest && e.target.closest('[data-uid]');
    if (!t || t.contains(e.relatedTarget)) return;
    hideCard();
  });
  R.list.addEventListener('scroll', () => hideCard(true), { passive: true });

  // ---------- 白名单操作 ----------
  async function whitelistUser(u) {
    S.st = E.addToWhitelist(S.st, u, '', Date.now());
    S.sel.delete(u.id);
    await saveState();
    setProg(`已将 @${u.screen_name} 加入白名单保护`);
    render();
  }

  async function removeWhitelistItem(u) {
    S.st = E.removeFromWhitelist(S.st, u.id);
    await saveState();
    setProg(`已将 @${u.screen_name} 移出白名单`);
    render();
  }

  // ---------- 扫描流程 ----------
  const SC = { token: 0, t0: 0, timer: 0, count: 0, total: 0, note: '' };

  function drawProgress() {
    if (!S.scanning) return;
    const { count, total, t0 } = SC;
    const elapsed = Date.now() - t0;
    const pct = total ? Math.min(99, Math.floor((count / total) * 100)) : 0;
    R.pfill.style.width = total ? pct + '%' : '';
    R.pbar.classList.toggle('indet', !total);

    let txt = total ? `已扫描 ${count} / ${total}（${pct}%）` : `已扫描 ${count} 个`;
    txt += ` · 用时 ${fmtDur(elapsed)}`;
    if (total && count > 20 && count < total) {
      txt += ` · 预计剩余 ${fmtDur((elapsed / count) * (total - count))}`;
    }
    R.ptext.textContent = txt;
    setFabProgress(total ? pct : null, count);
    if (SC.note) setProg(SC.note);
  }

  function onScanProgress(d) {
    SC.count = d.count || 0;
    if (d.total) SC.total = d.total;
    SC.note = d.note || '';
    drawProgress();
  }

  function setScanningUI(on) {
    S.scanning = on;
    R.scanBtn.hidden = on;
    R.stopBtn.hidden = !on;
    R.stopBtn.disabled = false;
    R.stopBtn.textContent = '停止扫描';
    R.pwrap.hidden = !on;
    root.classList.toggle('xmr-busy', on);
    clearInterval(SC.timer);
    if (on) SC.timer = setInterval(drawProgress, 1000);
    else setFabProgress(null, null);
  }

  async function startScan() {
    if (S.scanning || S.bulk) return;
    if (!viewerId) viewerId = getViewerId();
    if (!viewerId) {
      setProg('未检测到 X 登录状态（缺少 twid），请先登录 x.com 后刷新页面', true);
      return;
    }

    let handle = getMyHandle();
    const onFollowingPage = handle
      ? location.pathname.toLowerCase() === ('/' + handle + '/following').toLowerCase()
      : /^\/[^/]+\/following\/?$/i.test(location.pathname);
    const token = ++SC.token;
    const domTotal = readFollowingCountFromDom(handle);

    Object.assign(SC, {
      t0: Date.now(),
      count: 0,
      total: domTotal || S.myFollowingCount || S.st.lastCount || 0,
      note: '',
    });

    setScanningUI(true);
    setProg('正在连接关注列表接口…');
    drawProgress();

    const res = await callPage('scan', {
      viewerId,
      allowScroll: onFollowingPage,
      expectTotal: SC.total,
    });
    if (token !== SC.token) return;
    setScanningUI(false);

    if (res.needScroll) {
      if (!handle) handle = await resolveMyHandle();
      if (handle) {
        sessionStorage.setItem('xmr_autoscan', '1');
        setProg('高速模式不可用，正在跳转关注页改用滚动采集…');
        setTimeout(() => {
          location.href = '/' + handle + '/following';
        }, 700);
      } else {
        setProg(
          `高速模式暂不可用（${res.fastErr || '接口受限'}），请手动打开你的「正在关注」页面后再点一次扫描`,
          true
        );
      }
      return;
    }

    await finishScan(res, Date.now() - SC.t0);
  }

  function stopScan() {
    if (!S.scanning) return;
    R.stopBtn.disabled = true;
    R.stopBtn.textContent = '正在停止…';
    SC.note = '正在保存已扫描到的数据…';
    setProg(SC.note);
    window.postMessage({ source: SRC_IN, type: 'stopScan' }, location.origin);
    const token = SC.token;
    setTimeout(() => {
      if (S.scanning && token === SC.token) {
        SC.token++;
        setScanningUI(false);
        setProg('已停止扫描');
      }
    }, 3000);
  }

  async function finishScan(res, elapsed) {
    if (res.error) {
      setProg(res.error, true);
      return;
    }
    const users = res.users || [];
    if (!users.length) {
      setProg(res.aborted ? '已停止，暂未读到数据' : '未读取到关注列表，请刷新后重试', !res.aborted);
      return;
    }

    const mutualN = users.filter((u) => u.followedBy === true).length;
    if (users.length >= 20 && mutualN === 0) {
      setProg('返回结果中缺少回关标记，可能接口变更，本次结果已忽略以防误判', true);
      return;
    }

    const partial = !!res.aborted;
    const { nextState, delta } = E.reconcileScan(S.st, users, {
      now: Date.now(),
      endReached: !!res.endReached && !partial,
      partial,
    });
    S.st = nextState;
    await saveState();

    const modeLabel =
      res.mode === 'fast'
        ? '高速接口'
        : '滚动模式' + (res.fastErr ? `（高速失败：${res.fastErr}）` : '');

    let summary = partial
      ? `已停止：保存 ${users.length} 个关注`
      : `扫描完成：共 ${users.length} 关注（互关 ${delta.mutualCount}，未回关 ${delta.nonFollowbackCount}）`;
    if (!delta.isBaseline) {
      summary += `，新取关 ${delta.newUnfollowers}`;
      if (delta.newMissing) summary += `，失联 ${delta.newMissing}`;
      if (delta.renamedCount) summary += `，改名 ${delta.renamedCount}`;
    }
    summary += ` · ${fmtDur(elapsed)} · ${modeLabel}`;
    if (!partial && !res.endReached) {
      summary += ' ⚠ 列表可能未拉取完整，如数量差异较大请重扫';
    }
    setProg(summary);

    if (delta.newUnfollowers > 0) {
      S.kind = 'real';
      setTab('unf');
    } else if (delta.newMissing > 0) {
      S.kind = 'missing';
      setTab('unf');
    } else if (delta.renamedCount > 0) {
      S.kind = 'renamed';
      setTab('unf');
    } else {
      render();
    }
  }

  // ---------- 取关与防风控熔断 ----------
  async function executeSingleUnfollow(u) {
    if (S.st.whitelist[u.id]) {
      return { ok: false, skipped: true, error: '白名单受保护账号' };
    }
    const quota = E.getDailyQuota(S.st, Date.now());
    if (quota.reached) {
      return {
        ok: false,
        quotaReached: true,
        error: `已达到今日安全上限 (${quota.limit})`,
      };
    }

    S.rowStatus[u.id] = { text: '取关中…' };
    render();

    let res = await callPage('unfollow', { id: u.id });
    if (res && res.rateLimited) {
      S.rowStatus[u.id] = { text: res.error, err: true };
      render();
      return res;
    }

    if (!res || !res.ok) {
      S.rowStatus[u.id] = { text: '接口失败，尝试页面兜底…' };
      render();
      res = await chrome.runtime
        .sendMessage({
          type: 'unfollowViaTab',
          id: u.id,
          screen_name: u.screen_name,
          origin: location.origin,
        })
        .catch((err) => ({ ok: false, error: String(err) }));
    }

    if (res && res.ok) {
      S.st = E.recordUnfollow(S.st, u, Date.now());
      S.sel.delete(u.id);
      delete S.rowStatus[u.id];
      await saveState();
      render();
      return { ok: true };
    }

    S.rowStatus[u.id] = {
      text: '失败：' + ((res && res.error) || '未知错误'),
      err: true,
    };
    render();
    return res || { ok: false, error: '未知错误' };
  }

  async function unfollowSingle(u) {
    if (S.bulk) return;
    if (S.st.whitelist[u.id]) {
      setProg(`@${u.screen_name} 在白名单保护中，已阻止取关`, true);
      return;
    }
    const quota = E.getDailyQuota(S.st, Date.now());
    if (quota.reached) {
      setProg(`已达今日安全取关上限（${quota.used}/${quota.limit}），请明天再继续或调整设置`, true);
      return;
    }
    if (!confirm(`确定取关 @${u.screen_name}？（今日已取关 ${quota.used}/${quota.limit}）`)) return;
    await executeSingleUnfollow(u);
  }

  async function bulkUnfollow() {
    if (S.bulk) {
      S.stopBulk = true;
      R.bulkBtn.textContent = '正在停止…';
      return;
    }
    const quota = E.getDailyQuota(S.st, Date.now());
    if (quota.reached) {
      setProg(`已达今日安全取关上限（${quota.used}/${quota.limit}），已阻止批量操作`, true);
      return;
    }

    const selected = (S.shownList || currentFilteredList()).filter(
      (u) => S.sel.has(u.id) && !S.st.whitelist[u.id]
    );
    if (!selected.length) {
      setProg('请先勾选要取关的账号');
      return;
    }

    const cfg = S.st.settings;
    const allowedCount = Math.min(selected.length, quota.remaining);
    const todo = selected.slice(0, allowedCount);
    const avgSec = (cfg.delayMinSec + cfg.delayMaxSec) / 2;
    const estText = fmtDur(todo.length * avgSec * 1000);

    let confirmMsg = `准备取关 ${todo.length} 个账号：\n`;
    if (selected.length > allowedCount) {
      confirmMsg += `（已按今日剩余配额自动截断，原勾选 ${selected.length} 个，本次最多执行 ${allowedCount} 个）\n`;
    }
    confirmMsg += `• 随机间隔：${cfg.delayMinSec}-${cfg.delayMaxSec} 秒/个\n`;
    confirmMsg += `• 预计耗时：约 ${estText}\n`;
    confirmMsg += `• 今日配额：${quota.used}/${quota.limit}\n确定开始？`;

    if (!confirm(confirmMsg)) return;

    S.bulk = true;
    S.stopBulk = false;
    R.bulkBtn.textContent = '停止取关';

    let okCount = 0;
    let failCount = 0;
    let consecutiveFail = 0;
    let haltedReason = '';

    for (let i = 0; i < todo.length && !S.stopBulk; i++) {
      setProg(`批量取关 ${i + 1}/${todo.length}（成功 ${okCount}，失败 ${failCount}）`);
      const r = await executeSingleUnfollow(todo[i]);
      if (r && r.ok) {
        okCount++;
        consecutiveFail = 0;
      } else {
        failCount++;
        consecutiveFail++;
        if (r && r.rateLimited) {
          haltedReason = '检测到 X 接口限流 (429)，已自动熔断暂停';
          break;
        }
        if (r && r.quotaReached) {
          haltedReason = '已达到今日安全上限，自动停止';
          break;
        }
        if (consecutiveFail >= cfg.maxConsecutiveErrors) {
          haltedReason = `连续失败 ${consecutiveFail} 次，已触发风控熔断`;
          break;
        }
      }

      if (i < todo.length - 1 && !S.stopBulk) {
        const delayMs =
          (cfg.delayMinSec + Math.random() * (cfg.delayMaxSec - cfg.delayMinSec)) * 1000;
        const end = Date.now() + delayMs;
        while (!S.stopBulk && Date.now() < end) {
          const left = Math.ceil((end - Date.now()) / 1000);
          setProg(
            `批量取关 ${i + 1}/${todo.length}（成功 ${okCount}，失败 ${failCount}）· 安全等待 ${left}s`
          );
          await sleep(Math.min(500, end - Date.now()));
        }
      }
    }

    S.bulk = false;
    R.bulkBtn.textContent = '取关选中';
    if (haltedReason) {
      setProg(`${haltedReason}（本次成功 ${okCount}，失败 ${failCount}）`, true);
    } else {
      setProg(
        `批量取关结束：成功 ${okCount}，失败 ${failCount}${S.stopBulk ? '（已手动停止）' : ''}`
      );
    }
    render();
  }

  // ---------- 导出 CSV & JSON 备份 ----------
  function downloadBlob(blob, filename) {
    const a = h('a', {
      href: URL.createObjectURL(blob),
      download: filename,
    });
    document.body.append(a);
    a.click();
    a.remove();
  }

  function exportCsv() {
    const list = S.shownList || currentFilteredList();
    if (!list.length) {
      setProg('当前列表为空，无可导出数据');
      return;
    }
    const effectiveTab =
      S.tab === 'unf' && (S.kind === 'missing' || S.kind === 'renamed') ? S.kind : S.tab;
    const csv = E.buildCsv(list, effectiveTab, location.origin);
    const TAB_NAME = {
      unf: '取关了我',
      missing: '已失联',
      renamed: '已改名',
      nfb: '未回关',
      mut: '互关列表',
      wl: '白名单',
    };
    const dateTag = E.localDateKey(Date.now());
    downloadBlob(
      new Blob([csv], { type: 'text/csv;charset=utf-8' }),
      `x-mutual-radar-${TAB_NAME[effectiveTab] || effectiveTab}-${dateTag}.csv`
    );
    setProg(`已导出 ${list.length} 条记录到 CSV`);
  }

  function exportJsonBackup() {
    const handle = getMyHandle() || viewerId || 'account';
    const payload = E.exportBackup(S.st, { viewerId, handle });
    const json = JSON.stringify(payload, null, 2);
    const dateTag = E.localDateKey(Date.now());
    downloadBlob(
      new Blob([json], { type: 'application/json;charset=utf-8' }),
      `x-mutual-radar-backup-${handle}-${dateTag}.json`
    );
    setProg('已导出 JSON 基线备份文件');
  }

  // ---------- 挂载守护：防止 X SPA 页面切屏导致节点脱离 ----------
  const rootObserver = new MutationObserver(() => {
    if (radarEnabled && !root.isConnected && document.documentElement) {
      document.documentElement.append(root);
      applyTheme();
      if (DOCK.x != null && DOCK.y != null) placeDock(DOCK.x, DOCK.y);
    }
  });
  if (document.documentElement) {
    rootObserver.observe(document.documentElement, { childList: true });
  }

  // ---------- 启动入口 ----------
  async function init() {
    for (let i = 0; i < 40 && !(viewerId = getViewerId()); i++) {
      await sleep(500);
    }
    if (!viewerId) return;

    S.st = await loadState();

    const applySavedPositions = (prefs) => {
      const pos = prefs[DOCK_POS_KEY];
      const legacyY = prefs[DOCK_Y_KEY];
      if (pos && typeof pos.xRatio === 'number' && typeof pos.yRatio === 'number') {
        placeDock(pos.xRatio * window.innerWidth, pos.yRatio * window.innerHeight);
      } else if (typeof legacyY === 'number') {
        placeDock(null, legacyY * window.innerHeight);
      } else {
        placeDock(null, null);
      }

      const pPos = prefs[PANEL_POS_KEY];
      if (pPos && typeof pPos.x === 'number' && typeof pPos.y === 'number') {
        PANEL_POS.custom = true;
        PANEL_POS.x = pPos.x;
        PANEL_POS.y = pPos.y;
      }
    };

    const applyEnabled = (enabled, openPanel, prefs) => {
      radarEnabled = !!enabled;
      if (radarEnabled) {
        if (!root.isConnected) {
          (document.documentElement || document.body).append(root);
          applyTheme();
          if (prefs) {
            applySavedPositions(prefs);
          } else {
            chrome.storage.local
              .get([DOCK_POS_KEY, DOCK_Y_KEY, PANEL_POS_KEY])
              .then(applySavedPositions)
              .catch(() => placeDock(null, null));
          }
          updateBadge();
        }
        if (!S.myHandle) resolveMyHandle().then(() => render());
        if (openPanel) togglePanel(true, true);
      } else {
        if (S.scanning) stopScan();
        if (S.bulk) S.stopBulk = true;
        togglePanel(false, false);
        root.remove();
      }
    };

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[ENABLE_KEY]) {
        applyEnabled(!!changes[ENABLE_KEY].newValue, !!changes[ENABLE_KEY].newValue, null);
      }
    });

    const prefs = await chrome.storage.local.get([
      ENABLE_KEY,
      PANEL_OPEN_KEY,
      DOCK_POS_KEY,
      DOCK_Y_KEY,
      PANEL_POS_KEY,
    ]);
    const isEnabled = !!prefs[ENABLE_KEY];
    const shouldReopen = !!prefs[PANEL_OPEN_KEY];
    applyEnabled(isEnabled, isEnabled && shouldReopen, prefs);
    if (!isEnabled) return;

    if (sessionStorage.getItem('xmr_autoscan')) {
      sessionStorage.removeItem('xmr_autoscan');
      togglePanel(true, true);
      setProg('等待关注列表加载…');
      await waitForSelector('[data-testid="UserCell"]', 15000);
      await sleep(900);
      startScan();
    }
  }

  init();
})();
