'use strict';

/**
 * 模块职责：观众直播大厅 HTTP 路由处理，覆盖健康检查、多房间大厅/单房页面渲染、分房 SSE 长连接接入、
 *          Discord OAuth2 登录/回调（按需申请 guilds.members.read 拉取身份组并保留来源房间）/登出/测试登录、
 *          房间大厅列表、分房入池/退池、分房实时弹幕聊天与跨房个人中奖查询。
 * 依赖关系：依赖 ../core/httpUtils、../core/discord、../db/schema（getCurrentCycleWindow）、../views/roomPage；
 *          通过工厂注入组合根上下文 ctx。
 * 核心导出：{ createRoomRoutes }
 */

const discord = require('../core/discord');
const { getCurrentCycleWindow } = require('../db/schema');
const {
  readJsonBody,
  sendJson,
  sendHtml,
  sendRedirect,
  parseCookies,
  serializeCookie,
} = require('../core/httpUtils');
const { renderRoomPage } = require('../views/roomPage');

function createRoomRoutes(ctx) {
  const {
    db,
    sseHub,
    exchangeCode,
    USER_COOKIE,
    DEFAULT_ROOM_ID,
    chatRateMap,
    listEnrichedRooms,
    getPublicSettings,
    getAuthUser,
    isHostAuthenticated,
    getRedirectOrigin,
    getVisiblePublicRounds,
    getActiveDraw,
    broadcastPoolUpdate,
  } = ctx;

  return async function handleRoomRoute(req, res, { method, pathname, parsed, secure }) {
    // ---- 健康检查 ----
    if (method === 'GET' && pathname === '/health') {
      const rooms = listEnrichedRooms({ includeDisabled: false });
      const totalParticipants = rooms.reduce((s, r) => s + (r.participantCount || 0), 0);
      sendJson(res, 200, {
        ok: true,
        ...sseHub.getPresenceStats(),
        roomsCount: rooms.length,
        participants: totalParticipants,
        serverTime: Date.now(),
      });
      return true;
    }

    // ---- 多房间大厅与单房直达页面 ----
    if (method === 'GET' && (pathname === '/' || pathname.startsWith('/r/'))) {
      const s = getPublicSettings();
      const pathSlug = pathname.startsWith('/r/') ? decodeURIComponent(pathname.slice(3)).replace(/\/+$/, '') : '';
      const querySlug = (parsed.searchParams.get('room') || '').trim();
      const initialRoom = pathSlug || querySlug || '';
      sendHtml(res, 200, renderRoomPage({ roomTitle: s.roomTitle, initialRoom }));
      return true;
    }

    // ---- 分房 SSE 实时推送流 ----
    if (method === 'GET' && pathname === '/api/stream') {
      const isHost = isHostAuthenticated(req);
      const reqRoomRaw = (parsed.searchParams.get('room') || '').trim();
      let streamRoomId = DEFAULT_ROOM_ID;
      if (reqRoomRaw === '*' || reqRoomRaw === 'all') {
        streamRoomId = '*';
      } else if (reqRoomRaw === 'lobby') {
        streamRoomId = 'lobby';
      } else if (reqRoomRaw) {
        const found = db.resolveRoom(reqRoomRaw);
        streamRoomId = found ? found.id : DEFAULT_ROOM_ID;
      } else {
        streamRoomId = isHost ? '*' : (db.resolveRoom(DEFAULT_ROOM_ID)?.id || DEFAULT_ROOM_ID);
      }
      const user = getAuthUser(req, streamRoomId === '*' || streamRoomId === 'lobby' ? DEFAULT_ROOM_ID : streamRoomId);
      sseHub.attachClient(req, res, {
        discordId: user ? user.discordId : '',
        isHost,
        roomId: streamRoomId,
        rooms: listEnrichedRooms({ includeDisabled: isHost, userId: user ? user.discordId : '' }),
      });
      return true;
    }

    // ---- Discord OAuth2 登录流程 ----
    if (method === 'GET' && pathname === '/auth/discord') {
      const clientId = db.getSetting('discord_client_id', '').trim();
      const clientSecret = db.getSetting('discord_client_secret', '').trim();
      const reqRoom = (parsed.searchParams.get('room') || '').trim();
      const errBase = reqRoom ? `/?room=${encodeURIComponent(reqRoom)}&auth_err=` : '/?auth_err=';
      if (!clientId || !clientSecret) {
        sendRedirect(res, errBase + encodeURIComponent('房主尚未在 /host 后台配置 Discord Client Secret'));
        return true;
      }
      const origin = getRedirectOrigin(req);
      const redirectUri = `${origin}/auth/discord/callback`;
      const requireGuild = Boolean(db.getSetting('discord_required_guild_id', '').trim());
      const roleGuildId = db.getEffectiveRoleGuildId();
      const requireMemberRoles = Boolean(roleGuildId || db.hasAnyRoomRoleRequirement());
      const stateSess = db.createSession('OAUTH_STATE', 'discord', 600, {
        redirectUri,
        roomId: reqRoom,
        roleGuildId,
        requireMemberRoles,
      });
      const authUrl = discord.buildAuthorizeUrl({
        clientId,
        redirectUri,
        state: stateSess.token,
        requireGuild,
        requireMemberRoles,
      });
      sendRedirect(res, authUrl);
      return true;
    }

    if (method === 'GET' && pathname === '/auth/discord/callback') {
      const errParam = parsed.searchParams.get('error');
      if (errParam) {
        sendRedirect(res, '/?auth_err=' + encodeURIComponent(`已取消 Discord 登录 (${errParam})`));
        return true;
      }
      const code = parsed.searchParams.get('code') || '';
      const state = parsed.searchParams.get('state') || '';
      const stateSess = db.consumeSession(state, 'OAUTH_STATE');
      if (!code || !stateSess) {
        sendRedirect(res, '/?auth_err=' + encodeURIComponent('登录会话已过期，请重新点击 Discord 登录'));
        return true;
      }
      const savedRoomSlug = String(stateSess.payload?.roomId || '').trim();
      const targetRoom = savedRoomSlug ? db.resolveRoom(savedRoomSlug) : db.resolveRoom(DEFAULT_ROOM_ID);
      try {
        const roleGuildId = String(stateSess.payload?.roleGuildId || db.getEffectiveRoleGuildId() || '').trim();
        const requireMemberRoles = Boolean(
          stateSess.payload?.requireMemberRoles !== undefined
            ? stateSess.payload.requireMemberRoles
            : (roleGuildId || db.hasAnyRoomRoleRequirement()),
        );
        const profile = await exchangeCode({
          clientId: db.getSetting('discord_client_id', '').trim(),
          clientSecret: db.getSetting('discord_client_secret', '').trim(),
          code,
          redirectUri: stateSess.payload.redirectUri || `${getRedirectOrigin(req)}/auth/discord/callback`,
          requiredGuildId: db.getSetting('discord_required_guild_id', '').trim(),
          roleGuildId,
          requireMemberRoles,
          proxyUrl: db.getSetting('discord_proxy_url', '').trim(),
        });
        const user = db.upsertDiscordUser(profile);
        const userSess = db.createSession('USER', user.discord_id, 14 * 86400);

        let autoJoinErr = '';
        if (
          targetRoom &&
          targetRoom.enabled &&
          targetRoom.entryOpen &&
          db.getSetting('auto_join_on_login', 'true') === 'true' &&
          !db.checkUserEligibility(user) &&
          !db.checkRoomRoleEligibility(user, targetRoom)
        ) {
          try {
            const joined = db.joinPool(user.discord_id, { roomId: targetRoom.id });
            if (!joined.alreadyJoined) broadcastPoolUpdate(targetRoom.id);
          } catch (joinErr) {
            autoJoinErr = joinErr?.message || '';
          }
        }

        const roomQs = savedRoomSlug && targetRoom ? `room=${encodeURIComponent(targetRoom.slug)}&` : '';
        const dest = autoJoinErr
          ? `/?${roomQs}auth_ok=1&auth_err=${encodeURIComponent(autoJoinErr)}`
          : `/?${roomQs}auth_ok=1`;
        sendRedirect(res, dest, {
          'Set-Cookie': serializeCookie(USER_COOKIE, userSess.token, {
            maxAge: 14 * 86400,
            secure,
          }),
        });
      } catch (err) {
        const roomQs = savedRoomSlug ? `room=${encodeURIComponent(savedRoomSlug)}&` : '';
        sendRedirect(res, `/?${roomQs}auth_err=` + encodeURIComponent(err.message || 'Discord 登录失败'));
      }
      return true;
    }

    if (method === 'POST' && pathname === '/auth/logout') {
      const cookies = parseCookies(req);
      if (cookies[USER_COOKIE]) db.deleteSession(cookies[USER_COOKIE]);
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': serializeCookie(USER_COOKIE, '', { maxAge: 0, secure }) },
      );
      return true;
    }

    // 仅在显式开启模拟登录开关时允许调用
    if (method === 'POST' && pathname === '/auth/dev-mock') {
      if (db.getSetting('dev_mock_enabled', 'false') !== 'true') {
        sendJson(res, 403, { error: '模拟登录未开启' });
        return true;
      }
      const body = await readJsonBody(req);
      const uid = String(body.discordId || `880000000000${Date.now().toString().slice(-6)}`);
      const name = String(body.displayName || body.username || `测试玩家_${uid.slice(-4)}`).slice(0, 32);
      const ageDays = Number(body.accountAgeDays ?? 90);
      const user = db.upsertDiscordUser({
        id: uid,
        username: String(body.username || name),
        globalName: name,
        avatar: body.avatar || `https://cdn.discordapp.com/embed/avatars/${Number(uid.slice(-1)) % 6}.png`,
        accountCreatedAt: Date.now() - ageDays * 86_400_000,
        inRequiredGuild: body.inRequiredGuild !== false,
        guildRoles: Array.isArray(body.guildRoles) ? body.guildRoles : undefined,
        guildRolesSynced: Boolean(body.guildRolesSynced || Array.isArray(body.guildRoles)),
        guildRolesGuildId: body.guildRolesGuildId || '',
      });
      const userSess = db.createSession('USER', user.discord_id, 14 * 86400);
      const mockRoom = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      if (
        mockRoom &&
        mockRoom.enabled &&
        mockRoom.entryOpen &&
        db.getSetting('auto_join_on_login', 'true') === 'true' &&
        !db.checkUserEligibility(user) &&
        !db.checkRoomRoleEligibility(user, mockRoom)
      ) {
        try {
          const joined = db.joinPool(user.discord_id, { roomId: mockRoom.id });
          if (!joined.alreadyJoined) broadcastPoolUpdate(mockRoom.id);
        } catch {}
      }
      sendJson(
        res,
        200,
        { ok: true, user: { discordId: user.discord_id, displayName: user.global_name } },
        {
          'Set-Cookie': serializeCookie(USER_COOKIE, userSess.token, {
            maxAge: 14 * 86400,
            secure,
          }),
        },
      );
      return true;
    }

    // ---- 多房间大厅列表接口 ----
    if (method === 'GET' && pathname === '/api/rooms') {
      const user = getAuthUser(req);
      sendJson(res, 200, {
        ok: true,
        serverTime: Date.now(),
        cycleEndAt: getCurrentCycleWindow().endAt,
        settings: getPublicSettings(),
        presence: sseHub.getPresenceStats(),
        user,
        isHost: isHostAuthenticated(req),
        rooms: listEnrichedRooms({ includeDisabled: false, userId: user ? user.discordId : '' }),
        myWins: user ? db.listUserWins(user.discordId) : [],
      });
      return true;
    }

    // ---- 单房间状态初始化与互动接口 ----
    if (method === 'GET' && pathname === '/api/room/bootstrap') {
      const reqRoomKey = (parsed.searchParams.get('room') || '').trim();
      const room = db.resolveRoom(reqRoomKey);
      if (!room) {
        sendJson(res, 404, { error: '暂无可用的抽奖房间' });
        return true;
      }
      const user = getAuthUser(req, room.id);
      const isHost = isHostAuthenticated(req);
      const participants = db.listParticipants({ roomId: room.id });
      const isJoined = Boolean(user && participants.some((p) => p.discordId === user.discordId));
      const roomDraw = getActiveDraw(room.id);
      sendJson(res, 200, {
        ok: true,
        serverTime: Date.now(),
        cycleEndAt: getCurrentCycleWindow().endAt,
        room: {
          ...room,
          onlineCount: sseHub.getRoomOnlineCounts().get(room.id) || 0,
          isDrawing: Boolean(roomDraw && !roomDraw.revealed && Date.now() < roomDraw.revealAt),
        },
        rooms: listEnrichedRooms({ includeDisabled: false, userId: user ? user.discordId : '' }),
        settings: getPublicSettings(room),
        presence: sseHub.getPresenceStats(room.id),
        user,
        isHost,
        isJoined,
        participants,
        messages: db.listChatMessages(100, room.id),
        rounds: getVisiblePublicRounds(room.id),
        activeDraw: roomDraw,
        myWins: user ? db.listUserWins(user.discordId) : [],
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/room/join') {
      const body = await readJsonBody(req).catch(() => ({}));
      const room = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      if (!room) {
        sendJson(res, 404, { error: '目标房间不存在' });
        return true;
      }
      const user = getAuthUser(req, room.id);
      if (!user) {
        sendJson(res, 401, { error: '请先使用 Discord 登录' });
        return true;
      }
      const joined = db.joinPool(user.discordId, { roomId: room.id });
      if (!joined.alreadyJoined) broadcastPoolUpdate(room.id);
      sendJson(res, 200, {
        ok: true,
        roomId: room.id,
        alreadyJoined: joined.alreadyJoined,
        participants: db.listParticipants({ roomId: room.id }),
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/room/leave') {
      const body = await readJsonBody(req).catch(() => ({}));
      const room = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      if (!room) {
        sendJson(res, 404, { error: '目标房间不存在' });
        return true;
      }
      const user = getAuthUser(req, room.id);
      if (!user) {
        sendJson(res, 401, { error: '请先登录' });
        return true;
      }
      db.leavePool(user.discordId, room.id);
      broadcastPoolUpdate(room.id);
      sendJson(res, 200, {
        ok: true,
        roomId: room.id,
        participants: db.listParticipants({ roomId: room.id }),
      });
      return true;
    }

    if (method === 'POST' && pathname === '/api/room/chat') {
      const body = await readJsonBody(req);
      const room = db.resolveRoom(body.roomId || parsed.searchParams.get('room') || DEFAULT_ROOM_ID);
      if (!room) {
        sendJson(res, 404, { error: '目标房间不存在' });
        return true;
      }
      const user = getAuthUser(req, room.id);
      const isHost = isHostAuthenticated(req);
      if (!user && !isHost) {
        sendJson(res, 401, { error: '请先使用 Discord 登录后发言' });
        return true;
      }
      if (!isHost) {
        if (db.getSetting('chat_enabled', 'true') !== 'true') {
          sendJson(res, 403, { error: '房主已临时开启全员禁言' });
          return true;
        }
        if (user.banned || user.muted) {
          sendJson(res, 403, { error: '你已被房主禁言' });
          return true;
        }
        const last = chatRateMap.get(user.discordId) || 0;
        if (Date.now() - last < 1200) {
          sendJson(res, 429, { error: '发言太快啦，请稍等 1 秒' });
          return true;
        }
        chatRateMap.set(user.discordId, Date.now());
      }

      const content = String(body.content || '').trim();
      if (!content) {
        sendJson(res, 400, { error: '消息不能为空' });
        return true;
      }
      if (content.length > 300) {
        sendJson(res, 400, { error: '单条消息最多 300 字' });
        return true;
      }

      const isHostSender = isHost || (user && user.isHostBadge);
      const msg = db.addChatMessage({
        roomId: room.id,
        kind: isHostSender ? 'HOST' : 'USER',
        discordId: user ? user.discordId : 'host',
        displayName: user ? user.displayName : '房主',
        avatar: user ? user.avatar : '',
        content,
      });
      sseHub.broadcastToRoom(room.id, 'chat_message', msg);
      sendJson(res, 200, { ok: true, message: msg });
      return true;
    }

    if (method === 'GET' && pathname === '/api/room/my-wins') {
      const user = getAuthUser(req);
      if (!user) {
        sendJson(res, 401, { error: '请先登录' });
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        wins: db.listUserWins(user.discordId),
        serverTime: Date.now(),
      });
      return true;
    }

    return false;
  };
}

module.exports = { createRoomRoutes };
