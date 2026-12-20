/**
 * 模块职责：核心仓储层——涵盖站点配置读写、管理员凭据校验与轮换、Session 管理、
 *          Discord 用户资料存取、模型奖品池 CRUD、API Key 批量入库与状态管理、
 *          过期邀请码回收、手动发码、作废回收及全局统计总览。
 * 依赖关系：依赖 ../core/httpUtils 与 ./schema。
 * 核心导出：getSetting, setSetting, getAllSettings, updateSettings, verifyAdminPassword,
 *          changeAdminPassword, rotateAdminApiToken, createSession, getSession, consumeSession,
 *          deleteSession, cleanupExpiredSessions, upsertDiscordUser, getDiscordUser,
 *          listDiscordUsers, updateDiscordUser, listPrizesWithStock,
 *          getPrizeById, createPrize, updatePrize, deletePrize, importKeys, listKeys,
 *          setKeyStatus, deleteKey, releaseExpiredInvitesInternal, releaseExpiredInvites,
 *          generateManualInvites, revokeInviteCode, listInviteCodes, getRecentPublicWinners,
 *          listDrawLogs, getAdminOverview
 */
'use strict';

const { hashPassword, verifyPassword, randomToken } = require('../core/httpUtils');
const {
  ALLOWED_SETTING_KEYS,
  generateInviteCode,
  getCurrentCycleKey,
  maskUsername,
  parseRawKeysInput,
  formatPrizeRow,
} = require('./schema');

// ---------------- 配置读写与管理员凭据 ----------------

function getSetting(ctx, key, fallback = '') {
  const row = ctx.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSetting(ctx, key, value) {
  ctx.db
    .prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value ?? ''));
}

function getAllSettings(ctx, includeSecrets = false) {
  const rows = ctx.db.prepare('SELECT key, value FROM settings').all();
  const map = {};
  for (const row of rows) {
    if (!includeSecrets && (row.key === 'admin_password_hash' || row.key === 'discord_client_secret')) {
      continue;
    }
    map[row.key] = row.value;
  }
  if (!includeSecrets) {
    const rawSecret = getSetting(ctx, 'discord_client_secret');
    map.discord_client_secret_set = Boolean(rawSecret);
    map.discord_client_secret_suspect = Boolean(
      rawSecret && (verifyAdminPassword(ctx, rawSecret) || rawSecret === getSetting(ctx, 'admin_api_token')),
    );
  }
  return map;
}

function updateSettings(ctx, patch) {
  ctx.runTransaction(() => {
    for (const [k, v] of Object.entries(patch || {})) {
      if (!ALLOWED_SETTING_KEYS.has(k)) continue;
      if (k === 'discord_client_secret') {
        if (v === undefined || v === null || String(v).trim() === '') {
          continue; // 留空保留原有 Secret，除非显式传清空标志
        }
        const secretVal = String(v).trim();
        if (verifyAdminPassword(ctx, secretVal)) {
          throw new Error(
            '检测到 Discord Client Secret 与管理员密码相同（疑似浏览器自动填充），已拦截保存！请填写 Discord 开发者后台的真实 Client Secret',
          );
        }
        if (secretVal === getSetting(ctx, 'admin_api_token')) {
          throw new Error('检测到 Discord Client Secret 误填成了小锅饭直推 Token，已拦截保存');
        }
      }
      let val = String(v ?? '').trim();
      if (k === 'draw_public_url' || k === 'claim_public_url' || k === 'api_base_url' || k === 'quota_portal_base_url') {
        val = val.replace(/\/+$/, '');
      }
      setSetting(ctx, k, val);
    }
    if (patch && patch.clear_discord_client_secret) {
      setSetting(ctx, 'discord_client_secret', '');
    }
  });
  return getAllSettings(ctx, false);
}

function verifyAdminPassword(ctx, password) {
  return verifyPassword(password, getSetting(ctx, 'admin_password_hash'));
}

function changeAdminPassword(ctx, newPassword) {
  const pwd = String(newPassword || '').trim();
  if (pwd.length < 6) throw new Error('新密码长度至少 6 位');
  setSetting(ctx, 'admin_password_hash', hashPassword(pwd));
  // 注销所有历史管理员会话
  ctx.db.prepare("DELETE FROM sessions WHERE kind = 'ADMIN'").run();
}

function rotateAdminApiToken(ctx) {
  const token = `taco_adm_${randomToken(20)}`;
  setSetting(ctx, 'admin_api_token', token);
  return token;
}

// ---------------- 会话管理 ----------------

function createSession(ctx, kind, subjectId, ttlSeconds = 86400 * 7, payload = {}) {
  const token = randomToken(32);
  const now = Date.now();
  const expiresAt = now + ttlSeconds * 1000;
  ctx.db
    .prepare('INSERT INTO sessions(token, kind, subject_id, payload_json, expires_at, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(token, kind, String(subjectId), JSON.stringify(payload || {}), expiresAt, now);
  return { token, expiresAt };
}

function getSession(ctx, token, kind) {
  if (!token) return null;
  const row = ctx.db
    .prepare('SELECT token, kind, subject_id, payload_json, expires_at FROM sessions WHERE token = ? AND kind = ?')
    .get(String(token), kind);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    deleteSession(ctx, token);
    return null;
  }
  let payload = {};
  try {
    payload = JSON.parse(row.payload_json || '{}');
  } catch {
    payload = {};
  }
  return {
    token: row.token,
    kind: row.kind,
    subjectId: row.subject_id,
    payload,
    expiresAt: row.expires_at,
  };
}

function consumeSession(ctx, token, kind) {
  const session = getSession(ctx, token, kind);
  if (session) deleteSession(ctx, token);
  return session;
}

function deleteSession(ctx, token) {
  if (!token) return;
  ctx.db.prepare('DELETE FROM sessions WHERE token = ?').run(String(token));
}

function cleanupExpiredSessions(ctx) {
  ctx.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
}

// ---------------- Discord 用户管理 ----------------

function getDiscordUser(ctx, discordId) {
  return ctx.db.prepare('SELECT * FROM discord_users WHERE discord_id = ?').get(String(discordId)) || null;
}

function upsertDiscordUser(ctx, profile) {
  const now = Date.now();
  const id = String(profile.id);
  const username = String(profile.username || id);
  const globalName = String(profile.global_name || profile.globalName || username);
  const avatar = String(profile.avatar || '');
  const accountCreatedAt = Number(profile.accountCreatedAt) || now;
  const inRequiredGuild = profile.inRequiredGuild ? 1 : 0;

  ctx.db
    .prepare(
      `INSERT INTO discord_users(
         discord_id, username, global_name, avatar, account_created_at,
         in_required_guild, first_login_at, last_login_at
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(discord_id) DO UPDATE SET
         username = excluded.username,
         global_name = excluded.global_name,
         avatar = excluded.avatar,
         account_created_at = excluded.account_created_at,
         in_required_guild = excluded.in_required_guild,
         last_login_at = excluded.last_login_at`,
    )
    .run(id, username, globalName, avatar, accountCreatedAt, inRequiredGuild, now, now);

  return getDiscordUser(ctx, id);
}

function listDiscordUsers(ctx, limit = 200) {
  return ctx.db
    .prepare(
      `SELECT u.*,
              (SELECT COUNT(*) FROM draw_logs dl WHERE dl.discord_id = u.discord_id) AS total_draws,
              (SELECT COUNT(*) FROM draw_logs dl WHERE dl.discord_id = u.discord_id AND dl.outcome = 'WIN') AS total_wins
       FROM discord_users u
       ORDER BY u.last_login_at DESC
       LIMIT ?`,
    )
    .all(limit);
}

function updateDiscordUser(ctx, discordId, patch) {
  const existing = getDiscordUser(ctx, discordId);
  if (!existing) throw new Error('未找到该 Discord 用户');
  const banned = patch.banned !== undefined ? (patch.banned ? 1 : 0) : existing.banned;
  const banReason = patch.banReason !== undefined ? String(patch.banReason || '').trim() : existing.ban_reason;
  const bonusDraws =
    patch.bonusDraws !== undefined
      ? Math.max(0, Math.floor(Number(patch.bonusDraws) || 0))
      : existing.bonus_draws;
  ctx.db
    .prepare('UPDATE discord_users SET banned = ?, ban_reason = ?, bonus_draws = ? WHERE discord_id = ?')
    .run(banned, banReason, bonusDraws, String(discordId));
  return getDiscordUser(ctx, discordId);
}

// ---------------- 模型奖品池管理 ----------------

function listPrizesWithStock(ctx) {
  releaseExpiredInvites(ctx);
  const rows = ctx.db
    .prepare(
      `SELECT p.*,
              COALESCE(SUM(CASE WHEN k.status = 'AVAILABLE' THEN 1 ELSE 0 END), 0) AS available_keys,
              COALESCE(SUM(CASE WHEN k.status = 'RESERVED' THEN 1 ELSE 0 END), 0) AS reserved_keys,
              COALESCE(SUM(CASE WHEN k.status = 'CLAIMED' THEN 1 ELSE 0 END), 0) AS claimed_keys,
              COALESCE(SUM(CASE WHEN k.status = 'DISABLED' THEN 1 ELSE 0 END), 0) AS disabled_keys,
              COUNT(k.id) AS total_keys
       FROM prizes p
       LEFT JOIN api_keys k ON k.prize_id = p.id
       GROUP BY p.id
       ORDER BY p.sort_order ASC, p.created_at ASC`,
    )
    .all();
  return rows.map(formatPrizeRow);
}

function getPrizeById(ctx, id) {
  return ctx.db.prepare('SELECT * FROM prizes WHERE id = ?').get(String(id)) || null;
}

function createPrize(ctx, input) {
  const name = String(input?.name || '').trim();
  const modelTag = String(input?.modelTag || input?.model_tag || '').trim();
  if (!name) throw new Error('奖品名称不能为空');
  if (!modelTag) throw new Error('对应模型标识不能为空');
  const rarity = ['SSR', 'SR', 'R', 'N'].includes(String(input?.rarity || 'R').toUpperCase())
    ? String(input.rarity).toUpperCase()
    : 'R';
  const weight = Math.max(0, Math.floor(Number(input?.weight ?? 10) || 0));
  const enabled = input?.enabled === false ? 0 : 1;
  const sortOrder = Math.floor(Number(input?.sortOrder ?? input?.sort_order ?? 0) || 0);
  const description = String(input?.description || '').trim();
  const id = `prize_${randomToken(8)}`;
  const now = Date.now();
  ctx.db
    .prepare(
      `INSERT INTO prizes(id, name, model_tag, description, rarity, weight, enabled, sort_order, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, name, modelTag, description, rarity, weight, enabled, sortOrder, now);
  return listPrizesWithStock(ctx).find((p) => p.id === id);
}

function updatePrize(ctx, id, patch) {
  const existing = getPrizeById(ctx, id);
  if (!existing) throw new Error('奖池不存在');
  const name = patch.name !== undefined ? String(patch.name).trim() : existing.name;
  const modelTag =
    patch.modelTag !== undefined || patch.model_tag !== undefined
      ? String(patch.modelTag ?? patch.model_tag).trim()
      : existing.model_tag;
  if (!name) throw new Error('奖品名称不能为空');
  if (!modelTag) throw new Error('对应模型标识不能为空');
  const description = patch.description !== undefined ? String(patch.description).trim() : existing.description;
  const rawRarity = patch.rarity !== undefined ? String(patch.rarity).toUpperCase() : existing.rarity;
  const rarity = ['SSR', 'SR', 'R', 'N'].includes(rawRarity) ? rawRarity : existing.rarity;
  const weight =
    patch.weight !== undefined ? Math.max(0, Math.floor(Number(patch.weight) || 0)) : existing.weight;
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled;
  const sortOrder =
    patch.sortOrder !== undefined || patch.sort_order !== undefined
      ? Math.floor(Number(patch.sortOrder ?? patch.sort_order) || 0)
      : existing.sort_order;

  ctx.db
    .prepare(
      `UPDATE prizes
       SET name = ?, model_tag = ?, description = ?, rarity = ?, weight = ?, enabled = ?, sort_order = ?
       WHERE id = ?`,
    )
    .run(name, modelTag, description, rarity, weight, enabled, sortOrder, String(id));
  return listPrizesWithStock(ctx).find((p) => p.id === id);
}

function deletePrize(ctx, id) {
  const existing = getPrizeById(ctx, id);
  if (!existing) throw new Error('奖池不存在');
  const usedCount = ctx.db
    .prepare('SELECT COUNT(*) AS cnt FROM invite_codes WHERE prize_id = ?')
    .get(String(id)).cnt;
  if (usedCount > 0) {
    throw new Error(`该奖池已有 ${usedCount} 条历史邀请码记录，无法删除（可点击停用隐藏）`);
  }
  ctx.db.prepare('DELETE FROM prizes WHERE id = ?').run(String(id));
  return true;
}

// ---------------- API Key 库存管理 ----------------

function importKeys(ctx, { prizeId, rawKeys, keys, createPrize: newPrizeSpec }) {
  let targetPrizeId = prizeId ? String(prizeId).trim() : '';
  if (!targetPrizeId && newPrizeSpec && newPrizeSpec.name && newPrizeSpec.modelTag) {
    const created = createPrize(ctx, newPrizeSpec);
    targetPrizeId = created.id;
  }
  const prize = getPrizeById(ctx, targetPrizeId);
  if (!prize) throw new Error('目标奖池不存在，请先选择或创建奖池');

  const parsed = parseRawKeysInput(keys ?? rawKeys);
  if (parsed.length === 0) throw new Error('未识别到有效 Key，请检查格式');

  let imported = 0;
  let duplicates = 0;
  let invalid = 0;
  const now = Date.now();

  const insertStmt = ctx.db.prepare(
    `INSERT OR IGNORE INTO api_keys(
       id, prize_id, key_value, key_label, quota_hint, api_base_url, quota_url, status, created_at
     ) VALUES(?, ?, ?, ?, ?, ?, ?, 'AVAILABLE', ?)`,
  );

  ctx.runTransaction(() => {
    for (const item of parsed) {
      const val = String(item.key || '').trim();
      if (val.length < 6) {
        invalid++;
        continue;
      }
      const res = insertStmt.run(
        `key_${randomToken(9)}`,
        prize.id,
        val,
        String(item.label || '').slice(0, 120),
        String(item.quotaHint || '').slice(0, 200),
        String(item.apiBaseUrl || '').slice(0, 300),
        String(item.quotaUrl || '').slice(0, 400),
        now,
      );
      if (res.changes > 0) imported++;
      else duplicates++;
    }
  });

  const prizeStats = listPrizesWithStock(ctx).find((p) => p.id === prize.id);
  return {
    prizeId: prize.id,
    prizeName: prize.name,
    imported,
    duplicates,
    invalid,
    availableKeys: prizeStats ? prizeStats.availableKeys : 0,
  };
}

function listKeys(ctx, { prizeId = '', status = '', search = '', limit = 200 } = {}) {
  const conditions = [];
  const params = [];
  if (prizeId) {
    conditions.push('k.prize_id = ?');
    params.push(String(prizeId));
  }
  if (status) {
    conditions.push('k.status = ?');
    params.push(String(status));
  }
  if (search) {
    conditions.push('(k.key_value LIKE ? OR k.key_label LIKE ? OR ic.code LIKE ?)');
    const like = `%${String(search).trim()}%`;
    params.push(like, like, like);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(Math.min(500, Math.max(1, Number(limit) || 200)));

  return ctx.db
    .prepare(
      `SELECT k.*, p.name AS prize_name, p.model_tag, ic.code AS invite_code, ic.discord_username
       FROM api_keys k
       JOIN prizes p ON p.id = k.prize_id
       LEFT JOIN invite_codes ic ON ic.id = k.invite_code_id
       ${where}
       ORDER BY k.created_at DESC
       LIMIT ?`,
    )
    .all(...params);
}

function setKeyStatus(ctx, id, nextStatus) {
  const key = ctx.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(String(id));
  if (!key) throw new Error('Key 不存在');
  if (key.status === 'RESERVED' || key.status === 'CLAIMED') {
    throw new Error('该 Key 已被邀请码锁定或领取，不能直接切换库存状态');
  }
  if (nextStatus !== 'AVAILABLE' && nextStatus !== 'DISABLED') {
    throw new Error('无效的状态');
  }
  ctx.db.prepare('UPDATE api_keys SET status = ? WHERE id = ?').run(nextStatus, String(id));
  return true;
}

function deleteKey(ctx, id) {
  const key = ctx.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(String(id));
  if (!key) throw new Error('Key 不存在');
  if (key.status === 'RESERVED' || key.status === 'CLAIMED') {
    throw new Error('该 Key 已被邀请码绑定或领取，不能删除');
  }
  ctx.db.prepare('DELETE FROM api_keys WHERE id = ?').run(String(id));
  return true;
}

// ---------------- 过期池回收、手动发码与邀请码管理 ----------------

function releaseExpiredInvitesInternal(ctx, now = Date.now()) {
  const expiredRows = ctx.db
    .prepare(
      `SELECT id, reserved_key_id
       FROM invite_codes
       WHERE status = 'ISSUED' AND expires_at IS NOT NULL AND expires_at > 0 AND expires_at <= ?`,
    )
    .all(now);
  if (expiredRows.length === 0) return 0;

  const revokeInvite = ctx.db.prepare("UPDATE invite_codes SET status = 'EXPIRED' WHERE id = ?");
  const releaseKey = ctx.db.prepare(
    "UPDATE api_keys SET status = 'AVAILABLE', invite_code_id = NULL, reserved_at = NULL WHERE id = ? AND status = 'RESERVED'",
  );
  for (const row of expiredRows) {
    revokeInvite.run(row.id);
    if (row.reserved_key_id) releaseKey.run(row.reserved_key_id);
  }
  return expiredRows.length;
}

function releaseExpiredInvites(ctx) {
  return ctx.runTransaction(() => releaseExpiredInvitesInternal(ctx, Date.now()));
}

function generateManualInvites(ctx, { prizeId, count = 1, note = '', ttlHours }) {
  const n = Math.max(1, Math.min(100, Math.floor(Number(count) || 1)));
  const prefix = getSetting(ctx, 'invite_code_prefix', 'TACO');
  const configuredTtl = ttlHours !== undefined ? Number(ttlHours) : Number(getSetting(ctx, 'invite_ttl_hours', '0'));
  const expiresAt = Number.isFinite(configuredTtl) && configuredTtl > 0 ? Date.now() + configuredTtl * 3600_000 : null;

  return ctx.runTransaction(() => {
    releaseExpiredInvitesInternal(ctx);
    const prize = getPrizeById(ctx, prizeId);
    if (!prize) throw new Error('奖池不存在');

    const keys = ctx.db
      .prepare("SELECT id FROM api_keys WHERE prize_id = ? AND status = 'AVAILABLE' ORDER BY created_at ASC LIMIT ?")
      .all(prize.id, n);
    if (keys.length < n) {
      throw new Error(`「${prize.name}」可用库存不足：仅剩 ${keys.length} 把，无法生成 ${n} 个邀请码`);
    }

    const now = Date.now();
    const createdCodes = [];
    const insertInvite = ctx.db.prepare(
      `INSERT INTO invite_codes(
         id, code, prize_id, reserved_key_id, source, note, status, created_at, expires_at
       ) VALUES(?, ?, ?, ?, 'MANUAL', ?, 'ISSUED', ?, ?)`,
    );
    const lockKey = ctx.db.prepare(
      "UPDATE api_keys SET status = 'RESERVED', invite_code_id = ?, reserved_at = ? WHERE id = ?",
    );

    for (const k of keys) {
      const inviteId = `inv_${randomToken(9)}`;
      let code = '';
      for (let attempt = 0; attempt < 10; attempt++) {
        const candidate = generateInviteCode(prefix);
        const exists = ctx.db.prepare('SELECT 1 FROM invite_codes WHERE code = ?').get(candidate);
        if (!exists) {
          code = candidate;
          break;
        }
      }
      if (!code) throw new Error('生成唯一邀请码失败，请重试');
      insertInvite.run(inviteId, code, prize.id, k.id, String(note || '').trim(), now, expiresAt);
      lockKey.run(inviteId, now, k.id);
      createdCodes.push(code);
    }

    return {
      prizeId: prize.id,
      prizeName: prize.name,
      codes: createdCodes,
    };
  });
}

function revokeInviteCode(ctx, inviteId) {
  return ctx.runTransaction(() => {
    const inv = ctx.db.prepare('SELECT * FROM invite_codes WHERE id = ?').get(String(inviteId));
    if (!inv) throw new Error('邀请码不存在');
    if (inv.status === 'CLAIMED') {
      throw new Error('该邀请码已被兑换领走，无法撤销');
    }
    ctx.db.prepare("UPDATE invite_codes SET status = 'REVOKED' WHERE id = ?").run(inv.id);
    if (inv.reserved_key_id) {
      ctx.db
        .prepare(
          "UPDATE api_keys SET status = 'AVAILABLE', invite_code_id = NULL, reserved_at = NULL WHERE id = ? AND status = 'RESERVED'",
        )
        .run(inv.reserved_key_id);
    }
    return true;
  });
}

function listInviteCodes(ctx, { status = '', prizeId = '', search = '', limit = 200 } = {}) {
  releaseExpiredInvites(ctx);
  const conditions = [];
  const params = [];
  if (status) {
    conditions.push('ic.status = ?');
    params.push(String(status));
  }
  if (prizeId) {
    conditions.push('ic.prize_id = ?');
    params.push(String(prizeId));
  }
  if (search) {
    conditions.push('(ic.code LIKE ? OR ic.discord_username LIKE ? OR ic.note LIKE ?)');
    const like = `%${String(search).trim()}%`;
    params.push(like, like, like);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(Math.min(500, Math.max(1, Number(limit) || 200)));

  return ctx.db
    .prepare(
      `SELECT ic.*, p.name AS prize_name, p.model_tag, p.rarity, k.key_label, k.status AS key_status
       FROM invite_codes ic
       JOIN prizes p ON p.id = ic.prize_id
       LEFT JOIN api_keys k ON k.id = ic.reserved_key_id
       ${where}
       ORDER BY ic.created_at DESC
       LIMIT ?`,
    )
    .all(...params);
}

// ---------------- 公开播报与全局统计 ----------------

function getRecentPublicWinners(ctx, limit = 15) {
  const rows = ctx.db
    .prepare(
      `SELECT dl.discord_username, dl.prize_name, dl.created_at, p.rarity, p.model_tag
       FROM draw_logs dl
       LEFT JOIN prizes p ON p.id = dl.prize_id
       WHERE dl.outcome = 'WIN'
       ORDER BY dl.created_at DESC
       LIMIT ?`,
    )
    .all(limit);
  return rows.map((r) => ({
    userMasked: maskUsername(r.discord_username),
    prizeName: r.prize_name,
    rarity: r.rarity || 'R',
    modelTag: r.model_tag || '',
    createdAt: r.created_at,
  }));
}

function listDrawLogs(ctx, limit = 150) {
  return ctx.db
    .prepare('SELECT * FROM draw_logs ORDER BY created_at DESC LIMIT ?')
    .all(Math.min(500, Math.max(1, Number(limit) || 150)));
}

function getAdminOverview(ctx) {
  releaseExpiredInvites(ctx);
  const resetHour = Number(getSetting(ctx, 'reset_hour_bjt', '16')) || 0;
  const cycleKey = getCurrentCycleKey(resetHour);
  const keyStats = ctx.db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'AVAILABLE' THEN 1 ELSE 0 END), 0) AS available,
         COALESCE(SUM(CASE WHEN status = 'RESERVED' THEN 1 ELSE 0 END), 0) AS reserved,
         COALESCE(SUM(CASE WHEN status = 'CLAIMED' THEN 1 ELSE 0 END), 0) AS claimed,
         COALESCE(SUM(CASE WHEN status = 'DISABLED' THEN 1 ELSE 0 END), 0) AS disabled,
         COUNT(*) AS total
       FROM api_keys`,
    )
    .get();
  const inviteStats = ctx.db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN status = 'ISSUED' THEN 1 ELSE 0 END), 0) AS issued,
         COALESCE(SUM(CASE WHEN status = 'CLAIMED' THEN 1 ELSE 0 END), 0) AS claimed,
         COALESCE(SUM(CASE WHEN status = 'REVOKED' THEN 1 ELSE 0 END), 0) AS revoked,
         COALESCE(SUM(CASE WHEN status = 'EXPIRED' THEN 1 ELSE 0 END), 0) AS expired,
         COUNT(*) AS total
       FROM invite_codes`,
    )
    .get();
  const todayDraws = ctx.db
    .prepare('SELECT COUNT(*) AS cnt FROM draw_logs WHERE cycle_key = ?')
    .get(cycleKey).cnt;
  const totalDraws = ctx.db.prepare('SELECT COUNT(*) AS cnt FROM draw_logs').get().cnt;
  const totalUsers = ctx.db.prepare('SELECT COUNT(*) AS cnt FROM discord_users').get().cnt;

  return {
    cycleKey,
    resetHourBjt: resetHour,
    keyStats,
    inviteStats,
    todayDraws,
    totalDraws,
    totalUsers,
    prizes: listPrizesWithStock(ctx),
  };
}

module.exports = {
  getSetting,
  setSetting,
  getAllSettings,
  updateSettings,
  verifyAdminPassword,
  changeAdminPassword,
  rotateAdminApiToken,
  createSession,
  getSession,
  consumeSession,
  deleteSession,
  cleanupExpiredSessions,
  upsertDiscordUser,
  getDiscordUser,
  listDiscordUsers,
  updateDiscordUser,
  listPrizesWithStock,
  getPrizeById,
  createPrize,
  updatePrize,
  deletePrize,
  importKeys,
  listKeys,
  setKeyStatus,
  deleteKey,
  releaseExpiredInvitesInternal,
  releaseExpiredInvites,
  generateManualInvites,
  revokeInviteCode,
  listInviteCodes,
  getRecentPublicWinners,
  listDrawLogs,
  getAdminOverview,
};
