/**
 * 模块职责：SQLite 建表 DDL、默认站点配置初始化与首次凭据生成、周期窗口时间工具、
 *          邀请码生成、批量 Key 解析与行记录格式化辅助。
 * 依赖关系：依赖 Node.js 内置 fs / path / crypto 及 ../core/httpUtils。
 * 核心导出：ALLOWED_SETTING_KEYS, initSchema, ensureColumn, initDefaultSettings,
 *          generateInviteCode, getCurrentCycleKey, getNextResetTimestamp,
 *          maskUsername, parseRawKeysInput, formatPrizeRow
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { hashPassword, randomToken } = require('../core/httpUtils');

const INVITE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

const ALLOWED_SETTING_KEYS = new Set([
  'site_title',
  'site_subtitle',
  'claim_title',
  'claim_subtitle',
  'announcement',
  'draw_public_url',
  'claim_public_url',
  'api_base_url',
  'quota_portal_base_url',
  'lottery_enabled',
  'daily_draw_limit',
  'total_draw_limit',
  'max_wins_per_user',
  'reset_hour_bjt',
  'invite_code_prefix',
  'invite_ttl_hours',
  'miss_weight',
  'miss_message',
  'require_discord_login',
  'claim_require_discord',
  'discord_client_id',
  'discord_client_secret',
  'discord_required_guild_id',
  'discord_min_account_age_days',
  'discord_proxy_url',
  'dev_mock_login_enabled',
]);

// ---------------- 通用业务工具 ----------------

function generateInviteCode(prefix = 'TACO') {
  const cleanPrefix = String(prefix || 'TACO')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8) || 'TACO';
  const bytes = crypto.randomBytes(8);
  let part1 = '';
  let part2 = '';
  for (let i = 0; i < 4; i++) {
    part1 += INVITE_ALPHABET[bytes[i] % INVITE_ALPHABET.length];
    part2 += INVITE_ALPHABET[bytes[i + 4] % INVITE_ALPHABET.length];
  }
  return `${cleanPrefix}-${part1}-${part2}`;
}

function getCurrentCycleKey(resetHourBjt = 0, nowMs = Date.now()) {
  const hour = Math.max(0, Math.min(23, Math.floor(Number(resetHourBjt) || 0)));
  // 将 UTC 时间平移至北京时间 (+8h) 并减去刷新时刻，使周期边界落在 00:00
  const shifted = new Date(nowMs + (8 - hour) * 3600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getNextResetTimestamp(resetHourBjt = 0, nowMs = Date.now()) {
  const hour = Math.max(0, Math.min(23, Math.floor(Number(resetHourBjt) || 0)));
  const bjtNow = nowMs + 8 * 3600_000;
  const d = new Date(bjtNow);
  const todayResetUtc =
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour, 0, 0, 0) - 8 * 3600_000;
  if (nowMs < todayResetUtc) return todayResetUtc;
  return todayResetUtc + 86_400_000;
}

function maskUsername(name) {
  const s = String(name || '匿名').trim();
  if (s.length <= 2) return `${s[0] || '*'}*`;
  if (s.length <= 5) return `${s.slice(0, 2)}***`;
  return `${s.slice(0, 2)}***${s.slice(-2)}`;
}

function parseRawKeysInput(rawInput) {
  if (Array.isArray(rawInput)) {
    return rawInput
      .map((item) => {
        if (typeof item === 'string') return { key: item.trim() };
        if (item && typeof item === 'object') {
          return {
            key: String(item.key || item.keyValue || item.apiKey || '').trim(),
            label: String(item.label || item.name || '').trim(),
            quotaHint: String(item.quotaHint || item.quota || item.note || '').trim(),
            apiBaseUrl: String(item.apiBaseUrl || item.baseUrl || '').trim(),
            quotaUrl: String(item.quotaUrl || '').trim(),
          };
        }
        return null;
      })
      .filter((x) => x && x.key);
  }

  const text = String(rawInput || '').trim();
  if (!text) return [];

  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parseRawKeysInput(parsed);
      if (parsed && Array.isArray(parsed.keys)) return parseRawKeysInput(parsed.keys);
    } catch {
      // 回退到按行解析
    }
  }

  const out = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    // 支持 CSV / Tab / 竖线分隔：key,label,quotaHint,apiBaseUrl,quotaUrl
    const sep = line.includes('\t') ? '\t' : line.includes('|') ? '|' : line.includes(',') ? ',' : null;
    if (sep) {
      const cols = line.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
      const first = cols[0] || '';
      if (/^(key|api[_-]?key|apikey)$/i.test(first)) continue; // 跳过表头行
      if (first) {
        out.push({
          key: first,
          label: cols[1] || '',
          quotaHint: cols[2] || '',
          apiBaseUrl: cols[3] || '',
          quotaUrl: cols[4] || '',
        });
      }
    } else {
      out.push({ key: line, label: '', quotaHint: '', apiBaseUrl: '', quotaUrl: '' });
    }
  }
  return out;
}

// ---------------- 行记录格式化 ----------------

function formatPrizeRow(r) {
  return {
    id: r.id,
    name: r.name,
    modelTag: r.model_tag,
    description: r.description,
    rarity: r.rarity,
    weight: r.weight,
    enabled: Boolean(r.enabled),
    sortOrder: r.sort_order,
    createdAt: r.created_at,
    availableKeys: Number(r.available_keys || 0),
    reservedKeys: Number(r.reserved_keys || 0),
    claimedKeys: Number(r.claimed_keys || 0),
    disabledKeys: Number(r.disabled_keys || 0),
    totalKeys: Number(r.total_keys || 0),
  };
}

// ---------------- 建表 DDL 与默认配置 ----------------

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS prizes (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      model_tag TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      rarity TEXT NOT NULL DEFAULT 'R',
      weight INTEGER NOT NULL DEFAULT 10,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      prize_id TEXT NOT NULL REFERENCES prizes(id) ON DELETE CASCADE,
      key_value TEXT NOT NULL UNIQUE,
      key_label TEXT NOT NULL DEFAULT '',
      quota_hint TEXT NOT NULL DEFAULT '',
      api_base_url TEXT NOT NULL DEFAULT '',
      quota_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'AVAILABLE',
      invite_code_id TEXT,
      created_at INTEGER NOT NULL,
      reserved_at INTEGER,
      claimed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_api_keys_prize_status ON api_keys(prize_id, status);

    CREATE TABLE IF NOT EXISTS invite_codes (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      prize_id TEXT NOT NULL REFERENCES prizes(id),
      reserved_key_id TEXT REFERENCES api_keys(id),
      source TEXT NOT NULL DEFAULT 'DRAW',
      note TEXT NOT NULL DEFAULT '',
      discord_user_id TEXT,
      discord_username TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ISSUED',
      created_at INTEGER NOT NULL,
      expires_at INTEGER,
      claimed_at INTEGER,
      claimed_by_discord_id TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_invite_codes_discord ON invite_codes(discord_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invite_codes_status ON invite_codes(status, expires_at);

    CREATE TABLE IF NOT EXISTS discord_users (
      discord_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      global_name TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      account_created_at INTEGER NOT NULL,
      in_required_guild INTEGER NOT NULL DEFAULT 0,
      banned INTEGER NOT NULL DEFAULT 0,
      ban_reason TEXT NOT NULL DEFAULT '',
      bonus_draws INTEGER NOT NULL DEFAULT 0,
      first_login_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS draw_logs (
      id TEXT PRIMARY KEY,
      discord_id TEXT NOT NULL,
      discord_username TEXT NOT NULL,
      cycle_key TEXT NOT NULL,
      outcome TEXT NOT NULL,
      prize_id TEXT,
      prize_name TEXT NOT NULL DEFAULT '',
      invite_code TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_draw_logs_user_cycle ON draw_logs(discord_id, cycle_key);
    CREATE INDEX IF NOT EXISTS idx_draw_logs_created ON draw_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
  `);
}

function initDefaultSettings(ctx) {
  const defaults = {
    site_title: '🌮 塔可模型盲盒抽奖站',
    site_subtitle: 'Discord 登录后抽取专属邀请码 · 凭邀请码前往兑换站领取模型 API Key',
    claim_title: '🔑 塔可邀请码兑换站',
    claim_subtitle: '输入抽奖获得的邀请码，立即核验并领取你的专属模型 API Key',
    announcement: '所有奖池均与实时 Key 库存绑定，抽中即刻锁库不超发，领走后可在塔可小锅饭实时查余量。',
    draw_public_url: `http://127.0.0.1:${ctx.config.drawPort}`,
    claim_public_url: `http://127.0.0.1:${ctx.config.claimPort}`,
    api_base_url: 'https://api.your-domain.com/v1',
    quota_portal_base_url: 'https://api.your-domain.com',
    lottery_enabled: 'true',
    daily_draw_limit: '1',
    total_draw_limit: '0',
    max_wins_per_user: '0',
    reset_hour_bjt: '16',
    invite_code_prefix: 'TACO',
    invite_ttl_hours: '0',
    miss_weight: '0',
    miss_message: '差一点就抽中啦，下个周期再来试试手气！',
    require_discord_login: 'true',
    claim_require_discord: 'false',
    discord_client_id: '',
    discord_client_secret: '',
    discord_required_guild_id: '',
    discord_min_account_age_days: '7',
    discord_proxy_url: '',
    dev_mock_login_enabled: 'false',
  };

  const insertStmt = ctx.db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)');
  for (const [k, v] of Object.entries(defaults)) {
    insertStmt.run(k, String(v));
  }

  // 首次启动初始化随机管理员密码与直推 API Token
  const existingPwd = ctx.getSetting('admin_password_hash');
  const existingToken = ctx.getSetting('admin_api_token');
  let generatedPassword = null;
  let generatedToken = null;

  if (!existingPwd) {
    generatedPassword = ctx.config.initialAdminPassword || `taco-${crypto.randomBytes(6).toString('hex')}`;
    ctx.setSetting('admin_password_hash', hashPassword(generatedPassword));
  }
  if (!existingToken) {
    generatedToken = ctx.config.initialAdminToken || `taco_adm_${randomToken(20)}`;
    ctx.setSetting('admin_api_token', generatedToken);
  }

  if (generatedPassword || generatedToken) {
    ctx.initialCredentialsCreated = {
      adminPassword: generatedPassword,
      adminApiToken: generatedToken || ctx.getSetting('admin_api_token'),
    };
    try {
      const credPath = path.join(ctx.config.dataDir, 'admin-credentials.txt');
      const lines = [
        '=== 塔可抽奖站 首次初始化凭据 ===',
        `管理后台地址: http://${ctx.config.adminHost}:${ctx.config.adminPort}`,
        `管理员密码: ${generatedPassword || '(已存在，未变更)'}`,
        `塔可小锅饭直推 Token: ${generatedToken || ctx.getSetting('admin_api_token')}`,
        `生成时间: ${new Date().toISOString()}`,
        '（登录后台后可随时修改密码或轮换 Token）',
      ];
      fs.writeFileSync(credPath, lines.join('\n') + '\n', 'utf8');
    } catch {
      // 忽略只读目录导致的写入失败
    }
  }
}

module.exports = {
  ALLOWED_SETTING_KEYS,
  initSchema,
  ensureColumn,
  initDefaultSettings,
  generateInviteCode,
  getCurrentCycleKey,
  getNextResetTimestamp,
  maskUsername,
  parseRawKeysInput,
  formatPrizeRow,
};
