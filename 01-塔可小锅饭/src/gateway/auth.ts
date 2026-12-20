import crypto from 'crypto';
import { Account, AccountTier, CookieSeed } from '../shared/types';
import { GatewayFailure } from './errors';

export const Playground = {
  ORIGIN: 'https://aistudio.google.com',
  UPSTREAM: 'https://alkalimakersuite-pa.clients6.google.com',
  RPC: 'https://alkalimakersuite-pa.clients6.google.com/$rpc/google.internal.alkali.applications.makersuite.v1.MakerSuiteService',
  BOOTSTRAP_MODEL: 'gemini-3.8-flash',
  REGION_PAUSE_NOTICE: 'Google AI Studio 当前网络所在地区不受支持。上游调用已暂停，请检查网络环境后在「概览」恢复调用。',

  chatUrl(authUser: number): string {
    const account = authUser > 0 ? `/u/${authUser}` : '';
    return `${Playground.ORIGIN}${account}/prompts/new_chat?temporary=true&model=${Playground.BOOTSTRAP_MODEL}`;
  },
};

export const BrowserUserAgent = {
  FALLBACK:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
  normalize(raw: string): string {
    const chromeMatch = /(?:Headless)?Chrome\/(\d+(?:\.\d+){1,3})/i.exec(raw);
    if (chromeMatch) {
      const platform = /\bLinux\b/i.test(raw)
        ? 'X11; Linux x86_64'
        : /\bMacintosh\b/i.test(raw)
          ? 'Macintosh; Intel Mac OS X 10_15_7'
          : 'Windows NT 10.0; Win64; x64';
      return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMatch[1]} Safari/537.36`;
    }
    return BrowserUserAgent.FALLBACK;
  },
};

export function tierHeaderValue(tier: AccountTier): string | null {
  if (tier === 'PRO') return 'TIER1';
  if (tier === 'ULTRA') return 'TIER2';
  return null;
}

export function tierFromHeader(header: string | null | undefined): AccountTier {
  switch (header?.trim().toUpperCase()) {
    case 'TIER0': return 'FREE';
    case 'TIER1': return 'PRO';
    case 'TIER2': return 'ULTRA';
    default: return 'UNKNOWN';
  }
}

export function parseBenefitTier(raw: string): AccountTier {
  let cleaned = raw.trim();
  if (cleaned.startsWith(")]}'")) cleaned = cleaned.slice(4).trim();
  try {
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) return 'UNKNOWN';
    const first = parsed[0];
    if (first === null || first === undefined) return 'FREE';
    if (first === 0 || first === 3) return 'FREE';
    if (first === 1) return 'PRO';
    if (first === 2) return 'ULTRA';
    return 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
}

const COOKIE_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const AUTH_COOKIE_NAMES = new Set(['SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID']);
const HTTPONLY_SESSION_COOKIE_NAMES = new Set([
  'HSID',
  'SSID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  '__Secure-1PSIDTS',
  '__Secure-3PSIDTS',
]);
const DIAGNOSTIC_COOKIE_LABELS: Array<[string, string]> = [
  ['SAPISID', 'SAPISID'],
  ['__Secure-1PAPISID', '1PAPISID'],
  ['__Secure-3PAPISID', '3PAPISID'],
  ['SID', 'SID'],
  ['HSID', 'HSID'],
  ['SSID', 'SSID'],
  ['__Secure-1PSID', '1PSID'],
  ['__Secure-3PSID', '3PSID'],
  ['__Secure-1PSIDTS', '1PSIDTS'],
  ['__Secure-3PSIDTS', '3PSIDTS'],
  ['SIDCC', 'SIDCC'],
  ['__Secure-1PSIDCC', '1PSIDCC'],
  ['__Secure-3PSIDCC', '3PSIDCC'],
];
const MAX_EXPIRATION_SECONDS = 253_402_300_799;

function allowedDomain(domain: string): boolean {
  const host = domain.replace(/^\./, '').toLowerCase();
  return (
    (host === 'google.com' || host.endsWith('.google.com')) &&
    host.length <= 253 &&
    host.split('.').every((label) => DOMAIN_LABEL_RE.test(label))
  );
}

function validCookiePair(name: string, content: string): boolean {
  if (!COOKIE_NAME_RE.test(name) || content.length === 0) return false;
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    if (c < 0x21 || c > 0x7e || c === 0x3b) return false;
  }
  return true;
}

function validCookiePath(p: string): boolean {
  if (!p.startsWith('/')) return false;
  for (let i = 0; i < p.length; i++) {
    const c = p.charCodeAt(i);
    if (c < 0x21 || c > 0x7e || c === 0x3b || c === 0x3f || c === 0x23) return false;
  }
  return true;
}

function expirationSeconds(raw: unknown): number | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === 'session') return null;
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum)) return expirationSeconds(asNum);
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : expirationSeconds(Math.floor(parsed / 1000));
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw === -1 || raw === 0) return null;
  return Math.floor(raw > MAX_EXPIRATION_SECONDS ? raw / 1000 : raw);
}

const ROOT_GOOGLE_SESSION_COOKIES = new Set([
  'SAPISID',
  '__Secure-1PAPISID',
  '__Secure-3PAPISID',
  'SID',
  'HSID',
  'SSID',
  'APISID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  '__Secure-1PSIDTS',
  '__Secure-3PSIDTS',
  'SIDCC',
  '__Secure-1PSIDCC',
  '__Secure-3PSIDCC',
]);

function normalizeJsonDomain(name: string, rawDomain: string, hostOnly: unknown): string {
  const saved = rawDomain.trim().toLowerCase() || '.google.com';
  if (name.startsWith('__Host-')) return saved.replace(/^\./, '');
  // Google root session cookies always apply to .google.com subdomains even if an exporter marked hostOnly: true.
  if (saved === 'google.com' && ROOT_GOOGLE_SESSION_COOKIES.has(name)) return '.google.com';
  if (hostOnly === true) return saved.replace(/^\./, '');
  if (hostOnly === false) return '.' + saved.replace(/^\./, '');
  // Many JSON exporters omit hostOnly and write "google.com" without a leading dot for root domain cookies.
  if (saved === 'google.com' || saved === 'clients6.google.com') return `.${saved}`;
  return saved;
}

function parseJsonRow(row: any): CookieSeed | null {
  if (!row || typeof row !== 'object') return null;
  const name = typeof row.name === 'string' ? row.name.trim() : '';
  const content = typeof row.value === 'string' ? row.value : null;
  if (!name || content === null) return null;
  const expDate = row.expirationDate !== undefined ? row.expirationDate : null;
  const expires =
    row.session === true || expDate === 0 ? null : expirationSeconds(expDate ?? row.expires);
  const savedDomain =
    typeof row.domain === 'string' && row.domain.trim() ? row.domain.trim().toLowerCase() : '.google.com';
  const domain = normalizeJsonDomain(name, savedDomain, row.hostOnly);
  const path = typeof row.path === 'string' && row.path.trim() ? row.path.trim() : '/';
  let sameSite: 'None' | 'Lax' | 'Strict' | null = null;
  if (typeof row.sameSite === 'string') {
    const s = row.sameSite.toLowerCase();
    if (s === 'no_restriction' || s === 'none') sameSite = 'None';
    else if (s === 'lax') sameSite = 'Lax';
    else if (s === 'strict') sameSite = 'Strict';
  }
  const forceSecure = sameSite === 'None' || name.startsWith('__Secure-') || name.startsWith('__Host-');
  return {
    name,
    content,
    domain,
    path,
    expires,
    secure: forceSecure ? true : typeof row.secure === 'boolean' ? row.secure : true,
    httpOnly: typeof row.httpOnly === 'boolean' ? row.httpOnly : false,
    sameSite,
  };
}

function fromDevToolsTsv(text: string): CookieSeed[] {
  const result: CookieSeed[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const fields = line.split('\t');
    if (fields.length < 4) continue;
    const name = fields[0].trim();
    const content = fields[1].trim();
    const rawDomain = fields[2].trim().toLowerCase();
    const cookiePath = fields[3].trim() || '/';
    if (!name || !content || !allowedDomain(rawDomain)) continue;
    const domain = normalizeJsonDomain(name, rawDomain, undefined);
    const expires = fields[4] ? expirationSeconds(fields[4]) : null;
    const httpOnlyCol = (fields[6] || '').trim().toLowerCase();
    const secureCol = (fields[7] || '').trim().toLowerCase();
    const httpOnly = httpOnlyCol === '✓' || httpOnlyCol === 'true' || httpOnlyCol === 'yes';
    const secure =
      secureCol === '✓' ||
      secureCol === 'true' ||
      secureCol === 'yes' ||
      name.startsWith('__Secure-') ||
      name.startsWith('__Host-') ||
      secureCol === '';
    result.push({
      name,
      content,
      domain,
      path: cookiePath,
      expires,
      secure,
      httpOnly,
      sameSite: null,
    });
  }
  return result;
}

function fromNetscape(text: string): CookieSeed[] {
  const result: CookieSeed[] = [];
  for (const line of text.split(/\r?\n/)) {
    const httpOnly = line.toLowerCase().startsWith('#httponly_');
    if (line.startsWith('#') && !httpOnly) continue;
    const rawLine = httpOnly ? line.slice('#HttpOnly_'.length) : line;
    const fields = rawLine.split('\t');
    if (fields.length < 7) continue;
    const [rawDomain, includeSub, path, secureStr, expStr, name, ...rest] = fields;
    const content = rest.join('\t');
    const subLower = includeSub.toLowerCase();
    if (!allowedDomain(rawDomain.toLowerCase()) || (subLower !== 'true' && subLower !== 'false')) continue;
    const expNum = Number(expStr);
    if (!Number.isFinite(expNum)) continue;
    const expires = expNum === 0 ? null : expirationSeconds(expNum);
    const host = rawDomain.toLowerCase().replace(/^\./, '');
    const domain = subLower === 'true' ? `.${host}` : host;
    result.push({
      name,
      content,
      domain,
      path,
      expires,
      secure: secureStr.toLowerCase() === 'true',
      httpOnly,
      sameSite: null,
    });
  }
  return result;
}

export const CookieImport = {
  parseHeader(raw: string): Array<[string, string]> {
    let body = raw.trim();
    if ((body.startsWith('"') && body.endsWith('"')) || (body.startsWith("'") && body.endsWith("'"))) {
      body = body.slice(1, -1).trim();
    }
    if (body.toLowerCase().startsWith('cookie:')) body = body.slice(7);
    const pairs: Array<[string, string]> = [];
    for (const seg of body.split(/[;\r\n]+/)) {
      const idx = seg.indexOf('=');
      if (idx < 1) continue;
      const name = seg.slice(0, idx).trim();
      const content = seg.slice(idx + 1).trim();
      if (validCookiePair(name, content)) pairs.push([name, content]);
    }
    return pairs;
  },

  hasHttpOnlySessionCookies(names: Iterable<string>): boolean {
    for (const n of names) {
      if (HTTPONLY_SESSION_COOKIE_NAMES.has(n)) return true;
    }
    return false;
  },

  describeDiagnostics(
    cookies: Array<[string, string]> | CookieSeed[],
    storedCount: number,
    authUser: number,
  ): { summary: string; missingHttpOnly: boolean } {
    const nameSet = new Set<string>();
    for (const item of cookies) {
      nameSet.add(Array.isArray(item) ? item[0] : item.name);
    }
    const flags = DIAGNOSTIC_COOKIE_LABELS.map(([full, short]) => `${short}:${nameSet.has(full) ? '✓' : '✗'}`).join(' ');
    const missingHttpOnly = !CookieImport.hasHttpOnlySessionCookies(nameSet);
    const hint =
      storedCount === 0
        ? '（未持久化 Cookie 备份，请重新导入 Cookie 或使用网页登录）'
        : missingHttpOnly
          ? '（缺少 HttpOnly 会话 Cookie，请勿使用 document.cookie，请导出完整 Cookie JSON 或使用网页登录）'
          : '';
    return {
      summary: `cookies=${cookies.length} stored=${storedCount} authUser=${authUser} [${flags}]${hint}`,
      missingHttpOnly,
    };
  },

  parse(input: string, now = Math.floor(Date.now() / 1000)): CookieSeed[] {
    const raw = input.trim();
    if (!raw) throw new Error('请输入 Cookie 字符串或 JSON。');

    let json: any = null;
    try {
      json = JSON.parse(raw);
    } catch {
      json = null;
    }

    let rows: CookieSeed[];
    if (Array.isArray(json)) {
      rows = json.map(parseJsonRow).filter((x: CookieSeed | null): x is CookieSeed => x !== null);
    } else if (json && typeof json === 'object' && Array.isArray(json.cookies)) {
      rows = json.cookies.map(parseJsonRow).filter((x: CookieSeed | null): x is CookieSeed => x !== null);
    } else if (json && typeof json === 'object') {
      const header = typeof json.cookie === 'string' ? json.cookie : typeof json.cookies === 'string' ? json.cookies : null;
      if (header !== null) {
        rows = CookieImport.parseHeader(header).map(([name, content]) => ({
          name,
          content,
          domain: '.google.com',
          path: '/',
          secure: true,
          httpOnly: false,
          sameSite: null,
        }));
      } else {
        rows = Object.entries(json)
          .filter(([, v]) => typeof v === 'string')
          .map(([name, content]) => ({
            name,
            content: content as string,
            domain: '.google.com',
            path: '/',
            secure: true,
            httpOnly: false,
            sameSite: null,
          }));
      }
    } else if (raw.includes('\t')) {
      const netscape = fromNetscape(raw);
      if (netscape.length > 0) {
        rows = netscape;
      } else {
        const devtools = fromDevToolsTsv(raw);
        rows =
          devtools.length > 0
            ? devtools
            : CookieImport.parseHeader(raw).map(([name, content]) => ({
                name,
                content,
                domain: '.google.com',
                path: '/',
                secure: true,
                httpOnly: false,
                sameSite: null,
              }));
      }
    } else {
      rows = CookieImport.parseHeader(raw).map(([name, content]) => ({
        name,
        content,
        domain: '.google.com',
        path: '/',
        secure: true,
        httpOnly: false,
        sameSite: null,
      }));
    }

    const seen = new Set<string>();
    const valid: CookieSeed[] = [];
    for (const item of rows) {
      if (
        !validCookiePair(item.name, item.content) ||
        !validCookiePath(item.path) ||
        !allowedDomain(item.domain) ||
        (item.expires != null && (item.expires <= now || item.expires > MAX_EXPIRATION_SECONDS))
      ) {
        continue;
      }
      const key = `${item.name}\0${item.domain}\0${item.path}`;
      if (!seen.has(key)) {
        seen.add(key);
        valid.push(item);
      }
    }

    if (valid.length === 0) throw new Error('未能从输入内容中解析出有效的 Cookie。');
    if (!valid.some((c) => AUTH_COOKIE_NAMES.has(c.name))) {
      throw new Error('未检测到有效的 Google 登录 Cookie（缺少 SAPISID），请重新导出。');
    }
    return valid;
  },
};

function sha1Hex(text: string): string {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex');
}

function asciiHeader(val: string): string {
  return val.replace(/[^\x20-\x7e\t]/g, '').trim();
}

export function computeSapisidAuthorization(cookies: Array<[string, string]>, epochSeconds = Math.floor(Date.now() / 1000)): string | null {
  const find = (name: string) => cookies.find(([k]) => k === name)?.[1];
  const firstParty = find('__Secure-1PAPISID');
  const thirdParty = find('__Secure-3PAPISID');
  const base = find('SAPISID') ?? firstParty ?? thirdParty;
  if (!base) return null;
  const hash = (content: string) => `${epochSeconds}_${sha1Hex(`${epochSeconds} ${content} ${Playground.ORIGIN}`)}`;
  return `SAPISIDHASH ${hash(base)} SAPISID1PHASH ${hash(firstParty ?? base)} SAPISID3PHASH ${hash(thirdParty ?? base)}`;
}

export class SessionMaterial {
  readonly cookies: Array<[string, string]>;

  constructor(
    readonly upstreamCookies: string,
    readonly studioCookies: string,
    readonly authUser: number,
    readonly userAgent: string,
    readonly apiKey: string,
    readonly templateHeaders: Record<string, string> = {},
  ) {
    this.cookies = CookieImport.parseHeader(upstreamCookies);
  }

  get hasLogin(): boolean {
    return computeSapisidAuthorization(this.cookies) !== null;
  }

  headers(accountTier: AccountTier = 'UNKNOWN', includeTier = true): Record<string, string> {
    const authorization = computeSapisidAuthorization(this.cookies);
    if (!authorization) throw new GatewayFailure(401, 'Google 账号尚未登录');
    const out: Record<string, string> = {};
    const passthrough = new Set([
      'x-user-agent',
      'accept',
      'accept-language',
      'sec-fetch-dest',
      'sec-fetch-mode',
      'sec-fetch-site',
      'x-aistudio-visit-id',
      'x-aistudio-g1-tier',
      'x-goog-encode-response-if-executable',
    ]);
    for (const [k, v] of Object.entries(this.templateHeaders)) {
      const name = k.toLowerCase();
      if (!/^[a-z0-9-]+$/.test(name)) continue;
      if (passthrough.has(name) || name.startsWith('x-goog-ext-')) {
        const clean = asciiHeader(v);
        if (clean) out[name] = clean;
      }
    }

    if (!includeTier) {
      delete out['x-aistudio-g1-tier'];
    } else if (accountTier === 'PRO' || accountTier === 'ULTRA') {
      out['x-aistudio-g1-tier'] = tierHeaderValue(accountTier)!;
    } else if (accountTier === 'FREE') {
      delete out['x-aistudio-g1-tier'];
    } else {
      const capturedTier = tierHeaderValue(tierFromHeader(out['x-aistudio-g1-tier']));
      if (capturedTier) out['x-aistudio-g1-tier'] = capturedTier;
      else delete out['x-aistudio-g1-tier'];
    }

    out['content-type'] = 'application/json+protobuf';
    out['accept'] = out['accept'] || '*/*';
    out['accept-language'] = out['accept-language'] || Intl.DateTimeFormat().resolvedOptions().locale || 'en-US';
    out['sec-fetch-dest'] = out['sec-fetch-dest'] || 'empty';
    out['sec-fetch-mode'] = out['sec-fetch-mode'] || 'cors';
    out['sec-fetch-site'] = out['sec-fetch-site'] || 'same-site';
    out['x-user-agent'] = out['x-user-agent'] || 'grpc-web-javascript/0.1';
    out['origin'] = Playground.ORIGIN;
    out['referer'] = `${Playground.ORIGIN}/`;
    out['x-goog-api-key'] = asciiHeader(this.apiKey);
    out['x-goog-authuser'] = String(Math.max(0, this.authUser));
    out['user-agent'] = asciiHeader(this.userAgent) || BrowserUserAgent.FALLBACK;
    out['authorization'] = authorization;
    out['cookie'] = this.cookies.map(([k, v]) => `${k}=${v}`).join('; ');
    return out;
  }
}

export interface ParsedSetCookieUpdate {
  name: string;
  domain: string;
  path: string;
  deleted: boolean;
  seed: CookieSeed | null;
}

function cookieDomainSpecificity(domain: string): number {
  const hostOnlyBonus = domain.startsWith('.') ? 0 : 1000;
  return hostOnlyBonus + domain.replace(/^\./, '').length;
}

export const AccountCookieJar = {
  header(cookies: CookieSeed[], url: string, nowSec = Math.floor(Date.now() / 1000)): string {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return '';
    }
    const host = target.hostname.toLowerCase();
    if (!allowedDomain(host)) return '';
    const pathname = target.pathname || '/';
    const isHttps = target.protocol === 'https:';

    const matched = cookies
      .filter((c) => {
        if (c.expires != null && c.expires <= nowSec) return false;
        if (c.secure && !isHttps) return false;
        const d = c.domain.toLowerCase();
        const hostMatch = d.startsWith('.')
          ? host === d.slice(1) || host.endsWith(d)
          : host === d;
        if (!hostMatch) return false;
        const cp = c.path || '/';
        if (cp !== '/' && !pathname.startsWith(cp)) return false;
        return true;
      })
      .sort(
        (a, b) =>
          (b.path || '/').length - (a.path || '/').length ||
          cookieDomainSpecificity(b.domain.toLowerCase()) - cookieDomainSpecificity(a.domain.toLowerCase()),
      );

    const seenNames = new Set<string>();
    const deduped: CookieSeed[] = [];
    for (const c of matched) {
      if (seenNames.has(c.name)) continue;
      seenNames.add(c.name);
      deduped.push(c);
    }

    return deduped.map((c) => `${c.name}=${c.content}`).join('; ');
  },

  parseSetCookies(
    url: string,
    setCookieHeaders: string[],
    nowSec = Math.floor(Date.now() / 1000),
  ): ParsedSetCookieUpdate[] {
    let source: URL;
    try {
      source = new URL(url);
    } catch {
      return [];
    }
    if (source.protocol !== 'https:' || !allowedDomain(source.hostname.toLowerCase())) return [];

    const updates: ParsedSetCookieUpdate[] = [];
    for (const raw of setCookieHeaders) {
      const parts = raw.split(';').map((s) => s.trim());
      const first = parts.shift();
      if (!first) continue;
      const eq = first.indexOf('=');
      if (eq < 1) continue;
      const name = first.slice(0, eq).trim();
      const content = first.slice(eq + 1).trim();
      if (!COOKIE_NAME_RE.test(name)) continue;

      let domainAttr = '';
      let cookiePath = '/';
      let secure = false;
      let httpOnly = false;
      let maxAgeExpires: number | null = null;
      let dateExpires: number | null = null;
      let sameSite: 'None' | 'Lax' | 'Strict' | null = null;
      let partitioned = false;

      for (const attr of parts) {
        const idx = attr.indexOf('=');
        const k = (idx >= 0 ? attr.slice(0, idx) : attr).trim().toLowerCase();
        const v = idx >= 0 ? attr.slice(idx + 1).trim() : '';
        if (k === 'partitioned') partitioned = true;
        else if (k === 'domain' && v) domainAttr = v.toLowerCase();
        else if (k === 'path' && v.startsWith('/')) cookiePath = v;
        else if (k === 'secure') secure = true;
        else if (k === 'httponly') httpOnly = true;
        else if (k === 'max-age') {
          const secs = Number(v);
          if (Number.isFinite(secs)) maxAgeExpires = nowSec + Math.floor(secs);
        } else if (k === 'expires') {
          const t = Date.parse(v);
          if (!Number.isNaN(t)) dateExpires = Math.floor(t / 1000);
        } else if (k === 'samesite') {
          const s = v.toLowerCase();
          if (s === 'none') sameSite = 'None';
          else if (s === 'lax') sameSite = 'Lax';
          else if (s === 'strict') sameSite = 'Strict';
        }
      }

      if (partitioned) continue;
      const isHostPrefix = name.startsWith('__Host-');
      const domain =
        domainAttr && !isHostPrefix
          ? `.${domainAttr.replace(/^\./, '')}`
          : source.hostname.toLowerCase();
      if (!allowedDomain(domain)) continue;

      // Per RFC 6265 §5.3, Max-Age takes precedence over Expires regardless of attribute order.
      const expires = maxAgeExpires ?? dateExpires;
      const deleted = (expires != null && expires <= nowSec) || content.length === 0;
      const forceSecure = isHostPrefix || name.startsWith('__Secure-') || sameSite === 'None';
      updates.push({
        name,
        domain,
        path: isHostPrefix ? '/' : cookiePath,
        deleted,
        seed: deleted
          ? null
          : {
              name,
              content,
              domain,
              path: isHostPrefix ? '/' : cookiePath,
              expires,
              secure: forceSecure ? true : secure,
              httpOnly,
              sameSite,
            },
      });
    }
    return updates;
  },

  accept(
    cookies: CookieSeed[],
    url: string,
    setCookieHeaders: string[],
    nowSec = Math.floor(Date.now() / 1000),
  ): CookieSeed[] {
    const updates = AccountCookieJar.parseSetCookies(url, setCookieHeaders, nowSec);
    if (updates.length === 0) return cookies;

    const map = new Map<string, CookieSeed>();
    for (const c of cookies) {
      if (c.expires == null || c.expires > nowSec) {
        map.set(`${c.name}\0${c.domain.toLowerCase()}\0${c.path || '/'}`, c);
      }
    }

    for (const upd of updates) {
      const domainLower = upd.domain.toLowerCase();
      const key = `${upd.name}\0${domainLower}\0${upd.path}`;
      const bareDomain = domainLower.replace(/^\./, '');
      const altDomain = domainLower.startsWith('.') ? bareDomain : `.${bareDomain}`;
      const altKey = `${upd.name}\0${altDomain}\0${upd.path}`;

      if (upd.deleted || !upd.seed) {
        map.delete(key);
        if (domainLower === '.google.com') map.delete(altKey);
      } else {
        // Clear stale bare-domain duplicate when Google rotates a domain cookie (e.g. google.com vs .google.com)
        if (domainLower.startsWith('.')) map.delete(altKey);
        map.set(key, upd.seed);
      }
    }

    return [...map.values()];
  },

  merge(
    existing: CookieSeed[],
    incoming: CookieSeed[],
    nowSec = Math.floor(Date.now() / 1000),
  ): CookieSeed[] {
    const map = new Map<string, CookieSeed>();
    for (const c of existing) {
      if (c.expires == null || c.expires > nowSec) {
        map.set(`${c.name}\0${c.domain.toLowerCase()}\0${c.path || '/'}`, c);
      }
    }
    for (const c of incoming) {
      if (c.expires != null && c.expires <= nowSec) continue;
      const domainLower = c.domain.toLowerCase();
      const cp = c.path || '/';
      const bareDomain = domainLower.replace(/^\./, '');
      if (domainLower.startsWith('.')) {
        map.delete(`${c.name}\0${bareDomain}\0${cp}`);
      }
      map.set(`${c.name}\0${domainLower}\0${cp}`, c);
    }
    return [...map.values()];
  },
};

export interface SignedRequest {
  proof: string;
  session: SessionMaterial;
}

export interface AccountSigner {
  isEditing(accountId: string): boolean;
  supportsAccount(account: Account): boolean;
  material(account: Account, allowOffline?: boolean): Promise<SessionMaterial>;
  sign(account: Account, digest: string, reload: boolean, promptSample?: string): Promise<SignedRequest>;
  acceptCookies(account: Account, url: string, setCookieHeaders: string[], allowOffline?: boolean): Promise<void>;
  refreshSession?(account: Account, force?: boolean): Promise<boolean>;
}
