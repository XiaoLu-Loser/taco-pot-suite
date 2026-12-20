'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createLotteryServers } = require('../src/server');
const { getCurrentCycleKey, getNextResetTimestamp } = require('../src/db');
const { renderDrawPage } = require('../src/views/drawPage');
const { renderClaimPage } = require('../src/views/claimPage');
const { renderAdminPage } = require('../src/views/adminPage');
const { snowflakeToCreatedAt } = require('../src/core/discord');

function extractScript(html) {
  const m = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m && m[1], 'Expected inline <script> tag');
  return m[1];
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'taco-lottery-test-'));
}

async function reqJson(baseUrl, pathname, { method = 'GET', body, headers = {}, cookie = '' } = {}) {
  const hdrs = { ...headers };
  if (body !== undefined) hdrs['Content-Type'] = 'application/json';
  if (cookie) hdrs.Cookie = cookie;
  const resp = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: hdrs,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  const setCookie = resp.headers.get('set-cookie') || '';
  const text = await resp.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: resp.status, json, text, setCookie, location: resp.headers.get('location') || '' };
}

function cookiePair(setCookie) {
  return String(setCookie || '').split(';')[0].trim();
}

test('All three rendered frontend pages contain valid inline JavaScript', () => {
  for (const [name, html] of [
    ['drawPage', renderDrawPage()],
    ['claimPage', renderClaimPage()],
    ['adminPage', renderAdminPage()],
  ]) {
    const script = extractScript(html);
    assert.doesNotThrow(() => new Function(script), `${name} inline JS failed to parse`);
  }
});

test('Discord snowflake timestamp decoding and 16:00 BJT cycle boundaries work accurately', () => {
  // Discord epoch snowflake 175928847299117063 -> 2016-04-30
  const ts = snowflakeToCreatedAt('175928847299117063');
  assert.equal(new Date(ts).getUTCFullYear(), 2016);

  // 2026-05-10 15:59 BJT (07:59 UTC) belongs to previous cycle; 16:00 BJT (08:00 UTC) enters new cycle
  const beforeReset = Date.UTC(2026, 4, 10, 7, 59, 0);
  const atReset = Date.UTC(2026, 4, 10, 8, 0, 0);
  assert.equal(getCurrentCycleKey(16, beforeReset), '2026-05-09');
  assert.equal(getCurrentCycleKey(16, atReset), '2026-05-10');
  assert.equal(getNextResetTimestamp(16, beforeReset), atReset);
  assert.equal(getNextResetTimestamp(16, atReset), Date.UTC(2026, 4, 11, 8, 0, 0));
});

test('SQLite schema contains only clean core business tables and columns', async () => {
  const tmpDir = makeTempDir();
  const app = await createLotteryServers({
    dataDir: tmpDir,
    dbPath: path.join(tmpDir, 'schema.db'),
    drawPort: 0,
    claimPort: 0,
    adminPort: 0,
    initialAdminPassword: 'change-me-please',
    initialAdminToken: 'tok_schema_test',
  });

  try {
    const tables = app.db.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC")
      .all()
      .map((r) => r.name);
    assert.deepEqual(tables, [
      'api_keys',
      'discord_users',
      'draw_logs',
      'invite_codes',
      'prizes',
      'sessions',
      'settings',
    ]);

    const colsOf = (table) =>
      app.db.db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c) => c.name);

    assert.deepEqual(colsOf('discord_users'), [
      'discord_id',
      'username',
      'global_name',
      'avatar',
      'account_created_at',
      'in_required_guild',
      'banned',
      'ban_reason',
      'bonus_draws',
      'first_login_at',
      'last_login_at',
    ]);
    assert.deepEqual(colsOf('draw_logs'), [
      'id',
      'discord_id',
      'discord_username',
      'cycle_key',
      'outcome',
      'prize_id',
      'prize_name',
      'invite_code',
      'created_at',
    ]);
    assert.deepEqual(colsOf('invite_codes'), [
      'id',
      'code',
      'prize_id',
      'reserved_key_id',
      'source',
      'note',
      'discord_user_id',
      'discord_username',
      'status',
      'created_at',
      'expires_at',
      'claimed_at',
      'claimed_by_discord_id',
    ]);
  } finally {
    await app.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('End-to-end dual-site flow: admin upload, Bearer push, Discord OAuth2 draw, atomic lock, claim & recovery, revoke', async () => {
  const tmpDir = makeTempDir();
  const mockProfiles = new Map();

  const app = await createLotteryServers(
    {
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'test.db'),
      drawPort: 0,
      claimPort: 0,
      adminPort: 0,
      initialAdminPassword: 'super-secret-password',
      initialAdminToken: 'tok_test_push_123456',
    },
    {
      exchangeCodeForProfile: async ({ code }) => {
        const p = mockProfiles.get(code);
        if (!p) throw new Error(`Unknown mock code ${code}`);
        return p;
      },
    },
  );

  const drawUrl = `http://127.0.0.1:${app.ports.drawPort}`;
  const claimUrl = `http://127.0.0.1:${app.ports.claimPort}`;
  const adminUrl = `http://127.0.0.1:${app.ports.adminPort}`;

  try {
    // 1. Port isolation: admin endpoints must NOT exist on draw/claim ports
    const leakDraw = await reqJson(drawUrl, '/api/admin/overview');
    assert.equal(leakDraw.status, 404);
    const leakClaim = await reqJson(claimUrl, '/api/admin/overview');
    assert.equal(leakClaim.status, 404);

    // 2. Admin requires login
    const unauth = await reqJson(adminUrl, '/api/admin/overview');
    assert.equal(unauth.status, 401);
    const badLogin = await reqJson(adminUrl, '/api/admin/login', {
      method: 'POST',
      body: { password: 'wrong' },
    });
    assert.equal(badLogin.status, 401);
    const goodLogin = await reqJson(adminUrl, '/api/admin/login', {
      method: 'POST',
      body: { password: 'super-secret-password' },
    });
    assert.equal(goodLogin.status, 200);
    const adminCookie = cookiePair(goodLogin.setCookie);
    assert.ok(adminCookie.startsWith('taco_admin_sid='));

    // 3. Configure Discord settings & public URLs
    const setRes = await reqJson(adminUrl, '/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        draw_public_url: drawUrl,
        claim_public_url: claimUrl,
        api_base_url: 'https://api.your-domain.com/v1',
        quota_portal_base_url: 'https://api.your-domain.com',
        discord_client_id: '123456789012345678',
        discord_client_secret: 'mock-secret',
        discord_required_guild_id: 'guild-777',
        discord_min_account_age_days: '7',
        daily_draw_limit: '2',
        miss_weight: '0',
      },
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.json.settings.discord_client_secret_set, true);
    assert.equal(setRes.json.settings.discord_client_secret_suspect, false);

    // 3b. Guard against browser password autofill overwriting discord_client_secret with admin password
    const badSecretRes = await reqJson(adminUrl, '/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: { discord_client_secret: 'super-secret-password' },
    });
    assert.equal(badSecretRes.status, 400);
    assert.match(badSecretRes.json.error, /管理员密码相同/);

    // 4. Push keys via Bearer Token (simulating 塔可小锅饭 direct push with createPrize)
    const pushRes = await reqJson(adminUrl, '/api/admin/keys/import', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok_test_push_123456' },
      body: {
        createPrize: {
          name: 'Gemini 4 Carbon · 30次体验卡',
          modelTag: 'pg-gemini-4-carbon',
          rarity: 'SSR',
          weight: 50,
          description: '4C 30次/日 · 7天有效',
        },
        keys: [
          { key: 'taco-KEY000000000000000001', label: '抽奖4C-01', quotaHint: '4C 30次/日' },
          { key: 'taco-KEY000000000000000002', label: '抽奖4C-02', quotaHint: '4C 30次/日' },
          { key: 'taco-KEY000000000000000002', label: '重复测试', quotaHint: '应被去重' },
        ],
      },
    });
    assert.equal(pushRes.status, 200);
    assert.equal(pushRes.json.imported, 2);
    assert.equal(pushRes.json.duplicates, 1);
    assert.equal(pushRes.json.availableKeys, 2);
    const prizeId = pushRes.json.prizeId;

    // 5. Helper to perform mocked Discord OAuth2 login on Draw site
    async function loginDiscordOnDraw(code, profile) {
      mockProfiles.set(code, profile);
      const start = await reqJson(drawUrl, '/auth/discord');
      assert.equal(start.status, 302);
      const authUrl = new URL(start.location);
      const state = authUrl.searchParams.get('state');
      assert.ok(state);
      const cb = await reqJson(
        drawUrl,
        `/auth/discord/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      );
      assert.equal(cb.status, 302);
      assert.equal(cb.location, '/');
      return cookiePair(cb.setCookie);
    }

    // 6. Account age gate: new account (< 7 days) must be blocked
    const altCookie = await loginDiscordOnDraw('code-alt', {
      id: '100000000000000001',
      username: 'fresh_alt',
      globalName: 'FreshAlt',
      avatar: '',
      accountCreatedAt: Date.now() - 2 * 86_400_000,
      inRequiredGuild: true,
    });
    const altSpin = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: altCookie, body: {} });
    assert.equal(altSpin.status, 400);
    assert.match(altSpin.json.error, /注册满 7 天/);

    // 7. Required guild gate: user not in required guild must be blocked
    const outsiderCookie = await loginDiscordOnDraw('code-out', {
      id: '100000000000000002',
      username: 'outsider',
      globalName: 'Outsider',
      avatar: '',
      accountCreatedAt: Date.now() - 100 * 86_400_000,
      inRequiredGuild: false,
    });
    const outSpin = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: outsiderCookie, body: {} });
    assert.equal(outSpin.status, 400);
    assert.match(outSpin.json.error, /指定 Discord 服务器/);

    // 8. Legitimate user draws twice -> wins BOTH keys, 3rd draw sees 0 stock (never oversells!)
    const aliceCookie = await loginDiscordOnDraw('code-alice', {
      id: '100000000000000003',
      username: 'alice',
      globalName: 'Alice',
      avatar: '',
      accountCreatedAt: Date.now() - 400 * 86_400_000,
      inRequiredGuild: true,
    });
    const spin1 = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: aliceCookie, body: {} });
    assert.equal(spin1.status, 200);
    assert.equal(spin1.json.result.outcome, 'WIN');
    const invite1 = spin1.json.result.inviteCode;
    assert.match(invite1, /^TACO-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    assert.equal(spin1.json.totalAvailableKeys, 1);

    const spin2 = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: aliceCookie, body: {} });
    assert.equal(spin2.status, 200);
    assert.equal(spin2.json.result.outcome, 'WIN');
    const invite2 = spin2.json.result.inviteCode;
    assert.notEqual(invite1, invite2);
    assert.equal(spin2.json.totalAvailableKeys, 0);

    // Bob attempts to draw on empty stock -> rejected without consuming daily quota
    const bobCookie = await loginDiscordOnDraw('code-bob', {
      id: '100000000000000004',
      username: 'bob',
      globalName: 'Bob',
      avatar: '',
      accountCreatedAt: Date.now() - 400 * 86_400_000,
      inRequiredGuild: true,
    });
    const bobSpin = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: bobCookie, body: {} });
    assert.equal(bobSpin.status, 400);
    assert.match(bobSpin.json.error, /库存都已抽完/);
    const bobBoot = await reqJson(drawUrl, '/api/draw/bootstrap', { cookie: bobCookie });
    assert.equal(bobBoot.json.me.usedToday, 0);

    // 9. Site B: Claim invite1 and verify exact key + idempotent recovery
    const inspect1 = await reqJson(claimUrl, `/api/claim/inspect?code=${encodeURIComponent(invite1)}`);
    assert.equal(inspect1.status, 200);
    assert.equal(inspect1.json.invite.status, 'ISSUED');

    const claim1 = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      body: { code: invite1.toLowerCase() },
    });
    assert.equal(claim1.status, 200);
    assert.equal(claim1.json.claimed.alreadyClaimed, false);
    assert.equal(claim1.json.claimed.keyValue, 'taco-KEY000000000000000001');
    assert.equal(claim1.json.claimed.apiBaseUrl, 'https://api.your-domain.com/v1');
    assert.equal(claim1.json.claimed.geminiBaseUrl, 'https://api.your-domain.com');
    assert.equal(
      claim1.json.claimed.quotaUrl,
      'https://api.your-domain.com/q?k=taco-KEY000000000000000001',
    );

    // Re-claim invite1 -> idempotent recovery returns the exact same key
    const claim1Again = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      body: { code: invite1 },
    });
    assert.equal(claim1Again.status, 200);
    assert.equal(claim1Again.json.claimed.alreadyClaimed, true);
    assert.equal(claim1Again.json.claimed.keyValue, 'taco-KEY000000000000000001');

    // 10. Revoke unredeemed invite2 -> releases key #2 back to AVAILABLE -> Bob can now win it!
    const invList = await reqJson(adminUrl, '/api/admin/invites?status=ISSUED', { cookie: adminCookie });
    const inv2Row = invList.json.invites.find((x) => x.code === invite2);
    assert.ok(inv2Row);
    const revokeRes = await reqJson(adminUrl, `/api/admin/invites/${inv2Row.id}/revoke`, {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(revokeRes.status, 200);

    // Revoked invite2 cannot be redeemed
    const badClaim2 = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      body: { code: invite2 },
    });
    assert.equal(badClaim2.status, 400);
    assert.match(badClaim2.json.error, /作废/);

    // Bob now draws and wins the released key #2!
    const bobWin = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: bobCookie, body: {} });
    assert.equal(bobWin.status, 200);
    assert.equal(bobWin.json.result.outcome, 'WIN');
    const bobClaim = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      body: { code: bobWin.json.result.inviteCode },
    });
    assert.equal(bobClaim.status, 200);
    assert.equal(bobClaim.json.claimed.keyValue, 'taco-KEY000000000000000002');

    // 11. CSV bulk upload + manual invite generation works cleanly
    const csvUpload = await reqJson(adminUrl, '/api/admin/keys/import', {
      method: 'POST',
      headers: { 'X-Admin-Token': 'tok_test_push_123456' },
      body: {
        prizeId,
        rawKeys: 'key,label,quotaHint\ntaco-CSVKEY0000000000001,批次A-1,4C 10次\ntaco-CSVKEY0000000000002,批次A-2,4C 10次\n',
      },
    });
    assert.equal(csvUpload.status, 200);
    assert.equal(csvUpload.json.imported, 2);

    const manualGen = await reqJson(adminUrl, '/api/admin/invites/manual', {
      method: 'POST',
      cookie: adminCookie,
      body: { prizeId, count: 2, note: '群福利' },
    });
    assert.equal(manualGen.status, 200);
    assert.equal(manualGen.json.codes.length, 2);

    // 12. Admin token rotation invalidates old token and activates new token
    const rotRes = await reqJson(adminUrl, '/api/admin/rotate-token', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(rotRes.status, 200);
    const newToken = rotRes.json.adminApiToken;
    assert.notEqual(newToken, 'tok_test_push_123456');
    const oldTokenCheck = await reqJson(adminUrl, '/api/admin/prizes', {
      headers: { Authorization: 'Bearer tok_test_push_123456' },
    });
    assert.equal(oldTokenCheck.status, 401);
    const newTokenCheck = await reqJson(adminUrl, '/api/admin/prizes', {
      headers: { Authorization: `Bearer ${newToken}` },
    });
    assert.equal(newTokenCheck.status, 200);
  } finally {
    await app.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Cycle quota, bonus draws, manual ban/unban, expired invite auto-recovery, and Discord owner claim verification', async () => {
  const tmpDir = makeTempDir();
  const mockProfiles = new Map();

  const app = await createLotteryServers(
    {
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'lifecycle.db'),
      drawPort: 0,
      claimPort: 0,
      adminPort: 0,
      initialAdminPassword: 'lifecycle-admin-pass',
      initialAdminToken: 'tok_lifecycle_888',
    },
    {
      exchangeCodeForProfile: async ({ code }) => {
        const p = mockProfiles.get(code);
        if (!p) throw new Error(`Unknown mock code ${code}`);
        return p;
      },
    },
  );

  const drawUrl = `http://127.0.0.1:${app.ports.drawPort}`;
  const claimUrl = `http://127.0.0.1:${app.ports.claimPort}`;
  const adminUrl = `http://127.0.0.1:${app.ports.adminPort}`;

  try {
    const loginRes = await reqJson(adminUrl, '/api/admin/login', {
      method: 'POST',
      body: { password: 'lifecycle-admin-pass' },
    });
    const adminCookie = cookiePair(loginRes.setCookie);

    await reqJson(adminUrl, '/api/admin/settings', {
      method: 'PUT',
      cookie: adminCookie,
      body: {
        draw_public_url: drawUrl,
        claim_public_url: claimUrl,
        discord_client_id: '123456789012345678',
        discord_client_secret: 'mock-secret-lifecycle',
        daily_draw_limit: '1',
        reset_hour_bjt: '16',
        invite_ttl_hours: '24',
        miss_weight: '0',
        claim_require_discord: 'true',
      },
    });

    const importRes = await reqJson(adminUrl, '/api/admin/keys/import', {
      method: 'POST',
      headers: { Authorization: 'Bearer tok_lifecycle_888' },
      body: {
        createPrize: { name: 'Gemini 4 Neon · 体验卡', modelTag: 'pg-gemini-4-neon', rarity: 'SR', weight: 10 },
        keys: [
          { key: 'taco-LCKEY000000000000001', label: 'LC-1' },
          { key: 'taco-LCKEY000000000000002', label: 'LC-2' },
          { key: 'taco-LCKEY000000000000003', label: 'LC-3' },
        ],
      },
    });
    const prizeId = importRes.json.prizeId;

    async function loginOnSite(siteUrl, code, profile) {
      mockProfiles.set(code, profile);
      const start = await reqJson(siteUrl, '/auth/discord');
      assert.equal(start.status, 302);
      const state = new URL(start.location).searchParams.get('state');
      const cb = await reqJson(
        siteUrl,
        `/auth/discord/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      );
      assert.equal(cb.status, 302);
      return cookiePair(cb.setCookie);
    }

    const carolProfile = {
      id: '200000000000000001',
      username: 'carol',
      globalName: 'Carol',
      avatar: '',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
    };
    const daveProfile = {
      id: '200000000000000002',
      username: 'dave',
      globalName: 'Dave',
      avatar: '',
      accountCreatedAt: Date.now() - 120 * 86_400_000,
      inRequiredGuild: true,
    };

    const carolDrawCookie = await loginOnSite(drawUrl, 'carol-draw', carolProfile);
    const daveDrawCookie = await loginOnSite(drawUrl, 'dave-draw', daveProfile);

    // 1. Cycle limit (1 draw per cycle) + bonus draw grant
    const draw1 = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: carolDrawCookie, body: {} });
    assert.equal(draw1.status, 200);
    assert.equal(draw1.json.result.outcome, 'WIN');
    assert.ok(draw1.json.result.expiresAt > Date.now());
    const carolInvite1 = draw1.json.result.inviteCode;

    // 2nd draw in same cycle must be blocked
    const draw2Blocked = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: carolDrawCookie, body: {} });
    assert.equal(draw2Blocked.status, 400);
    assert.match(draw2Blocked.json.error, /本周期抽奖次数已用完/);

    // Admin grants +1 bonus draw to Carol -> succeeds and consumes bonus draw
    const grantRes = await reqJson(adminUrl, `/api/admin/users/${carolProfile.id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { bonusDraws: 1 },
    });
    assert.equal(grantRes.status, 200);
    assert.equal(grantRes.json.user.bonus_draws, 1);

    const draw2Bonus = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: carolDrawCookie, body: {} });
    assert.equal(draw2Bonus.status, 200);
    assert.equal(draw2Bonus.json.result.outcome, 'WIN');
    assert.equal(draw2Bonus.json.me.bonusDraws, 0);
    const carolInvite2 = draw2Bonus.json.result.inviteCode;

    // 2. Manual ban & unban Discord user
    const banRes = await reqJson(adminUrl, `/api/admin/users/${daveProfile.id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { banned: true, banReason: '手动限制测试' },
    });
    assert.equal(banRes.status, 200);
    assert.equal(banRes.json.user.banned, 1);

    const daveBlockedBoot = await reqJson(drawUrl, '/api/draw/bootstrap', { cookie: daveDrawCookie });
    assert.equal(daveBlockedBoot.json.me.canDrawCount, 0);
    assert.match(daveBlockedBoot.json.me.eligibilityError, /手动限制测试/);

    const daveBlockedSpin = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: daveDrawCookie, body: {} });
    assert.equal(daveBlockedSpin.status, 400);
    assert.match(daveBlockedSpin.json.error, /手动限制测试/);

    // Unban Dave -> can draw again
    await reqJson(adminUrl, `/api/admin/users/${daveProfile.id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: { banned: false, banReason: '' },
    });
    const daveWin = await reqJson(drawUrl, '/api/draw/spin', { method: 'POST', cookie: daveDrawCookie, body: {} });
    assert.equal(daveWin.status, 200);
    assert.equal(daveWin.json.result.outcome, 'WIN');

    // Stock is now 0 across all 3 keys
    assert.equal(daveWin.json.totalAvailableKeys, 0);

    // 3. Timeout auto-recovery: backdate carolInvite2 expiration -> release-expired returns key to AVAILABLE
    app.db.db
      .prepare('UPDATE invite_codes SET expires_at = ? WHERE code = ?')
      .run(Date.now() - 5000, carolInvite2);

    const releaseRes = await reqJson(adminUrl, '/api/admin/invites/release-expired', {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    assert.equal(releaseRes.status, 200);
    assert.equal(releaseRes.json.released, 1);

    // Expired invite cannot be claimed
    const expiredClaim = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      body: { code: carolInvite2 },
    });
    assert.equal(expiredClaim.status, 400);
    assert.match(expiredClaim.json.error, /过期/);

    // Released key is back in AVAILABLE pool
    const prizesAfterRelease = await reqJson(adminUrl, '/api/admin/prizes', { cookie: adminCookie });
    assert.equal(prizesAfterRelease.json.prizes[0].availableKeys, 1);

    // 4. claim_require_discord owner check on Claim site
    const anonClaim = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      body: { code: carolInvite1 },
    });
    assert.equal(anonClaim.status, 400);
    assert.match(anonClaim.json.error, /登录中奖对应的 Discord 账号/);

    const daveClaimCookie = await loginOnSite(claimUrl, 'dave-claim', daveProfile);
    const wrongOwnerClaim = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      cookie: daveClaimCookie,
      body: { code: carolInvite1 },
    });
    assert.equal(wrongOwnerClaim.status, 400);
    assert.match(wrongOwnerClaim.json.error, /绑定了其他 Discord 账号/);

    const carolClaimCookie = await loginOnSite(claimUrl, 'carol-claim', carolProfile);
    const ownerClaim = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      cookie: carolClaimCookie,
      body: { code: carolInvite1 },
    });
    assert.equal(ownerClaim.status, 200);
    assert.equal(ownerClaim.json.claimed.keyValue, 'taco-LCKEY000000000000001');

    // Manual invite remains claimable without Discord login even when claim_require_discord=true
    const manualRes = await reqJson(adminUrl, '/api/admin/invites/manual', {
      method: 'POST',
      cookie: adminCookie,
      body: { prizeId, count: 1, note: '通用兑换码' },
    });
    assert.equal(manualRes.status, 200);
    const manualCode = manualRes.json.codes[0];
    const manualClaim = await reqJson(claimUrl, '/api/claim/redeem', {
      method: 'POST',
      body: { code: manualCode },
    });
    assert.equal(manualClaim.status, 200);
    assert.equal(manualClaim.json.claimed.keyValue, 'taco-LCKEY000000000000002');
  } finally {
    await app.closeAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
