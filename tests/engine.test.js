const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../extension/lib/engine.js');

function makeUser(overrides = {}) {
  return {
    id: '100',
    screen_name: 'alice',
    name: 'Alice',
    avatar: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg',
    blue: true,
    verifiedType: '',
    followers: 1200,
    followingCount: 300,
    statusesCount: 45,
    protected: false,
    defaultAvatar: false,
    followedBy: true,
    interstitial: '',
    bio: 'Hello X',
    ...overrides,
  };
}

test('首次扫描应建立互关基线而不误报取关', () => {
  const t0 = new Date('2026-12-10T10:00:00Z').getTime();
  const users = [
    makeUser({ id: '1', screen_name: 'u1', followedBy: true }),
    makeUser({ id: '2', screen_name: 'u2', followedBy: true }),
    makeUser({ id: '3', screen_name: 'u3', followedBy: false }),
  ];

  const { nextState, delta } = E.reconcileScan(E.createEmptyState(), users, {
    now: t0,
    endReached: true,
    partial: false,
  });

  assert.equal(delta.isBaseline, true);
  assert.equal(delta.mutualCount, 2);
  assert.equal(delta.nonFollowbackCount, 1);
  assert.equal(delta.newUnfollowers, 0);
  assert.equal(delta.newMutuals, 0);
  assert.equal(Object.keys(nextState.unfollowers).length, 0);
  assert.deepEqual(Object.keys(nextState.mutual).sort(), ['1', '2']);
  assert.equal(nextState.nonFollowback.length, 1);
  assert.equal(nextState.mutualList.length, 2);
});

test('二次扫描应准确识别真取关、账号受限、关注数为0、重新回关与新增互关', () => {
  const t0 = new Date('2026-12-01T10:00:00Z').getTime();
  const t1 = new Date('2026-12-05T10:00:00Z').getTime();
  const t2 = new Date('2026-12-08T10:00:00Z').getTime();

  const scan1 = [
    makeUser({ id: '1', screen_name: 'real_unf', followedBy: true }),
    makeUser({ id: '2', screen_name: 'restricted_u', followedBy: true }),
    makeUser({ id: '3', screen_name: 'cleared_u', followedBy: true }),
    makeUser({ id: '4', screen_name: 'still_mut', followedBy: true }),
    makeUser({ id: '5', screen_name: 'was_nfb', followedBy: false }),
  ];

  const { nextState: s1 } = E.reconcileScan(E.createEmptyState(), scan1, {
    now: t0,
    endReached: true,
    partial: false,
  });

  // 第二次扫描：1 真取关，2 账号受限，3 清空关注，5 回关了我
  const scan2 = [
    makeUser({ id: '1', screen_name: 'real_unf', followedBy: false }),
    makeUser({ id: '2', screen_name: 'restricted_u', followedBy: false, interstitial: 'timeout' }),
    makeUser({ id: '3', screen_name: 'cleared_u', followedBy: false, followingCount: 0 }),
    makeUser({ id: '4', screen_name: 'still_mut', followedBy: true }),
    makeUser({ id: '5', screen_name: 'was_nfb', followedBy: true }),
  ];

  const { nextState: s2, delta: d2 } = E.reconcileScan(s1, scan2, {
    now: t1,
    endReached: true,
    partial: false,
  });

  assert.equal(d2.isBaseline, false);
  assert.equal(d2.newUnfollowers, 3);
  assert.equal(d2.newMutuals, 1);
  assert.equal(E.classifyAccountState(s2.unfollowers['1']), 'real');
  assert.equal(E.classifyAccountState(s2.unfollowers['2']), 'restricted');
  assert.equal(E.classifyAccountState(s2.unfollowers['3']), 'cleared');
  assert.equal(s2.unfollowers['1'].detectedAt, t1);

  // 第三次扫描：1 重新回关，我主动取关了 3（所以 3 从列表中消失且 endReached=true）
  const scan3 = [
    makeUser({ id: '1', screen_name: 'real_unf', followedBy: true }),
    makeUser({ id: '2', screen_name: 'restricted_u', followedBy: false, interstitial: 'timeout' }),
    makeUser({ id: '4', screen_name: 'still_mut', followedBy: true }),
    makeUser({ id: '5', screen_name: 'was_nfb', followedBy: true }),
  ];

  const { nextState: s3, delta: d3 } = E.reconcileScan(s2, scan3, {
    now: t2,
    endReached: true,
    partial: false,
  });

  assert.equal(d3.refollowed, 1);
  assert.equal(s3.unfollowers['1'], undefined);
  assert.equal(s3.unfollowers['3'], undefined);
  assert.ok(s3.unfollowers['2']);
});

test('部分扫描 (partial=true) 应保留未扫描到的未回关用户且不清除既有取关记录', () => {
  const t0 = 1700000000000;
  const s1 = E.reconcileScan(
    E.createEmptyState(),
    [
      makeUser({ id: '1', followedBy: true }),
      makeUser({ id: '2', followedBy: false }),
      makeUser({ id: '3', followedBy: false }),
    ],
    { now: t0, endReached: true, partial: false }
  ).nextState;

  const { nextState: s2 } = E.reconcileScan(
    s1,
    [makeUser({ id: '1', followedBy: false }), makeUser({ id: '2', followedBy: false, name: 'Updated2' })],
    { now: t0 + 5000, endReached: false, partial: true }
  );

  assert.equal(s2.lastScanAt, t0);
  assert.equal(s2.nonFollowback.length, 3);
  assert.ok(s2.nonFollowback.some((u) => u.id === '3'));
  assert.equal(s2.nonFollowback.find((u) => u.id === '2').name, 'Updated2');
  assert.ok(s2.unfollowers['1']);
});

test('特征提取、多维筛选排序与白名单保护应正确生效', () => {
  const uBot = makeUser({
    id: '10',
    name: 'BotZero',
    screen_name: 'bot_zero',
    blue: false,
    followers: 80,
    followingCount: 1500,
    statusesCount: 0,
    bio: '   ',
    defaultAvatar: true,
    protected: true,
    detectedAt: 1000,
  });
  const uBig = makeUser({
    id: '11',
    name: 'BigKOL',
    screen_name: 'big_kol',
    blue: true,
    followers: 250000,
    followingCount: 120,
    statusesCount: 5200,
    bio: 'Crypto & AI',
    detectedAt: 2000,
  });

  const flags = E.extractAccountFlags(uBot);
  assert.equal(flags.defaultAvatar, true);
  assert.equal(flags.noBio, true);
  assert.equal(flags.zeroTweets, true);
  assert.equal(flags.isProtected, true);
  assert.equal(flags.highRatio, true);

  let st = E.createEmptyState();
  const list = [uBot, uBig];

  // 按推文升序、高关粉比过滤
  const filtered = E.filterAndSortUsers(list, st, {
    tab: 'nfb',
    flagFilter: 'highRatio',
    sortBy: 'tweets_asc',
  });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, '10');

  // 加入白名单后，未回关 Tab 应排除它，白名单 Tab 保留
  st = E.addToWhitelist(st, uBot, '朋友小号', 3000);
  assert.equal(E.filterAndSortUsers(list, st, { tab: 'nfb' }).length, 1);
  assert.equal(
    E.filterAndSortUsers(Object.values(st.whitelist), st, { tab: 'wl' }).length,
    1
  );

  // 移出白名单后恢复可见
  st = E.removeFromWhitelist(st, '10');
  assert.equal(E.filterAndSortUsers(list, st, { tab: 'nfb' }).length, 2);
});

test('每日取关配额、跨天重置与操作日志上限截断', () => {
  const day1 = new Date('2026-12-10T09:00:00').getTime();
  const day2 = new Date('2026-12-11T09:00:00').getTime();

  let st = E.createEmptyState();
  st.settings.dailyLimit = 5;

  for (let i = 0; i < 5; i++) {
    st = E.recordUnfollow(st, makeUser({ id: String(i), screen_name: `u${i}` }), day1 + i * 1000);
  }
  const q1 = E.getDailyQuota(st, day1 + 6000);
  assert.equal(q1.used, 5);
  assert.equal(q1.remaining, 0);
  assert.equal(q1.reached, true);
  assert.equal(st.actionLog.length, 5);

  // 跨天后配额自动归零
  const q2 = E.getDailyQuota(st, day2);
  assert.equal(q2.used, 0);
  assert.equal(q2.remaining, 5);
  assert.equal(q2.reached, false);
});

test('CSV 导出格式与特殊引号转义、JSON 备份导出与合并恢复', () => {
  const u1 = makeUser({
    id: '1',
    name: 'Alice "Dev"',
    screen_name: 'alice_dev',
    bio: 'Line1\nLine2',
    detectedAt: new Date('2026-12-10T12:30:00').getTime(),
  });
  const csv = E.buildCsv([u1], 'unf', 'https://x.com');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"Alice ""Dev"""'));
  assert.ok(csv.includes('"https://x.com/alice_dev"'));
  assert.ok(csv.includes('"Line1 Line2"'));

  let sA = E.createEmptyState();
  sA = E.addToWhitelist(sA, u1, '保留', 1000);
  sA.mutual['1'] = 1000;
  const backup = E.exportBackup(sA, { handle: 'tester' });

  let sB = E.createEmptyState();
  sB.mutual['2'] = 2000;
  const merged = E.importBackup(sB, backup, 'merge');
  assert.equal(merged.mutual['1'], 1000);
  assert.equal(merged.mutual['2'], 2000);
  assert.ok(merged.whitelist['1']);

  assert.throws(() => E.importBackup(sB, { foo: 'bar' }, 'merge'), /有效备份/);
});

test('v1.0 旧数据升级应自动从 mutualList 回填 mutualProfiles', () => {
  const legacyV2 = {
    version: 2,
    mutual: { '1': 1000, '2': 1000 },
    unfollowers: {},
    whitelist: {},
    nonFollowback: [],
    mutualList: [
      makeUser({ id: '1', screen_name: 'old_one', name: 'Old One' }),
      makeUser({ id: '2', screen_name: 'old_two', name: 'Old Two' }),
    ],
    lastScanAt: 1000,
    lastCount: 2,
  };

  const migrated = E.normalizeState(legacyV2);
  assert.equal(migrated.version, 3);
  assert.equal(migrated.mutualProfiles['1'].screen_name, 'old_one');
  assert.equal(migrated.mutualProfiles['2'].name, 'Old Two');
});

test('同 ID 改名检测应忽略大小写差异且不重复写入相同改名记录', () => {
  const t0 = 1700000000000;
  const t1 = t0 + 10000;
  const t2 = t0 + 20000;

  const { nextState: s1 } = E.reconcileScan(
    E.createEmptyState(),
    [
      makeUser({ id: '1', screen_name: 'AlphaUser', followedBy: true }),
      makeUser({ id: '2', screen_name: 'BetaUser', followedBy: true }),
    ],
    { now: t0, endReached: true, partial: false }
  );

  // 1 仅大小写变化不记改名；2 改名成 Beta_New 且仍互关
  const { nextState: s2, delta: d2 } = E.reconcileScan(
    s1,
    [
      makeUser({ id: '1', screen_name: 'alphauser', followedBy: true }),
      makeUser({ id: '2', screen_name: 'Beta_New', name: 'Beta New', followedBy: true }),
    ],
    { now: t1, endReached: true, partial: false }
  );

  assert.equal(d2.renamedCount, 1);
  assert.equal(s2.renamedAccounts.length, 1);
  assert.equal(s2.renamedAccounts[0].oldScreenName, 'BetaUser');
  assert.equal(s2.renamedAccounts[0].newScreenName, 'Beta_New');
  assert.equal(s2.renamedAccounts[0].followedBy, true);

  // 再次扫描同一个新名字，不应重复记录
  const { nextState: s3, delta: d3 } = E.reconcileScan(
    s2,
    [
      makeUser({ id: '1', screen_name: 'alphauser', followedBy: true }),
      makeUser({ id: '2', screen_name: 'Beta_New', name: 'Beta New', followedBy: true }),
    ],
    { now: t2, endReached: true, partial: false }
  );
  assert.equal(d3.renamedCount, 0);
  assert.equal(s3.renamedAccounts.length, 1);
});

test('完整扫描应捕获凭空失联账号，且插件主动取关与部分扫描不会误报失联', () => {
  const t0 = 1700000000000;
  const t1 = t0 + 10000;
  const t2 = t0 + 20000;

  let { nextState: s1 } = E.reconcileScan(
    E.createEmptyState(),
    [
      makeUser({ id: '1', screen_name: 'gone_friend', followedBy: true }),
      makeUser({ id: '2', screen_name: 'plugin_unfollowed', followedBy: true }),
      makeUser({ id: '3', screen_name: 'stay_friend', followedBy: true }),
    ],
    { now: t0, endReached: true, partial: false }
  );

  // 2 是我用插件主动取关的
  s1 = E.recordUnfollow(s1, makeUser({ id: '2', screen_name: 'plugin_unfollowed' }), t0 + 3000);

  // 部分扫描未扫到 1，不应误报为失联
  const { nextState: sPartial } = E.reconcileScan(
    s1,
    [makeUser({ id: '3', screen_name: 'stay_friend', followedBy: true })],
    { now: t1, endReached: false, partial: true }
  );
  assert.equal(Object.keys(sPartial.missingMutuals).length, 0);

  // 完整扫描仍不见 1，则 1 记入失联，2 不会进入失联
  const { nextState: s2, delta: d2 } = E.reconcileScan(
    sPartial,
    [makeUser({ id: '3', screen_name: 'stay_friend', followedBy: true })],
    { now: t2, endReached: true, partial: false }
  );
  assert.equal(d2.newMissing, 1);
  assert.ok(s2.missingMutuals['1']);
  assert.equal(s2.missingMutuals['1'].reason, 'pending');
  assert.equal(s2.missingMutuals['1'].screen_name, 'gone_friend');
  assert.equal(s2.missingMutuals['2'], undefined);
});

test('classifyProbeResult 与 applyMissingProbeResult 应精准区分封禁/注销/拉黑/双向断开及回归清理', () => {
  assert.equal(E.classifyProbeResult({ ok: true, status: 'suspended' }), 'suspended');
  assert.equal(E.classifyProbeResult({ ok: true, status: 'deactivated' }), 'deactivated');
  assert.equal(
    E.classifyProbeResult({ ok: true, status: 'active', blockedBy: true, following: false, followedBy: false }),
    'blocked'
  );
  assert.equal(
    E.classifyProbeResult({ ok: true, status: 'active', blockedBy: false, following: false, followedBy: false }),
    'disconnected'
  );
  assert.equal(E.classifyProbeResult({ ok: false, error: 'HTTP 500' }), 'unknown');

  const t0 = 1700000000000;
  let st = E.createEmptyState();
  st.mutual['99'] = t0;
  st.missingMutuals['99'] = {
    id: '99',
    screen_name: 'old_99',
    name: 'Old 99',
    detectedAt: t0,
    reason: 'pending',
    checkedAt: 0,
    reasonDetail: '',
  };

  st = E.applyMissingProbeResult(
    st,
    '99',
    { ok: true, status: 'active', blockedBy: true, following: false, followedBy: false, detail: '对方拉黑了你' },
    t0 + 5000
  );
  assert.equal(st.missingMutuals['99'].reason, 'blocked');
  assert.equal(st.missingMutuals['99'].reasonDetail, '对方拉黑了你');

  // 如果后续重新扫描发现 99 回到了列表，应自动清除失联标记
  const { nextState: restored } = E.reconcileScan(
    st,
    [makeUser({ id: '99', screen_name: 'old_99', followedBy: true })],
    { now: t0 + 9000, endReached: true, partial: false }
  );
  assert.equal(restored.missingMutuals['99'], undefined);
});

test('失联/改名移除、专属 CSV 导出与 JSON merge 合并应正确工作', () => {
  const t0 = 1700000000000;
  let st = E.createEmptyState();
  st.mutual['5'] = t0;
  st.mutualProfiles['5'] = { id: '5', screen_name: 'miss5', name: 'Miss 5' };
  st.missingMutuals['5'] = {
    id: '5',
    screen_name: 'miss5',
    name: 'Miss 5',
    followers: 300,
    detectedAt: t0,
    reason: 'suspended',
    reasonDetail: '账号已被 X 封禁',
  };
  st.renamedAccounts = [
    {
      id: '6',
      oldScreenName: 'before_6',
      newScreenName: 'after_6',
      oldName: 'Six',
      newName: 'Six New',
      followers: 888,
      detectedAt: t0,
      followedBy: true,
    },
  ];

  const missCsv = E.buildCsv([st.missingMutuals['5']], 'missing', 'https://x.com');
  assert.ok(missCsv.includes('"被封禁"'));
  assert.ok(missCsv.includes('"@miss5"'));

  const renCsv = E.buildCsv(st.renamedAccounts, 'renamed', 'https://x.com');
  assert.ok(renCsv.includes('"@before_6"'));
  assert.ok(renCsv.includes('"@after_6"'));
  assert.ok(renCsv.includes('"仍在互关"'));

  const backup = E.exportBackup(st, {});
  const merged = E.importBackup(E.createEmptyState(), backup, 'merge');
  assert.ok(merged.missingMutuals['5']);
  assert.equal(merged.renamedAccounts.length, 1);

  const afterDismissMissing = E.dismissMissingMutual(merged, '5');
  assert.equal(afterDismissMissing.missingMutuals['5'], undefined);
  assert.equal(afterDismissMissing.mutual['5'], undefined);

  const afterDismissRename = E.dismissRenamedAccount(afterDismissMissing, '6');
  assert.equal(afterDismissRename.renamedAccounts.length, 0);
});
