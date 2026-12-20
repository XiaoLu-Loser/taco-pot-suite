/**
 * 模块职责：LotteryDatabase 外观类——管理内置 node:sqlite 连接生命周期与事务边界，
 *          并将库存仓储与原子抽奖核销清晰委托给各子模块。
 * 依赖关系：依赖 Node.js 内置 fs / path / node:sqlite，组合 ./schema、./inventoryRepo 与 ./drawEngine。
 * 核心导出：LotteryDatabase, generateInviteCode, getCurrentCycleKey,
 *          getNextResetTimestamp, parseRawKeysInput
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const {
  initSchema,
  ensureColumn,
  initDefaultSettings,
  generateInviteCode,
  getCurrentCycleKey,
  getNextResetTimestamp,
  parseRawKeysInput,
} = require('./schema');
const repo = require('./inventoryRepo');
const drawEngine = require('./drawEngine');

class LotteryDatabase {
  constructor(config) {
    this.config = config;
    fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
    this.db = new DatabaseSync(config.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.initialCredentialsCreated = null;
    this.initSchema();
    this.initDefaultSettings();
  }

  close() {
    try {
      this.db.close();
    } catch {
      // 忽略关闭异常
    }
  }

  initSchema() {
    initSchema(this.db);
  }

  ensureColumn(table, column, definition) {
    ensureColumn(this.db, table, column, definition);
  }

  initDefaultSettings() {
    initDefaultSettings(this);
  }

  runTransaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // 忽略回滚异常
      }
      throw err;
    }
  }

  // ---------------- 配置与管理员凭据（委托 inventoryRepo） ----------------
  getSetting(key, fallback = '') { return repo.getSetting(this, key, fallback); }
  setSetting(key, value) { return repo.setSetting(this, key, value); }
  getAllSettings(includeSecrets = false) { return repo.getAllSettings(this, includeSecrets); }
  updateSettings(patch) { return repo.updateSettings(this, patch); }
  verifyAdminPassword(password) { return repo.verifyAdminPassword(this, password); }
  changeAdminPassword(newPassword) { return repo.changeAdminPassword(this, newPassword); }
  rotateAdminApiToken() { return repo.rotateAdminApiToken(this); }

  // ---------------- 会话（委托 inventoryRepo） ----------------
  createSession(kind, subjectId, ttlSeconds = 86400 * 7, payload = {}) {
    return repo.createSession(this, kind, subjectId, ttlSeconds, payload);
  }
  getSession(token, kind) { return repo.getSession(this, token, kind); }
  consumeSession(token, kind) { return repo.consumeSession(this, token, kind); }
  deleteSession(token) { return repo.deleteSession(this, token); }
  cleanupExpiredSessions() { return repo.cleanupExpiredSessions(this); }

  // ---------------- Discord 用户（委托 inventoryRepo） ----------------
  upsertDiscordUser(profile) { return repo.upsertDiscordUser(this, profile); }
  getDiscordUser(discordId) { return repo.getDiscordUser(this, discordId); }
  listDiscordUsers(limit = 200) { return repo.listDiscordUsers(this, limit); }
  updateDiscordUser(discordId, patch) { return repo.updateDiscordUser(this, discordId, patch); }

  // ---------------- 奖池、Key 与邀请码（委托 inventoryRepo） ----------------
  listPrizesWithStock() { return repo.listPrizesWithStock(this); }
  getPrizeById(id) { return repo.getPrizeById(this, id); }
  createPrize(input) { return repo.createPrize(this, input); }
  updatePrize(id, patch) { return repo.updatePrize(this, id, patch); }
  deletePrize(id) { return repo.deletePrize(this, id); }
  importKeys(opts) { return repo.importKeys(this, opts); }
  listKeys(opts) { return repo.listKeys(this, opts); }
  setKeyStatus(id, nextStatus) { return repo.setKeyStatus(this, id, nextStatus); }
  deleteKey(id) { return repo.deleteKey(this, id); }
  releaseExpiredInvitesInternal(now = Date.now()) { return repo.releaseExpiredInvitesInternal(this, now); }
  releaseExpiredInvites() { return repo.releaseExpiredInvites(this); }
  generateManualInvites(opts) { return repo.generateManualInvites(this, opts); }
  revokeInviteCode(inviteId) { return repo.revokeInviteCode(this, inviteId); }
  listInviteCodes(opts) { return repo.listInviteCodes(this, opts); }
  getRecentPublicWinners(limit = 15) { return repo.getRecentPublicWinners(this, limit); }
  listDrawLogs(limit = 150) { return repo.listDrawLogs(this, limit); }
  getAdminOverview() { return repo.getAdminOverview(this); }

  // ---------------- 抽奖与兑奖核心引擎（委托 drawEngine） ----------------
  getUserDrawStatus(discordId) { return drawEngine.getUserDrawStatus(this, discordId); }
  performDraw(discordId) { return drawEngine.performDraw(this, discordId); }
  inspectInviteCode(rawCode) { return drawEngine.inspectInviteCode(this, rawCode); }
  claimInviteCode(rawCode, opts = {}) { return drawEngine.claimInviteCode(this, rawCode, opts); }
}

module.exports = {
  LotteryDatabase,
  generateInviteCode,
  getCurrentCycleKey,
  getNextResetTimestamp,
  parseRawKeysInput,
};
