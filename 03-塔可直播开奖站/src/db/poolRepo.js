'use strict';

/**
 * 模块职责：Discord 观众资料与身份组落库、账号资格与房间身份组门槛校验（单组 OR 与复合 (ALL) OR (ANY)）、
 *          每房间本周期可中奖次数上限判断、分房入池/退池、手动禁言/禁入黑名单、模拟测试成员及奖池查询。
 * 依赖关系：依赖 Node.js 内置 crypto 与 ./schema（DEFAULT_ROOM_ID, parseRoleIdList, parseUserRoles, getCurrentCycleWindow）；
 *          通过工厂注入 SQLite 实例、runTransaction、getSetting 与 resolveRoom。
 * 核心导出：{ createPoolRepo }
 */

const crypto = require('node:crypto');
const { DEFAULT_ROOM_ID, parseRoleIdList, parseUserRoles, getCurrentCycleWindow } = require('./schema');

function createPoolRepo({ db, runTransaction, getSetting, resolveRoom }) {
  function targetRoomIdOf(roomId) {
    const r = resolveRoom ? resolveRoom(roomId) : null;
    return r ? r.id : DEFAULT_ROOM_ID;
  }

  function getEffectiveRoleGuildId() {
    const explicit = getSetting('discord_role_guild_id', '').trim();
    if (explicit) return explicit;
    const reqList = getSetting('discord_required_guild_id', '')
      .split(/[\s,;]+/)
      .map((x) => x.trim())
      .filter(Boolean);
    return reqList[0] || '';
  }

  function getDiscordUser(discordId) {
    return db.prepare('SELECT * FROM discord_users WHERE discord_id = ?').get(String(discordId)) || null;
  }

  function upsertDiscordUser(profile) {
    const now = Date.now();
    const id = String(profile.id);
    const username = String(profile.username || id);
    const globalName = String(profile.globalName || profile.global_name || username);
    const avatar = String(profile.avatar || '');
    const accountCreatedAt = Number(profile.accountCreatedAt) || now;
    const inGuild = profile.inRequiredGuild ? 1 : 0;
    const rolesSynced = Boolean(profile.guildRolesSynced || Array.isArray(profile.guildRoles));
    const rolesJson = rolesSynced ? JSON.stringify(parseRoleIdList(profile.guildRoles || [])) : '[]';
    const rolesGuildId = rolesSynced
      ? String(profile.guildRolesGuildId || getEffectiveRoleGuildId() || '').trim()
      : '';
    const rolesSyncedAt = rolesSynced ? now : 0;

    db.prepare(
      `INSERT INTO discord_users(
         discord_id, username, global_name, avatar, account_created_at,
         in_required_guild, guild_roles_json, guild_roles_guild_id, guild_roles_synced_at,
         first_login_at, last_login_at
       ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(discord_id) DO UPDATE SET
         username = excluded.username,
         global_name = excluded.global_name,
         avatar = excluded.avatar,
         account_created_at = excluded.account_created_at,
         in_required_guild = excluded.in_required_guild,
         guild_roles_json = CASE WHEN excluded.guild_roles_synced_at > 0 THEN excluded.guild_roles_json ELSE discord_users.guild_roles_json END,
         guild_roles_guild_id = CASE WHEN excluded.guild_roles_synced_at > 0 THEN excluded.guild_roles_guild_id ELSE discord_users.guild_roles_guild_id END,
         guild_roles_synced_at = CASE WHEN excluded.guild_roles_synced_at > 0 THEN excluded.guild_roles_synced_at ELSE discord_users.guild_roles_synced_at END,
         last_login_at = excluded.last_login_at`,
    ).run(
      id,
      username,
      globalName,
      avatar,
      accountCreatedAt,
      inGuild,
      rolesJson,
      rolesGuildId,
      rolesSyncedAt,
      now,
      now,
    );

    return getDiscordUser(id);
  }

  function checkUserEligibility(user) {
    if (!user) return '请先登录 Discord 账号';
    if (user.banned) return '你已被房主限制参与本场活动';
    const minDays = Math.max(0, Number(getSetting('discord_min_account_age_days', '0')) || 0);
    const ageDays = Math.floor((Date.now() - user.account_created_at) / 86_400_000);
    if (minDays > 0 && ageDays < minDays) {
      return `Discord 账号需注册满 ${minDays} 天才可参与（当前约 ${Math.max(0, ageDays)} 天）`;
    }
    const reqGuild = getSetting('discord_required_guild_id', '').trim();
    if (reqGuild && !user.in_required_guild) {
      return '仅限指定 Discord 服务器成员参与，请先加入服务器后重新登录';
    }
    return '';
  }

  function checkRoomRoleEligibility(user, room) {
    const anyIds = room && Array.isArray(room.requiredRoleIds) ? room.requiredRoleIds : [];
    const allIds = room && Array.isArray(room.requiredAllRoleIds) ? room.requiredAllRoleIds : [];
    if (!room || (anyIds.length === 0 && allIds.length === 0)) {
      return '';
    }
    if (!user) return '请先登录 Discord 账号';
    const roleGuildId = getEffectiveRoleGuildId();
    const syncedAt = Number(user.guild_roles_synced_at || 0);
    const syncedGuild = String(user.guild_roles_guild_id || '').trim();
    if (!syncedAt || (roleGuildId && syncedGuild !== roleGuildId)) {
      return '尚未同步目标 Discord 服务器身份组，请点击右上角「退出」后重新 Discord 登录以刷新身份组权限';
    }
    const userRoleSet = new Set(parseUserRoles(user));
    const matchedAny = anyIds.length > 0 && anyIds.some((rid) => userRoleSet.has(String(rid)));
    const matchedAll = allIds.length > 0 && allIds.every((rid) => userRoleSet.has(String(rid)));
    if (!matchedAny && !matchedAll) {
      const label = room.requiredRoleLabel || '指定身份组';
      return `「${room.name}」仅限满足【${label}】条件的服务器成员参与（如刚获得身份组请退出重登刷新，或切换其他符合条件的房间）`;
    }
    return '';
  }

  function getUserCycleWinCount(discordId, { roomId = DEFAULT_ROOM_ID, includeUnrevealed = false, now = Date.now() } = {}) {
    const rid = targetRoomIdOf(roomId);
    const { startAt } = getCurrentCycleWindow(now);
    const row = includeUnrevealed
      ? db
          .prepare('SELECT COUNT(*) AS cnt FROM round_winners WHERE room_id = ? AND discord_id = ? AND won_at >= ?')
          .get(rid, String(discordId), startAt)
      : db
          .prepare('SELECT COUNT(*) AS cnt FROM round_winners WHERE room_id = ? AND discord_id = ? AND won_at >= ? AND won_at <= ?')
          .get(rid, String(discordId), startAt, now);
    return Number(row?.cnt || 0);
  }

  function hasWonInCurrentCycle(discordId, { roomId = DEFAULT_ROOM_ID, includeUnrevealed = false, now = Date.now() } = {}) {
    const room = resolveRoom ? resolveRoom(roomId) : null;
    const cap = room ? Math.max(1, Number(room.maxWinsPerCycle) || 1) : 1;
    return getUserCycleWinCount(discordId, { roomId: room ? room.id : DEFAULT_ROOM_ID, includeUnrevealed, now }) >= cap;
  }

  function joinPool(discordId, opts = {}) {
    const user = getDiscordUser(discordId);
    const err = checkUserEligibility(user);
    if (err) throw new Error(err);
    const room = resolveRoom(opts.roomId, { fallbackToDefault: !opts.roomId });
    if (!room || !room.enabled) {
      throw new Error('该抽奖房间暂未开放或已停用');
    }
    const roleErr = checkRoomRoleEligibility(user, room);
    if (roleErr) throw new Error(roleErr);
    if (hasWonInCurrentCycle(user.discord_id, { roomId: room.id, includeUnrevealed: false })) {
      const capText = room.maxWinsPerCycle > 1 ? `已中满 ${room.maxWinsPerCycle} 次` : '已中过奖';
      throw new Error(`你在「${room.name}」本周期（每日 16:00 BJT 刷新）${capText}，可前往其他模型房间继续抽，本房间下周期自动恢复`);
    }
    if (!opts.bypassEntryClosed && !room.entryOpen) {
      throw new Error(`房主已锁定「${room.name}」本轮名单，暂不可新加入`);
    }

    const existing = db
      .prepare('SELECT discord_id FROM participants WHERE room_id = ? AND discord_id = ?')
      .get(room.id, user.discord_id);
    if (existing) {
      return { alreadyJoined: true, user, roomId: room.id };
    }

    const now = Date.now();
    db.prepare('INSERT INTO participants(room_id, discord_id, joined_at, note) VALUES(?, ?, ?, ?)')
      .run(room.id, user.discord_id, now, '');
    return { alreadyJoined: false, user, roomId: room.id };
  }

  function leavePool(discordId, roomId = DEFAULT_ROOM_ID) {
    const room = resolveRoom(roomId);
    if (!room) throw new Error('目标房间不存在');
    if (!room.entryOpen) {
      throw new Error(`「${room.name}」当前名单已锁定`);
    }
    db.prepare('DELETE FROM participants WHERE room_id = ? AND discord_id = ?').run(room.id, String(discordId));
    return true;
  }

  function removeParticipant(discordId, roomId = '') {
    if (roomId) {
      const rid = targetRoomIdOf(roomId);
      db.prepare('DELETE FROM participants WHERE room_id = ? AND discord_id = ?').run(rid, String(discordId));
    } else {
      db.prepare('DELETE FROM participants WHERE discord_id = ?').run(String(discordId));
    }
    return true;
  }

  function removeParticipants(discordIds, roomId = '') {
    if (!Array.isArray(discordIds) || discordIds.length === 0) return 0;
    const rid = roomId ? targetRoomIdOf(roomId) : '';
    const stmt = rid
      ? db.prepare('DELETE FROM participants WHERE room_id = ? AND discord_id = ?')
      : db.prepare('DELETE FROM participants WHERE discord_id = ?');
    let removed = 0;
    runTransaction(() => {
      for (const id of discordIds) {
        const res = rid ? stmt.run(rid, String(id)) : stmt.run(String(id));
        removed += Number(res.changes || 0);
      }
    });
    return removed;
  }

  function clearParticipants(roomId = '') {
    if (roomId && roomId !== 'ALL') {
      const rid = targetRoomIdOf(roomId);
      db.prepare('DELETE FROM participants WHERE room_id = ?').run(rid);
    } else {
      db.prepare('DELETE FROM participants').run();
    }
    return true;
  }

  function setUserFlags(discordId, { muted, banned } = {}) {
    const u = getDiscordUser(discordId);
    if (!u) throw new Error('用户不存在');
    const nextMuted = muted !== undefined ? (muted ? 1 : 0) : u.muted;
    const nextBanned = banned !== undefined ? (banned ? 1 : 0) : u.banned;
    db.prepare('UPDATE discord_users SET muted = ?, banned = ? WHERE discord_id = ?').run(
      nextMuted,
      nextBanned,
      u.discord_id,
    );
    if (nextBanned) {
      db.prepare('DELETE FROM participants WHERE discord_id = ?').run(u.discord_id);
    }
    return getDiscordUser(u.discord_id);
  }

  function banDiscordId(discordId, displayName = '') {
    const id = String(discordId || '').trim();
    if (!id) throw new Error('请输入要禁止加入的 Discord ID');
    const now = Date.now();
    const existing = getDiscordUser(id);
    if (existing) {
      db.prepare('UPDATE discord_users SET banned = 1 WHERE discord_id = ?').run(id);
    } else {
      const label = String(displayName || '').trim() || `ID ${id}`;
      db.prepare(
        `INSERT INTO discord_users(
           discord_id, username, global_name, avatar, account_created_at,
           in_required_guild, muted, banned, first_login_at, last_login_at
         ) VALUES(?, ?, ?, ?, ?, 1, 0, 1, ?, ?)`,
      ).run(id, id, label, 'https://cdn.discordapp.com/embed/avatars/0.png', now, now, now);
    }
    db.prepare('DELETE FROM participants WHERE discord_id = ?').run(id);
    return getDiscordUser(id);
  }

  function unbanDiscordId(discordId) {
    const id = String(discordId || '').trim();
    if (!id) throw new Error('无效的 Discord ID');
    db.prepare('UPDATE discord_users SET banned = 0 WHERE discord_id = ?').run(id);
    return true;
  }

  function listBannedUsers() {
    return db
      .prepare('SELECT discord_id, username, global_name, avatar, last_login_at FROM discord_users WHERE banned = 1 ORDER BY last_login_at DESC')
      .all()
      .map((r) => ({
        discordId: r.discord_id,
        username: r.username,
        displayName: r.global_name || r.username,
        avatar: r.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png',
        updatedAt: r.last_login_at,
      }));
  }

  function listParticipants({ roomId = DEFAULT_ROOM_ID, includeUnrevealed = false, now = Date.now() } = {}) {
    const room = resolveRoom ? resolveRoom(roomId) : null;
    const rid = room ? room.id : DEFAULT_ROOM_ID;
    const maxWins = room ? Math.max(1, Number(room.maxWinsPerCycle) || 1) : 1;
    const { startAt } = getCurrentCycleWindow(now);
    const wonRows = includeUnrevealed
      ? db
          .prepare('SELECT discord_id, COUNT(*) AS cnt FROM round_winners WHERE room_id = ? AND won_at >= ? GROUP BY discord_id')
          .all(rid, startAt)
      : db
          .prepare('SELECT discord_id, COUNT(*) AS cnt FROM round_winners WHERE room_id = ? AND won_at >= ? AND won_at <= ? GROUP BY discord_id')
          .all(rid, startAt, now);
    const wonCountMap = new Map(wonRows.map((r) => [String(r.discord_id), Number(r.cnt || 0)]));
    const rows = db
      .prepare(
        `SELECT p.room_id, p.discord_id, p.joined_at, u.username, u.global_name, u.avatar, u.muted, u.banned
         FROM participants p
         JOIN discord_users u ON u.discord_id = p.discord_id
         WHERE p.room_id = ? AND u.banned = 0
         ORDER BY p.joined_at ASC`,
      )
      .all(rid);
    return rows.map((r) => {
      const winCnt = wonCountMap.get(String(r.discord_id)) || 0;
      return {
        roomId: r.room_id,
        discordId: r.discord_id,
        username: r.username,
        displayName: r.global_name || r.username,
        avatar: r.avatar,
        joinedAt: r.joined_at,
        muted: Boolean(r.muted),
        cycleWinCount: winCnt,
        hasWonBefore: winCnt >= maxWins,
      };
    });
  }

  function addMockParticipants(count = 12, roomId = DEFAULT_ROOM_ID) {
    const rid = targetRoomIdOf(roomId);
    const n = Math.max(1, Math.min(60, Math.floor(Number(count) || 12)));
    const names = [
      '欧皇小塔可', '碳原子4C', '霓虹夜猫', '赛博咸鱼', '星海旅人', '奶茶加冰',
      '凌晨三点睡', '摸鱼冠军', '非酋逆袭', '薯片终结者', '量子波动', '好运锦鲤',
      '烤肉真香', '云端漫步', '蓝莓芝士', '像素骑士', '抹茶拿铁', '闪电麦昆',
    ];
    const added = [];
    runTransaction(() => {
      const now = Date.now();
      for (let i = 0; i < n; i++) {
        const suffix = crypto.randomInt(1000, 9999);
        const id = `990000000000${Date.now().toString().slice(-4)}${String(i).padStart(2, '0')}`;
        const label = `${names[i % names.length]}_${suffix}`;
        const avatarIdx = i % 6;
        const user = upsertDiscordUser({
          id,
          username: `mock_${suffix}`,
          globalName: label,
          avatar: `https://cdn.discordapp.com/embed/avatars/${avatarIdx}.png`,
          accountCreatedAt: now - 180 * 86_400_000,
          inRequiredGuild: true,
        });
        db.prepare('INSERT OR IGNORE INTO participants(room_id, discord_id, joined_at, note) VALUES(?, ?, ?, ?)')
          .run(rid, user.discord_id, now + i, 'mock');
        added.push(user.discord_id);
      }
    });
    return added.length;
  }

  return {
    getEffectiveRoleGuildId,
    upsertDiscordUser,
    getDiscordUser,
    checkUserEligibility,
    checkRoomRoleEligibility,
    getUserCycleWinCount,
    hasWonInCurrentCycle,
    joinPool,
    leavePool,
    removeParticipant,
    removeParticipants,
    clearParticipants,
    setUserFlags,
    banDiscordId,
    unbanDiscordId,
    listBannedUsers,
    listParticipants,
    addMockParticipants,
  };
}

module.exports = { createPoolRepo };
