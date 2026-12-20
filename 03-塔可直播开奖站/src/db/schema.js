'use strict';

/**
 * 模块职责：SQLite 建表 DDL、多房间复合主键零丢数据迁移、幂等增量字段迁移、默认 6 大专场房间与站点配置初始化，
 *          以及每日 16:00 BJT 开奖周期窗口计算、身份组列表解析与房间 slug / 奖品标签归属推断。
 * 依赖关系：依赖 Node.js 内置 fs、path 与 ../core/httpUtils 的 hashPassword、randomToken。
 * 核心导出：{ DEFAULT_ROOM_ID, DEFAULT_ROOMS, parseRoleIdList, parseUserRoles, sanitizeRoomSlug,
 *            inferRoomIdFromLabel, inferRoomIdFromText, getCurrentCycleWindow, ensureColumn, initSchema, initDefaults }
 */

const fs = require('node:fs');
const path = require('node:path');
const { hashPassword, randomToken } = require('../core/httpUtils');

const BJT_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 86_400_000;
const CYCLE_HOUR_BJT = 16;

function parseRoleIdList(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[\s,;，；\r\n]+/);
  return [...new Set(arr.map((x) => String(x || '').trim()).filter(Boolean))];
}

function parseUserRoles(user) {
  if (!user || !user.guild_roles_json) return [];
  try {
    const parsed = JSON.parse(user.guild_roles_json);
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : [];
  } catch {
    return [];
  }
}

const DEFAULT_ROOM_ID = '4c';
const DEFAULT_ROOMS = [
  {
    id: '4c',
    slug: '4c',
    name: '4C · Carbon 专场',
    modelTag: '4C',
    badge: '🔥',
    accentColor: '#f59e0b',
    description: 'Gemini 4 Carbon 高配模型专属开奖池',
    requiredRoleIds: '',
    requiredAllRoleIds: '',
    requiredRoleLabel: '',
    maxWinsPerCycle: 1,
    sortOrder: 10,
  },
  {
    id: '4n',
    slug: '4n',
    name: '4N · Neon 专场',
    modelTag: '4N',
    badge: '⚡',
    accentColor: '#38bdf8',
    description: 'Gemini 4 Neon 极速主力模型专属开奖池',
    requiredRoleIds: '',
    requiredAllRoleIds: '',
    requiredRoleLabel: '',
    maxWinsPerCycle: 1,
    sortOrder: 20,
  },
  {
    id: '4he',
    slug: '4he',
    name: '4He · Helium 专场',
    modelTag: '4He',
    badge: '✨',
    accentColor: '#a855f7',
    description: 'Gemini 4 Helium 轻盈满血模型专属开奖池',
    requiredRoleIds: '',
    requiredAllRoleIds: '',
    requiredRoleLabel: '',
    maxWinsPerCycle: 1,
    sortOrder: 30,
  },
  {
    id: '4h',
    slug: '4h',
    name: '4H · Hydrogen 专场',
    modelTag: '4H',
    badge: '💎',
    accentColor: '#10b981',
    description: 'Gemini 4 Hydrogen 专属开奖池',
    requiredRoleIds: '',
    requiredAllRoleIds: '',
    requiredRoleLabel: '',
    maxWinsPerCycle: 1,
    sortOrder: 40,
  },
  {
    id: 'wb',
    slug: 'wb',
    name: 'WorkBuddy 专场',
    modelTag: 'WB',
    badge: '🤖',
    accentColor: '#ec4899',
    description: 'WorkBuddy 全系模型专属开奖池',
    requiredRoleIds: '',
    requiredAllRoleIds: '',
    requiredRoleLabel: '',
    maxWinsPerCycle: 1,
    sortOrder: 50,
  },
  {
    id: 'resident',
    slug: 'resident',
    name: '常驻人员专场',
    modelTag: '常驻',
    badge: '👑',
    accentColor: '#eab308',
    description: '社区常驻成员专属开奖池（可在 /host 控场台按需配置 Discord 身份组门槛）',
    requiredRoleIds: '',
    requiredAllRoleIds: '',
    requiredRoleLabel: '',
    maxWinsPerCycle: 1,
    sortOrder: 60,
  },
];

function sanitizeRoomSlug(raw, fallbackPrefix = 'room') {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return clean || `${fallbackPrefix}-${randomToken(3).toLowerCase()}`;
}

function inferRoomIdFromLabel(label, roomsList = []) {
  const s = String(label || '').toLowerCase();
  if (!s || !Array.isArray(roomsList) || roomsList.length === 0) return '';
  const patterns = [
    { id: 'resident', re: /常驻|resident/i },
    { id: '4he', re: /\b4he\b|helium|gemini-helium/i },
    { id: '4c', re: /\b4c\b|carbon|gemini-4-carbon/i },
    { id: '4n', re: /\b4n\b|neon|gemini-4-neon/i },
    { id: '4h', re: /\b4h\b|hydrogen|gemini-4-hydrogen/i },
    { id: 'wb', re: /\bwb\b|workbuddy|claude|gpt-5/i },
  ];
  for (const p of patterns) {
    if (p.re.test(s)) {
      const hit = roomsList.find((r) => r.id === p.id || r.slug === p.id);
      if (hit) return hit.id;
    }
  }
  const exact = [...roomsList].sort((a, b) => (b.modelTag || b.slug).length - (a.modelTag || a.slug).length);
  for (const r of exact) {
    const tokens = [r.slug, r.modelTag]
      .map((t) => String(t || '').trim().toLowerCase())
      .filter((t) => t.length >= 2);
    for (const tk of tokens) {
      if (/^[a-z0-9_-]+$/i.test(tk)) {
        const esc = tk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, 'i').test(s)) return r.id;
      } else if (s.includes(tk)) {
        return r.id;
      }
    }
  }
  return '';
}

const inferRoomIdFromText = inferRoomIdFromLabel;

function getCurrentCycleWindow(now = Date.now()) {
  const bjtNow = now + BJT_OFFSET_MS;
  const bjtDayStartUtc = Math.floor(bjtNow / DAY_MS) * DAY_MS - BJT_OFFSET_MS;
  const todayResetAt = bjtDayStartUtc + CYCLE_HOUR_BJT * 3600 * 1000;
  const startAt = now >= todayResetAt ? todayResetAt : todayResetAt - DAY_MS;
  return { startAt, endAt: startAt + DAY_MS };
}

function ensureColumn(db, table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function initSchema(db, runTransaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      model_tag TEXT NOT NULL DEFAULT '',
      badge TEXT NOT NULL DEFAULT '🎯',
      accent_color TEXT NOT NULL DEFAULT '#f59e0b',
      description TEXT NOT NULL DEFAULT '',
      announcement TEXT NOT NULL DEFAULT '',
      required_role_ids TEXT NOT NULL DEFAULT '',
      required_all_role_ids TEXT NOT NULL DEFAULT '',
      required_role_label TEXT NOT NULL DEFAULT '',
      max_wins_per_cycle INTEGER NOT NULL DEFAULT 1,
      entry_open INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_rooms_sort ON rooms(sort_order ASC, created_at ASC);

    CREATE TABLE IF NOT EXISTS discord_users (
      discord_id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      global_name TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      account_created_at INTEGER NOT NULL,
      in_required_guild INTEGER NOT NULL DEFAULT 1,
      guild_roles_json TEXT NOT NULL DEFAULT '[]',
      guild_roles_guild_id TEXT NOT NULL DEFAULT '',
      guild_roles_synced_at INTEGER NOT NULL DEFAULT 0,
      muted INTEGER NOT NULL DEFAULT 0,
      banned INTEGER NOT NULL DEFAULT 0,
      first_login_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS participants (
      room_id TEXT NOT NULL DEFAULT '4c',
      discord_id TEXT NOT NULL REFERENCES discord_users(discord_id) ON DELETE CASCADE,
      joined_at INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (room_id, discord_id)
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL DEFAULT '4c',
      kind TEXT NOT NULL DEFAULT 'USER',
      discord_id TEXT NOT NULL DEFAULT '',
      display_name TEXT NOT NULL,
      avatar TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages(created_at DESC);

    CREATE TABLE IF NOT EXISTS rounds (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL DEFAULT '4c',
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
    CREATE INDEX IF NOT EXISTS idx_rounds_started ON rounds(started_at DESC);

    CREATE TABLE IF NOT EXISTS round_winners (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL DEFAULT '4c',
      round_id TEXT NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
      round_no INTEGER NOT NULL,
      prize_name TEXT NOT NULL,
      discord_id TEXT NOT NULL,
      display_name TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      avatar TEXT NOT NULL DEFAULT '',
      private_reward TEXT NOT NULL DEFAULT '',
      won_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_round_winners_round ON round_winners(round_id);
    CREATE INDEX IF NOT EXISTS idx_round_winners_user ON round_winners(discord_id, won_at DESC);

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      subject_id TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS pending_packs (
      id TEXT PRIMARY KEY,
      room_id TEXT NOT NULL DEFAULT '',
      prize_name TEXT NOT NULL,
      prize_desc TEXT NOT NULL DEFAULT '',
      rewards_json TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL DEFAULT 'taco-pot',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pending_packs_created ON pending_packs(created_at DESC);
  `);

  // 旧版单房间 participants（PK 为 discord_id）无损迁移至复合主键 (room_id, discord_id)
  const pCols = db.prepare('PRAGMA table_info(participants)').all().map((c) => c.name);
  if (pCols.length > 0 && !pCols.includes('room_id')) {
    ensureColumn(db, 'participants', 'note', "TEXT NOT NULL DEFAULT ''");
    const doMigrate = () => {
      db.exec(`
        CREATE TABLE participants_v2 (
          room_id TEXT NOT NULL DEFAULT '4c',
          discord_id TEXT NOT NULL REFERENCES discord_users(discord_id) ON DELETE CASCADE,
          joined_at INTEGER NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (room_id, discord_id)
        );
        INSERT INTO participants_v2(room_id, discord_id, joined_at, note)
        SELECT '4c', discord_id, joined_at, note FROM participants;
        DROP TABLE participants;
        ALTER TABLE participants_v2 RENAME TO participants;
      `);
    };
    if (runTransaction) runTransaction(doMigrate);
    else doMigrate();
  }

  // 既有数据库幂等增量字段迁移
  const migrations = [
    ['chat_messages', 'room_id', "TEXT NOT NULL DEFAULT '4c'"],
    ['rounds', 'room_id', "TEXT NOT NULL DEFAULT '4c'"],
    ['round_winners', 'room_id', "TEXT NOT NULL DEFAULT '4c'"],
    ['pending_packs', 'room_id', "TEXT NOT NULL DEFAULT ''"],
    ['rooms', 'required_role_ids', "TEXT NOT NULL DEFAULT ''"],
    ['rooms', 'required_all_role_ids', "TEXT NOT NULL DEFAULT ''"],
    ['rooms', 'required_role_label', "TEXT NOT NULL DEFAULT ''"],
    ['rooms', 'max_wins_per_cycle', 'INTEGER NOT NULL DEFAULT 1'],
    ['discord_users', 'guild_roles_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['discord_users', 'guild_roles_guild_id', "TEXT NOT NULL DEFAULT ''"],
    ['discord_users', 'guild_roles_synced_at', 'INTEGER NOT NULL DEFAULT 0'],
  ];

  for (const [table, col, def] of migrations) {
    ensureColumn(db, table, col, def);
  }

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_participants_room_joined ON participants(room_id, joined_at ASC);
    CREATE INDEX IF NOT EXISTS idx_participants_user ON participants(discord_id);
    CREATE INDEX IF NOT EXISTS idx_chat_room_created ON chat_messages(room_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_rounds_room_no ON rounds(room_id, round_no DESC);
    CREATE INDEX IF NOT EXISTS idx_round_winners_room_user ON round_winners(room_id, discord_id, won_at DESC);
  `);
}

function initDefaults(db, config, { getSetting, setSetting }) {
  const defaults = {
    room_title: '🌮 塔可现场直播开奖厅',
    room_subtitle: '多模型独立奖池 · Discord 登录后选择对应房间入池 · 全员同步动画揭晓',
    announcement: '欢迎进房！请先使用 Discord 登录并点击「加入抽奖池」，人齐后房主统一开奖！',
    public_url: `http://127.0.0.1:${config.port}`,
    entry_open: 'true',
    auto_join_on_login: 'true',
    chat_enabled: 'true',
    danmaku_enabled: 'true',
    exclude_previous_winners: 'true',
    discord_client_id: '',
    discord_client_secret: '',
    discord_required_guild_id: '',
    discord_role_guild_id: '',
    discord_min_account_age_days: '7',
    discord_proxy_url: '',
    host_discord_ids: '',
    dev_mock_enabled: 'false',
  };

  const stmt = db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)');
  for (const [k, v] of Object.entries(defaults)) {
    stmt.run(k, String(v));
  }

  // 首次启动初始化 4C / 4N / 4He / 4H / WorkBuddy / 常驻人员 6 大默认奖池房间
  const roomCount = db.prepare('SELECT COUNT(*) AS cnt FROM rooms').get();
  if (!roomCount || Number(roomCount.cnt) === 0) {
    const now = Date.now();
    const legacyEntryOpen = getSetting('entry_open', 'true') === 'true' ? 1 : 0;
    const insRoom = db.prepare(
      `INSERT OR IGNORE INTO rooms(
         id, slug, name, model_tag, badge, accent_color, description, announcement,
         required_role_ids, required_all_role_ids, required_role_label, max_wins_per_cycle,
         entry_open, sort_order, enabled, created_at
       ) VALUES(?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, 1, ?)`,
    );
    for (const r of DEFAULT_ROOMS) {
      insRoom.run(
        r.id,
        r.slug,
        r.name,
        r.modelTag,
        r.badge,
        r.accentColor,
        r.description,
        r.requiredRoleIds || '',
        r.requiredAllRoleIds || '',
        r.requiredRoleLabel || '',
        Math.max(1, Number(r.maxWinsPerCycle) || 1),
        r.id === DEFAULT_ROOM_ID ? legacyEntryOpen : 1,
        r.sortOrder,
        now,
      );
    }
    setSetting('resident_room_preset_v1', 'done');
  } else if (getSetting('resident_room_preset_v1', '') !== 'done') {
    // 既有 5 房数据库幂等补齐「常驻人员专场」房间（默认不限制身份组）
    const resident = DEFAULT_ROOMS.find((r) => r.id === 'resident');
    const exists = db.prepare('SELECT 1 AS hit FROM rooms WHERE id = ? OR lower(slug) = lower(?) LIMIT 1').get('resident', 'resident');
    if (resident && !exists) {
      const now = Date.now();
      db.prepare(
        `INSERT OR IGNORE INTO rooms(
           id, slug, name, model_tag, badge, accent_color, description, announcement,
           required_role_ids, required_all_role_ids, required_role_label, max_wins_per_cycle,
           entry_open, sort_order, enabled, created_at
         ) VALUES(?, ?, ?, ?, ?, ?, ?, '', '', '', '', 1, 1, ?, 1, ?)`,
      ).run(
        resident.id,
        resident.slug,
        resident.name,
        resident.modelTag,
        resident.badge,
        resident.accentColor,
        resident.description,
        resident.sortOrder,
        now,
      );
    }
    setSetting('resident_room_preset_v1', 'done');
  }

  if (!getSetting('host_password_hash')) {
    const pwd = config.initialHostPassword || 'change-me-please';
    setSetting('host_password_hash', hashPassword(pwd));
    try {
      const credPath = path.join(config.dataDir, 'host-credentials.txt');
      fs.writeFileSync(
        credPath,
        [
          '=== 塔可直播开奖站 房主凭据 ===',
          `开奖大厅: http://127.0.0.1:${config.port}/`,
          `房主控场台: http://127.0.0.1:${config.port}/host`,
          `房主密码: ${pwd}`,
          `初始化时间: ${new Date().toISOString()}`,
        ].join('\n') + '\n',
        'utf8',
      );
    } catch {}
  }
}

module.exports = {
  DEFAULT_ROOM_ID,
  DEFAULT_ROOMS,
  parseRoleIdList,
  parseUserRoles,
  sanitizeRoomSlug,
  inferRoomIdFromLabel,
  inferRoomIdFromText,
  getCurrentCycleWindow,
  ensureColumn,
  initSchema,
  initDefaults,
};
