'use strict';

/**
 * 模块职责：塔可直播开奖站组合根，装配多房间 SQLite 数据库、SSE 分房广播中心、分房开奖防剧透
 *          延迟揭晓调度与观众/控场台路由，并管理 HTTP 服务启停与优雅退出。
 * 依赖关系：依赖 ./config、./db/index、./core/*、./routes/*。
 * 核心导出：{ createLiveServer }
 */

const http = require('node:http');
const { loadConfig } = require('./config');
const { LiveLotteryDB, DEFAULT_ROOM_ID } = require('./db/index');
const discord = require('./core/discord');
const { createSseHub } = require('./core/sseHub');
const { sendJson, parseCookies, isRequestSecure, getRequestOrigin } = require('./core/httpUtils');
const { createRoomRoutes } = require('./routes/roomRoutes');
const { createHostRoutes } = require('./routes/hostRoutes');

const USER_COOKIE = 'taco_live_user_sid';
const HOST_COOKIE = 'taco_live_host_sid';

function createLiveServer(customConfig, options = {}) {
  const config = customConfig || loadConfig();
  const db = new LiveLotteryDB(config);
  const sseHub = createSseHub();
  const exchangeCode = options.discordExchangeFn || discord.exchangeCodeForProfile;
  const testConnectivity = options.discordTestFn || discord.testDiscordConnectivity;
  const chatRateMap = new Map();
  const activeDraws = new Map(); // roomId -> draw
  const revealTimers = new Map(); // roomId -> timer

  function listEnrichedRooms({ includeDisabled = false, userId = '' } = {}) {
    const now = Date.now();
    const onlineByRoom = sseHub.getRoomOnlineCounts();
    return db.listRooms({ includeDisabled, userId, now }).map((r) => {
      const ad = activeDraws.get(r.id);
      const isDrawing = Boolean(ad && !ad.revealed && now < ad.revealAt);
      return {
        ...r,
        onlineCount: onlineByRoom.get(r.id) || 0,
        isDrawing,
        activeDrawPrize: isDrawing ? ad.prizeName : '',
      };
    });
  }

  function broadcastRoomsSummary() {
    const publicRooms = listEnrichedRooms({ includeDisabled: false });
    const hostRooms = listEnrichedRooms({ includeDisabled: true });
    sseHub.broadcastRoomsSummary(publicRooms, hostRooms);
  }

  function getPublicSettings(room = null) {
    const s = db.getAllSettings(false);
    const activeRoom = room || db.resolveRoom(DEFAULT_ROOM_ID);
    const roomAnn = activeRoom && activeRoom.announcement ? activeRoom.announcement : '';
    return {
      roomTitle: s.room_title || '🌮 塔可现场直播开奖厅',
      roomSubtitle: s.room_subtitle || '',
      announcement: roomAnn || s.announcement || '',
      globalAnnouncement: s.announcement || '',
      entryOpen: activeRoom ? Boolean(activeRoom.entryOpen) : s.entry_open === 'true',
      autoJoinOnLogin: s.auto_join_on_login === 'true',
      chatEnabled: s.chat_enabled === 'true',
      danmakuEnabled: s.danmaku_enabled === 'true',
      excludePreviousWinners: s.exclude_previous_winners === 'true',
      discordConfigured: Boolean(s.discord_client_id && s.discord_client_secret_set),
      discordRequiredGuild: Boolean((s.discord_required_guild_id || '').trim()),
      discordMinAccountAgeDays: Number(s.discord_min_account_age_days || 0),
      devMockEnabled: s.dev_mock_enabled === 'true',
    };
  }

  function isHostDiscordId(discordId) {
    const raw = discordId ? db.getSetting('host_discord_ids', '').trim() : '';
    return raw ? new Set(raw.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)).has(String(discordId)) : false;
  }

  function getAuthUser(req, roomId = DEFAULT_ROOM_ID) {
    const sid = parseCookies(req)[USER_COOKIE];
    const sess = sid ? db.getSession(sid, 'USER') : null;
    const u = sess ? db.getDiscordUser(sess.subjectId) : null;
    if (!u) return null;
    const resolved = db.resolveRoom(roomId);
    const targetRoomId = resolved ? resolved.id : DEFAULT_ROOM_ID;
    let guildRoles = [];
    try {
      const parsedRoles = JSON.parse(u.guild_roles_json || '[]');
      if (Array.isArray(parsedRoles)) guildRoles = parsedRoles.map(String);
    } catch {}
    const cycleWinCount = db.getUserCycleWinCount(u.discord_id, { roomId: targetRoomId, includeUnrevealed: false });
    const roomMaxWinsPerCycle = resolved ? Math.max(1, Number(resolved.maxWinsPerCycle) || 1) : 1;
    return {
      discordId: u.discord_id,
      username: u.username,
      displayName: u.global_name || u.username,
      avatar: u.avatar,
      muted: Boolean(u.muted),
      banned: Boolean(u.banned),
      inRequiredGuild: Boolean(u.in_required_guild),
      guildRoles,
      guildRolesSynced: Boolean(u.guild_roles_synced_at),
      accountCreatedAt: u.account_created_at,
      eligibilityError: db.checkUserEligibility(u),
      roomRoleError: db.checkRoomRoleEligibility(u, resolved),
      cycleWinCount,
      roomMaxWinsPerCycle,
      wonThisCycle: cycleWinCount >= roomMaxWinsPerCycle,
      isHostBadge: isHostDiscordId(u.discord_id),
    };
  }

  function isHostAuthenticated(req) {
    const hdrPwd = req.headers['x-host-password'];
    if (typeof hdrPwd === 'string' && hdrPwd && db.verifyHostPassword(hdrPwd)) return true;
    const sid = parseCookies(req)[HOST_COOKIE];
    return Boolean(sid && db.getSession(sid, 'HOST'));
  }

  const getRedirectOrigin = (req) => {
    const reqOrigin = getRequestOrigin(req, config.trustProxy);
    return /127\.0\.0\.1|localhost/i.test(reqOrigin)
      ? db.getSetting('public_url', '').trim().replace(/\/+$/, '') || reqOrigin
      : reqOrigin;
  };

  const getVisiblePublicRounds = (roomId = DEFAULT_ROOM_ID) => {
    const now = Date.now();
    return db.listRoundsPublic(30, roomId).filter((r) => r.revealAt <= now);
  };

  function broadcastPoolUpdate(roomId = DEFAULT_ROOM_ID) {
    const room = db.resolveRoom(roomId);
    const targetRoomId = room ? room.id : DEFAULT_ROOM_ID;
    sseHub.broadcastToRoom(targetRoomId, 'pool_update', {
      participants: db.listParticipants({ roomId: targetRoomId }),
      serverTime: Date.now(),
    });
    broadcastRoomsSummary();
  }

  function broadcastAllPoolsUpdate() {
    for (const r of db.listRooms({ includeDisabled: true })) {
      sseHub.broadcastToRoom(r.id, 'pool_update', {
        participants: db.listParticipants({ roomId: r.id }),
        serverTime: Date.now(),
      });
    }
    broadcastRoomsSummary();
  }

  function broadcastRoomSettings(roomId = '') {
    const now = Date.now();
    if (roomId) {
      const room = db.resolveRoom(roomId);
      if (room) {
        sseHub.broadcastToRoom(room.id, 'room_settings', {
          room,
          settings: getPublicSettings(room),
          serverTime: now,
        });
      }
    } else {
      for (const r of db.listRooms({ includeDisabled: true })) {
        sseHub.broadcastToRoom(r.id, 'room_settings', {
          room: r,
          settings: getPublicSettings(r),
          serverTime: now,
        });
      }
    }
    broadcastRoomsSummary();
  }

  function clearActiveDraw(roomId = 'ALL') {
    if (roomId && roomId !== 'ALL') {
      const t = revealTimers.get(roomId);
      if (t) clearTimeout(t);
      revealTimers.delete(roomId);
      activeDraws.delete(roomId);
      return;
    }
    for (const t of revealTimers.values()) clearTimeout(t);
    revealTimers.clear();
    activeDraws.clear();
  }

  function scheduleDrawReveal(draw) {
    const roomId = draw.roomId || DEFAULT_ROOM_ID;
    const prevTimer = revealTimers.get(roomId);
    if (prevTimer) {
      clearTimeout(prevTimer);
      revealTimers.delete(roomId);
    }
    // 预留 800ms 缓冲，确保全员本地动画播完后再广播揭晓结果与系统公告
    const waitMs = Math.max(0, draw.revealAt - Date.now()) + 800;
    const timer = setTimeout(() => {
      revealTimers.delete(roomId);
      const curDraw = activeDraws.get(roomId);
      if (curDraw && curDraw.roundId === draw.roundId) curDraw.revealed = true;
      // 仅将本房间已达到周期中奖上限的中奖者移出本房间候选池（未达上限允许留在池中继续参与后续轮次）
      try {
        const cappedWinnerIds = (draw.winners || [])
          .map((w) => w.discordId)
          .filter((uid) => db.hasWonInCurrentCycle(uid, { roomId, includeUnrevealed: true }));
        if (cappedWinnerIds.length > 0) {
          db.removeParticipants(cappedWinnerIds, roomId);
        }
      } catch {}
      try {
        const names = draw.winners.map((w) => w.displayName).join('、');
        const sysMsg = db.addChatMessage({
          roomId,
          kind: 'SYSTEM',
          displayName: '🎉 开奖公告',
          content: `第 ${draw.roundNo} 轮【${draw.prizeName}】开奖完成！恭喜 ${names} 成为幸运儿！`,
        });
        sseHub.broadcastToRoom(roomId, 'chat_message', sysMsg);
      } catch {}
      sseHub.broadcastToRoom(roomId, 'draw_reveal', {
        roundId: draw.roundId,
        roundNo: draw.roundNo,
        prizeName: draw.prizeName,
        prizeDesc: draw.prizeDesc,
        winners: draw.winners,
        revealAt: draw.revealAt,
        rounds: getVisiblePublicRounds(roomId),
        participants: db.listParticipants({ roomId }),
        serverTime: Date.now(),
      });
      broadcastRoomsSummary();
    }, waitMs);
    if (timer.unref) timer.unref();
    revealTimers.set(roomId, timer);
  }

  const cleanupTimer = setInterval(() => { try { db.cleanupExpiredSessions(); } catch {} }, 15 * 60 * 1000);
  if (cleanupTimer.unref) cleanupTimer.unref();

  const routeCtx = {
    config,
    db,
    sseHub,
    exchangeCode,
    testConnectivity,
    USER_COOKIE,
    HOST_COOKIE,
    DEFAULT_ROOM_ID,
    chatRateMap,
    listEnrichedRooms,
    getPublicSettings,
    getAuthUser,
    isHostAuthenticated,
    getRedirectOrigin,
    getVisiblePublicRounds,
    getActiveDraw: (roomId = DEFAULT_ROOM_ID) => activeDraws.get(roomId) || null,
    setActiveDraw: (roomId, d) => { activeDraws.set(roomId, d); },
    scheduleDrawReveal,
    clearActiveDraw,
    broadcastPoolUpdate,
    broadcastAllPoolsUpdate,
    broadcastRoomSettings,
    broadcastRoomsSummary,
  };
  const handleRoomRoute = createRoomRoutes(routeCtx);
  const handleHostRoute = createHostRoutes(routeCtx);

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const meta = {
      parsed,
      pathname: parsed.pathname,
      method: (req.method || 'GET').toUpperCase(),
      secure: isRequestSecure(req, config.trustProxy),
    };
    (async () => {
      if (await handleRoomRoute(req, res, meta)) return;
      if (await handleHostRoute(req, res, meta)) return;
      sendJson(res, 404, { error: '接口不存在' });
    })().catch((err) => {
      try { sendJson(res, 400, { error: err?.message || '请求处理失败' }); } catch {}
    });
  });

  async function start() {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, () => { server.off('error', reject); resolve(); });
    });
    return server.address();
  }

  async function close() {
    clearActiveDraw('ALL');
    clearInterval(cleanupTimer);
    sseHub.closeAll();
    await new Promise((resolve) => server.close(() => resolve()));
    db.close();
  }

  return {
    server,
    db,
    config,
    start,
    close,
    getPort: () => {
      const addr = server.address();
      return typeof addr === 'object' && addr ? addr.port : config.port;
    },
  };
}

if (require.main === module) {
  const app = createLiveServer();
  app.start().then(() => {
    const p = app.getPort();
    console.log(`\n======================================================\n  🌮 塔可直播开奖站 已启动 (Taco Live Lottery)\n  开奖大厅 : http://127.0.0.1:${p}/\n  房主控场 : http://127.0.0.1:${p}/host\n  数据目录 : ${app.config.dataDir}\n======================================================\n`);
  }).catch((err) => { console.error('启动失败:', err); process.exit(1); });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => app.close().finally(() => process.exit(0)));
}

module.exports = { createLiveServer };
