'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { loadConfig } = require('../src/config');
const { createLiveServer } = require('../src/server');
const { getCurrentCycleWindow, LiveLotteryDB, inferRoomIdFromLabel } = require('../src/db');
const { DatabaseSync } = require('node:sqlite');
const { evaluateHand, buildZhajinhuaShowdown } = require('../src/core/zhajinhua');
const { renderRoomPage } = require('../src/views/roomPage');
const { renderHostPage } = require('../src/views/hostPage');

function makeTempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taco-live-test-'));
  return {
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    dbPath: path.join(dir, 'live.db'),
    initialHostPassword: 'test-host-pwd',
    trustProxy: true,
    _tmpDir: dir,
  };
}

async function reqJson(baseUrl, pathname, { method = 'GET', body, cookie, headers: extraHeaders = {} } = {}) {
  const headers = { ...extraHeaders };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const setCookie = res.headers.get('set-cookie') || '';
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, setCookie, location: res.headers.get('location') || '' };
}

function cookiePair(setCookieHeader) {
  return String(setCookieHeader || '').split(';')[0].trim();
}

function openSse(port, cookie = '', roomQuery = '') {
  return new Promise((resolve, reject) => {
    const events = [];
    let buf = '';
    const headers = { Accept: 'text/event-stream' };
    if (cookie) headers.Cookie = cookie;
    const reqPath = roomQuery ? `/api/stream?room=${encodeURIComponent(roomQuery)}` : '/api/stream';
    const req = http.get(
      { host: '127.0.0.1', port, path: reqPath, headers },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buf += chunk;
          const blocks = buf.split('\n\n');
          buf = blocks.pop();
          for (const b of blocks) {
            if (!b.trim() || b.startsWith(':')) continue;
            let event = 'message';
            let dataStr = '';
            for (const line of b.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (dataStr) {
              try { events.push({ event, data: JSON.parse(dataStr) }); } catch {}
            }
          }
        });
        resolve({
          events,
          close: () => {
            try { req.destroy(); } catch {}
          },
        });
      },
    );
    req.on('error', reject);
  });
}

test('炸金花牌型大小排序与同桌 52 张不重牌严格比牌校验', () => {
  const mk = (spec) =>
    spec.split(' ').map((s) => {
      const suitCode = s[0];
      const rank = s.slice(1);
      const valMap = { J: 11, Q: 12, K: 13, A: 14 };
      const suitSym = { S: '♠', H: '♥', C: '♣', D: '♦' }[suitCode];
      return { suitCode, suit: suitSym, color: suitCode === 'H' || suitCode === 'D' ? 'red' : 'black', rank, value: valMap[rank] || Number(rank) };
    });

  const leopard = evaluateHand(mk('SA HA DA'));
  const sfQKA = evaluateHand(mk('SQ SK SA'));
  const sfA23 = evaluateHand(mk('HA H2 H3'));
  const flush = evaluateHand(mk('C2 C9 CK'));
  const straight = evaluateHand(mk('S5 H6 D7'));
  const pair = evaluateHand(mk('S9 H9 C4'));
  const high = evaluateHand(mk('SA H9 C4'));

  assert.equal(leopard.category, 6);
  assert.equal(sfQKA.category, 5);
  assert.equal(sfA23.category, 5);
  assert.equal(flush.category, 4);
  assert.equal(straight.category, 3);
  assert.equal(pair.category, 2);
  assert.equal(high.category, 1);
  assert.ok(leopard.score > sfQKA.score);
  assert.ok(sfQKA.score > sfA23.score);
  assert.ok(sfA23.score > flush.score);
  assert.ok(flush.score > straight.score);
  assert.ok(straight.score > pair.score);
  assert.ok(pair.score > high.score);

  const pool = Array.from({ length: 15 }, (_, i) => ({
    discordId: `u_${i}`,
    displayName: `玩家${i}`,
    avatar: '',
  }));
  const winners = pool.slice(0, 8);
  const showdown = buildZhajinhuaShowdown(pool, winners);
  assert.equal(showdown.seats.length, 12);

  const cardSet = new Set();
  for (const seat of showdown.seats) {
    assert.equal(seat.cards.length, 3);
    for (const c of seat.cards) {
      cardSet.add(`${c.suit}${c.rank}`);
    }
  }
  assert.equal(cardSet.size, 36, 'every card on the 12-seat poker table must be unique from 1 deck');

  const minWin = Math.min(...showdown.seats.filter((s) => s.isWinner).map((s) => s.score));
  const maxLose = Math.max(...showdown.seats.filter((s) => !s.isWinner).map((s) => s.score));
  assert.ok(minWin > maxLose, 'every winner hand must strictly beat every challenger hand');
});

test('每日 16:00 BJT 周期窗口计算校验', () => {
  const beforeReset = Date.parse('2026-12-18T15:59:59+08:00');
  const atReset = Date.parse('2026-12-18T16:00:00+08:00');
  const afterReset = Date.parse('2026-12-18T17:46:00+08:00');
  const w1 = getCurrentCycleWindow(beforeReset);
  const w2 = getCurrentCycleWindow(atReset);
  const w3 = getCurrentCycleWindow(afterReset);
  assert.equal(w1.startAt, Date.parse('2026-12-17T16:00:00+08:00'));
  assert.equal(w1.endAt, Date.parse('2026-12-18T16:00:00+08:00'));
  assert.equal(w2.startAt, Date.parse('2026-12-18T16:00:00+08:00'));
  assert.equal(w3.startAt, w2.startAt);
  assert.equal(w3.endAt, Date.parse('2026-12-19T16:00:00+08:00'));
});

test('默认配置安全占位符、端口 3801 与开源零预设身份组校验', () => {
  const prevPort = process.env.PORT;
  const prevPwd = process.env.HOST_PASSWORD;
  delete process.env.PORT;
  delete process.env.HOST_PASSWORD;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taco-live-cfg-'));
  try {
    const cfg = loadConfig({ dataDir: dir });
    assert.equal(cfg.port, 3801, 'default live lottery port must be 3801');
    assert.equal(cfg.initialHostPassword, 'change-me-please', 'default password placeholder must be change-me-please');

    const db = new LiveLotteryDB(cfg);
    try {
      assert.equal(db.verifyHostPassword('change-me-please'), true);
      assert.equal(db.getSetting('discord_required_guild_id'), '');
      assert.equal(db.getSetting('discord_role_guild_id'), '');
      const rooms = db.listRooms({ includeDisabled: true });
      assert.deepEqual(
        rooms.map((r) => r.slug),
        ['4c', '4n', '4he', '4h', 'wb', 'resident'],
      );
      for (const r of rooms) {
        assert.deepEqual(r.requiredRoleIds, []);
        assert.deepEqual(r.requiredAllRoleIds, []);
        assert.equal(r.requiredRoleLabel, '');
        assert.equal(r.maxWinsPerCycle, 1);
      }
      const resident = rooms.find((r) => r.id === 'resident');
      assert.equal(resident.badge, '👑');
      assert.equal(resident.name, '常驻人员专场');
    } finally {
      db.close();
    }
  } finally {
    if (prevPort !== undefined) process.env.PORT = prevPort;
    if (prevPwd !== undefined) process.env.HOST_PASSWORD = prevPwd;
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('前端页面内联脚本语法编译校验且大厅不含控场按钮', () => {
  const roomHtml = renderRoomPage({ roomTitle: "Test's Room" });
  const hostHtml = renderHostPage();
  assert.ok(!roomHtml.includes('hostLinkBtn') && !roomHtml.includes('href="/host"'), 'roomPage must not expose /host button');
  assert.ok(hostHtml.includes('dcRoleGuildId'), 'hostPage should include role guild ID setting');
  assert.ok(hostHtml.includes('rmRequiredRoleIds') && hostHtml.includes('rmRequiredAllRoleIds') && hostHtml.includes('rmMaxWinsPerCycle'));
  assert.ok(hostHtml.includes('incRoomMaxWinsBtn') && hostHtml.includes('decRoomMaxWinsBtn'));
  for (const [name, html] of [
    ['roomPage', roomHtml],
    ['hostPage', hostHtml],
  ]) {
    const matches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(matches.length > 0, `${name} should contain inline <script>`);
    for (const m of matches) {
      assert.doesNotThrow(() => new Function(m[1]), `${name} inline JS must parse cleanly`);
    }
  }
});

test('房主登录、防误填保护、Discord 入池、SSE 聊天、三模式同步开奖、防剧透、私密发奖与手动禁言/黑名单', async () => {
  const cfg = makeTempConfig();
  const mockProfiles = {
    code_alice: {
      id: '100000000000000001',
      username: 'alice',
      globalName: '爱丽丝',
      avatar: 'https://cdn.discordapp.com/embed/avatars/1.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
    },
    code_bob: {
      id: '100000000000000002',
      username: 'bob',
      globalName: '鲍勃',
      avatar: 'https://cdn.discordapp.com/embed/avatars/2.png',
      accountCreatedAt: Date.now() - 90 * 86_400_000,
      inRequiredGuild: true,
    },
    code_newbie: {
      id: '100000000000000003',
      username: 'newbie',
      globalName: '刚注册小号',
      avatar: 'https://cdn.discordapp.com/embed/avatars/3.png',
      accountCreatedAt: Date.now() - 1 * 86_400_000,
      inRequiredGuild: true,
    },
  };

  const app = createLiveServer(cfg, {
    discordExchangeFn: async ({ code }) => {
      const p = mockProfiles[code];
      if (!p) throw new Error('unknown mock code');
      return p;
    },
  });
  await app.start();
  const port = app.getPort();
  const base = `http://127.0.0.1:${port}`;
  let sse = null;

  try {
    // 1. Host login
    const badLogin = await reqJson(base, '/api/host/login', {
      method: 'POST',
      body: { password: 'wrong' },
    });
    assert.equal(badLogin.status, 401);

    const loginRes = await reqJson(base, '/api/host/login', {
      method: 'POST',
      body: { password: 'test-host-pwd' },
    });
    assert.equal(loginRes.status, 200);
    const hostCookie = cookiePair(loginRes.setCookie);
    assert.ok(hostCookie.startsWith('taco_live_host_sid='));

    // 2. Autofill guard must reject secret == host password
    const badSec = await reqJson(base, '/api/host/settings', {
      method: 'PUT',
      cookie: hostCookie,
      body: { discord_client_secret: 'test-host-pwd' },
    });
    assert.equal(badSec.status, 400);
    assert.match(badSec.json.error, /自动填充/);

    const okSec = await reqJson(base, '/api/host/settings', {
      method: 'PUT',
      cookie: hostCookie,
      body: {
        discord_client_id: '123456789012345678',
        discord_client_secret: 'real_discord_secret_xyz',
        discord_min_account_age_days: '7',
      },
    });
    assert.equal(okSec.status, 200);

    // 3. Connect SSE listener
    sse = await openSse(port);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(sse.events.some((e) => e.event === 'hello'));

    // 4. Discord OAuth2 logins for Alice, Bob, and Newbie
    async function loginViaDiscord(mockCode) {
      const start = await reqJson(base, '/auth/discord');
      assert.equal(start.status, 302);
      const state = new URL(start.location).searchParams.get('state');
      const cb = await reqJson(base, `/auth/discord/callback?code=${mockCode}&state=${encodeURIComponent(state)}`);
      assert.equal(cb.status, 302);
      assert.match(cb.location, /auth_ok=1/);
      return cookiePair(cb.setCookie);
    }

    const aliceCookie = await loginViaDiscord('code_alice');
    const bobCookie = await loginViaDiscord('code_bob');
    const newbieCookie = await loginViaDiscord('code_newbie');

    // Alice & Bob should auto-join; Newbie (< 7 days) must NOT be in pool and manual join fails
    const bootNewbie = await reqJson(base, '/api/room/bootstrap', { cookie: newbieCookie });
    assert.equal(bootNewbie.json.participants.length, 2);
    const newbieJoin = await reqJson(base, '/api/room/join', { method: 'POST', cookie: newbieCookie, body: {} });
    assert.equal(newbieJoin.status, 400);
    assert.match(newbieJoin.json.error, /7 天/);

    // 5. Real-time chat & manual mute/unmute
    const chatRes = await reqJson(base, '/api/room/chat', {
      method: 'POST',
      cookie: aliceCookie,
      body: { content: '大家晚上好，坐等开奖！' },
    });
    assert.equal(chatRes.status, 200);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(
      sse.events.some((e) => e.event === 'chat_message' && e.data.content === '大家晚上好，坐等开奖！'),
      'SSE should broadcast chat_message',
    );

    // Mute Bob -> chat blocked with 403 -> Unmute Bob -> chat allowed
    const muteBob = await reqJson(base, '/api/host/users/100000000000000002', {
      method: 'PUT',
      cookie: hostCookie,
      body: { muted: true },
    });
    assert.equal(muteBob.status, 200);
    assert.equal(Boolean(muteBob.json.user.muted), true);
    const mutedChat = await reqJson(base, '/api/room/chat', {
      method: 'POST',
      cookie: bobCookie,
      body: { content: '被禁言测试发言' },
    });
    assert.equal(mutedChat.status, 403);
    await reqJson(base, '/api/host/users/100000000000000002', {
      method: 'PUT',
      cookie: hostCookie,
      body: { muted: false },
    });
    const unmutedChat = await reqJson(base, '/api/room/chat', {
      method: 'POST',
      cookie: bobCookie,
      body: { content: '解禁后发言成功' },
    });
    assert.equal(unmutedChat.status, 200);

    // 6. Launch SLOT draw with 1 winner & private Key (countdown 0ms, anim 3000ms)
    const drawRes = await reqJson(base, '/api/host/draw', {
      method: 'POST',
      cookie: hostCookie,
      body: {
        prizeName: 'Gemini 4 Carbon 专属名额',
        winnerCount: 1,
        animationMode: 'SLOT',
        countdownMs: 0,
        animDurationMs: 3000,
        privateRewards: 'taco-sk-secret-key-999',
      },
    });
    assert.equal(drawRes.status, 200);
    assert.equal(drawRes.json.draw.winners.length, 1);
    const winnerId = drawRes.json.draw.winners[0].discordId;
    const winnerCookie = winnerId === '100000000000000001' ? aliceCookie : bobCookie;
    const loserCookie = winnerId === '100000000000000001' ? bobCookie : aliceCookie;

    // Wait briefly for SSE draw_start & verify private key is NOT leaked anywhere before revealAt
    await new Promise((r) => setTimeout(r, 120));
    const drawStartEvt = sse.events.find((e) => e.event === 'draw_start');
    assert.ok(drawStartEvt, 'SSE should receive draw_start');
    assert.ok(!JSON.stringify(drawStartEvt).includes('taco-sk-secret-key-999'), 'private key must NEVER leak in draw_start');

    const earlyWins = await reqJson(base, '/api/room/my-wins', { cookie: winnerCookie });
    assert.equal(earlyWins.json.wins.length, 0, 'winner must not peek private reward before revealAt');

    // Mid-animation anti-spoiler checks
    const midBoot = await reqJson(base, '/api/room/bootstrap', { cookie: loserCookie });
    assert.equal(midBoot.json.rounds.length, 0, 'public rounds must not spoil running draw before revealAt');
    assert.ok(
      midBoot.json.participants.every((p) => !p.hasWonBefore),
      'participants must not spoil winner with hasWonBefore before revealAt',
    );

    // Wait until revealAt + 800ms buffer passes
    await new Promise((r) => setTimeout(r, 3950));

    const revealEvt = sse.events.find((e) => e.event === 'draw_reveal');
    assert.ok(revealEvt, 'SSE should receive draw_reveal after animation finishes');
    assert.ok(!JSON.stringify(revealEvt).includes('taco-sk-secret-key-999'), 'private key must NEVER leak in draw_reveal');

    // After reveal: rounds list appears, winner is removed from active pool, and cannot re-join in the same cycle
    const postBoot = await reqJson(base, '/api/room/bootstrap', { cookie: winnerCookie });
    assert.equal(postBoot.json.rounds.length, 1, 'public rounds should appear after reveal');
    assert.equal(postBoot.json.user.wonThisCycle, true, 'winner should have wonThisCycle=true after reveal');
    assert.ok(
      !postBoot.json.participants.some((p) => p.discordId === winnerId),
      'winner should be automatically removed from active pool after reveal',
    );
    const rejoinAttempt = await reqJson(base, '/api/room/join', {
      method: 'POST',
      cookie: winnerCookie,
      body: {},
    });
    assert.equal(rejoinAttempt.status, 400);
    assert.match(rejoinAttempt.json.error, /16:00 BJT/);

    // Winner can now read private reward; loser sees empty
    const winnerWins = await reqJson(base, '/api/room/my-wins', { cookie: winnerCookie });
    assert.equal(winnerWins.json.wins.length, 1);
    assert.equal(winnerWins.json.wins[0].privateReward, 'taco-sk-secret-key-999');

    const loserWins = await reqJson(base, '/api/room/my-wins', { cookie: loserCookie });
    assert.equal(loserWins.json.wins.length, 0);

    // 7. Mock participants + Push pending pack via X-Host-Password (Taco Pot) + SPOTLIGHT draw consuming pack
    const mockRes = await reqJson(base, '/api/host/participants/mock', {
      method: 'POST',
      cookie: hostCookie,
      body: { count: 5 },
    });
    assert.equal(mockRes.status, 200);
    assert.equal(mockRes.json.added, 5);

    const pushPackRes = await fetch(`${base}/api/host/pending-packs`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Host-Password': 'test-host-pwd',
      },
      body: JSON.stringify({
        prizeName: '小锅饭直推 4N 奖品包',
        prizeDesc: '4N 30次/日 · 7天有效',
        rewards: ['taco-sk-live-1', 'taco-sk-live-2'],
      }),
    });
    const pushPackJson = await pushPackRes.json();
    assert.equal(pushPackRes.status, 200);
    assert.equal(pushPackJson.pendingCount, 1);
    assert.equal(pushPackJson.pack.roomId, '4n');
    const packId = pushPackJson.pack.id;

    const spotDraw = await reqJson(base, '/api/host/draw', {
      method: 'POST',
      cookie: hostCookie,
      body: {
        prizeName: pushPackJson.pack.prizeName,
        winnerCount: 2,
        animationMode: 'SPOTLIGHT',
        countdownMs: 0,
        animDurationMs: 3000,
        excludePreviousWinners: true,
        privateRewards: pushPackJson.pack.rewards,
        consumePackId: packId,
      },
    });
    assert.equal(spotDraw.status, 200);
    assert.equal(spotDraw.json.draw.animationMode, 'SPOTLIGHT');
    assert.equal(spotDraw.json.draw.winners.length, 2);
    assert.ok(!spotDraw.json.draw.winners.some((w) => w.discordId === winnerId));

    const hostStateAfter = await reqJson(base, '/api/host/state', { cookie: hostCookie });
    assert.equal(hostStateAfter.json.pendingPacks.length, 0);

    // 8. ZHAJINHUA live draw mode test (wait for previous round to finish first)
    await new Promise((r) => setTimeout(r, 3150));
    const zjhDraw = await reqJson(base, '/api/host/draw', {
      method: 'POST',
      cookie: hostCookie,
      body: {
        prizeName: '炸金花同桌大战',
        winnerCount: 2,
        animationMode: 'ZHAJINHUA',
        countdownMs: 0,
        animDurationMs: 3000,
      },
    });
    assert.equal(zjhDraw.status, 200);
    assert.equal(zjhDraw.json.draw.animationMode, 'ZHAJINHUA');
    assert.ok(zjhDraw.json.draw.zhajinhua, 'ZHAJINHUA draw should return zhajinhua showdown payload');
    assert.equal(zjhDraw.json.draw.zhajinhua.seats.filter((s) => s.isWinner).length, 2);

    // 9. Ban / Unban (禁止加入黑名单) test: proactive ban by ID + unban
    const preBanRes = await reqJson(base, '/api/host/bans', {
      method: 'POST',
      cookie: hostCookie,
      body: { discordId: '100000000000000002', displayName: '鲍勃' },
    });
    assert.equal(preBanRes.status, 200);
    assert.ok(preBanRes.json.bannedUsers.some((u) => u.discordId === '100000000000000002'));
    assert.ok(!preBanRes.json.participants.some((p) => p.discordId === '100000000000000002'));

    const bannedJoin = await reqJson(base, '/api/room/join', {
      method: 'POST',
      cookie: bobCookie,
      body: {},
    });
    assert.equal(bannedJoin.status, 400);
    assert.match(bannedJoin.json.error, /限制参与/);

    const bannedChat = await reqJson(base, '/api/room/chat', {
      method: 'POST',
      cookie: bobCookie,
      body: { content: '测试被禁后发言' },
    });
    assert.equal(bannedChat.status, 403);

    const unbanRes = await reqJson(base, '/api/host/bans/100000000000000002', {
      method: 'DELETE',
      cookie: hostCookie,
    });
    assert.equal(unbanRes.status, 200);
    assert.ok(!unbanRes.json.bannedUsers.some((u) => u.discordId === '100000000000000002'));
  } finally {
    if (sse) sse.close();
    await app.close();
    fs.rmSync(cfg._tmpDir, { recursive: true, force: true });
  }
});

test('多房间隔离（6 大默认房含 resident 常驻专场）、自定义房 CRUD、分房聊天隔离与小锅饭自动分房路由', async () => {
  const cfg = makeTempConfig();
  const makeProfile = (id, name) => ({
    id,
    username: name,
    globalName: name,
    avatar: 'https://cdn.discordapp.com/embed/avatars/1.png',
    accountCreatedAt: Date.now() - 120 * 86_400_000,
    inRequiredGuild: true,
  });
  const mockProfiles = {
    p1: makeProfile('900000000000000001', '玩家甲'),
    p2: makeProfile('900000000000000002', '玩家乙'),
  };

  const app = createLiveServer(cfg, {
    discordExchangeFn: async ({ code }) => mockProfiles[code],
  });
  await app.start();
  const base = `http://127.0.0.1:${app.getPort()}`;

  try {
    const loginHost = await reqJson(base, '/api/host/login', {
      method: 'POST',
      body: { password: 'test-host-pwd' },
    });
    const hostCookie = cookiePair(loginHost.setCookie);

    await reqJson(base, '/api/host/settings', {
      method: 'PUT',
      cookie: hostCookie,
      body: {
        discord_client_id: '123456789012345678',
        discord_client_secret: 'real_multiroom_secret',
      },
    });

    const lobbyRes = await reqJson(base, '/api/rooms');
    assert.equal(lobbyRes.status, 200);
    assert.deepEqual(lobbyRes.json.rooms.map((r) => r.slug), ['4c', '4n', '4he', '4h', 'wb', 'resident']);

    // Verify inferRoomIdFromLabel recognizes 常驻 / resident and model tags
    assert.equal(inferRoomIdFromLabel('常驻核心成员专属礼盒', lobbyRes.json.rooms), 'resident');
    assert.equal(inferRoomIdFromLabel('Resident VIP Pack', lobbyRes.json.rooms), 'resident');
    assert.equal(inferRoomIdFromLabel('Gemini 4He Helium 礼盒', lobbyRes.json.rooms), '4he');
    assert.equal(inferRoomIdFromLabel('WorkBuddy Claude 礼盒', lobbyRes.json.rooms), 'wb');

    const createRes = await reqJson(base, '/api/host/rooms', {
      method: 'POST',
      cookie: hostCookie,
      body: { name: '3.8F · Flash 专场', slug: '38f', modelTag: '3.8F', badge: '⚡', accentColor: '#06b6d4' },
    });
    assert.equal(createRes.status, 200);

    const editRes = await reqJson(base, '/api/host/rooms/38f', {
      method: 'PUT',
      cookie: hostCookie,
      body: { name: '3.8 Flash 狂欢场', entryOpen: false },
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.json.room.entryOpen, false);

    async function loginVia(code, roomSlug) {
      const start = await reqJson(base, `/auth/discord?room=${encodeURIComponent(roomSlug)}`);
      const state = new URL(start.location).searchParams.get('state');
      const cb = await reqJson(base, `/auth/discord/callback?code=${code}&state=${encodeURIComponent(state)}`);
      assert.equal(cb.status, 302);
      assert.match(cb.location, new RegExp(`room=${roomSlug}`));
      return cookiePair(cb.setCookie);
    }

    const p1Cookie = await loginVia('p1', '4c');
    const p2Cookie = await loginVia('p2', 'resident');

    // Locked custom room rejects join
    const joinLocked = await reqJson(base, '/api/room/join', { method: 'POST', cookie: p1Cookie, body: { roomId: '38f' } });
    assert.equal(joinLocked.status, 400);

    // Same player can simultaneously join both 4c and resident
    const joinResident = await reqJson(base, '/api/room/join', { method: 'POST', cookie: p1Cookie, body: { roomId: 'resident' } });
    assert.equal(joinResident.status, 200);
    assert.equal(joinResident.json.participants.length, 2);

    // Chat isolation between 4c and resident
    const chat4c = await reqJson(base, '/api/room/chat', { method: 'POST', cookie: p1Cookie, body: { roomId: '4c', content: '4C 打卡' } });
    assert.equal(chat4c.status, 200);
    const chatRes = await reqJson(base, '/api/room/chat', { method: 'POST', cookie: p2Cookie, body: { roomId: 'resident', content: '常驻专场打卡' } });
    assert.equal(chatRes.status, 200);
    const boot4c = await reqJson(base, '/api/room/bootstrap?room=4c', { cookie: p1Cookie });
    assert.ok(boot4c.json.messages.some((m) => m.content === '4C 打卡'));
    assert.ok(!boot4c.json.messages.some((m) => m.content === '常驻专场打卡'));

    // Winning in 4c does NOT prevent winning in resident
    const draw4c = await reqJson(base, '/api/host/draw', {
      method: 'POST',
      cookie: hostCookie,
      body: { roomId: '4c', prizeName: '4C 专属 Key', winnerCount: 1, animationMode: 'SLOT', countdownMs: 0, animDurationMs: 3000, privateRewards: 'sk-4c' },
    });
    assert.equal(draw4c.status, 200);
    await new Promise((r) => setTimeout(r, Math.max(100, draw4c.json.draw.revealAt - Date.now() + 950)));

    const post4c = await reqJson(base, '/api/room/bootstrap?room=4c', { cookie: p1Cookie });
    assert.equal(post4c.json.user.wonThisCycle, true);
    assert.equal(post4c.json.participants.length, 0);

    const postResident = await reqJson(base, '/api/room/bootstrap?room=resident', { cookie: p1Cookie });
    assert.equal(postResident.json.user.wonThisCycle, false);
    assert.equal(postResident.json.isJoined, true);

    const drawResident = await reqJson(base, '/api/host/draw', {
      method: 'POST',
      cookie: hostCookie,
      body: { roomId: 'resident', prizeName: '常驻专场专属 Key', winnerCount: 2, animationMode: 'SLOT', countdownMs: 0, animDurationMs: 3000, privateRewards: 'sk-res-1\nsk-res-2' },
    });
    assert.equal(drawResident.status, 200);
    await new Promise((r) => setTimeout(r, Math.max(100, drawResident.json.draw.revealAt - Date.now() + 950)));

    const myWins = await reqJson(base, '/api/room/my-wins', { cookie: p1Cookie });
    assert.equal(myWins.json.wins.length, 2);

    // Pending pack auto-routing for resident and 4he
    const packResident = await reqJson(base, '/api/host/pending-packs', {
      method: 'POST',
      cookie: hostCookie,
      body: { prizeName: '小锅饭常驻人员 4C 礼盒', rewards: ['sk-res-pack-1'] },
    });
    assert.equal(packResident.status, 200);
    assert.equal(packResident.json.pack.roomId, 'resident');

    const pack4he = await reqJson(base, '/api/host/pending-packs', {
      method: 'POST',
      cookie: hostCookie,
      body: { prizeName: '小锅饭 4He 专属包', rewards: ['sk-4he-1'] },
    });
    assert.equal(pack4he.status, 200);
    assert.equal(pack4he.json.pack.roomId, '4he');

    const delRes = await reqJson(base, '/api/host/rooms/38f', { method: 'DELETE', cookie: hostCookie });
    assert.equal(delRes.status, 200);
    assert.ok(!delRes.json.rooms.some((r) => r.id === '38f'));
  } finally {
    await app.close();
    try { fs.rmSync(cfg._tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('免 Bot Discord 身份组校验：按需申请 guilds.members.read、单组 OR、复合 (ALL) OR (ANY) 与换服重登提示', async () => {
  const cfg = makeTempConfig();
  const exchangeCalls = [];
  const roleProfiles = {
    u_none: {
      id: '300000000000000001',
      username: 'plain_user',
      globalName: '普通成员',
      avatar: 'https://cdn.discordapp.com/embed/avatars/0.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
      guildRoles: [],
      guildRolesSynced: true,
    },
    u_or_match: {
      id: '300000000000000002',
      username: 'creator_user',
      globalName: '创作者成员',
      avatar: 'https://cdn.discordapp.com/embed/avatars/1.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
      guildRoles: ['role_creator'],
      guildRolesSynced: true,
    },
    u_partial_and: {
      id: '300000000000000003',
      username: 'partial_user',
      globalName: '差一个身份组',
      avatar: 'https://cdn.discordapp.com/embed/avatars/2.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
      guildRoles: ['role_core_a', 'role_core_b'],
      guildRolesSynced: true,
    },
    u_full_and: {
      id: '300000000000000004',
      username: 'full_core_user',
      globalName: '集齐核心三件套',
      avatar: 'https://cdn.discordapp.com/embed/avatars/3.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
      guildRoles: ['role_core_a', 'role_core_b', 'role_core_c'],
      guildRolesSynced: true,
    },
    u_vip_any: {
      id: '300000000000000005',
      username: 'vip_user',
      globalName: '荣誉勋章成员',
      avatar: 'https://cdn.discordapp.com/embed/avatars/4.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
      guildRoles: ['role_vip_2'],
      guildRolesSynced: true,
    },
    u_unsynced: {
      id: '300000000000000006',
      username: 'legacy_login_user',
      globalName: '未同步身份组老会话',
      avatar: 'https://cdn.discordapp.com/embed/avatars/5.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
      guildRolesSynced: false,
    },
  };

  const app = createLiveServer(cfg, {
    discordExchangeFn: async (args) => {
      exchangeCalls.push(args);
      const baseProf = roleProfiles[args.code];
      assert.ok(baseProf, `missing profile for ${args.code}`);
      return {
        ...baseProf,
        guildRolesGuildId: baseProf.guildRolesSynced ? args.roleGuildId : '',
      };
    },
  });
  await app.start();
  const base = `http://127.0.0.1:${app.getPort()}`;

  try {
    const loginHost = await reqJson(base, '/api/host/login', {
      method: 'POST',
      body: { password: 'test-host-pwd' },
    });
    const hostCookie = cookiePair(loginHost.setCookie);

    await reqJson(base, '/api/host/settings', {
      method: 'PUT',
      cookie: hostCookie,
      body: {
        discord_client_id: '123456789012345678',
        discord_client_secret: 'real_roles_secret',
      },
    });

    // 1. Out of the box (no guild ID, no room role rules): OAuth scope must be strictly "identify"
    const startDefault = await reqJson(base, '/auth/discord');
    assert.equal(startDefault.status, 302);
    assert.equal(new URL(startDefault.location).searchParams.get('scope'), 'identify');

    // User logs in before any role guild is configured (unsynced roles)
    const unsyncedState = new URL(startDefault.location).searchParams.get('state');
    const unsyncedCb = await reqJson(base, `/auth/discord/callback?code=u_unsynced&state=${encodeURIComponent(unsyncedState)}`);
    assert.equal(unsyncedCb.status, 302);
    const unsyncedCookie = cookiePair(unsyncedCb.setCookie);

    // 2. Host sets discord_role_guild_id and configures OR rule on 4c + composite (ALL) OR (ANY) rule on resident
    const setGuild = await reqJson(base, '/api/host/settings', {
      method: 'PUT',
      cookie: hostCookie,
      body: { discord_role_guild_id: '900000000000000100' },
    });
    assert.equal(setGuild.status, 200);
    assert.equal(setGuild.json.settings.discord_role_guild_id, '900000000000000100');

    const upd4c = await reqJson(base, '/api/host/rooms/4c', {
      method: 'PUT',
      cookie: hostCookie,
      body: {
        requiredRoleIds: 'role_creator,role_builder',
        requiredAllRoleIds: '',
        requiredRoleLabel: '创作者 / 社区建设者',
      },
    });
    assert.equal(upd4c.status, 200);
    assert.deepEqual(upd4c.json.room.requiredRoleIds, ['role_creator', 'role_builder']);

    const updResident = await reqJson(base, '/api/host/rooms/resident', {
      method: 'PUT',
      cookie: hostCookie,
      body: {
        requiredAllRoleIds: 'role_core_a,role_core_b,role_core_c',
        requiredRoleIds: 'role_vip_1,role_vip_2',
        requiredRoleLabel: '核心三件套全齐 或 荣誉勋章任一',
      },
    });
    assert.equal(updResident.status, 200);
    assert.deepEqual(updResident.json.room.requiredAllRoleIds, ['role_core_a', 'role_core_b', 'role_core_c']);
    assert.deepEqual(updResident.json.room.requiredRoleIds, ['role_vip_1', 'role_vip_2']);

    // 3. Now /auth/discord must automatically request guilds.members.read
    async function loginWithRoleSync(code, roomSlug) {
      const start = await reqJson(base, `/auth/discord?room=${encodeURIComponent(roomSlug)}`);
      assert.equal(start.status, 302);
      const authUrl = new URL(start.location);
      assert.ok(authUrl.searchParams.get('scope').split(' ').includes('guilds.members.read'));
      const state = authUrl.searchParams.get('state');
      const cb = await reqJson(base, `/auth/discord/callback?code=${code}&state=${encodeURIComponent(state)}`);
      assert.equal(cb.status, 302);
      return cookiePair(cb.setCookie);
    }

    const noneCookie = await loginWithRoleSync('u_none', '4n');
    const orCookie = await loginWithRoleSync('u_or_match', '4c');
    const partialCookie = await loginWithRoleSync('u_partial_and', 'resident');
    const fullAndCookie = await loginWithRoleSync('u_full_and', 'resident');
    const vipAnyCookie = await loginWithRoleSync('u_vip_any', 'resident');

    // Verify exchangeCode received roleGuildId & requireMemberRoles=true
    const lastCall = exchangeCalls[exchangeCalls.length - 1];
    assert.equal(lastCall.roleGuildId, '900000000000000100');
    assert.equal(lastCall.requireMemberRoles, true);

    // Plain user: auto-joined open room 4n, rejected by 4c (OR) and resident (composite)
    const noneJoin4c = await reqJson(base, '/api/room/join', { method: 'POST', cookie: noneCookie, body: { roomId: '4c' } });
    assert.equal(noneJoin4c.status, 400);
    assert.match(noneJoin4c.json.error, /创作者 \/ 社区建设者/);

    const noneJoinRes = await reqJson(base, '/api/room/join', { method: 'POST', cookie: noneCookie, body: { roomId: 'resident' } });
    assert.equal(noneJoinRes.status, 400);
    assert.match(noneJoinRes.json.error, /核心三件套全齐 或 荣誉勋章任一/);

    // Creator user: passed 4c OR check (auto-joined!), rejected by resident
    const orBoot4c = await reqJson(base, '/api/room/bootstrap?room=4c', { cookie: orCookie });
    assert.equal(orBoot4c.json.isJoined, true);
    assert.equal(orBoot4c.json.user.roomRoleError, '');
    const orJoinRes = await reqJson(base, '/api/room/join', { method: 'POST', cookie: orCookie, body: { roomId: 'resident' } });
    assert.equal(orJoinRes.status, 400);

    // Partial AND user (2/3 core roles): rejected by resident
    const partialJoinRes = await reqJson(base, '/api/room/join', { method: 'POST', cookie: partialCookie, body: { roomId: 'resident' } });
    assert.equal(partialJoinRes.status, 400);
    assert.match(partialJoinRes.json.error, /核心三件套全齐/);

    // Full AND user (3/3 core roles) AND VIP ANY user (1/2 OR roles): both auto-joined resident!
    const resBootFull = await reqJson(base, '/api/room/bootstrap?room=resident', { cookie: fullAndCookie });
    assert.equal(resBootFull.json.isJoined, true);
    assert.equal(resBootFull.json.user.roomRoleError, '');
    assert.equal(resBootFull.json.participants.length, 2);
    const resBootVip = await reqJson(base, '/api/room/bootstrap?room=resident', { cookie: vipAnyCookie });
    assert.equal(resBootVip.json.isJoined, true);

    // Unsynced user gets friendly prompt to re-login via Discord
    const unsyncedJoin = await reqJson(base, '/api/room/join', { method: 'POST', cookie: unsyncedCookie, body: { roomId: '4c' } });
    assert.equal(unsyncedJoin.status, 400);
    assert.match(unsyncedJoin.json.error, /重新 Discord 登录/);

    // 4. Host switches discord_role_guild_id -> previously synced user must re-login to refresh roles
    await reqJson(base, '/api/host/settings', {
      method: 'PUT',
      cookie: hostCookie,
      body: { discord_role_guild_id: '900000000000000200' },
    });
    const staleJoin = await reqJson(base, '/api/room/join', { method: 'POST', cookie: orCookie, body: { roomId: 'resident' } });
    assert.equal(staleJoin.status, 400);
    assert.match(staleJoin.json.error, /重新 Discord 登录/);
  } finally {
    await app.close();
    try { fs.rmSync(cfg._tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('每房间本周期可中奖次数上限（maxWinsPerCycle）：多次中奖留池、达上限移出拦截与调高上限恢复', async () => {
  const cfg = makeTempConfig();
  const mockProfiles = {
    solo: {
      id: '500000000000000001',
      username: 'lucky_star',
      globalName: '欧皇本人',
      avatar: 'https://cdn.discordapp.com/embed/avatars/1.png',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
    },
  };

  const app = createLiveServer(cfg, {
    discordExchangeFn: async ({ code }) => mockProfiles[code],
  });
  await app.start();
  const base = `http://127.0.0.1:${app.getPort()}`;

  try {
    const loginHost = await reqJson(base, '/api/host/login', {
      method: 'POST',
      body: { password: 'test-host-pwd' },
    });
    const hostCookie = cookiePair(loginHost.setCookie);

    await reqJson(base, '/api/host/settings', {
      method: 'PUT',
      cookie: hostCookie,
      body: {
        discord_client_id: '123456789012345678',
        discord_client_secret: 'real_maxwins_secret',
      },
    });

    // Set 4n maxWinsPerCycle = 2
    const upd4n = await reqJson(base, '/api/host/rooms/4n', {
      method: 'PUT',
      cookie: hostCookie,
      body: { maxWinsPerCycle: 2 },
    });
    assert.equal(upd4n.status, 200);
    assert.equal(upd4n.json.room.maxWinsPerCycle, 2);

    const start = await reqJson(base, '/auth/discord?room=4n');
    const state = new URL(start.location).searchParams.get('state');
    const cb = await reqJson(base, `/auth/discord/callback?code=solo&state=${encodeURIComponent(state)}`);
    const userCookie = cookiePair(cb.setCookie);

    // Round 1 win -> 1/2 wins: NOT capped yet, remains in pool & allowed to rejoin
    const d1 = await reqJson(base, '/api/host/draw', {
      method: 'POST',
      cookie: hostCookie,
      body: { roomId: '4n', prizeName: '4N 第一轮', winnerCount: 1, animationMode: 'SLOT', countdownMs: 0, animDurationMs: 3000, privateRewards: 'sk-r1' },
    });
    assert.equal(d1.status, 200);
    await new Promise((r) => setTimeout(r, Math.max(100, d1.json.draw.revealAt - Date.now() + 950)));

    const bootAfter1 = await reqJson(base, '/api/room/bootstrap?room=4n', { cookie: userCookie });
    assert.equal(bootAfter1.json.user.cycleWinCount, 1);
    assert.equal(bootAfter1.json.user.roomMaxWinsPerCycle, 2);
    assert.equal(bootAfter1.json.user.wonThisCycle, false);
    assert.equal(bootAfter1.json.isJoined, true, 'winner below maxWinsPerCycle should stay in pool');

    // Leave and rejoin cleanly while below cap
    await reqJson(base, '/api/room/leave', { method: 'POST', cookie: userCookie, body: { roomId: '4n' } });
    const rejoinUnderCap = await reqJson(base, '/api/room/join', { method: 'POST', cookie: userCookie, body: { roomId: '4n' } });
    assert.equal(rejoinUnderCap.status, 200);

    // Round 2 win -> 2/2 wins: reached cap, auto-removed from pool & blocked from re-joining
    const d2 = await reqJson(base, '/api/host/draw', {
      method: 'POST',
      cookie: hostCookie,
      body: { roomId: '4n', prizeName: '4N 第二轮', winnerCount: 1, animationMode: 'SLOT', countdownMs: 0, animDurationMs: 3000, privateRewards: 'sk-r2' },
    });
    assert.equal(d2.status, 200);
    await new Promise((r) => setTimeout(r, Math.max(100, d2.json.draw.revealAt - Date.now() + 950)));

    const bootAfter2 = await reqJson(base, '/api/room/bootstrap?room=4n', { cookie: userCookie });
    assert.equal(bootAfter2.json.user.cycleWinCount, 2);
    assert.equal(bootAfter2.json.user.wonThisCycle, true);
    assert.equal(bootAfter2.json.participants.length, 0, 'winner reaching maxWinsPerCycle must be auto-removed from pool');

    const blockedJoin = await reqJson(base, '/api/room/join', { method: 'POST', cookie: userCookie, body: { roomId: '4n' } });
    assert.equal(blockedJoin.status, 400);
    assert.match(blockedJoin.json.error, /已中满 2 次/);

    // Host raises maxWinsPerCycle to 3 -> user regains eligibility and can rejoin
    const raiseCap = await reqJson(base, '/api/host/rooms/4n', {
      method: 'PUT',
      cookie: hostCookie,
      body: { maxWinsPerCycle: 3 },
    });
    assert.equal(raiseCap.status, 200);
    const rejoinAfterRaise = await reqJson(base, '/api/room/join', { method: 'POST', cookie: userCookie, body: { roomId: '4n' } });
    assert.equal(rejoinAfterRaise.status, 200);
    assert.equal(rejoinAfterRaise.json.participants.length, 1);
  } finally {
    await app.close();
    try { fs.rmSync(cfg._tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});

test('旧版单房间 SQLite 数据库零丢数据无感升级为 6 房纯净表结构', () => {
  const cfg = makeTempConfig();
  try {
    const legacy = new DatabaseSync(cfg.dbPath);
    legacy.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE discord_users (
        discord_id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        global_name TEXT NOT NULL DEFAULT '',
        avatar TEXT NOT NULL DEFAULT '',
        account_created_at INTEGER NOT NULL DEFAULT 0,
        in_required_guild INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        banned INTEGER NOT NULL DEFAULT 0,
        first_login_at INTEGER NOT NULL,
        last_login_at INTEGER NOT NULL
      );
      CREATE TABLE participants (
        discord_id TEXT PRIMARY KEY,
        joined_at INTEGER NOT NULL
      );
      CREATE TABLE chat_messages (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'USER',
        discord_id TEXT NOT NULL DEFAULT '',
        display_name TEXT NOT NULL,
        avatar TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE rounds (
        id TEXT PRIMARY KEY,
        round_no INTEGER NOT NULL,
        prize_name TEXT NOT NULL,
        prize_desc TEXT NOT NULL DEFAULT '',
        winner_count INTEGER NOT NULL DEFAULT 1,
        animation_mode TEXT NOT NULL DEFAULT 'SLOT',
        anim_duration_ms INTEGER NOT NULL DEFAULT 7000,
        pool_count INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        reveal_at INTEGER NOT NULL
      );
      CREATE TABLE round_winners (
        id TEXT PRIMARY KEY,
        round_id TEXT NOT NULL,
        round_no INTEGER NOT NULL,
        prize_name TEXT NOT NULL,
        discord_id TEXT NOT NULL,
        display_name TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        avatar TEXT NOT NULL DEFAULT '',
        private_reward TEXT NOT NULL DEFAULT '',
        won_at INTEGER NOT NULL
      );
      CREATE TABLE pending_packs (
        id TEXT PRIMARY KEY,
        prize_name TEXT NOT NULL,
        prize_desc TEXT NOT NULL DEFAULT '',
        rewards_json TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'taco-pot',
        created_at INTEGER NOT NULL
      );
    `);
    const now = Date.now();
    legacy.prepare(`INSERT INTO discord_users VALUES ('u_old_1','olduser','老玩家','',0,1,0,0,?,?)`).run(now, now);
    legacy.prepare(`INSERT INTO participants VALUES ('u_old_1',?)`).run(now);
    legacy.prepare(`INSERT INTO rounds VALUES ('r_old_1',1,'旧奖品','',1,'SLOT',5000,1,?,?)`).run(now - 5000, now - 1000);
    legacy.prepare(`INSERT INTO round_winners VALUES ('rw_old_1','r_old_1',1,'旧奖品','u_old_1','老玩家','olduser','','old-key',?)`).run(now - 5000);
    legacy.close();

    const db = new LiveLotteryDB(cfg);
    assert.equal(db.listRooms().length, 6);
    assert.ok(db.getRoom('resident'));
    const p4c = db.listParticipants({ roomId: '4c' });
    assert.equal(p4c.length, 1);
    assert.equal(p4c[0].discordId, 'u_old_1');
    const r4c = db.listRoundsWithRewards(10, '4c');
    assert.equal(r4c.length, 1);
    assert.equal(r4c[0].winners[0].privateReward, 'old-key');

    const tables = db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((t) => t.name);
    assert.deepEqual(tables, [
      'chat_messages',
      'discord_users',
      'participants',
      'pending_packs',
      'rooms',
      'round_winners',
      'rounds',
      'sessions',
      'settings',
    ]);
    db.close();
  } finally {
    try { fs.rmSync(cfg._tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
  }
});
