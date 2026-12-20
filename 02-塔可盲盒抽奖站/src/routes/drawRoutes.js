/**
 * 模块职责：站点 A（盲盒抽奖站）HTTP 路由处理器，提供首页 SSR、Discord OAuth2 登录/回调、
 *          开发模式模拟登录、退出登录、抽奖引导数据与原子抽奖接口。
 * 依赖关系：依赖 ../core/discord、../core/httpUtils、../views/drawPage。
 * 核心导出：createDrawHandler, computePublicPrizes, DRAW_SESSION_COOKIE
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
const { renderDrawPage } = require('../views/drawPage');

const DRAW_SESSION_COOKIE = 'taco_draw_sid';

/**
 * 计算前台展示的公开奖池列表与各奖品实时中奖概率。
 */
function computePublicPrizes(db) {
  const prizes = db.listPrizesWithStock().filter((p) => p.enabled);
  const missWeight = Math.max(0, Math.floor(Number(db.getSetting('miss_weight', '0')) || 0));
  const activeWeight = prizes
    .filter((p) => p.availableKeys > 0 && p.weight > 0)
    .reduce((sum, p) => sum + p.weight, 0);
  const denom = activeWeight > 0 ? activeWeight + missWeight : 0;

  return {
    prizes: prizes.map((p) => {
      const eligible = p.availableKeys > 0 && p.weight > 0;
      const probability = eligible && denom > 0 ? Math.round((p.weight / denom) * 1000) / 10 : 0;
      return {
        id: p.id,
        name: p.name,
        modelTag: p.modelTag,
        description: p.description,
        rarity: p.rarity,
        weight: p.weight,
        availableKeys: p.availableKeys,
        claimedKeys: p.claimedKeys,
        totalKeys: p.totalKeys,
        probability,
      };
    }),
    totalAvailableKeys: prizes.reduce((s, p) => s + p.availableKeys, 0),
    missWeight,
    missProbability: denom > 0 && missWeight > 0 ? Math.round((missWeight / denom) * 1000) / 10 : 0,
  };
}

function createDrawHandler(db, config, opts = {}) {
  const discordExchange = opts.exchangeCodeForProfile || exchangeCodeForProfile;

  return async function handleDraw(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();
    const secure = isRequestSecure(req, config.trustProxy);
    const cookies = parseCookies(req);
    const session = db.getSession(cookies[DRAW_SESSION_COOKIE], 'DISCORD');
    const currentUser = session ? db.getDiscordUser(session.subjectId) : null;

    try {
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, site: 'draw' });
      }

      if (method === 'GET' && (pathname === '/' || pathname === '/draw')) {
        const title = db.getSetting('site_title', '🌮 塔可模型盲盒抽奖站');
        return sendHtml(res, 200, renderDrawPage({ title }));
      }

      if (method === 'GET' && pathname === '/auth/discord') {
        const clientId = db.getSetting('discord_client_id', '').trim();
        const clientSecret = db.getSetting('discord_client_secret', '').trim();
        if (!clientId || !clientSecret) {
          return sendRedirect(res, '/?auth_error=' + encodeURIComponent('站长尚未配置 Discord 应用 Client ID / Secret'));
        }
        const base = resolvePublicBaseUrl(db.getSetting('draw_public_url', ''), req, config.trustProxy);
        const redirectUri = `${base}/auth/discord/callback`;
        const stateSession = db.createSession('OAUTH_STATE', 'draw', 600, { redirectUri, site: 'draw' });
        const requireGuild = Boolean(db.getSetting('discord_required_guild_id', '').trim());
        const authUrl = buildAuthorizeUrl({
          clientId,
          redirectUri,
          state: stateSession.token,
          requireGuild,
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
        if (!code || !stateSession || stateSession.payload?.site !== 'draw') {
          return sendRedirect(res, '/?auth_error=' + encodeURIComponent('Discord 登录状态已过期或校验失败，请重试'));
        }
        try {
          const profile = await discordExchange({
            clientId: db.getSetting('discord_client_id', ''),
            clientSecret: db.getSetting('discord_client_secret', ''),
            code,
            redirectUri: stateSession.payload.redirectUri,
            requiredGuildId: db.getSetting('discord_required_guild_id', ''),
            proxyUrl: db.getSetting('discord_proxy_url', ''),
          });
          db.upsertDiscordUser(profile);
          const userSession = db.createSession('DISCORD', profile.id, 14 * 86400);
          return sendRedirect(res, '/', {
            'Set-Cookie': serializeCookie(DRAW_SESSION_COOKIE, userSession.token, {
              maxAge: 14 * 86400,
              secure,
            }),
          });
        } catch (err) {
          return sendRedirect(res, '/?auth_error=' + encodeURIComponent(err.message || 'Discord 登录失败'));
        }
      }

      if (method === 'POST' && pathname === '/auth/dev-mock') {
        if (db.getSetting('dev_mock_login_enabled', 'false') !== 'true') {
          return sendJson(res, 403, { error: '开发试抽模式未开启，请使用 Discord 登录' });
        }
        const body = await readJsonBody(req);
        const mockId = String(body.discordId || '900000000000000001').replace(/\D/g, '') || '900000000000000001';
        const username = String(body.username || `Tester_${mockId.slice(-4)}`).slice(0, 32);
        const profile = {
          id: mockId,
          username,
          globalName: username,
          avatar: 'https://cdn.discordapp.com/embed/avatars/1.png',
          accountCreatedAt: Date.now() - 365 * 86_400_000,
          inRequiredGuild: true,
        };
        db.upsertDiscordUser(profile);
        const userSession = db.createSession('DISCORD', profile.id, 86400);
        return sendJson(
          res,
          200,
          { ok: true, user: profile },
          {
            'Set-Cookie': serializeCookie(DRAW_SESSION_COOKIE, userSession.token, {
              maxAge: 86400,
              secure,
            }),
          },
        );
      }

      if (method === 'POST' && pathname === '/auth/logout') {
        if (cookies[DRAW_SESSION_COOKIE]) db.deleteSession(cookies[DRAW_SESSION_COOKIE]);
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': serializeCookie(DRAW_SESSION_COOKIE, '', { maxAge: 0, secure }) },
        );
      }

      if (method === 'GET' && pathname === '/api/draw/bootstrap') {
        const stock = computePublicPrizes(db);
        const discordConfigured = Boolean(
          db.getSetting('discord_client_id', '').trim() && db.getSetting('discord_client_secret', '').trim(),
        );
        const claimPublicUrl = db.getSetting('claim_public_url', '').replace(/\/+$/, '');
        return sendJson(res, 200, {
          siteTitle: db.getSetting('site_title', '🌮 塔可模型盲盒抽奖站'),
          siteSubtitle: db.getSetting('site_subtitle', ''),
          announcement: db.getSetting('announcement', ''),
          lotteryEnabled: db.getSetting('lottery_enabled', 'true') === 'true',
          discordConfigured,
          devMockEnabled: db.getSetting('dev_mock_login_enabled', 'false') === 'true',
          requireGuild: Boolean(db.getSetting('discord_required_guild_id', '').trim()),
          minAccountAgeDays: Number(db.getSetting('discord_min_account_age_days', '0')) || 0,
          dailyDrawLimit: Number(db.getSetting('daily_draw_limit', '1')) || 0,
          resetHourBjt: Number(db.getSetting('reset_hour_bjt', '16')) || 0,
          claimPublicUrl,
          prizes: stock.prizes,
          totalAvailableKeys: stock.totalAvailableKeys,
          missWeight: stock.missWeight,
          missProbability: stock.missProbability,
          recentWinners: db.getRecentPublicWinners(16),
          me: currentUser ? db.getUserDrawStatus(currentUser.discord_id) : null,
          serverTime: Date.now(),
        });
      }

      if (method === 'POST' && pathname === '/api/draw/spin') {
        if (!currentUser) {
          return sendJson(res, 401, { error: '请先使用 Discord 账号登录后再抽奖' });
        }
        const result = db.performDraw(currentUser.discord_id);
        const stock = computePublicPrizes(db);
        return sendJson(res, 200, {
          ok: true,
          result,
          me: db.getUserDrawStatus(currentUser.discord_id),
          prizes: stock.prizes,
          totalAvailableKeys: stock.totalAvailableKeys,
          recentWinners: db.getRecentPublicWinners(16),
        });
      }

      return sendJson(res, 404, { error: '接口不存在' });
    } catch (err) {
      return sendJson(res, 400, { error: err?.message || '请求处理失败' });
    }
  };
}

module.exports = {
  DRAW_SESSION_COOKIE,
  computePublicPrizes,
  createDrawHandler,
};
