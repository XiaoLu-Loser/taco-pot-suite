'use strict';

/**
 * 模块职责：多模型奖池房间仓储，提供房间查询、路由解析、新建、编辑（含身份组门槛与每周期可中奖次数上限）、
 *          独立开关入池与安全删除，并聚合每个房间的实时入池人数、已开轮次数及当前用户的参与/周期中奖/身份组状态。
 * 依赖关系：依赖 ./schema（DEFAULT_ROOM_ID, parseRoleIdList, sanitizeRoomSlug, getCurrentCycleWindow）。
 * 核心导出：{ createRoomRepo }
 */

const { DEFAULT_ROOM_ID, parseRoleIdList, sanitizeRoomSlug, getCurrentCycleWindow } = require('./schema');

function mapRoomRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    modelTag: r.model_tag || '',
    badge: r.badge || '🎯',
    accentColor: r.accent_color || '#f59e0b',
    description: r.description || '',
    announcement: r.announcement || '',
    requiredRoleIds: parseRoleIdList(r.required_role_ids || ''),
    requiredAllRoleIds: parseRoleIdList(r.required_all_role_ids || ''),
    requiredRoleLabel: r.required_role_label || '',
    maxWinsPerCycle: Math.max(1, Math.min(99, Math.floor(Number(r.max_wins_per_cycle) || 1))),
    entryOpen: Boolean(r.entry_open),
    sortOrder: Number(r.sort_order || 0),
    enabled: Boolean(r.enabled),
    createdAt: Number(r.created_at || 0),
  };
}

function createRoomRepo({ db, runTransaction, getRoleEligibilityForUser }) {
  function getRoom(idOrSlug) {
    const key = String(idOrSlug || '').trim();
    if (!key) return null;
    const row = db
      .prepare('SELECT * FROM rooms WHERE id = ? OR lower(slug) = lower(?) LIMIT 1')
      .get(key, key);
    return mapRoomRow(row);
  }

  function resolveRoom(idOrSlug, { fallbackToDefault = true } = {}) {
    const key = String(idOrSlug || '').trim();
    if (key) {
      const direct = getRoom(key);
      if (direct) return direct;
      if (!fallbackToDefault) return null;
    }
    const def = getRoom(DEFAULT_ROOM_ID);
    if (def && def.enabled) return def;
    const firstEnabled = db
      .prepare('SELECT * FROM rooms WHERE enabled = 1 ORDER BY sort_order ASC, created_at ASC LIMIT 1')
      .get();
    if (firstEnabled) return mapRoomRow(firstEnabled);
    const anyRow = db.prepare('SELECT * FROM rooms ORDER BY sort_order ASC, created_at ASC LIMIT 1').get();
    return mapRoomRow(anyRow);
  }

  function hasAnyRoomRoleRequirement() {
    const row = db
      .prepare("SELECT 1 AS hit FROM rooms WHERE enabled = 1 AND (TRIM(required_role_ids) != '' OR TRIM(required_all_role_ids) != '') LIMIT 1")
      .get();
    return Boolean(row && row.hit);
  }

  function getRoomMap() {
    const map = new Map();
    for (const r of db.prepare('SELECT * FROM rooms').all()) {
      map.set(r.id, mapRoomRow(r));
    }
    return map;
  }

  function listRooms({ includeDisabled = false, userId = '', now = Date.now() } = {}) {
    const rows = includeDisabled
      ? db.prepare('SELECT * FROM rooms ORDER BY sort_order ASC, created_at ASC').all()
      : db.prepare('SELECT * FROM rooms WHERE enabled = 1 ORDER BY sort_order ASC, created_at ASC').all();

    const poolCounts = new Map();
    for (const c of db
      .prepare(
        `SELECT p.room_id, COUNT(*) AS cnt
         FROM participants p
         JOIN discord_users u ON u.discord_id = p.discord_id
         WHERE u.banned = 0
         GROUP BY p.room_id`,
      )
      .all()) {
      poolCounts.set(String(c.room_id), Number(c.cnt || 0));
    }

    const roundCounts = new Map();
    for (const c of db.prepare('SELECT room_id, COUNT(*) AS cnt FROM rounds WHERE reveal_at <= ? GROUP BY room_id').all(now)) {
      roundCounts.set(String(c.room_id), Number(c.cnt || 0));
    }

    const joinedRooms = new Set();
    const wonCountsByRoom = new Map();
    if (userId) {
      const uid = String(userId);
      for (const jr of db.prepare('SELECT room_id FROM participants WHERE discord_id = ?').all(uid)) {
        joinedRooms.add(String(jr.room_id));
      }
      const { startAt } = getCurrentCycleWindow(now);
      for (const wr of db
        .prepare('SELECT room_id, COUNT(*) AS cnt FROM round_winners WHERE discord_id = ? AND won_at >= ? AND won_at <= ? GROUP BY room_id')
        .all(uid, startAt, now)) {
        wonCountsByRoom.set(String(wr.room_id), Number(wr.cnt || 0));
      }
    }

    return rows.map((r) => {
      const m = mapRoomRow(r);
      const isJoined = userId ? joinedRooms.has(m.id) : false;
      const winCnt = userId ? (wonCountsByRoom.get(m.id) || 0) : 0;
      const isWon = userId ? winCnt >= m.maxWinsPerCycle : false;
      const roleErr = userId && getRoleEligibilityForUser ? getRoleEligibilityForUser(userId, m) : '';
      return {
        ...m,
        participantCount: poolCounts.get(m.id) || 0,
        roundCount: roundCounts.get(m.id) || 0,
        joined: isJoined,
        wonThisCycle: isWon,
        cycleWinCount: winCnt,
        userJoined: isJoined,
        userWonThisCycle: isWon,
        roleEligible: userId ? !roleErr : true,
        roleEligibilityError: roleErr,
      };
    });
  }

  function createRoom({
    slug,
    name,
    modelTag = '',
    badge = '🎯',
    accentColor = '#f59e0b',
    description = '',
    announcement = '',
    requiredRoleIds = '',
    requiredAllRoleIds = '',
    requiredRoleLabel = '',
    maxWinsPerCycle = 1,
    entryOpen = true,
    sortOrder,
    enabled = true,
  } = {}) {
    const cleanName = String(name || '').trim().slice(0, 60);
    if (!cleanName) throw new Error('房间名称不能为空');
    const cleanSlug = sanitizeRoomSlug(slug || modelTag || cleanName, 'pool');
    const existing = getRoom(cleanSlug);
    if (existing) throw new Error(`房间标识「${cleanSlug}」已存在，请换一个名称或标识`);

    const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS mx FROM rooms').get();
    const orderVal = Number.isFinite(Number(sortOrder)) ? Math.floor(Number(sortOrder)) : Number(maxSort.mx || 0) + 10;
    const roleIdsStr = parseRoleIdList(requiredRoleIds).join(',');
    const allRoleIdsStr = parseRoleIdList(requiredAllRoleIds).join(',');
    const roleLabelStr = String(requiredRoleLabel || '').trim().slice(0, 120);
    const maxWins = Math.max(1, Math.min(99, Math.floor(Number(maxWinsPerCycle) || 1)));
    const now = Date.now();
    const id = cleanSlug;

    db.prepare(
      `INSERT INTO rooms(
         id, slug, name, model_tag, badge, accent_color, description, announcement,
         required_role_ids, required_all_role_ids, required_role_label, max_wins_per_cycle,
         entry_open, sort_order, enabled, created_at
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      cleanSlug,
      cleanName,
      String(modelTag || cleanSlug.toUpperCase()).trim().slice(0, 24),
      String(badge || '🎯').trim().slice(0, 8) || '🎯',
      /^#[0-9a-fA-F]{3,8}$/.test(String(accentColor || '').trim()) ? String(accentColor).trim() : '#f59e0b',
      String(description || '').trim().slice(0, 180),
      String(announcement || '').trim().slice(0, 240),
      roleIdsStr,
      allRoleIdsStr,
      roleLabelStr,
      maxWins,
      entryOpen ? 1 : 0,
      orderVal,
      enabled ? 1 : 0,
      now,
    );
    return getRoom(id);
  }

  function updateRoom(idOrSlug, patch = {}) {
    const cur = getRoom(idOrSlug);
    if (!cur) throw new Error('目标房间不存在');
    const nextName = patch.name !== undefined ? String(patch.name || '').trim().slice(0, 60) : cur.name;
    if (!nextName) throw new Error('房间名称不能为空');
    const nextModelTag = patch.modelTag !== undefined ? String(patch.modelTag || '').trim().slice(0, 24) : cur.modelTag;
    const nextBadge = patch.badge !== undefined ? (String(patch.badge || '').trim().slice(0, 8) || '🎯') : cur.badge;
    const rawColor = patch.accentColor !== undefined ? String(patch.accentColor || '').trim() : cur.accentColor;
    const nextColor = /^#[0-9a-fA-F]{3,8}$/.test(rawColor) ? rawColor : cur.accentColor;
    const nextDesc = patch.description !== undefined ? String(patch.description || '').trim().slice(0, 180) : cur.description;
    const nextAnn = patch.announcement !== undefined ? String(patch.announcement || '').trim().slice(0, 240) : cur.announcement;
    const nextRoleIds = patch.requiredRoleIds !== undefined
      ? parseRoleIdList(patch.requiredRoleIds).join(',')
      : (cur.requiredRoleIds || []).join(',');
    const nextAllRoleIds = patch.requiredAllRoleIds !== undefined
      ? parseRoleIdList(patch.requiredAllRoleIds).join(',')
      : (cur.requiredAllRoleIds || []).join(',');
    const nextRoleLabel = patch.requiredRoleLabel !== undefined
      ? String(patch.requiredRoleLabel || '').trim().slice(0, 120)
      : (cur.requiredRoleLabel || '');
    const nextMaxWins = patch.maxWinsPerCycle !== undefined && Number.isFinite(Number(patch.maxWinsPerCycle))
      ? Math.max(1, Math.min(99, Math.floor(Number(patch.maxWinsPerCycle))))
      : cur.maxWinsPerCycle;
    const nextEntryOpen = patch.entryOpen !== undefined ? (patch.entryOpen ? 1 : 0) : (cur.entryOpen ? 1 : 0);
    const nextSort = patch.sortOrder !== undefined && Number.isFinite(Number(patch.sortOrder))
      ? Math.floor(Number(patch.sortOrder))
      : cur.sortOrder;
    const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (cur.enabled ? 1 : 0);

    if (!nextEnabled && cur.enabled) {
      const enabledCount = db.prepare('SELECT COUNT(*) AS cnt FROM rooms WHERE enabled = 1').get();
      if (Number(enabledCount.cnt || 0) <= 1) {
        throw new Error('至少需要保留 1 个启用中的奖池房间');
      }
    }

    db.prepare(
      `UPDATE rooms
       SET name = ?, model_tag = ?, badge = ?, accent_color = ?, description = ?,
           announcement = ?, required_role_ids = ?, required_all_role_ids = ?, required_role_label = ?,
           max_wins_per_cycle = ?, entry_open = ?, sort_order = ?, enabled = ?
       WHERE id = ?`,
    ).run(
      nextName,
      nextModelTag,
      nextBadge,
      nextColor,
      nextDesc,
      nextAnn,
      nextRoleIds,
      nextAllRoleIds,
      nextRoleLabel,
      nextMaxWins,
      nextEntryOpen,
      nextSort,
      nextEnabled,
      cur.id,
    );
    return getRoom(cur.id);
  }

  function deleteRoom(idOrSlug) {
    const cur = getRoom(idOrSlug);
    if (!cur) throw new Error('目标房间不存在');
    const total = db.prepare('SELECT COUNT(*) AS cnt FROM rooms').get();
    if (Number(total.cnt || 0) <= 1) {
      throw new Error('至少需要保留 1 个奖池房间，无法全部删除');
    }
    runTransaction(() => {
      db.prepare('DELETE FROM participants WHERE room_id = ?').run(cur.id);
      db.prepare('DELETE FROM chat_messages WHERE room_id = ?').run(cur.id);
      db.prepare("UPDATE pending_packs SET room_id = '' WHERE room_id = ?").run(cur.id);
      db.prepare('DELETE FROM rooms WHERE id = ?').run(cur.id);
    });
    return true;
  }

  return {
    getRoom,
    resolveRoom,
    hasAnyRoomRoleRequirement,
    getRoomMap,
    listRooms,
    createRoom,
    updateRoom,
    deleteRoom,
  };
}

module.exports = { createRoomRepo };
