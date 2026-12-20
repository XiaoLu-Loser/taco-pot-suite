'use strict';

/**
 * 模块职责：SSE 实时推送中心，负责观众与房主控场台长连接管理、全站与分房间在线人数统计、
 *          定时心跳保活，以及全员广播、分房定向推送（broadcastToRoom）、房间摘要广播与房主专属广播。
 * 依赖关系：依赖 ./httpUtils 的 writeSseHeaders、formatSseEvent。
 * 核心导出：{ createSseHub }
 */

const { writeSseHeaders, formatSseEvent } = require('./httpUtils');

function createSseHub({ heartbeatIntervalMs = 20_000 } = {}) {
  const clients = new Set();

  function getRoomOnlineCounts() {
    const counts = new Map();
    for (const c of clients) {
      if (c.roomId && c.roomId !== '*' && c.roomId !== 'lobby') {
        counts.set(c.roomId, (counts.get(c.roomId) || 0) + 1);
      }
    }
    return counts;
  }

  function getPresenceStats(roomId = '') {
    const loggedInIds = new Set();
    let roomOnlineCount = 0;
    for (const c of clients) {
      if (c.discordId) loggedInIds.add(c.discordId);
      if (roomId && c.roomId === roomId) roomOnlineCount++;
    }
    return {
      onlineCount: clients.size,
      roomOnlineCount: roomId ? roomOnlineCount : clients.size,
      uniqueLoggedIn: loggedInIds.size,
    };
  }

  function broadcast(event, payload) {
    const chunk = formatSseEvent(event, payload);
    for (const client of [...clients]) {
      try {
        client.res.write(chunk);
      } catch {
        clients.delete(client);
      }
    }
  }

  function broadcastToRoom(roomId, event, payload) {
    const data = payload && typeof payload === 'object' ? { roomId, ...payload } : payload;
    const chunk = formatSseEvent(event, data);
    for (const client of [...clients]) {
      if (!client.isHost && client.roomId !== '*' && client.roomId !== roomId) continue;
      try {
        client.res.write(chunk);
      } catch {
        clients.delete(client);
      }
    }
  }

  function broadcastToHosts(event, payload) {
    const chunk = formatSseEvent(event, payload);
    for (const client of [...clients]) {
      if (!client.isHost) continue;
      try {
        client.res.write(chunk);
      } catch {
        clients.delete(client);
      }
    }
  }

  function broadcastRoomsSummary(publicRooms, hostRooms) {
    const now = Date.now();
    const base = getPresenceStats();
    const pubChunk = formatSseEvent('rooms_update', { rooms: publicRooms, presence: base, serverTime: now });
    const hostChunk = formatSseEvent('rooms_update', { rooms: hostRooms, presence: base, serverTime: now });
    for (const client of [...clients]) {
      try {
        client.res.write(client.isHost ? hostChunk : pubChunk);
      } catch {
        clients.delete(client);
      }
    }
  }

  function broadcastPresence() {
    const now = Date.now();
    const onlineByRoom = getRoomOnlineCounts();
    const base = getPresenceStats();
    const roomCountsObj = Object.fromEntries(onlineByRoom.entries());
    for (const client of [...clients]) {
      const roomOnlineCount =
        client.roomId && client.roomId !== '*' && client.roomId !== 'lobby'
          ? (onlineByRoom.get(client.roomId) || 0)
          : base.onlineCount;
      try {
        client.res.write(
          formatSseEvent('presence', {
            ...base,
            roomOnlineCount,
            roomCounts: roomCountsObj,
            serverTime: now,
          }),
        );
      } catch {
        clients.delete(client);
      }
    }
  }

  function attachClient(req, res, { discordId = '', isHost = false, roomId = '*', rooms = [] } = {}) {
    writeSseHeaders(res);

    const client = {
      res,
      discordId,
      isHost: Boolean(isHost),
      roomId: roomId || '*',
      connectedAt: Date.now(),
    };
    clients.add(client);

    res.write(
      formatSseEvent('hello', {
        ...getPresenceStats(client.roomId === '*' || client.roomId === 'lobby' ? '' : client.roomId),
        roomId: client.roomId,
        rooms,
        serverTime: Date.now(),
      }),
    );
    broadcastPresence();

    req.on('close', () => {
      clients.delete(client);
      broadcastPresence();
    });
    return client;
  }

  const heartbeatTimer = setInterval(() => {
    for (const client of [...clients]) {
      try {
        client.res.write(': ping\n\n');
      } catch {
        clients.delete(client);
      }
    }
  }, heartbeatIntervalMs);
  if (heartbeatTimer.unref) heartbeatTimer.unref();

  function closeAll() {
    clearInterval(heartbeatTimer);
    for (const client of [...clients]) {
      try { client.res.end(); } catch {}
    }
    clients.clear();
  }

  return {
    getRoomOnlineCounts,
    getPresenceStats,
    broadcast,
    broadcastToRoom,
    broadcastToHosts,
    broadcastRoomsSummary,
    broadcastPresence,
    attachClient,
    closeAll,
  };
}

module.exports = { createSseHub };
