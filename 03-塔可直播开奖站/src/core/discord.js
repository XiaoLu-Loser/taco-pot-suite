'use strict';

/**
 * 模块职责：Discord OAuth2 授权跳转构造、Token 交换、用户资料、服务器成员身份及免 Bot 服务器身份组拉取
 *          （guilds.members.read），支持 HTTP CONNECT 代理隧道与网关连通性检测。
 * 依赖关系：仅依赖 Node.js 内置 http、https、tls 模块。
 * 核心导出：{ snowflakeToCreatedAt, buildAvatarUrl, buildAuthorizeUrl,
 *            exchangeCodeForProfile, testDiscordConnectivity, httpsRequestJson }
 */

const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');

const DISCORD_EPOCH = 1420070400000n;
const DISCORD_API_BASE = 'https://discord.com/api/v10';

function snowflakeToCreatedAt(discordId) {
  try {
    const id = BigInt(String(discordId).trim());
    const ms = (id >> 22n) + DISCORD_EPOCH;
    const num = Number(ms);
    if (Number.isFinite(num) && num > 1420070400000) return num;
  } catch {
    // 忽略非法 snowflake
  }
  return Date.now();
}

function buildAvatarUrl(discordId, avatarHash) {
  if (avatarHash) {
    const ext = String(avatarHash).startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${encodeURIComponent(discordId)}/${encodeURIComponent(avatarHash)}.${ext}?size=128`;
  }
  try {
    const idx = Number((BigInt(discordId) >> 22n) % 6n);
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
  } catch {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
}

function openProxyTunnel(proxyUrlStr, targetHost, targetPort, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(proxyUrlStr);
    } catch {
      reject(new Error(`代理地址格式无效：${proxyUrlStr}`));
      return;
    }

    const proxyHost = parsed.hostname;
    const proxyPort = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
    const headers = { Host: `${targetHost}:${targetPort}` };
    if (parsed.username || parsed.password) {
      const auth = Buffer.from(
        `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`,
      ).toString('base64');
      headers['Proxy-Authorization'] = `Basic ${auth}`;
    }

    const req = http.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: timeoutMs,
    });

    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode}`));
        return;
      }
      const tlsSocket = tls.connect({ socket, servername: targetHost });
      tlsSocket.once('secureConnect', () => resolve(tlsSocket));
      tlsSocket.once('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('连接代理超时')));
    req.on('error', (err) => reject(new Error(`连接代理失败：${err.message}`)));
    req.end();
  });
}

async function httpsRequestJson(urlStr, { method = 'GET', headers = {}, body = null, proxyUrl = '', timeoutMs = 15000 } = {}) {
  const u = new URL(urlStr);
  const effectiveProxy = String(proxyUrl || process.env.HTTPS_PROXY || process.env.HTTP_PROXY || '').trim();
  const targetPort = Number(u.port) || 443;

  let tunnelSocket = null;
  if (effectiveProxy) {
    tunnelSocket = await openProxyTunnel(effectiveProxy, u.hostname, targetPort, timeoutMs);
  }

  return new Promise((resolve, reject) => {
    const reqHeaders = {
      'User-Agent': 'TacoLiveLottery/1.0',
      Accept: 'application/json',
      ...headers,
    };
    let payloadBuf = null;
    if (body !== null && body !== undefined) {
      payloadBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
      reqHeaders['Content-Length'] = String(payloadBuf.length);
    }

    const options = {
      protocol: u.protocol,
      hostname: u.hostname,
      port: targetPort,
      path: `${u.pathname}${u.search}`,
      method,
      headers: reqHeaders,
      timeout: timeoutMs,
    };
    if (tunnelSocket) {
      options.createConnection = () => tunnelSocket;
    }

    const req = https.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode || 0, text, json });
      });
    });

    req.on('timeout', () => req.destroy(new Error('请求 Discord API 超时，请检查网络或配置本机代理')));
    req.on('error', (err) => {
      if (tunnelSocket) {
        try { tunnelSocket.destroy(); } catch {}
      }
      reject(new Error(`请求 Discord API 失败：${err.message}`));
    });

    if (payloadBuf) req.write(payloadBuf);
    req.end();
  });
}

function buildAuthorizeUrl({ clientId, redirectUri, state, requireGuild = false, requireMemberRoles = false }) {
  const scopes = ['identify'];
  if (requireGuild) scopes.push('guilds');
  if (requireMemberRoles) scopes.push('guilds.members.read');
  const params = new URLSearchParams({
    client_id: String(clientId).trim(),
    redirect_uri: String(redirectUri).trim(),
    response_type: 'code',
    scope: scopes.join(' '),
    state: String(state),
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

async function exchangeCodeForProfile({
  clientId,
  clientSecret,
  code,
  redirectUri,
  requiredGuildId = '',
  roleGuildId = '',
  requireMemberRoles = false,
  proxyUrl = '',
}) {
  const form = new URLSearchParams({
    client_id: String(clientId).trim(),
    client_secret: String(clientSecret).trim(),
    grant_type: 'authorization_code',
    code: String(code).trim(),
    redirect_uri: String(redirectUri).trim(),
  });

  const tokenRes = await httpsRequestJson(`${DISCORD_API_BASE}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    proxyUrl,
  });

  if (tokenRes.status < 200 || tokenRes.status >= 300 || !tokenRes.json?.access_token) {
    const rawErr = tokenRes.json?.error || '';
    const desc = tokenRes.json?.error_description || rawErr || `HTTP ${tokenRes.status}`;
    if (rawErr === 'invalid_client') {
      throw new Error('Discord 授权换取令牌失败：invalid_client（后台 Discord Client Secret 不匹配或已被重置，请联系房主更新）');
    }
    throw new Error(`Discord 授权换取令牌失败：${desc}`);
  }

  const accessToken = tokenRes.json.access_token;
  const meRes = await httpsRequestJson(`${DISCORD_API_BASE}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    proxyUrl,
  });

  if (meRes.status < 200 || meRes.status >= 300 || !meRes.json?.id) {
    throw new Error(`读取 Discord 用户资料失败：HTTP ${meRes.status}`);
  }

  const me = meRes.json;
  let inRequiredGuild = true;
  const requiredList = String(requiredGuildId || '')
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);

  if (requiredList.length > 0) {
    inRequiredGuild = false;
    const guildsRes = await httpsRequestJson(`${DISCORD_API_BASE}/users/@me/guilds`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      proxyUrl,
    });
    if (guildsRes.status >= 200 && guildsRes.status < 300 && Array.isArray(guildsRes.json)) {
      const userGuildIds = new Set(guildsRes.json.map((g) => String(g.id)));
      inRequiredGuild = requiredList.some((gid) => userGuildIds.has(gid));
    } else {
      throw new Error(`校验 Discord 服务器成员身份失败：HTTP ${guildsRes.status}`);
    }
  }

  // 通过 OAuth2 guilds.members.read 拉取用户在指定服务器内的身份组（免 Bot Token）
  const targetRoleGuildId = String(roleGuildId || '').trim() || requiredList[0] || '';
  let guildRoles = [];
  let guildRolesSynced = false;
  let guildJoinedAt = 0;

  if (requireMemberRoles && targetRoleGuildId) {
    const memberRes = await httpsRequestJson(
      `${DISCORD_API_BASE}/users/@me/guilds/${encodeURIComponent(targetRoleGuildId)}/member`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        proxyUrl,
      },
    );
    if (memberRes.status >= 200 && memberRes.status < 300 && memberRes.json) {
      guildRoles = Array.isArray(memberRes.json.roles) ? memberRes.json.roles.map((r) => String(r)) : [];
      guildJoinedAt = memberRes.json.joined_at ? (Date.parse(memberRes.json.joined_at) || 0) : 0;
      guildRolesSynced = true;
      if (requiredList.includes(targetRoleGuildId)) {
        inRequiredGuild = true;
      }
    } else if (memberRes.status === 404) {
      guildRoles = [];
      guildRolesSynced = true;
    } else if (memberRes.status === 401 || memberRes.status === 403) {
      throw new Error('读取 Discord 服务器身份组失败（未授予服务器成员读取权限），请重新点击 Discord 登录并授权');
    } else {
      throw new Error(`读取 Discord 服务器身份组失败：HTTP ${memberRes.status}`);
    }
  }

  return {
    id: String(me.id),
    username: String(me.username || me.id),
    globalName: String(me.global_name || me.username || me.id),
    avatar: buildAvatarUrl(me.id, me.avatar),
    accountCreatedAt: snowflakeToCreatedAt(me.id),
    inRequiredGuild,
    guildRoles,
    guildRolesGuildId: targetRoleGuildId,
    guildRolesSynced,
    guildJoinedAt,
  };
}

async function testDiscordConnectivity(proxyUrl = '') {
  const started = Date.now();
  const res = await httpsRequestJson(`${DISCORD_API_BASE}/gateway`, { proxyUrl, timeoutMs: 10000 });
  const latencyMs = Date.now() - started;
  if (res.status >= 200 && res.status < 300 && res.json?.url) {
    return { ok: true, latencyMs, gatewayUrl: res.json.url };
  }
  throw new Error(`Discord 接口返回异常：HTTP ${res.status}`);
}

module.exports = {
  snowflakeToCreatedAt,
  buildAvatarUrl,
  buildAuthorizeUrl,
  exchangeCodeForProfile,
  testDiscordConnectivity,
  httpsRequestJson,
};
