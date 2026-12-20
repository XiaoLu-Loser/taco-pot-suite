'use strict';

/**
 * 模块职责：主播控场台（/host 及 /api/host/*）HTTP 路由处理，覆盖控场台页面、房主鉴权、
 *          多房间奖池 CRUD（含身份组门槛与每周期中奖上限）、房间设置与密码修改、礼盒队列 CRUD（小锅饭直推）、
 *          分房同步开奖触发、手动成员禁言/封禁黑名单与分房聊天管理。
 * 依赖关系：依赖 ../core/httpUtils、../views/hostPage；通过工厂注入组合根上下文 ctx。
 * 核心导出：{ createHostRoutes }
 */

const {
  readJsonBody,
  sendJson,
  sendHtml,
  parseCookies,
  serializeCookie,
} = require('../core/httpUtils');
const { renderHostPage } = require('../views/hostPage');

function createHostRoutes(ctx) {
  const {
    db,
    sseHub,
    testConnectivity,
    HOST_COOKIE,
    DEFAULT_ROOM_ID,
    listEnrichedRooms,
    isHostAuthenticated,
    getRedirectOrigin,
    getActiveDraw,
    setActiveDraw,
    scheduleDrawReveal,
    clearActiveDraw,
    broadcastPoolUpdate,
    broadcastAllPoolsUpdate,
    broadcastRoomSettings,
    broadcastRoomsSummary,
  } = ctx;

  return async function handleHostRoute(req, res, { method, pathname, parsed, secure }) {
    if (method === 'GET' && (pathname === '/host' || pathname === '/host/')) {
      sendHtml(res, 200, renderHostPage());
      return true;
    }

    // ---- 房主登录 / 登出 ----
    if (method === 'POST' && pathname === '/api/host/login') {
      const body = await readJsonBody(req);
      if (!db.verifyHostPassword(body.password || '')) {
        sendJson(res, 401, { error: '房主密码错误' });
        return true;
      }
      const sess = db.createSession('HOST', 'host', 7 * 86400);
      sendJson(
        res,
        200,
        { ok: true },
        {
          'Set-Cookie': serializeCookie(HOST_COOKIE, sess.token, {
            maxAge: 7 * 86400,
            secure,
          }),
        },
      );
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/logout') {
      const cookies = parseCookies(req);
      if (cookies[HOST_COOKIE]) db.deleteSession(cookies[HOST_COOKIE]);
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': serializeCookie(HOST_COOKIE, '', { maxAge: 0, secure }) },
      );
      return true;
    }

    if (!pathname.startsWith('/api/host/')) return false;

    if (!isHostAuthenticated(req)) {
      sendJson(res, 401, { error: '请先登录房主控制台' });
      return true;
    }

    // ---- 控制台状态总览 ----
    if (method === 'GET' && pathname === '/api/host/state') {
      const reqOrigin = getRedirectOrigin(req);
      const reqRoomKey = (parsed.searchParams.get('room') || '').trim();
      const roundScope = (parsed.searchParams.get('roundScope') || 'ROOM').toUpperCase();
      const activeRoom = db.resolveRoom(reqRoomKey);
      const targetRoomId = activeRoom ? activeRoom.id : DEFAULT_ROOM_ID;
      const allRooms = listEnrichedRooms({ includeDisabled: true });
      const enrichedActiveRoom = allRooms.find((r) => r.id === targetRoomId) || activeRoom;
      sendJson(res, 200, {
        ok: true,
        serverTime: Date.now(),
        callbackUrl: `${reqOrigin}/auth/discord/callback`,
        presence: sseHub.getPresenceStats(targetRoomId),
        activeRoom: enrichedActiveRoom,
        rooms: allRooms,
        settings: db.getAllSettings(false),
        participants: db.listParticipants({ roomId: targetRoomId }),
        bannedUsers: db.listBannedUsers(),
        messages: db.listChatMessages(100, targetRoomId),
        rounds: db.listRoundsWithRewards(50, roundScope === 'ALL' ? 'ALL' : targetRoomId),
        pendingPacks: db.listPendingPacks(),
        activeDraw: getActiveDraw(targetRoomId),
      });
      return true;
    }

    // ---- 多房间奖池 CRUD ----
    if (method === 'GET' && pathname === '/api/host/rooms') {
      sendJson(res, 200, {
        ok: true,
        rooms: listEnrichedRooms({ includeDisabled: true }),
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/rooms') {
      const body = await readJsonBody(req);
      const created = db.createRoom({
        slug: body.slug,
        name: body.name,
        modelTag: body.modelTag,
        badge: body.badge,
        accentColor: body.accentColor,
        description: body.description,
        announcement: body.announcement,
        requiredRoleIds: body.requiredRoleIds,
        requiredAllRoleIds: body.requiredAllRoleIds,
        requiredRoleLabel: body.requiredRoleLabel,
        maxWinsPerCycle: body.maxWinsPerCycle,
        entryOpen: body.entryOpen !== false,
        sortOrder: body.sortOrder,
        enabled: body.enabled !== false,
      });
      broadcastRoomsSummary();
      sendJson(res, 200, {
        ok: true,
        room: created,
        rooms: listEnrichedRooms({ includeDisabled: true }),
      });
      return true;
    }

    if (method === 'PUT' && pathname.startsWith('/api/host/rooms/')) {
      const targetId = decodeURIComponent(pathname.slice('/api/host/rooms/'.length));
      const body = await readJsonBody(req);
      const updated = db.updateRoom(targetId, body);
      broadcastRoomSettings(updated.id);
      sendJson(res, 200, {
        ok: true,
        room: updated,
        rooms: listEnrichedRooms({ includeDisabled: true }),
      });
      return true;
    }

    if (method === 'DELETE' && pathname.startsWith('/api/host/rooms/')) {
      const targetId = decodeURIComponent(pathname.slice('/api/host/rooms/'.length));
      clearActiveDraw(targetId);
      db.deleteRoom(targetId);
      broadcastRoomsSummary();
      sendJson(res, 200, {
        ok: true,
        rooms: listEnrichedRooms({ includeDisabled: true }),
      });
      return true;
    }

    // ---- 待开奖礼盒队列（对接小锅饭直推） ----
    if (method === 'GET' && pathname === '/api/host/pending-packs') {
      sendJson(res, 200, { ok: true, packs: db.listPendingPacks() });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/pending-packs') {
      const body = await readJsonBody(req);
      const pack = db.createPendingPack({
        roomId: body.roomId || '',
        prizeName: body.prizeName,
        prizeDesc: body.prizeDesc,
        rewards: body.rewards,
        source: body.source || 'taco-pot',
      });
      const packs = db.listPendingPacks();
      sseHub.broadcastToHosts('host_packs_update', { packs, serverTime: Date.now() });
      sendJson(res, 200, { ok: true, pack, pendingCount: packs.length });
      return true;
    }

    if (method === 'DELETE' && pathname.startsWith('/api/host/pending-packs/')) {
      const packId = decodeURIComponent(pathname.slice('/api/host/pending-packs/'.length));
      db.deletePendingPack(packId);
      const packs = db.listPendingPacks();
      sseHub.broadcastToHosts('host_packs_update', { packs, serverTime: Date.now() });
      sendJson(res, 200, { ok: true, packs });
      return true;
    }

    // ---- 房间配置、房主密码、Discord 测试、公告广播 ----
    if (method === 'PUT' && pathname === '/api/host/settings') {
      const body = await readJsonBody(req);
      const updated = db.updateSettings(body);
      broadcastRoomSettings();
      sendJson(res, 200, { ok: true, settings: updated });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/password') {
      const body = await readJsonBody(req);
      if (!db.verifyHostPassword(body.oldPassword || '')) {
        sendJson(res, 400, { error: '原密码不正确' });
        return true;
      }
      db.changeHostPassword(body.newPassword);
      const sess = db.createSession('HOST', 'host', 7 * 86400);
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': serializeCookie(HOST_COOKIE, sess.token, { maxAge: 7 * 86400, secure }) },
      );
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/discord/test') {
      const body = await readJsonBody(req);
      const proxyUrl = body.proxyUrl !== undefined ? String(body.proxyUrl).trim() : db.getSetting('discord_proxy_url', '').trim();
      const result = await testConnectivity(proxyUrl);
      sendJson(res, 200, { ok: true, ...result });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/announce') {
      const body = await readJsonBody(req);
      const content = String(body.content || '').trim();
      if (!content) {
        sendJson(res, 400, { error: '内容不能为空' });
        return true;
      }
      const room = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      const targetRoomId = room ? room.id : DEFAULT_ROOM_ID;
      if (body.updateBanner) {
        if (body.roomId && room) {
          db.updateRoom(room.id, { announcement: content });
          broadcastRoomSettings(room.id);
        } else {
          db.updateSettings({ announcement: content });
          broadcastRoomSettings();
        }
      }
      const msg = db.addChatMessage({
        roomId: targetRoomId,
        kind: body.asSystem ? 'SYSTEM' : 'HOST',
        discordId: 'host',
        displayName: body.asSystem ? '📢 房主广播' : '👑 房主',
        content,
      });
      sseHub.broadcastToRoom(targetRoomId, 'chat_message', msg);
      sendJson(res, 200, { ok: true, message: msg });
      return true;
    }

    // ---- 发起分房全员同步开奖 ----
    if (method === 'POST' && pathname === '/api/host/draw') {
      const body = await readJsonBody(req);
      const room = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      if (!room) {
        sendJson(res, 404, { error: '目标抽奖房间不存在' });
        return true;
      }
      const currentDraw = getActiveDraw(room.id);
      if (currentDraw && !currentDraw.revealed && Date.now() < currentDraw.revealAt) {
        sendJson(res, 409, { error: `「${room.name}」当前有一轮开奖动画正在进行中，请等待本轮揭晓完成` });
        return true;
      }
      const draw = db.executeLiveDraw({
        roomId: room.id,
        prizeName: body.prizeName,
        prizeDesc: body.prizeDesc,
        winnerCount: body.winnerCount,
        animationMode: body.animationMode,
        animDurationMs: body.animDurationMs,
        countdownMs: body.countdownMs,
        excludePreviousWinners: body.excludePreviousWinners,
        privateRewards: body.privateRewards,
      });

      // 公开广播对象严格禁止携带 privateWinnerRewards
      const publicDraw = {
        roomId: draw.roomId,
        roomName: draw.roomName,
        roomBadge: draw.roomBadge,
        roomModelTag: draw.roomModelTag,
        roundId: draw.roundId,
        roundNo: draw.roundNo,
        prizeName: draw.prizeName,
        prizeDesc: draw.prizeDesc,
        animationMode: draw.animationMode,
        countdownMs: draw.countdownMs,
        animDurationMs: draw.animDurationMs,
        startedAt: draw.startedAt,
        revealAt: draw.revealAt,
        poolSnapshot: draw.poolSnapshot,
        winners: draw.winners,
        zhajinhua: draw.zhajinhua || null,
        revealed: false,
      };
      setActiveDraw(room.id, publicDraw);

      try {
        const startMsg = db.addChatMessage({
          roomId: room.id,
          kind: 'SYSTEM',
          displayName: '🎬 开奖启动',
          content: `【${room.name}】第 ${draw.roundNo} 轮【${draw.prizeName}】开始抽奖！（共 ${draw.poolSnapshot.length} 人参与，抽取 ${draw.winners.length} 名）`,
        });
        sseHub.broadcastToRoom(room.id, 'chat_message', startMsg);
      } catch {}

      if (body.consumePackId) {
        try {
          db.deletePendingPack(body.consumePackId);
          sseHub.broadcastToHosts('host_packs_update', { packs: db.listPendingPacks(), serverTime: Date.now() });
        } catch {}
      }

      sseHub.broadcastToRoom(room.id, 'draw_start', {
        draw: publicDraw,
        serverTime: Date.now(),
      });
      broadcastRoomsSummary();
      scheduleDrawReveal(publicDraw);

      sendJson(res, 200, {
        ok: true,
        draw: publicDraw,
        privateWinnerRewards: draw.privateWinnerRewards,
      });
      return true;
    }

    // ---- 奖池成员与黑名单管理 ----
    if (method === 'POST' && pathname === '/api/host/participants/clear') {
      const body = await readJsonBody(req).catch(() => ({}));
      const roomKey = body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID;
      if (roomKey === 'ALL') {
        db.clearParticipants('ALL');
        broadcastAllPoolsUpdate();
      } else {
        const room = db.resolveRoom(roomKey);
        const targetRoomId = room ? room.id : DEFAULT_ROOM_ID;
        db.clearParticipants(targetRoomId);
        broadcastPoolUpdate(targetRoomId);
      }
      sendJson(res, 200, { ok: true, participants: [] });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/participants/mock') {
      const body = await readJsonBody(req).catch(() => ({}));
      const room = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      const targetRoomId = room ? room.id : DEFAULT_ROOM_ID;
      const added = db.addMockParticipants(body.count || 12, targetRoomId);
      broadcastPoolUpdate(targetRoomId);
      sendJson(res, 200, {
        ok: true,
        roomId: targetRoomId,
        added,
        participants: db.listParticipants({ roomId: targetRoomId }),
      });
      return true;
    }

    if (method === 'DELETE' && pathname.startsWith('/api/host/participants/')) {
      const targetId = decodeURIComponent(pathname.slice('/api/host/participants/'.length));
      const reqRoom = (parsed.searchParams.get('room') || '').trim();
      if (reqRoom) {
        const room = db.resolveRoom(reqRoom);
        const targetRoomId = room ? room.id : DEFAULT_ROOM_ID;
        db.removeParticipant(targetId, targetRoomId);
        broadcastPoolUpdate(targetRoomId);
        sendJson(res, 200, { ok: true, participants: db.listParticipants({ roomId: targetRoomId }) });
        return true;
      }
      db.removeParticipant(targetId);
      broadcastAllPoolsUpdate();
      sendJson(res, 200, { ok: true, participants: db.listParticipants({ roomId: DEFAULT_ROOM_ID }) });
      return true;
    }

    if (method === 'PUT' && pathname.startsWith('/api/host/users/')) {
      const targetId = decodeURIComponent(pathname.slice('/api/host/users/'.length));
      const body = await readJsonBody(req);
      const activeRoom = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      const targetRoomId = activeRoom ? activeRoom.id : DEFAULT_ROOM_ID;
      const updated = db.setUserFlags(targetId, { muted: body.muted, banned: body.banned });
      broadcastAllPoolsUpdate();
      sseHub.broadcast('user_status_change', {
        discordId: targetId,
        muted: Boolean(updated.muted),
        banned: Boolean(updated.banned),
        serverTime: Date.now(),
      });
      sendJson(res, 200, {
        ok: true,
        user: updated,
        bannedUsers: db.listBannedUsers(),
        participants: db.listParticipants({ roomId: targetRoomId }),
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/bans') {
      const body = await readJsonBody(req);
      const activeRoom = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      const targetRoomId = activeRoom ? activeRoom.id : DEFAULT_ROOM_ID;
      const rawIds = String(body.discordId || body.discordIds || '')
        .split(/[\s,;，；\r\n]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (rawIds.length === 0) {
        sendJson(res, 400, { error: '请输入至少一个 Discord ID' });
        return true;
      }
      const noteName = String(body.displayName || '').trim();
      for (const id of rawIds) {
        db.banDiscordId(id, rawIds.length === 1 ? noteName : '');
        sseHub.broadcast('user_status_change', {
          discordId: id,
          banned: true,
          serverTime: Date.now(),
        });
      }
      broadcastAllPoolsUpdate();
      sendJson(res, 200, {
        ok: true,
        count: rawIds.length,
        bannedUsers: db.listBannedUsers(),
        participants: db.listParticipants({ roomId: targetRoomId }),
      });
      return true;
    }

    if (method === 'DELETE' && pathname.startsWith('/api/host/bans/')) {
      const targetId = decodeURIComponent(pathname.slice('/api/host/bans/'.length));
      db.unbanDiscordId(targetId);
      sseHub.broadcast('user_status_change', {
        discordId: targetId,
        banned: false,
        serverTime: Date.now(),
      });
      sendJson(res, 200, {
        ok: true,
        bannedUsers: db.listBannedUsers(),
      });
      return true;
    }

    // ---- 聊天与开奖轮次重置 ----
    if (method === 'DELETE' && pathname.startsWith('/api/host/chat/')) {
      const msgId = decodeURIComponent(pathname.slice('/api/host/chat/'.length));
      const deletedRoomId = db.deleteChatMessage(msgId);
      if (deletedRoomId) sseHub.broadcastToRoom(deletedRoomId, 'chat_delete', { id: msgId });
      else sseHub.broadcast('chat_delete', { id: msgId });
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/chat/clear') {
      const body = await readJsonBody(req).catch(() => ({}));
      const roomKey = body.roomId || parsed.searchParams.get('room') || '';
      if (roomKey && roomKey !== 'ALL') {
        const room = db.resolveRoom(roomKey);
        const targetRoomId = room ? room.id : DEFAULT_ROOM_ID;
        db.clearChatMessages(targetRoomId);
        sseHub.broadcastToRoom(targetRoomId, 'chat_clear', { serverTime: Date.now() });
      } else {
        db.clearChatMessages('ALL');
        sseHub.broadcast('chat_clear', { serverTime: Date.now() });
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === 'POST' && pathname === '/api/host/rounds/reset') {
      const body = await readJsonBody(req).catch(() => ({}));
      const roomKey = body.roomId || parsed.searchParams.get('room') || 'ALL';
      if (roomKey && roomKey !== 'ALL') {
        const room = db.resolveRoom(roomKey);
        const targetRoomId = room ? room.id : DEFAULT_ROOM_ID;
        clearActiveDraw(targetRoomId);
        db.resetAllRounds(targetRoomId);
        sseHub.broadcastToRoom(targetRoomId, 'rounds_reset', { serverTime: Date.now() });
        broadcastPoolUpdate(targetRoomId);
      } else {
        clearActiveDraw('ALL');
        db.resetAllRounds('ALL');
        sseHub.broadcast('rounds_reset', { roomId: 'ALL', serverTime: Date.now() });
        broadcastAllPoolsUpdate();
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    return false;
  };
}

module.exports = { createHostRoutes };
