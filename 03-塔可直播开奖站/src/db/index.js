'use strict';

/**
 * 模块职责：LiveLotteryDB 数据库外观类，初始化内置 node:sqlite 连接、事务管理、
 *          系统配置与会话读写，并将多房间、奖池与开奖能力委托给各自子模块。
 * 依赖关系：依赖 node:sqlite、./schema、./roomRepo、./poolRepo、./roundRepo、../core/httpUtils。
 * 核心导出：{ LiveLotteryDB, getCurrentCycleWindow, DEFAULT_ROOM_ID, DEFAULT_ROOMS,
 *            inferRoomIdFromLabel, inferRoomIdFromText }
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, verifyPassword, randomToken } = require('../core/httpUtils');
const {
  DEFAULT_ROOM_ID,
  DEFAULT_ROOMS,
  inferRoomIdFromLabel,
  inferRoomIdFromText,
  getCurrentCycleWindow,
  ensureColumn,
  initSchema,
  initDefaults,
} = require('./schema');
const { createRoomRepo } = require('./roomRepo');
const { createPoolRepo } = require('./poolRepo');
const { createRoundRepo } = require('./roundRepo');

const ALLOWED_SETTINGS = new Set([
  'room_title',
  'room_subtitle',
  'announcement',
  'public_url',
  'entry_open',
  'auto_join_on_login',
  'chat_enabled',
  'danmaku_enabled',
  'exclude_previous_winners',
  'discord_client_id',
  'discord_client_secret',
  'discord_required_guild_id',
  'discord_role_guild_id',
  'discord_min_account_age_days',
  'discord_proxy_url',
  'host_discord_ids',
  'dev_mock_enabled',
]);

class LiveLotteryDB {
  constructor(config) {
    this.config = config;
    fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
    this.db = new DatabaseSync(config.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');

    const runTx = (fn) => this.runTransaction(fn);
    initSchema(this.db, runTx);
    initDefaults(this.db, this.config, {
      getSetting: (k, fb) => this.getSetting(k, fb),
      setSetting: (k, v) => this.setSetting(k, v),
    });

    const getSettingFn = (k, fb) => this.getSetting(k, fb);

    let poolRepoRef = null;
    this.roomRepo = createRoomRepo({
      db: this.db,
      runTransaction: runTx,
      getRoleEligibilityForUser: (userId, room) => {
        if (!poolRepoRef) return '';
        const u = poolRepoRef.getDiscordUser(userId);
        return u ? poolRepoRef.checkRoomRoleEligibility(u, room) : '';
      },
    });
    this.poolRepo = createPoolRepo({
      db: this.db,
      runTransaction: runTx,
      getSetting: getSettingFn,
      resolveRoom: (id, opts) => this.roomRepo.resolveRoom(id, opts),
    });
    poolRepoRef = this.poolRepo;
    this.roundRepo = createRoundRepo({
      db: this.db,
      runTransaction: runTx,
      listParticipants: (opts) => this.poolRepo.listParticipants(opts),
      resolveRoom: (id, opts) => this.roomRepo.resolveRoom(id, opts),
      getRoomMap: () => this.roomRepo.getRoomMap(),
      listRooms: (opts) => this.roomRepo.listRooms(opts),
    });
  }

  close() {
    try { this.db.close(); } catch {}
  }

  runTransaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      this.db.exec('COMMIT');
      return res;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  ensureColumn(table, column, definition) {
    ensureColumn(this.db, table, column, definition);
  }

  // ---- 系统配置与房主密码 ----

  getSetting(key, fallback = '') {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  setSetting(key, value) {
    this.db
      .prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, String(value ?? ''));
  }

  getAllSettings(includeSecrets = false) {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const out = {};
    for (const r of rows) {
      if (!includeSecrets && (r.key === 'host_password_hash' || r.key === 'discord_client_secret')) continue;
      out[r.key] = r.value;
    }
    if (!includeSecrets) {
      const rawSec = this.getSetting('discord_client_secret');
      out.discord_client_secret_set = Boolean(rawSec);
      out.discord_client_secret_suspect = Boolean(rawSec && this.verifyHostPassword(rawSec));
    }
    return out;
  }

  updateSettings(patch) {
    this.runTransaction(() => {
      for (const [k, v] of Object.entries(patch || {})) {
        if (!ALLOWED_SETTINGS.has(k)) continue;
        if (k === 'discord_client_secret') {
          const sv = String(v ?? '').trim();
          if (!sv) continue;
          if (this.verifyHostPassword(sv)) {
            throw new Error('检测到 Discord Client Secret 与房主密码相同（疑似浏览器自动填充），已拦截保存');
          }
          this.setSetting(k, sv);
          continue;
        }
        let val = String(v ?? '').trim();
        if (k === 'public_url') val = val.replace(/\/+$/, '');
        this.setSetting(k, val);
        if (k === 'entry_open') {
          const openInt = val === 'true' ? 1 : 0;
          if (patch._roomId) {
            this.db.prepare('UPDATE rooms SET entry_open = ? WHERE id = ?').run(openInt, String(patch._roomId));
          } else {
            this.db.prepare('UPDATE rooms SET entry_open = ?').run(openInt);
          }
        }
      }
    });
    return this.getAllSettings(false);
  }

  verifyHostPassword(pwd) {
    return verifyPassword(pwd, this.getSetting('host_password_hash'));
  }

  changeHostPassword(newPwd) {
    const p = String(newPwd || '').trim();
    if (p.length < 4) throw new Error('新密码长度至少 4 位');
    this.setSetting('host_password_hash', hashPassword(p));
    this.db.prepare("DELETE FROM sessions WHERE kind = 'HOST'").run();
  }

  // ---- 会话管理 ----

  createSession(kind, subjectId, ttlSec = 14 * 86400, payload = {}) {
    const token = randomToken(32);
    const now = Date.now();
    const expiresAt = now + ttlSec * 1000;
    this.db
      .prepare('INSERT INTO sessions(token, kind, subject_id, payload_json, expires_at, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(token, kind, String(subjectId), JSON.stringify(payload || {}), expiresAt, now);
    return { token, expiresAt };
  }

  getSession(token, kind) {
    if (!token) return null;
    const row = this.db
      .prepare('SELECT token, kind, subject_id, payload_json, expires_at FROM sessions WHERE token = ? AND kind = ?')
      .get(String(token), kind);
    if (!row) return null;
    if (row.expires_at < Date.now()) {
      this.deleteSession(token);
      return null;
    }
    let payload = {};
    try { payload = JSON.parse(row.payload_json || '{}'); } catch {}
    return { token: row.token, kind: row.kind, subjectId: row.subject_id, payload, expiresAt: row.expires_at };
  }

  consumeSession(token, kind) {
    const s = this.getSession(token, kind);
    if (s) this.deleteSession(token);
    return s;
  }

  deleteSession(token) {
    if (!token) return;
    this.db.prepare('DELETE FROM sessions WHERE token = ?').run(String(token));
  }

  cleanupExpiredSessions() {
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  }

  // ---- 委托：多房间奖池仓库 ----

  getRoom(idOrSlug) { return this.roomRepo.getRoom(idOrSlug); }
  resolveRoom(idOrSlug, opts) { return this.roomRepo.resolveRoom(idOrSlug, opts); }
  hasAnyRoomRoleRequirement() { return this.roomRepo.hasAnyRoomRoleRequirement(); }
  listRooms(opts) { return this.roomRepo.listRooms(opts); }
  createRoom(input) { return this.roomRepo.createRoom(input); }
  updateRoom(idOrSlug, patch) { return this.roomRepo.updateRoom(idOrSlug, patch); }
  deleteRoom(idOrSlug) { return this.roomRepo.deleteRoom(idOrSlug); }

  // ---- 委托：奖池与用户仓库 ----

  getEffectiveRoleGuildId() { return this.poolRepo.getEffectiveRoleGuildId(); }
  upsertDiscordUser(profile) { return this.poolRepo.upsertDiscordUser(profile); }
  getDiscordUser(discordId) { return this.poolRepo.getDiscordUser(discordId); }
  checkUserEligibility(user) { return this.poolRepo.checkUserEligibility(user); }
  checkRoomRoleEligibility(user, room) { return this.poolRepo.checkRoomRoleEligibility(user, room); }
  getUserCycleWinCount(discordId, opts) { return this.poolRepo.getUserCycleWinCount(discordId, opts); }
  hasWonInCurrentCycle(discordId, opts) { return this.poolRepo.hasWonInCurrentCycle(discordId, opts); }
  joinPool(discordId, opts) { return this.poolRepo.joinPool(discordId, opts); }
  leavePool(discordId, roomId) { return this.poolRepo.leavePool(discordId, roomId); }
  removeParticipant(discordId, roomId) { return this.poolRepo.removeParticipant(discordId, roomId); }
  removeParticipants(discordIds, roomId) { return this.poolRepo.removeParticipants(discordIds, roomId); }
  clearParticipants(roomId) { return this.poolRepo.clearParticipants(roomId); }
  setUserFlags(discordId, flags) { return this.poolRepo.setUserFlags(discordId, flags); }
  banDiscordId(discordId, displayName) { return this.poolRepo.banDiscordId(discordId, displayName); }
  unbanDiscordId(discordId) { return this.poolRepo.unbanDiscordId(discordId); }
  listBannedUsers() { return this.poolRepo.listBannedUsers(); }
  listParticipants(opts) { return this.poolRepo.listParticipants(opts); }
  addMockParticipants(count, roomId) { return this.poolRepo.addMockParticipants(count, roomId); }

  // ---- 委托：聊天、礼盒与开奖轮次仓库 ----

  addChatMessage(input) { return this.roundRepo.addChatMessage(input); }
  listChatMessages(limit, roomId) { return this.roundRepo.listChatMessages(limit, roomId); }
  deleteChatMessage(id) { return this.roundRepo.deleteChatMessage(id); }
  clearChatMessages(roomId) { return this.roundRepo.clearChatMessages(roomId); }
  executeLiveDraw(params) { return this.roundRepo.executeLiveDraw(params); }
  listRoundsPublic(limit, roomId) { return this.roundRepo.listRoundsPublic(limit, roomId); }
  listRoundsWithRewards(limit, roomId) { return this.roundRepo.listRoundsWithRewards(limit, roomId); }
  listUserWins(discordId) { return this.roundRepo.listUserWins(discordId); }
  resetAllRounds(roomId) { return this.roundRepo.resetAllRounds(roomId); }
  createPendingPack(input) { return this.roundRepo.createPendingPack(input); }
  listPendingPacks() { return this.roundRepo.listPendingPacks(); }
  deletePendingPack(id) { return this.roundRepo.deletePendingPack(id); }
}

module.exports = {
  LiveLotteryDB,
  getCurrentCycleWindow,
  DEFAULT_ROOM_ID,
  DEFAULT_ROOMS,
  inferRoomIdFromLabel,
  inferRoomIdFromText,
};
