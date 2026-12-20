import crypto from 'crypto';
import fs from 'fs';
import { IncomingMessage, ServerResponse } from 'http';
import path from 'path';

export const UI_AUTH_COOKIE = 'taco_ui_sid';
const SESSION_TTL_MS = 14 * 24 * 3600 * 1000; // 14 days
const MAX_FAILS_PER_WINDOW = 10;
const FAIL_WINDOW_MS = 5 * 60 * 1000;

interface StoredUiAuth {
  passwordHash: string;
  sessionSecret: string;
  updatedAt: number;
}

export function hashUiPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyUiPassword(password: string, storedHash: string): boolean {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function parseCookies(req: IncomingMessage): Record<string, string> {
  const header = req.headers.cookie || '';
  const out: Record<string, string> = {};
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

function isRequestHttps(req: IncomingMessage): boolean {
  if ((req.socket as any)?.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  const cfVisitor = String(req.headers['cf-visitor'] || '');
  return cfVisitor.includes('"https"');
}

function serializeCookie(name: string, value: string, maxAgeSec: number, secure: boolean): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${Math.floor(maxAgeSec)}`,
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function escapeHtml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export class UiAuthManager {
  private readonly filePath: string;
  private stored: StoredUiAuth | null = null;
  private envPassword: string;
  private envSessionSecret: string;
  private failAttempts: number[] = [];

  constructor(dataDir: string, envPassword = process.env.GG_UI_PASSWORD || '') {
    this.filePath = path.join(dataDir, 'ui-auth.json');
    this.envPassword = String(envPassword || '').trim();
    this.envSessionSecret = crypto
      .createHash('sha256')
      .update(`taco-ui-env:${dataDir}:${this.envPassword}`)
      .digest('base64url');
    this.reload();
  }

  reload(): void {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (parsed && typeof parsed.passwordHash === 'string' && parsed.passwordHash.startsWith('scrypt:')) {
          this.stored = {
            passwordHash: parsed.passwordHash,
            sessionSecret:
              typeof parsed.sessionSecret === 'string' && parsed.sessionSecret.length >= 16
                ? parsed.sessionSecret
                : crypto.randomBytes(32).toString('base64url'),
            updatedAt: Number(parsed.updatedAt) || Date.now(),
          };
          return;
        }
      }
    } catch {
      // ignore corrupted auth file
    }
    this.stored = null;
  }

  isEnabled(): boolean {
    return Boolean(this.envPassword || this.stored?.passwordHash);
  }

  setPassword(newPassword: string): void {
    const trimmed = String(newPassword || '').trim();
    if (trimmed.length < 4) {
      throw new Error('密码长度至少 4 位');
    }
    const next: StoredUiAuth = {
      passwordHash: hashUiPassword(trimmed),
      sessionSecret: crypto.randomBytes(32).toString('base64url'),
      updatedAt: Date.now(),
    };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
    this.stored = next;
    this.envPassword = '';
  }

  private signingMaterial(): { secret: string; pwdDigest: string } | null {
    if (this.envPassword) {
      const pwdDigest = crypto.createHash('sha256').update(this.envPassword).digest('base64url').slice(0, 16);
      return { secret: this.envSessionSecret, pwdDigest };
    }
    if (this.stored?.passwordHash) {
      const pwdDigest = crypto.createHash('sha256').update(this.stored.passwordHash).digest('base64url').slice(0, 16);
      return { secret: this.stored.sessionSecret, pwdDigest };
    }
    return null;
  }

  private signToken(expMs: number): string {
    const mat = this.signingMaterial();
    if (!mat) return '';
    const sig = crypto
      .createHmac('sha256', mat.secret)
      .update(`${expMs}:${mat.pwdDigest}`)
      .digest('base64url');
    return `${expMs}.${sig}`;
  }

  private verifyToken(token: string): boolean {
    if (!token || !token.includes('.')) return false;
    const mat = this.signingMaterial();
    if (!mat) return true;
    const [expStr, sig] = token.split('.', 2);
    const expMs = Number(expStr);
    if (!Number.isFinite(expMs) || expMs <= Date.now() || !sig) return false;
    const expected = crypto
      .createHmac('sha256', mat.secret)
      .update(`${expMs}:${mat.pwdDigest}`)
      .digest('base64url');
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  isAuthenticated(req: IncomingMessage): boolean {
    if (!this.isEnabled()) return true;
    const cookies = parseCookies(req);
    return this.verifyToken(cookies[UI_AUTH_COOKIE] || '');
  }

  verifyCredentials(password: string): boolean {
    const candidate = String(password || '');
    if (this.envPassword) {
      const a = Buffer.from(candidate, 'utf8');
      const b = Buffer.from(this.envPassword, 'utf8');
      return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    if (this.stored?.passwordHash) {
      return verifyUiPassword(candidate, this.stored.passwordHash);
    }
    return true;
  }

  checkRateLimit(): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    this.failAttempts = this.failAttempts.filter((ts) => now - ts < FAIL_WINDOW_MS);
    if (this.failAttempts.length >= MAX_FAILS_PER_WINDOW) {
      const oldest = this.failAttempts[0];
      const retryAfterSec = Math.max(1, Math.ceil((FAIL_WINDOW_MS - (now - oldest)) / 1000));
      return { allowed: false, retryAfterSec };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordFailure(): void {
    const now = Date.now();
    this.failAttempts = this.failAttempts.filter((ts) => now - ts < FAIL_WINDOW_MS);
    this.failAttempts.push(now);
  }

  clearFailures(): void {
    this.failAttempts = [];
  }

  issueSessionCookie(req: IncomingMessage): string {
    const expMs = Date.now() + SESSION_TTL_MS;
    const token = this.signToken(expMs);
    return serializeCookie(UI_AUTH_COOKIE, token, SESSION_TTL_MS / 1000, isRequestHttps(req));
  }

  clearSessionCookie(req: IncomingMessage): string {
    return serializeCookie(UI_AUTH_COOKIE, '', 0, isRequestHttps(req));
  }

  sendLoginPage(res: ServerResponse, brandName: string): void {
    const html = renderUiLoginHtml(brandName);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(html);
  }
}

export function renderUiLoginHtml(brandName: string): string {
  const safeBrand = escapeHtml(brandName || '塔可小锅饭');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>${safeBrand} · 管理台登录</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: 20px;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    color: #f8fafc;
    background:
      radial-gradient(ellipse 820px 460px at 18% 0%, rgba(245, 158, 11, 0.18), transparent 65%),
      radial-gradient(ellipse 720px 460px at 88% 12%, rgba(251, 113, 133, 0.16), transparent 64%),
      #090d18;
  }
  .card {
    width: 100%;
    max-width: 400px;
    padding: 30px 26px;
    border-radius: 22px;
    background: rgba(16, 23, 40, 0.86);
    border: 1px solid rgba(245, 158, 11, 0.34);
    box-shadow: 0 26px 80px rgba(0, 0, 0, 0.58), inset 0 1px 0 rgba(255, 255, 255, 0.08);
    backdrop-filter: blur(18px);
    -webkit-backdrop-filter: blur(18px);
  }
  .logo {
    width: 52px;
    height: 52px;
    border-radius: 15px;
    background: linear-gradient(135deg, #f59e0b, #ea4359);
    display: grid;
    place-items: center;
    font-size: 26px;
    margin: 0 auto 14px;
    box-shadow: 0 10px 28px rgba(245, 158, 11, 0.36);
  }
  h1 { text-align: center; font-size: 20px; font-weight: 800; margin-bottom: 6px; }
  p { text-align: center; font-size: 13px; color: #94a3b8; margin-bottom: 22px; }
  label { display: block; font-size: 12.5px; color: #cbd5e1; margin-bottom: 6px; }
  .input-wrap { position: relative; margin-bottom: 12px; }
  input {
    width: 100%;
    padding: 12px 44px 12px 14px;
    border-radius: 12px;
    background: rgba(5, 9, 18, 0.8);
    border: 1px solid rgba(255, 255, 255, 0.14);
    color: #fff;
    font-size: 14.5px;
    outline: none;
    transition: border-color 0.16s, box-shadow 0.16s;
  }
  input:focus {
    border-color: #f59e0b;
    box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.2);
  }
  .eye-btn {
    position: absolute;
    right: 8px;
    top: 50%;
    transform: translateY(-50%);
    border: none;
    background: transparent;
    color: #94a3b8;
    cursor: pointer;
    font-size: 13px;
    padding: 6px;
  }
  .err {
    min-height: 20px;
    font-size: 12.5px;
    color: #fca5a5;
    margin-bottom: 12px;
  }
  .submit-btn {
    width: 100%;
    padding: 12px 16px;
    border: none;
    border-radius: 12px;
    background: linear-gradient(135deg, #f59e0b, #fb7185);
    color: #1a0f02;
    font-size: 15px;
    font-weight: 800;
    cursor: pointer;
    box-shadow: 0 10px 26px rgba(245, 158, 11, 0.34);
    transition: filter 0.16s, transform 0.16s;
  }
  .submit-btn:hover:not(:disabled) { filter: brightness(1.06); transform: translateY(-1px); }
  .submit-btn:disabled { opacity: 0.6; cursor: not-allowed; }
  .foot {
    margin-top: 16px;
    text-align: center;
    font-size: 11.5px;
    color: #64748b;
  }
</style>
</head>
<body>
  <form class="card" id="loginForm">
    <div class="logo">🌮</div>
    <h1>${safeBrand} · 管理台</h1>
    <p>当前面板已开启访问密码保护，请输入密码继续</p>
    <label for="pwd">访问密码</label>
    <div class="input-wrap">
      <input id="pwd" type="password" autocomplete="current-password" placeholder="请输入管理台密码…" autofocus required />
      <button type="button" class="eye-btn" id="eyeBtn" title="显示/隐藏密码">👁</button>
    </div>
    <div class="err" id="errBox"></div>
    <button type="submit" class="submit-btn" id="submitBtn">解锁进入控制台</button>
    <div class="foot">登录态有效期 14 天 · 仅用于管理台鉴权</div>
  </form>
  <script>
    const pwd = document.getElementById('pwd');
    const errBox = document.getElementById('errBox');
    const submitBtn = document.getElementById('submitBtn');
    const eyeBtn = document.getElementById('eyeBtn');

    eyeBtn.addEventListener('click', () => {
      pwd.type = pwd.type === 'password' ? 'text' : 'password';
      pwd.focus();
    });

    document.getElementById('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox.textContent = '';
      const val = pwd.value;
      if (!val) { errBox.textContent = '请输入密码'; return; }
      submitBtn.disabled = true;
      submitBtn.textContent = '验证中…';
      try {
        const resp = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: val }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          errBox.textContent = data.error || '密码错误';
          pwd.select();
          return;
        }
        window.location.replace('/');
      } catch (err) {
        errBox.textContent = '连接后台失败，请稍后重试';
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = '解锁进入控制台';
      }
    });
  </script>
</body>
</html>`;
}
