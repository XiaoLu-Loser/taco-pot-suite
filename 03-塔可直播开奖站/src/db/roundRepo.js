'use strict';

/**
 * 模块职责：聊天室消息读写、待抽礼盒队列管理（对接塔可小锅饭，含常驻专场自动路由）、原子开奖引擎
 *          （executeLiveDraw，支持老虎机/聚光灯/炸金花）、公开开奖记录（防剧透过滤）、个人私密奖励查询与轮次重置。
 * 依赖关系：依赖 Node.js 内置 crypto、../core/httpUtils（randomToken）、
 *          ../core/zhajinhua（buildZhajinhuaShowdown）、./schema（DEFAULT_ROOM_ID, inferRoomIdFromLabel）；
 *          通过工厂注入 db、runTransaction、listParticipants、resolveRoom、getRoomMap 与 listRooms。
 * 核心导出：{ createRoundRepo }
 */

const crypto = require('node:crypto');
const { randomToken } = require('../core/httpUtils');
const { buildZhajinhuaShowdown } = require('../core/zhajinhua');
const { DEFAULT_ROOM_ID, inferRoomIdFromLabel } = require('./schema');

function createRoundRepo({ db, runTransaction, listParticipants, resolveRoom, getRoomMap, listRooms }) {
  function targetRoomOf(roomId) {
    return resolveRoom ? resolveRoom(roomId) : null;
  }

  // ---- 聊天室消息 ----

  function addChatMessage({ roomId = DEFAULT_ROOM_ID, kind = 'USER', discordId = '', displayName, avatar = '', content }) {
    const clean = String(content || '').trim().slice(0, 300);
    if (!clean) throw new Error('消息不能为空');
    const room = targetRoomOf(roomId);
    const rid = room ? room.id : DEFAULT_ROOM_ID;
    const msg = {
      id: `msg_${randomToken(9)}`,
      roomId: rid,
      kind,
      discordId: String(discordId || ''),
      displayName: String(displayName || '系统').slice(0, 48),
      avatar: String(avatar || ''),
      content: clean,
      createdAt: Date.now(),
    };
    db.prepare(
      `INSERT INTO chat_messages(id, room_id, kind, discord_id, display_name, avatar, content, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(msg.id, msg.roomId, msg.kind, msg.discordId, msg.displayName, msg.avatar, msg.content, msg.createdAt);
    return msg;
  }

  function listChatMessages(limit = 80, roomId = DEFAULT_ROOM_ID) {
    const room = targetRoomOf(roomId);
    const rid = room ? room.id : DEFAULT_ROOM_ID;
    const rows = db
      .prepare('SELECT * FROM chat_messages WHERE room_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(rid, Math.min(200, Math.max(1, Number(limit) || 80)));
    return rows.reverse().map((r) => ({
      id: r.id,
      roomId: r.room_id || rid,
      kind: r.kind,
      discordId: r.discord_id,
      displayName: r.display_name,
      avatar: r.avatar,
      content: r.content,
      createdAt: r.created_at,
    }));
  }

  function deleteChatMessage(id) {
    const row = db.prepare('SELECT room_id FROM chat_messages WHERE id = ?').get(String(id));
    db.prepare('DELETE FROM chat_messages WHERE id = ?').run(String(id));
    return row ? (row.room_id || DEFAULT_ROOM_ID) : '';
  }

  function clearChatMessages(roomId = '') {
    if (roomId && roomId !== 'ALL') {
      const room = targetRoomOf(roomId);
      db.prepare('DELETE FROM chat_messages WHERE room_id = ?').run(room ? room.id : DEFAULT_ROOM_ID);
    } else {
      db.prepare('DELETE FROM chat_messages').run();
    }
    return true;
  }

  // ---- 原子开奖引擎与中奖记录 ----

  function executeLiveDraw({
    roomId = DEFAULT_ROOM_ID,
    prizeName,
    prizeDesc = '',
    winnerCount = 1,
    animationMode = 'SLOT',
    animDurationMs = 7000,
    countdownMs = 3000,
    privateRewards = [],
  }) {
    const cleanPrize = String(prizeName || '').trim();
    if (!cleanPrize) throw new Error('请填写本轮奖品名称');
    const room = resolveRoom(roomId, { fallbackToDefault: !roomId });
    if (!room) throw new Error('目标抽奖房间不存在');
    const mode =
      animationMode === 'SPOTLIGHT'
        ? 'SPOTLIGHT'
        : animationMode === 'ZHAJINHUA'
          ? 'ZHAJINHUA'
          : 'SLOT';
    const durMs = Math.max(3000, Math.min(15000, Math.floor(Number(animDurationMs) || 7000)));
    const cdMs = Math.max(0, Math.min(5000, Math.floor(Number(countdownMs) ?? 3000)));
    const countReq = Math.max(1, Math.min(50, Math.floor(Number(winnerCount) || 1)));
    const excludeCycleWinners = true;

    const rewardList = Array.isArray(privateRewards)
      ? privateRewards.map((x) => String(x || '').trim()).filter(Boolean)
      : String(privateRewards || '')
          .split(/\r?\n/)
          .map((x) => x.trim())
          .filter(Boolean);

    return runTransaction(() => {
      const now = Date.now();
      const allParticipants = listParticipants({ roomId: room.id, includeUnrevealed: true, now });
      const candidates = excludeCycleWinners
        ? allParticipants.filter((p) => !p.hasWonBefore)
        : allParticipants;

      if (candidates.length === 0) {
        const capDesc = room.maxWinsPerCycle > 1 ? `均已达到本周期 ${room.maxWinsPerCycle} 次中奖上限` : '均已中过奖';
        throw new Error(
          allParticipants.length === 0
            ? `「${room.name}」抽奖池里还没有人加入，请等待成员入池`
            : `「${room.name}」当前奖池成员在本周期（每日 16:00 BJT 刷新）${capDesc}，无剩余可抽候选人`,
        );
      }

      const pickCount = Math.min(countReq, candidates.length);
      const poolCopy = [...candidates];
      const winners = [];
      for (let i = 0; i < pickCount; i++) {
        const idx = crypto.randomInt(i, poolCopy.length);
        const tmp = poolCopy[i];
        poolCopy[i] = poolCopy[idx];
        poolCopy[idx] = tmp;
        winners.push(poolCopy[i]);
      }

      const prevRound = db.prepare('SELECT COALESCE(MAX(round_no), 0) AS max_no FROM rounds WHERE room_id = ?').get(room.id);
      const roundNo = Number(prevRound.max_no || 0) + 1;
      const roundId = `rnd_${randomToken(9)}`;
      const startedAt = Date.now();
      const revealAt = startedAt + cdMs + durMs;

      db.prepare(
        `INSERT INTO rounds(id, room_id, round_no, prize_name, prize_desc, winner_count, animation_mode, anim_duration_ms, pool_count, started_at, reveal_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        roundId,
        room.id,
        roundNo,
        cleanPrize,
        String(prizeDesc || '').trim(),
        winners.length,
        mode,
        durMs,
        candidates.length,
        startedAt,
        revealAt,
      );

      const insertWinner = db.prepare(
        `INSERT INTO round_winners(id, room_id, round_id, round_no, prize_name, discord_id, display_name, username, avatar, private_reward, won_at)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      const publicWinners = [];
      const privateWinnerRewards = {};
      winners.forEach((w, i) => {
        const reward = rewardList[i] || '';
        insertWinner.run(
          `win_${randomToken(9)}`,
          room.id,
          roundId,
          roundNo,
          cleanPrize,
          w.discordId,
          w.displayName,
          w.username,
          w.avatar,
          reward,
          revealAt,
        );
        publicWinners.push({
          discordId: w.discordId,
          displayName: w.displayName,
          username: w.username,
          avatar: w.avatar,
          hasPrivateReward: Boolean(reward),
        });
        if (reward) {
          privateWinnerRewards[w.discordId] = reward;
        }
      });

      const zhajinhua = mode === 'ZHAJINHUA' ? buildZhajinhuaShowdown(candidates, winners) : null;

      return {
        roomId: room.id,
        roomName: room.name,
        roomBadge: room.badge,
        roomModelTag: room.modelTag,
        roundId,
        roundNo,
        prizeName: cleanPrize,
        prizeDesc: String(prizeDesc || '').trim(),
        animationMode: mode,
        countdownMs: cdMs,
        animDurationMs: durMs,
        startedAt,
        revealAt,
        poolSnapshot: candidates.map((c) => ({
          discordId: c.discordId,
          displayName: c.displayName,
          avatar: c.avatar,
        })),
        winners: publicWinners,
        zhajinhua,
        privateWinnerRewards,
      };
    });
  }

  function listRoundsPublic(limit = 30, roomId = DEFAULT_ROOM_ID) {
    const now = Date.now();
    const lim = Math.min(100, Math.max(1, Number(limit) || 30));
    const roomMap = getRoomMap ? getRoomMap() : new Map();
    const rounds = roomId && roomId !== 'ALL'
      ? db
          .prepare('SELECT * FROM rounds WHERE room_id = ? AND reveal_at <= ? ORDER BY round_no DESC LIMIT ?')
          .all((targetRoomOf(roomId)?.id) || DEFAULT_ROOM_ID, now, lim)
      : db.prepare('SELECT * FROM rounds WHERE reveal_at <= ? ORDER BY started_at DESC LIMIT ?').all(now, lim);
    const winStmt = db.prepare(
      'SELECT discord_id, display_name, username, avatar, private_reward FROM round_winners WHERE round_id = ?',
    );
    return rounds.map((r) => {
      const rm = roomMap.get(r.room_id);
      return {
        id: r.id,
        roomId: r.room_id || DEFAULT_ROOM_ID,
        roomName: rm ? rm.name : (r.room_id || DEFAULT_ROOM_ID),
        roomBadge: rm ? rm.badge : '🎯',
        roundNo: r.round_no,
        prizeName: r.prize_name,
        prizeDesc: r.prize_desc,
        winnerCount: r.winner_count,
        animationMode: r.animation_mode,
        poolCount: r.pool_count,
        startedAt: r.started_at,
        revealAt: r.reveal_at,
        winners: winStmt.all(r.id).map((w) => ({
          discordId: w.discord_id,
          displayName: w.display_name,
          username: w.username,
          avatar: w.avatar,
          hasPrivateReward: Boolean(w.private_reward),
        })),
      };
    });
  }

  function listRoundsWithRewards(limit = 50, roomId = 'ALL') {
    const lim = Math.min(100, Math.max(1, Number(limit) || 50));
    const roomMap = getRoomMap ? getRoomMap() : new Map();
    const rounds = roomId && roomId !== 'ALL'
      ? db
          .prepare('SELECT * FROM rounds WHERE room_id = ? ORDER BY round_no DESC LIMIT ?')
          .all((targetRoomOf(roomId)?.id) || DEFAULT_ROOM_ID, lim)
      : db.prepare('SELECT * FROM rounds ORDER BY started_at DESC LIMIT ?').all(lim);
    const winStmt = db.prepare(
      'SELECT discord_id, display_name, username, avatar, private_reward, won_at FROM round_winners WHERE round_id = ?',
    );
    return rounds.map((r) => {
      const rm = roomMap.get(r.room_id);
      return {
        id: r.id,
        roomId: r.room_id || DEFAULT_ROOM_ID,
        roomName: rm ? rm.name : (r.room_id || DEFAULT_ROOM_ID),
        roomBadge: rm ? rm.badge : '🎯',
        roundNo: r.round_no,
        prizeName: r.prize_name,
        prizeDesc: r.prize_desc,
        winnerCount: r.winner_count,
        animationMode: r.animation_mode,
        poolCount: r.pool_count,
        startedAt: r.started_at,
        revealAt: r.reveal_at,
        winners: winStmt.all(r.id).map((w) => ({
          discordId: w.discord_id,
          displayName: w.display_name,
          username: w.username,
          avatar: w.avatar,
          privateReward: w.private_reward,
          wonAt: w.won_at,
        })),
      };
    });
  }

  function listUserWins(discordId) {
    const now = Date.now();
    const roomMap = getRoomMap ? getRoomMap() : new Map();
    return db
      .prepare(
        `SELECT room_id, round_id, round_no, prize_name, private_reward, won_at
         FROM round_winners
         WHERE discord_id = ? AND won_at <= ?
         ORDER BY won_at DESC
         LIMIT 50`,
      )
      .all(String(discordId), now)
      .map((r) => {
        const rm = roomMap.get(r.room_id);
        return {
          roomId: r.room_id || DEFAULT_ROOM_ID,
          roomName: rm ? rm.name : (r.room_id || DEFAULT_ROOM_ID),
          roomBadge: rm ? rm.badge : '🎯',
          roundId: r.round_id,
          roundNo: r.round_no,
          prizeName: r.prize_name,
          privateReward: r.private_reward,
          wonAt: r.won_at,
        };
      });
  }

  function resetAllRounds(roomId = 'ALL') {
    runTransaction(() => {
      if (roomId && roomId !== 'ALL') {
        const room = targetRoomOf(roomId);
        const rid = room ? room.id : DEFAULT_ROOM_ID;
        db.prepare('DELETE FROM round_winners WHERE room_id = ?').run(rid);
        db.prepare('DELETE FROM rounds WHERE room_id = ?').run(rid);
      } else {
        db.prepare('DELETE FROM round_winners').run();
        db.prepare('DELETE FROM rounds').run();
      }
    });
    return true;
  }

  // ---- 待抽奖品包队列（塔可小锅饭直推） ----

  function createPendingPack({ roomId = '', prizeName, prizeDesc = '', rewards = [], source = 'taco-pot' }) {
    const cleanName = String(prizeName || '').trim();
    if (!cleanName) throw new Error('奖品包名称不能为空');
    const cleanRewards = (Array.isArray(rewards) ? rewards : String(rewards || '').split(/\r?\n/))
      .map((x) => String(x || '').trim())
      .filter(Boolean);
    if (cleanRewards.length === 0) throw new Error('至少需要 1 条奖励 Key');
    const allRooms = listRooms ? listRooms({ includeDisabled: true }) : [];
    const explicit = roomId ? resolveRoom(roomId, { fallbackToDefault: false }) : null;
    const targetRoomId = explicit ? explicit.id : inferRoomIdFromLabel(`${cleanName} ${prizeDesc}`, allRooms);
    const pack = {
      id: `pack_${randomToken(9)}`,
      roomId: targetRoomId,
      prizeName: cleanName.slice(0, 120),
      prizeDesc: String(prizeDesc || '').trim().slice(0, 240),
      rewards: cleanRewards,
      source: String(source || 'taco-pot').slice(0, 40),
      createdAt: Date.now(),
    };
    db.prepare(
      `INSERT INTO pending_packs(id, room_id, prize_name, prize_desc, rewards_json, source, created_at)
       VALUES(?, ?, ?, ?, ?, ?, ?)`,
    ).run(pack.id, pack.roomId, pack.prizeName, pack.prizeDesc, JSON.stringify(pack.rewards), pack.source, pack.createdAt);
    return pack;
  }

  function listPendingPacks() {
    return db
      .prepare('SELECT * FROM pending_packs ORDER BY created_at DESC LIMIT 50')
      .all()
      .map((r) => {
        let rewards = [];
        try { rewards = JSON.parse(r.rewards_json || '[]'); } catch {}
        return {
          id: r.id,
          roomId: r.room_id || '',
          prizeName: r.prize_name,
          prizeDesc: r.prize_desc,
          rewards: Array.isArray(rewards) ? rewards : [],
          source: r.source,
          createdAt: r.created_at,
        };
      });
  }

  function deletePendingPack(id) {
    db.prepare('DELETE FROM pending_packs WHERE id = ?').run(String(id));
    return true;
  }

  return {
    addChatMessage,
    listChatMessages,
    deleteChatMessage,
    clearChatMessages,
    executeLiveDraw,
    listRoundsPublic,
    listRoundsWithRewards,
    listUserWins,
    resetAllRounds,
    createPendingPack,
    listPendingPacks,
    deletePendingPack,
  };
}

module.exports = { createRoundRepo };
