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
