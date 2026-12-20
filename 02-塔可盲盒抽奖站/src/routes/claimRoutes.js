/**
 * 模块职责：站点 B（独立邀请码兑换站）HTTP 路由处理器，提供兑奖页 SSR、可选防转卖
 *          Discord OAuth2 登录/回调、邀请码预检（inspect）与原子领 Key（redeem）。
 * 依赖关系：依赖 ../core/discord、../core/httpUtils、../views/claimPage。
 * 核心导出：createClaimHandler, CLAIM_SESSION_COOKIE
 */
'use strict';

const { buildAuthorizeUrl, exchangeCodeForProfile } = require('../core/discord');
const {
  readJsonBody,
  sendJson,
  sendHtml,
  sendRedirect,
  parseCookies,
  serializeCookie,
  isRequestSecure,
  resolvePublicBaseUrl,
} = require('../core/httpUtils');
const { renderClaimPage } = require('../views/claimPage');

const CLAIM_SESSION_COOKIE = 'taco_claim_sid';

function createClaimHandler(db, config, opts = {}) {
  const discordExchange = opts.exchangeCodeForProfile || exchangeCodeForProfile;

  return async function handleClaim(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const secure = isRequestSecure(req, config.trustProxy);
    const cookies = parseCookies(req);
    const session = db.getSession(cookies[CLAIM_SESSION_COOKIE], 'DISCORD');
    const currentUser = session ? db.getDiscordUser(session.subjectId) : null;

    try {
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, site: 'claim' });
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/claim')) {
        const title = db.getSetting('claim_title', '🔑 塔可邀请码兑换站');
        return sendHtml(res, 200, renderClaimPage({ title }));
      }

      if (method === 'GET' && pathname === '/auth/discord') {
        const clientId = db.getSetting('discord_client_id', '').trim();
        const clientSecret = db.getSetting('discord_client_secret', '').trim();
        if (!clientId || !clientSecret) {
          return sendRedirect(res, '/?auth_error=' + encodeURIComponent('站长尚未配置 Discord 应用'));
        }
        const base = resolvePublicBaseUrl(db.getSetting('claim_public_url', ''), req, config.trustProxy);
        const redirectUri = `${base}/auth/discord/callback`;
        const codeParam = url.searchParams.get('code') || '';
        const stateSession = db.createSession('OAUTH_STATE', 'claim', 600, {
          redirectUri,
          site: 'claim',
          returnCode: codeParam,
        });
        const authUrl = buildAuthorizeUrl({
          clientId,
          redirectUri,
          state: stateSession.token,
          requireGuild: false,
        });
        return sendRedirect(res, authUrl);
      }

      if (method === 'GET' && pathname === '/auth/discord/callback') {
        const oauthError = url.searchParams.get('error');
        if (oauthError) {
          return sendRedirect(res, '/?auth_error=' + encodeURIComponent(`已取消 Discord 授权（${oauthError}）`));
        }
        const code = url.searchParams.get('code') || '';
        const state = url.searchParams.get('state') || '';
        const stateSession = db.consumeSession(state, 'OAUTH_STATE');
        if (!code || !stateSession || stateSession.payload?.site !== 'claim') {
          return sendRedirect(res, '/?auth_error=' + encodeURIComponent('登录校验已过期，请重试'));
        }
        try {
          const profile = await discordExchange({
            clientId: db.getSetting('discord_client_id', ''),
            clientSecret: db.getSetting('discord_client_secret', ''),
            code,
            redirectUri: stateSession.payload.redirectUri,
            requiredGuildId: '',
            proxyUrl: db.getSetting('discord_proxy_url', ''),
          });
          db.upsertDiscordUser(profile);
          const userSession = db.createSession('DISCORD', profile.id, 14 * 86400);
          const back = stateSession.payload.returnCode
            ? `/?code=${encodeURIComponent(stateSession.payload.returnCode)}`
            : '/';
          return sendRedirect(res, back, {
            'Set-Cookie': serializeCookie(CLAIM_SESSION_COOKIE, userSession.token, {
              maxAge: 14 * 86400,
              secure,
            }),
          });
        } catch (err) {
          return sendRedirect(res, '/?auth_error=' + encodeURIComponent(err.message || 'Discord 登录失败'));
        }
      }

      if (method === 'POST' && pathname === '/auth/logout') {
        if (cookies[CLAIM_SESSION_COOKIE]) db.deleteSession(cookies[CLAIM_SESSION_COOKIE]);
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': serializeCookie(CLAIM_SESSION_COOKIE, '', { maxAge: 0, secure }) },
        );
      }

      if (method === 'GET' && pathname === '/api/claim/bootstrap') {
        return sendJson(res, 200, {
          claimTitle: db.getSetting('claim_title', '🔑 塔可邀请码兑换站'),
          claimSubtitle: db.getSetting('claim_subtitle', ''),
          announcement: db.getSetting('announcement', ''),
          drawPublicUrl: db.getSetting('draw_public_url', '').replace(/\/+$/, ''),
          requireDiscord: db.getSetting('claim_require_discord', 'false') === 'true',
          discordConfigured: Boolean(
            db.getSetting('discord_client_id', '').trim() && db.getSetting('discord_client_secret', '').trim(),
          ),
          user: currentUser
            ? {
                discordId: currentUser.discord_id,
                username: currentUser.username,
                globalName: currentUser.global_name || currentUser.username,
                avatar: currentUser.avatar,
              }
            : null,
        });
      }

      if (method === 'GET' && pathname === '/api/claim/inspect') {
        const code = url.searchParams.get('code') || '';
        const info = db.inspectInviteCode(code);
        return sendJson(res, 200, { ok: true, invite: info });
      }

      if (method === 'POST' && pathname === '/api/claim/redeem') {
        const body = await readJsonBody(req);
        const code = String(body.code || '').trim();
        const result = db.claimInviteCode(code, { discordUser: currentUser });
        return sendJson(res, 200, { ok: true, claimed: result });
      }

      return sendJson(res, 404, { error: '接口不存在' });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || '核销失败' });
    }
  };
}

module.exports = {
  CLAIM_SESSION_COOKIE,
  createClaimHandler,
};
