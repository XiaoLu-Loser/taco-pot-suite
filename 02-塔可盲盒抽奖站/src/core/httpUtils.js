/**
 * 模块职责：纯粹的 HTTP 工具模块——提供请求体解析、标准 JSON/HTML/重定向响应、
 *          Cookie 解析与序列化、HTTPS 协议识别（用于 Secure Cookie 与 OAuth2 回调地址）、
 *          以及密码学哈希与 HTML 转义工具。
 * 依赖关系：仅依赖 Node.js 内置 node:crypto 模块。
 * 核心导出：readBody, readJsonBody, sendJson, sendHtml, sendRedirect, parseCookies,
 *          serializeCookie, isRequestSecure, getRequestOrigin, resolvePublicBaseUrl,
 *          safeEqualString, hashPassword, verifyPassword, randomToken, escapeHtml
 */
'use strict';

const crypto = require('node:crypto');

// ---------------- HTTP 请求体与响应工具 ----------------

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  const raw = await readBody(req, maxBytes);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('JSON 格式无效');
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendHtml(res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    ...extraHeaders,
  });
  res.end(html);
}

function sendRedirect(res, location, extraHeaders = {}) {
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end();
}

// ---------------- Cookie 与 HTTPS / 请求源解析 ----------------

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function serializeCookie(name, value, opts = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path || '/'}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(opts.maxAge)}`);
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${opts.sameSite || 'Lax'}`);
  if (opts.secure) parts.push('Secure');
  return parts.join('; ');
}

/**
 * 识别当前请求是否通过 HTTPS 访问，仅用于设置 Secure Cookie 与构造 OAuth2 回调地址。
 */
function isRequestSecure(req, trustProxy = true) {
  if (req.socket && req.socket.encrypted) return true;
  if (!trustProxy) return false;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  const cfVisitor = String(req.headers['cf-visitor'] || '');
  if (cfVisitor.includes('"https"')) return true;
  return false;
}

function getRequestOrigin(req, trustProxy = true) {
  const proto = isRequestSecure(req, trustProxy) ? 'https' : 'http';
  const host = String(
    (trustProxy && req.headers['x-forwarded-host']) || req.headers.host || '127.0.0.1',
  )
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

/**
 * 解析用于 OAuth 回调的站点公网根地址：
 * 当后台仍保留默认 localhost 地址而实际请求来自公网域名时，优先采用当前请求源。
 */
function resolvePublicBaseUrl(configuredUrl, req, trustProxy = true) {
  const configured = String(configuredUrl || '').trim().replace(/\/+$/, '');
  const reqOrigin = getRequestOrigin(req, trustProxy).replace(/\/+$/, '');
  if (!configured) return reqOrigin;
  if (configured.startsWith('http://127.0.0.1:') || configured.startsWith('http://localhost:')) {
    if (!reqOrigin.startsWith('http://127.0.0.1:') && !reqOrigin.startsWith('http://localhost:')) {
      return reqOrigin;
    }
  }
  return configured;
}

// ---------------- 密码学与 HTML 转义工具 ----------------

function safeEqualString(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

module.exports = {
  readBody,
  readJsonBody,
  sendJson,
  sendHtml,
  sendRedirect,
  parseCookies,
  serializeCookie,
  isRequestSecure,
  isHttpsRequest: isRequestSecure,
  getRequestOrigin,
  resolvePublicBaseUrl,
  safeEqualString,
  hashPassword,
  verifyPassword,
  randomToken,
  escapeHtml,
};
