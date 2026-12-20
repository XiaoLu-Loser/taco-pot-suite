/**
 * 模块职责：站点 C（管理员控制台）HTTP 路由处理器，提供管理员会话/API Token 双鉴权、
 *          系统配置读写、奖池与 Key 批量导入管理、邀请码生成与回收、用户资格管理与抽奖日志查询。
 * 依赖关系：依赖 ../core/discord、../core/httpUtils、../views/adminPage。
 * 核心导出：createAdminHandler, ADMIN_SESSION_COOKIE
 */
'use strict';

const { testDiscordConnectivity } = require('../core/discord');
const {
  readJsonBody,
  sendJson,
  sendHtml,
  parseCookies,
  serializeCookie,
  isRequestSecure,
  safeEqualString,
} = require('../core/httpUtils');
const { renderAdminPage } = require('../views/adminPage');

const ADMIN_SESSION_COOKIE = 'taco_admin_sid';

function createAdminHandler(db, config) {
  function isAdminAuthorized(req) {
    // 1. 优先校验 X-Admin-Token / Bearer Token（用于塔可小锅饭桌面端直推 Key）
    const apiToken = db.getSetting('admin_api_token', '');
    const headerToken = String(req.headers['x-admin-token'] || '').trim();
    const authHeader = String(req.headers.authorization || '').trim();
    const bearer = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    if (apiToken && (safeEqualString(headerToken, apiToken) || safeEqualString(bearer, apiToken))) {
      return { ok: true, via: 'TOKEN' };
    }
    // 2. 校验管理员 HttpOnly 会话 Cookie
    const cookies = parseCookies(req);
    const session = db.getSession(cookies[ADMIN_SESSION_COOKIE], 'ADMIN');
    if (session) return { ok: true, via: 'COOKIE', session };
    return { ok: false };
  }

  return async function handleAdmin(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const secure = isRequestSecure(req, config.trustProxy);

    try {
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, site: 'admin' });
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/admin')) {
        return sendHtml(
          res,
          200,
          renderAdminPage({
            drawPort: config.drawPort,
            claimPort: config.claimPort,
            adminPort: config.adminPort,
          }),
        );
      }

      if (method === 'GET' && pathname === '/api/admin/me') {
        const auth = isAdminAuthorized(req);
        return sendJson(res, 200, { authenticated: auth.ok });
      }

      if (method === 'POST' && pathname === '/api/admin/login') {
        const body = await readJsonBody(req);
        const password = String(body.password || '');
        if (!db.verifyAdminPassword(password)) {
          return sendJson(res, 401, { error: '管理员密码错误' });
        }
        const session = db.createSession('ADMIN', 'admin', 7 * 86400);
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': serializeCookie(ADMIN_SESSION_COOKIE, session.token, {
              maxAge: 7 * 86400,
              secure,
            }),
          },
        );
      }

      if (method === 'POST' && pathname === '/api/admin/logout') {
        const cookies = parseCookies(req);
        if (cookies[ADMIN_SESSION_COOKIE]) db.deleteSession(cookies[ADMIN_SESSION_COOKIE]);
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': serializeCookie(ADMIN_SESSION_COOKIE, '', { maxAge: 0, secure }) },
        );
      }

      // 其余 /api/admin/* 接口均需管理员鉴权
      const auth = isAdminAuthorized(req);
      if (!auth.ok) {
        return sendJson(res, 401, { error: '请先登录管理员后台或提供有效的 X-Admin-Token' });
      }

      // ---- 概览、配置与安全凭据 ----
      if (method === 'GET' && pathname === '/api/admin/overview') {
        return sendJson(res, 200, {
          ok: true,
          overview: db.getAdminOverview(),
          settings: db.getAllSettings(false),
          ports: {
            drawPort: config.drawPort,
            claimPort: config.claimPort,
            adminPort: config.adminPort,
          },
        });
      }

      if (method === 'GET' && pathname === '/api/admin/settings') {
        return sendJson(res, 200, { ok: true, settings: db.getAllSettings(false) });
      }

      if (method === 'PUT' && pathname === '/api/admin/settings') {
        const body = await readJsonBody(req);
        const updated = db.updateSettings(body);
        return sendJson(res, 200, { ok: true, settings: updated });
      }

      if (method === 'POST' && pathname === '/api/admin/change-password') {
        const body = await readJsonBody(req);
        if (!db.verifyAdminPassword(String(body.currentPassword || ''))) {
          return sendJson(res, 400, { error: '当前密码不正确' });
        }
        db.changeAdminPassword(String(body.newPassword || ''));
        const nextSession = db.createSession('ADMIN', 'admin', 7 * 86400);
        return sendJson(
          res,
          200,
          { ok: true },
          {
            'Set-Cookie': serializeCookie(ADMIN_SESSION_COOKIE, nextSession.token, {
              maxAge: 7 * 86400,
              secure,
            }),
          },
        );
      }

      if (method === 'POST' && pathname === '/api/admin/rotate-token') {
        const token = db.rotateAdminApiToken();
        return sendJson(res, 200, { ok: true, adminApiToken: token });
      }

      if (method === 'POST' && pathname === '/api/admin/discord/test') {
        const body = await readJsonBody(req);
        const proxy = body.proxyUrl !== undefined ? String(body.proxyUrl) : db.getSetting('discord_proxy_url', '');
        const resTest = await testDiscordConnectivity(proxy);
        return sendJson(res, 200, resTest);
      }

      // ---- 奖品池管理 ----
      if (method === 'GET' && pathname === '/api/admin/prizes') {
        return sendJson(res, 200, { ok: true, prizes: db.listPrizesWithStock() });
      }

      if (method === 'POST' && pathname === '/api/admin/prizes') {
        const body = await readJsonBody(req);
        const prize = db.createPrize(body);
        return sendJson(res, 200, { ok: true, prize, prizes: db.listPrizesWithStock() });
      }

      const prizeMatch = pathname.match(/^\/api\/admin\/prizes\/([^/]+)$/);
      if (prizeMatch) {
        const prizeId = decodeURIComponent(prizeMatch[1]);
        if (method === 'PUT') {
          const body = await readJsonBody(req);
          const prize = db.updatePrize(prizeId, body);
          return sendJson(res, 200, { ok: true, prize, prizes: db.listPrizesWithStock() });
        }
        if (method === 'DELETE') {
          db.deletePrize(prizeId);
          return sendJson(res, 200, { ok: true, prizes: db.listPrizesWithStock() });
        }
      }

      // ---- API Key 库存管理 ----
      if (method === 'GET' && pathname === '/api/admin/keys') {
        const items = db.listKeys({
          prizeId: url.searchParams.get('prizeId') || '',
          status: url.searchParams.get('status') || '',
          search: url.searchParams.get('search') || '',
          limit: Number(url.searchParams.get('limit') || 200),
        });
        return sendJson(res, 200, { ok: true, keys: items });
      }

      if (method === 'POST' && pathname === '/api/admin/keys/import') {
        const body = await readJsonBody(req, 5 * 1024 * 1024);
        const report = db.importKeys({
          prizeId: body.prizeId,
          rawKeys: body.rawKeys,
          keys: body.keys,
          createPrize: body.createPrize,
        });
        return sendJson(res, 200, { ok: true, ...report, prizes: db.listPrizesWithStock() });
      }

      const keyStatusMatch = pathname.match(/^\/api\/admin\/keys\/([^/]+)\/status$/);
      if (keyStatusMatch && method === 'POST') {
        const body = await readJsonBody(req);
        db.setKeyStatus(decodeURIComponent(keyStatusMatch[1]), String(body.status || ''));
        return sendJson(res, 200, { ok: true });
      }

      const keyDelMatch = pathname.match(/^\/api\/admin\/keys\/([^/]+)$/);
      if (keyDelMatch && method === 'DELETE') {
        db.deleteKey(decodeURIComponent(keyDelMatch[1]));
        return sendJson(res, 200, { ok: true });
      }

      // ---- 邀请码管理 ----
      if (method === 'GET' && pathname === '/api/admin/invites') {
        const items = db.listInviteCodes({
          status: url.searchParams.get('status') || '',
          prizeId: url.searchParams.get('prizeId') || '',
          search: url.searchParams.get('search') || '',
          limit: Number(url.searchParams.get('limit') || 200),
        });
        return sendJson(res, 200, { ok: true, invites: items });
      }

      if (method === 'POST' && pathname === '/api/admin/invites/manual') {
        const body = await readJsonBody(req);
        const generated = db.generateManualInvites({
          prizeId: body.prizeId,
          count: body.count,
          note: body.note,
          ttlHours: body.ttlHours,
        });
        return sendJson(res, 200, { ok: true, ...generated, prizes: db.listPrizesWithStock() });
      }

      if (method === 'POST' && pathname === '/api/admin/invites/release-expired') {
        const released = db.releaseExpiredInvites();
        return sendJson(res, 200, { ok: true, released });
      }

      const inviteRevokeMatch = pathname.match(/^\/api\/admin\/invites\/([^/]+)\/revoke$/);
      if (inviteRevokeMatch && method === 'POST') {
        db.revokeInviteCode(decodeURIComponent(inviteRevokeMatch[1]));
        return sendJson(res, 200, { ok: true });
      }

      // ---- 用户与抽奖日志 ----
      if (method === 'GET' && pathname === '/api/admin/users') {
        return sendJson(res, 200, { ok: true, users: db.listDiscordUsers(300) });
      }

      const userMatch = pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
      if (userMatch && method === 'PUT') {
        const body = await readJsonBody(req);
        const updated = db.updateDiscordUser(decodeURIComponent(userMatch[1]), body);
        return sendJson(res, 200, { ok: true, user: updated });
      }

      if (method === 'GET' && pathname === '/api/admin/draws') {
        const limit = Number(url.searchParams.get('limit') || 150);
        return sendJson(res, 200, { ok: true, draws: db.listDrawLogs(limit) });
      }

      return sendJson(res, 404, { error: '管理接口不存在' });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || '操作失败' });
    }
  };
}

module.exports = {
  ADMIN_SESSION_COOKIE,
  createAdminHandler,
};
