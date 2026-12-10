// 互关雷达 for X - 后台 Service Worker
// 1. 工具栏图标开关控制（xmr_enabled）
// 2. 接口取关失败时，使用静默后台标签页打开对方主页兜底执行取关
'use strict';

const ENABLE_KEY = 'xmr_enabled';

async function syncActionBadge() {
  const res = await chrome.storage.local.get(ENABLE_KEY);
  const enabled = !!res[ENABLE_KEY];
  await chrome.action.setBadgeText({ text: enabled ? 'ON' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#1d9bf0' });
  await chrome.action.setTitle({
    title: enabled
      ? '互关雷达 for X：已开启（点击关闭）'
      : '互关雷达 for X：已关闭（点击开启）',
  });
}

chrome.action.onClicked.addListener(async (tab) => {
  const res = await chrome.storage.local.get(ENABLE_KEY);
  const next = !res[ENABLE_KEY];
  await chrome.storage.local.set({ [ENABLE_KEY]: next });
  await syncActionBadge();

  if (next && !/^https:\/\/(x|twitter)\.com\//i.test((tab && tab.url) || '')) {
    await chrome.tabs.create({ url: 'https://x.com/home' });
  }
});

chrome.runtime.onInstalled.addListener(() => {
  syncActionBadge().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  syncActionBadge().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[ENABLE_KEY]) {
    syncActionBadge().catch(() => {});
  }
});

async function unfollowViaTab({ id, screen_name, origin }) {
  const key = 'xmr_tab_' + String(id);
  await chrome.storage.local.remove(key);

  const base = origin || 'https://x.com';
  const targetUrl = `${base}/${encodeURIComponent(screen_name)}?xmr_unfollow=${encodeURIComponent(id)}`;
  let tab = null;
  try {
    tab = await chrome.tabs.create({ url: targetUrl, active: false });
  } catch (err) {
    return { ok: false, error: '无法打开后台标签页：' + String(err) };
  }

  const result = await new Promise((resolve) => {
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.storage.onChanged.removeListener(onChange);
      resolve(payload);
    };

    const timer = setTimeout(() => finish({ ok: false, error: '页面取关操作超时' }), 30000);
    const onChange = (changes, area) => {
      if (area === 'local' && changes[key] && changes[key].newValue) {
        finish(changes[key].newValue);
      }
    };
    chrome.storage.onChanged.addListener(onChange);
  });

  if (tab && tab.id != null) {
    try {
      await chrome.tabs.remove(tab.id);
    } catch {}
  }
  await chrome.storage.local.remove(key);
  return result;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'unfollowViaTab') {
    unfollowViaTab(msg).then(sendResponse);
    return true;
  }
  return false;
});
