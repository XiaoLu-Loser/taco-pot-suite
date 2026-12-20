import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { BrowserUserAgent, computeSapisidAuthorization, CookieImport, Playground } from './auth';
import { UpstreamFailure } from './errors';

export interface WaaChallenge {
  messageId: string;
  interpreterJavaScript: string;
  interpreterUrl: string | null;
  interpreterHash: string;
  program: string;
  globalName: string;
  experimentsBlob: string;
}

export interface WaaExperimentSignals {
  values: number[];
  types: number[];
  storedState: string | null;
}

export interface WaaPageMetadata {
  apiKey: string;
  email: string;
  authUser: number | null;
  finalUrl: string;
}

export interface WaaLoggingContextResult {
  extensionHeader: string;
  acceptTermsBody: string | null;
}

export interface CookieRotateResult {
  ok: boolean;
  status: number;
  rotatedNames: string[];
  rateLimited: boolean;
  unauthorized: boolean;
  hfcrSeconds?: number | null;
}

export class WaaFailure extends Error {
  readonly kind: 'NOT_SIGNED_IN' | 'AUTH' | 'VERIFICATION' | 'REGION' | 'INVALID' | 'HASH' | 'HTTP';
  readonly statusCode?: number;

  constructor(
    kind: WaaFailure['kind'],
    message: string,
    statusCode?: number,
  ) {
    super(message);
    this.name = 'WaaFailure';
    this.kind = kind;
    this.statusCode = statusCode;
  }
}

export interface WaaCookieBridge {
  cookiesFor(url: string): Promise<string>;
  acceptSetCookies(url: string, headers: string[]): Promise<void>;
}

const API_KEY_RE = /"WIu0Nc":"([^"]{10,256})"/;
const EMAIL_RE = /"oPEP7c":"([^"@\s]+@[^"\s]+)"/;
const AUTH_USER_JSON_RE = /"QrtxK":(?:"(\d+)"|(\d+))/;
const AUTH_USER_PATH_RE = /^\/u\/(\d+)(?:\/|$)/;

function firstNonEmptyString(el: any): string {
  if (typeof el === 'string' && el.length > 0) return el;
  if (Array.isArray(el)) {
    for (const item of el) {
      if (typeof item === 'string' && item.length > 0) return item;
    }
  }
  return '';
}

function appendVarint(initial: bigint, out: number[]): void {
  let v = BigInt.asUintN(64, initial);
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
}

export const WaaProtocol = {
  CREATE_URL: 'https://waa-pa.clients6.google.com/$rpc/google.internal.waa.v1.Waa/Create',
  LOGGING_CONTEXT_URL: `${Playground.RPC}/GetLoggingContext`,
  ACCEPT_TERMS_URL: `${Playground.RPC}/AcceptTerms`,
  ROTATE_COOKIES_URL: 'https://accounts.google.com/RotateCookies',
  ROTATE_COOKIES_PAGE_URL: `https://accounts.google.com/RotateCookiesPage?origin=${encodeURIComponent(Playground.ORIGIN)}&rot=1`,
  ROTATE_SENTINEL_BODY: '[000,"-0000000000000000000"]',
  REQUEST_KEY: 'lmnUSbltwc5ULv48iKLX',
  WAA_API_KEY: 'AIzaSyBGb5fGAyC-pRcRU6MUHb__b_vKha71HRE',
  VM_LIFETIME_MS: 12 * 3600 * 1000,

  newVisitId(): string {
    const uuid = crypto.randomUUID().toLowerCase();
    return 'v1_' + Buffer.from(uuid, 'utf8').toString('base64');
  },

  interpreterHash(data: Buffer | Uint8Array): string {
    return crypto.createHash('sha256').update(data).digest('base64url');
  },

  stripXssiPrefix(raw: string): string {
    const trimmed = raw.trim();
    return trimmed.startsWith(")]}'") ? trimmed.slice(4).trim() : trimmed;
  },

  parseChallenge(raw: string): WaaChallenge {
    const cleaned = WaaProtocol.stripXssiPrefix(raw);
    let outer: any;
    try {
      outer = JSON.parse(cleaned);
    } catch {
      throw new WaaFailure('INVALID', 'WAA Challenge 解析失败：响应不是 JSON 数组');
    }
    if (!Array.isArray(outer)) {
      throw new WaaFailure('INVALID', 'WAA Challenge 解析失败：响应不是 JSON 数组');
    }

    let fields: any[];
    if (outer.length > 1 && typeof outer[1] === 'string' && outer[1].length > 0) {
      const decoded = Buffer.from(outer[1].replace(/\s+/g, ''), 'base64');
      const shifted = Buffer.alloc(decoded.length);
      for (let i = 0; i < decoded.length; i++) {
        shifted[i] = (decoded[i] + 97) & 0xff;
      }
      try {
        const inner = JSON.parse(shifted.toString('utf8'));
        if (!Array.isArray(inner)) throw new Error('not array');
        fields = inner;
      } catch {
        throw new WaaFailure('INVALID', 'WAA Challenge 解析失败：解码后的 Challenge 不是 JSON 数组');
      }
    } else if (Array.isArray(outer[0]) && outer[0].length > 0) {
      fields = outer[0];
    } else {
      throw new WaaFailure('INVALID', 'WAA Challenge 解析失败：响应缺少 Challenge 载荷');
    }

    if (fields.length < 6) {
      throw new WaaFailure('INVALID', `WAA Challenge 解析失败：Challenge 字段数量不足（${fields.length}）`);
    }

    const messageId = typeof fields[0] === 'string' ? fields[0] : '';
    const inlineJs = firstNonEmptyString(fields[1]);
    const rawPath = firstNonEmptyString(fields[2]);
    let interpreterUrl: string | null = null;
    if (rawPath) {
      const normalized = /^https?:/i.test(rawPath) ? rawPath : `https:${rawPath}`;
      try {
        interpreterUrl = new URL(normalized).toString();
      } catch {
        interpreterUrl = null;
      }
    }
    const hash = typeof fields[3] === 'string' ? fields[3] : '';
    const program = typeof fields[4] === 'string' ? fields[4] : '';
    const globalName = typeof fields[5] === 'string' ? fields[5] : '';
    const experimentsBlob = fields.length > 7 && typeof fields[7] === 'string' ? fields[7] : '';

    if (!hash || !program || !globalName) {
      throw new WaaFailure('INVALID', 'WAA Challenge 解析失败：缺少解释器哈希、程序或全局入口名');
    }

    return {
      messageId,
      interpreterJavaScript: inlineJs,
      interpreterUrl,
      interpreterHash: hash,
      program,
      globalName,
      experimentsBlob,
    };
  },

  parseExperimentSignals(blob: string): WaaExperimentSignals {
    const trimmed = blob.trim();
    if (!trimmed) return { values: [], types: [], storedState: null };
    let fields: any;
    try {
      fields = JSON.parse(trimmed);
    } catch {
      return { values: [], types: [], storedState: null };
    }
    if (!Array.isArray(fields)) return { values: [], types: [], storedState: null };

    const storedState = typeof fields[4] === 'string' && fields[4].length > 0 ? fields[4] : null;
    const low: number[] = [];
    const high: number[] = [];
    if (Array.isArray(fields[5])) {
      for (const pair of fields[5]) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        if (typeof pair[0] !== 'number' || typeof pair[1] !== 'number') continue;
        if (pair[1] <= 53) low.push(pair[0]);
        else high.push(pair[0]);
      }
    }
    const values = [...low, ...high];
    const types = [...low.map(() => 1), ...high.map(() => 2)];
    return { values, types, storedState };
  },

  encodeJspbFields(raw: string): Buffer {
    const cleaned = WaaProtocol.stripXssiPrefix(raw);
    let fields: any;
    try {
      fields = JSON.parse(cleaned);
    } catch {
      throw new WaaFailure('INVALID', 'GetLoggingContext 响应不是 JSON 数组');
    }
    if (!Array.isArray(fields)) {
      throw new WaaFailure('INVALID', 'GetLoggingContext 响应不是 JSON 数组');
    }
    const out: number[] = [];
    fields.forEach((field, index) => {
      const num = BigInt(index + 1);
      if (field === null || field === undefined) return;
      if (typeof field === 'string') {
        const bytes = Buffer.from(field, 'utf8');
        appendVarint((num << 3n) | 2n, out);
        appendVarint(BigInt(bytes.length), out);
        for (const b of bytes) out.push(b);
      } else if (typeof field === 'boolean') {
        appendVarint(num << 3n, out);
        appendVarint(field ? 1n : 0n, out);
      } else if (typeof field === 'number') {
        if (!Number.isFinite(field) || !Number.isInteger(field)) {
          throw new WaaFailure('INVALID', `GetLoggingContext 字段 ${index + 1} 不是整数`);
        }
        appendVarint(num << 3n, out);
        appendVarint(BigInt(field), out);
      }
    });
    return Buffer.from(out);
  },

  acceptTermsRequestBody(loggingContextRaw: string): string | null {
    const cleaned = WaaProtocol.stripXssiPrefix(loggingContextRaw);
    let fields: any;
    try {
      fields = JSON.parse(cleaned);
    } catch {
      return null;
    }
    if (!Array.isArray(fields) || fields.length <= 6 || fields[5] == null || fields[6] == null) return null;
    const alreadyAccepted =
      typeof fields[5] === 'boolean' ? fields[5] : typeof fields[5] === 'number' ? fields[5] !== 0 : null;
    if (alreadyAccepted === null || alreadyAccepted) return null;

    const payload: any[] = new Array(9).fill(null);
    payload[0] = 'users/me';
    payload[5] = 1;
    payload[8] = 1;
    if (typeof fields[6] === 'number' && fields[6] !== 0) payload[2] = fields[6];
    if (fields.length > 14 && typeof fields[14] === 'number' && fields[14] !== 0) payload[6] = fields[14];
    const onboarded = fields.length > 9 && typeof fields[9] === 'number' ? fields[9] : 0;
    if (fields.length <= 9 || fields[9] == null || onboarded === 0) payload[8] = 5;
    return JSON.stringify(payload);
  },

  extractPageMetadata(html: string, finalUrl = Playground.chatUrl(0)): WaaPageMetadata {
    const apiKey = API_KEY_RE.exec(html)?.[1] ?? '';
    const rawEmail = EMAIL_RE.exec(html)?.[1] ?? '';
    const email = rawEmail && rawEmail.length <= 160 && !rawEmail.endsWith('.gserviceaccount.com') ? rawEmail : '';
    const m = AUTH_USER_JSON_RE.exec(html);
    const htmlIdxStr = m?.[1] || m?.[2];
    const htmlIndex = htmlIdxStr !== undefined ? Number(htmlIdxStr) : null;
    const urlIndex = WaaProtocol.authUserInUrl(finalUrl);
    return {
      apiKey,
      email,
      authUser: htmlIndex !== null && htmlIndex >= 0 ? htmlIndex : urlIndex,
      finalUrl,
    };
  },

  authUserInUrl(url: string): number | null {
    try {
      const pathname = new URL(url).pathname;
      const m = AUTH_USER_PATH_RE.exec(pathname);
      if (m) return Number(m[1]);
      if (pathname === '/prompts' || pathname.startsWith('/prompts/')) return 0;
      return null;
    } catch {
      return null;
    }
  },

  isGoogleAccountsHost(host: string): boolean {
    const lower = host.toLowerCase();
    if (lower === 'accounts.google.com') return true;
    if (!lower.startsWith('accounts.google.')) return false;
    const parts = lower.slice('accounts.google.'.length).split('.');
    return parts.length >= 1 && parts.length <= 2 && parts.every((p) => /^[a-z]{2,3}$/.test(p));
  },

  isInteractiveAccountsUrl(url: URL): boolean {
    const p = url.pathname.toLowerCase();
    if (
      p.startsWith('/v3/signin') ||
      p.startsWith('/signin/v2') ||
      p.startsWith('/signin/rejected') ||
      p.startsWith('/signin/challenge') ||
      p.startsWith('/interactivelogin') ||
      p.startsWith('/accountchooser') ||
      p.startsWith('/addsession') ||
      p.startsWith('/serviceloginauth') ||
      p.includes('/challenge/')
    ) {
      return true;
    }
    if (p.startsWith('/servicelogin') && url.searchParams.get('passive')?.toLowerCase() === 'false') {
      return true;
    }
    return false;
  },

  extractRotateNonce(html: string): string | null {
    const match = /\binit\(\s*['"]([^'"]{4,128})['"]/.exec(html);
    return match?.[1] ?? null;
  },

  extractHfcrSeconds(raw: string): number | null {
    const cleaned = WaaProtocol.stripXssiPrefix(raw);
    try {
      const parsed = JSON.parse(cleaned);
      if (!Array.isArray(parsed)) return null;
      for (const item of parsed) {
        if (Array.isArray(item) && item[0] === 'identity.hfcr' && typeof item[1] === 'number' && Number.isFinite(item[1]) && item[1] >= 60) {
          return Math.floor(item[1]);
        }
      }
    } catch {
      // ignore non-JSON body
    }
    return null;
  },
};

export const WaaShellBridge = {
  SHELL_HTML:
    '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Google AI Studio</title></head>\n<body><ms-prompt-box><textarea></textarea></ms-prompt-box></body>\n</html>',
  SANDBOX_FRAME_HTML: '<!DOCTYPE html>',

  initVmExpression(
    interpreterHash: string,
    interpreterSource: string,
    globalName: string,
    program: string,
    signals: WaaExperimentSignals,
  ): string {
    return `(async () => {
      if (window.__waaVM && typeof window.__waaVM.shutdown === "function") {
        try { window.__waaVM.shutdown(); } catch (_) {}
      }
      window.__waaVM = null;

      const hash = ${JSON.stringify(interpreterHash)};
      const gName = ${JSON.stringify(globalName)};
      if (!gName) throw new Error("缺少 WAA 全局入口名");

      if (window.__waaInterpreterHash !== hash || !window[gName] || typeof window[gName].a !== "function") {
        const source = ${JSON.stringify(interpreterSource)};
        if (!source) throw new Error("WAA 解释器源码为空");
        const script = document.createElement("script");
        script.textContent = source;
        (document.head || document.documentElement).appendChild(script);
        script.remove();
        window.__waaInterpreterHash = hash;
      }

      const holder = window[gName];
      if (!holder || typeof holder.a !== "function") {
        throw new Error("WAA 解释器未暴露初始化函数: " + gName);
      }

      const signals = [${JSON.stringify(signals.values)}, ${JSON.stringify(signals.types)}];
      const stored = ${JSON.stringify(signals.storedState ?? '')};
      const state0 = stored.length > 0 ? stored : undefined;
      const noop = function () {};
      const loggers = [noop, noop, noop, noop];

      await new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (!settled) { settled = true; reject(new Error("WAA VM 初始化超时")); }
        }, 15000);
        try {
          holder.a(
            ${JSON.stringify(program)},
            function (snapshotFn, shutdownFn) {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              if (typeof snapshotFn !== "function") {
                reject(new Error("WAA 解释器未返回 snapshot 函数"));
                return;
              }
              window.__waaVM = {
                snapshot: snapshotFn,
                shutdown: typeof shutdownFn === "function" ? shutdownFn : null
              };
              resolve(true);
            },
            true,
            undefined,
            noop,
            signals,
            state0,
            false,
            loggers
          );
        } catch (err) {
          if (!settled) { settled = true; clearTimeout(timer); reject(err); }
        }
      });
      return { ok: true };
    })()`;
  },

  snapshotExpression(digest: string, promptSample: string): string {
    return `(async () => {
      const vm = window.__waaVM;
      if (!vm || typeof vm.snapshot !== "function") throw new Error("WAA VM 尚未就绪");
      const ta = document.querySelector("ms-prompt-box textarea");
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      const setTextareaValue = (value) => {
        if (!ta) return;
        if (setter) setter.call(ta, value); else ta.value = value;
      };
      const digestText = ${JSON.stringify(digest)};
      const nextSample = ${JSON.stringify(promptSample)};
      if (ta && (digestText.length > 0 || nextSample.length > 0)) {
        const effectiveSample = nextSample.length > 0 ? nextSample : "hi";
        setTextareaValue(effectiveSample);
        let inputEvt;
        try {
          inputEvt = new window.InputEvent("input", { bubbles: true, inputType: "insertText", data: effectiveSample });
        } catch (_) {
          inputEvt = new window.Event("input", { bubbles: true });
        }
        ta.dispatchEvent(inputEvt);
        ta.dispatchEvent(new window.Event("change", { bubbles: true }));
      }
      const binding = digestText.length > 0 ? { content: digestText } : undefined;
      try {
        const proof = await new Promise((resolve, reject) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (!settled) { settled = true; reject(new Error("WAA snapshot 计算超时")); }
          }, 15000);
          try {
            vm.snapshot(
              function (value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(String(value || ""));
              },
              [binding, undefined, undefined, undefined]
            );
          } catch (err) {
            if (!settled) { settled = true; clearTimeout(timer); reject(err); }
          }
        });
        return { proof };
      } finally {
        if (ta && ta.value !== "") setTextareaValue("");
      }
    })()`;
  },

  SHUTDOWN_EXPRESSION: `(() => {
    if (window.__waaVM && typeof window.__waaVM.shutdown === "function") {
      try { window.__waaVM.shutdown(); } catch (_) {}
    }
    window.__waaVM = null;
    return { ok: true };
  })()`,
};

export class WaaInterpreterCache {
  private readonly memory = new Map<string, string>();

  constructor(private readonly cacheDir?: string) {}

  async load(hash: string): Promise<string | null> {
    const cached = this.memory.get(hash);
    if (cached) return cached;
    const file = this.fileFor(hash);
    if (!file || !fs.existsSync(file)) return null;
    try {
      const bytes = await fs.promises.readFile(file);
      if (WaaProtocol.interpreterHash(bytes) !== hash) return null;
      const text = bytes.toString('utf8');
      this.memory.set(hash, text);
      return text;
    } catch {
      return null;
    }
  }

  async store(source: string, hash: string): Promise<void> {
    const bytes = Buffer.from(source, 'utf8');
    if (WaaProtocol.interpreterHash(bytes) !== hash) return;
    this.memory.set(hash, source);
    const file = this.fileFor(hash);
    if (!file) return;
    try {
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, bytes);
    } catch {
      // ignore disk cache write errors
    }
  }

  private fileFor(hash: string): string | null {
    if (!this.cacheDir) return null;
    const safe = hash.replace(/[^a-zA-Z0-9_-]/g, '');
    return safe ? path.join(this.cacheDir, `${safe}.js`) : null;
  }
}

function getSetCookies(headers: Headers): string[] {
  if (typeof (headers as any).getSetCookie === 'function') {
    return (headers as any).getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function extractSetCookieNames(setCookieHeaders: string[]): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of setCookieHeaders) {
    const first = raw.split(';', 1)[0] || '';
    const eq = first.indexOf('=');
    if (eq < 1) continue;
    const name = first.slice(0, eq).trim();
    const value = first.slice(eq + 1).trim();
    if (name && value && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

const ROTATABLE_SESSION_COOKIES = new Set([
  'SID',
  'HSID',
  'SSID',
  'SAPISID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  '__Secure-1PAPISID',
  '__Secure-3PAPISID',
]);

export class WaaNetworkClient {
  private readonly allowedPageHost: string;

  constructor(
    private readonly pageOrigin = Playground.ORIGIN,
    private readonly loggingContextUrl = WaaProtocol.LOGGING_CONTEXT_URL,
    private readonly acceptTermsUrl = WaaProtocol.ACCEPT_TERMS_URL,
    private readonly createUrl = WaaProtocol.CREATE_URL,
    private readonly rotateCookiesUrl = WaaProtocol.ROTATE_COOKIES_URL,
    private readonly rotateCookiesPageUrl = WaaProtocol.ROTATE_COOKIES_PAGE_URL,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.allowedPageHost = new URL(pageOrigin).hostname.toLowerCase();
  }

  async rotateCookies(userAgent: string, cookieBridge: WaaCookieBridge): Promise<CookieRotateResult> {
    const initialCookieHeader = await cookieBridge.cookiesFor(this.rotateCookiesUrl);
    const parsedInitial = CookieImport.parseHeader(initialCookieHeader);
    if (!parsedInitial.some(([name]) => ROTATABLE_SESSION_COOKIES.has(name))) {
      return { ok: false, status: 0, rotatedNames: [], rateLimited: false, unauthorized: true };
    }

    const ua = userAgent || BrowserUserAgent.FALLBACK;
    const acceptLang = Intl.DateTimeFormat().resolvedOptions().locale || 'en-US';
    const rotateOrigin = new URL(this.rotateCookiesUrl).origin;
    const rotatedNames = new Set<string>();

    let hfcrSeconds: number | null = null;

    const postRotate = async (body: string): Promise<Response> => {
      const cookieHeader = await cookieBridge.cookiesFor(this.rotateCookiesUrl);
      const resp = await this.fetchImpl(this.rotateCookiesUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: '*/*',
          'accept-language': acceptLang,
          origin: rotateOrigin,
          referer: this.rotateCookiesPageUrl,
          'sec-fetch-dest': 'empty',
          'sec-fetch-mode': 'cors',
          'sec-fetch-site': 'same-origin',
          'user-agent': ua,
          cookie: cookieHeader,
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(12_000),
      });
      if (resp.status === 200) {
        const setCookies = getSetCookies(resp.headers);
        if (setCookies.length > 0) {
          await cookieBridge.acceptSetCookies(this.rotateCookiesUrl, setCookies);
          for (const n of extractSetCookieNames(setCookies)) rotatedNames.add(n);
        }
        try {
          const parsedHfcr = WaaProtocol.extractHfcrSeconds(await resp.text());
          if (parsedHfcr != null) hfcrSeconds = parsedHfcr;
        } catch {
          // ignore body read error
        }
      }
      return resp;
    };

    const hasTsCookie = (names: Set<string>) =>
      names.has('__Secure-1PSIDTS') || names.has('__Secure-3PSIDTS');

    const first = await postRotate(WaaProtocol.ROTATE_SENTINEL_BODY);
    if (first.status === 200 && hasTsCookie(rotatedNames)) {
      return {
        ok: true,
        status: 200,
        rotatedNames: [...rotatedNames],
        rateLimited: false,
        unauthorized: false,
        hfcrSeconds,
      };
    }
    if (first.status === 429) {
      return {
        ok: false,
        status: 429,
        rotatedNames: [...rotatedNames],
        rateLimited: true,
        unauthorized: false,
        hfcrSeconds,
      };
    }
    if (first.status === 401 || first.status === 403) {
      return {
        ok: false,
        status: first.status,
        rotatedNames: [...rotatedNames],
        rateLimited: false,
        unauthorized: true,
        hfcrSeconds,
      };
    }

    // Fetch live RotateCookiesPage nonce whenever sentinel returned HTTP 400 OR returned 200 without rotating 1PSIDTS/3PSIDTS.
    if (first.status === 400 || first.status === 200) {
      try {
        const pageCookieHeader = await cookieBridge.cookiesFor(this.rotateCookiesPageUrl);
        const pageResp = await this.fetchImpl(this.rotateCookiesPageUrl, {
          method: 'GET',
          headers: {
            accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'accept-language': acceptLang,
            referer: `${this.pageOrigin}/`,
            'sec-fetch-dest': 'iframe',
            'sec-fetch-mode': 'navigate',
            'sec-fetch-site': 'same-site',
            'user-agent': ua,
            ...(pageCookieHeader ? { cookie: pageCookieHeader } : {}),
          },
          redirect: 'manual',
          signal: AbortSignal.timeout(10_000),
        });
        if (pageResp.status === 200) {
          const pageSetCookies = getSetCookies(pageResp.headers);
          if (pageSetCookies.length > 0) {
            await cookieBridge.acceptSetCookies(this.rotateCookiesPageUrl, pageSetCookies);
            for (const n of extractSetCookieNames(pageSetCookies)) rotatedNames.add(n);
          }
          const nonce = WaaProtocol.extractRotateNonce(await pageResp.text());
          if (nonce) {
            const second = await postRotate(JSON.stringify([0, nonce]));
            return {
              ok: second.status === 200,
              status: second.status,
              rotatedNames: [...rotatedNames],
              rateLimited: second.status === 429,
              unauthorized: second.status === 401 || second.status === 403,
              hfcrSeconds,
            };
          }
        }
      } catch {
        // fall through to first status
      }
      if (first.status === 200) {
        return {
          ok: true,
          status: 200,
          rotatedNames: [...rotatedNames],
          rateLimited: false,
          unauthorized: false,
          hfcrSeconds,
        };
      }
    }

    return {
      ok: false,
      status: first.status,
      rotatedNames: [...rotatedNames],
      rateLimited: false,
      unauthorized: false,
      hfcrSeconds,
    };
  }

  async fetchPageMetadata(
    authUser: number,
    userAgent: string,
    cookieBridge: WaaCookieBridge,
    options?: { allowRotateRecovery?: boolean },
  ): Promise<WaaPageMetadata> {
    const accountPrefix = authUser > 0 ? `/u/${authUser}` : '';
    const initialUrl = `${this.pageOrigin}${accountPrefix}/prompts/new_chat?temporary=true&model=${Playground.BOOTSTRAP_MODEL}`;
    let targetUrl = initialUrl;
    const acceptLang = Intl.DateTimeFormat().resolvedOptions().locale || 'en-US';
    const allowRotateRecovery = options?.allowRotateRecovery !== false;
    let rotatedOnce = false;
    let passiveSsoTried = false;
    let accountsHops = 0;

    for (let hop = 0; hop < 14; hop++) {
      const currentHost = new URL(targetUrl).hostname.toLowerCase();
      const cookieHeader = await cookieBridge.cookiesFor(targetUrl);
      const headers: Record<string, string> = {
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': acceptLang,
        'user-agent': userAgent || BrowserUserAgent.FALLBACK,
        'sec-fetch-dest': 'document',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-site': hop === 0 ? 'none' : 'same-site',
      };
      if (cookieHeader) headers.cookie = cookieHeader;

      const resp = await this.fetchImpl(targetUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      const setCookies = getSetCookies(resp.headers);
      if (setCookies.length > 0) await cookieBridge.acceptSetCookies(targetUrl, setCookies);

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get('location');
        if (location) {
          const next = new URL(location, targetUrl);
          const host = next.hostname.toLowerCase();
          if (host === this.allowedPageHost && next.pathname.includes('/available-regions')) {
            throw new WaaFailure('REGION', Playground.REGION_PAUSE_NOTICE);
          }
          if (WaaProtocol.isGoogleAccountsHost(host)) {
            // Before failing or following ServiceLogin, try rotating __Secure-1PSIDTS once if jumping from AI Studio.
            if (!rotatedOnce && allowRotateRecovery && !WaaProtocol.isGoogleAccountsHost(currentHost)) {
              rotatedOnce = true;
              try {
                const rot = await this.rotateCookies(userAgent, cookieBridge);
                if (rot.ok && rot.rotatedNames.length > 0) {
                  targetUrl = initialUrl;
                  continue;
                }
              } catch {
                // proceed to passive redirect or auth failure
              }
            }
            if (WaaProtocol.isInteractiveAccountsUrl(next)) {
              throw new WaaFailure('AUTH', '当前账号登录已失效，请重新登录 Google 账号。');
            }
            accountsHops++;
            if (accountsHops > 5) {
              throw new WaaFailure('AUTH', '当前账号登录已失效，请重新登录 Google 账号。');
            }
            targetUrl = next.toString();
            continue;
          }
          if (host !== this.allowedPageHost) {
            throw new WaaFailure('HTTP', `AI Studio 页面跳转到未支持域名：${host}`, resp.status);
          }
          targetUrl = next.toString();
          continue;
        }
      }

      if (resp.status === 401 && !WaaProtocol.isGoogleAccountsHost(currentHost)) {
        // AI Studio sometimes returns direct HTTP 401 when OSID / 1PSIDTS expires instead of 302.
        // Try rotating short-lived cookies first, then fall back to passive Google SSO handshake.
        if (!rotatedOnce && allowRotateRecovery) {
          rotatedOnce = true;
          try {
            const rot = await this.rotateCookies(userAgent, cookieBridge);
            if (rot.ok) {
              targetUrl = initialUrl;
              continue;
            }
          } catch {
            // fall through to passive SSO
          }
        }
        if (!passiveSsoTried && allowRotateRecovery) {
          passiveSsoTried = true;
          targetUrl = `https://accounts.google.com/ServiceLogin?passive=1209600&osid=1&continue=${encodeURIComponent(initialUrl)}`;
          continue;
        }
      }

      if (resp.status !== 200) {
        throw new WaaFailure('HTTP', `AI Studio 页面返回 HTTP ${resp.status}：无法加载页面元数据`, resp.status);
      }
      if (WaaProtocol.isGoogleAccountsHost(currentHost)) {
        throw new WaaFailure('AUTH', '当前账号登录已失效，请重新登录 Google 账号。');
      }
      const html = await resp.text();
      return WaaProtocol.extractPageMetadata(html, targetUrl);
    }
    throw new WaaFailure('HTTP', 'AI Studio 页面重定向次数过多', 310);
  }

  async fetchLoggingContext(
    authUser: number,
    apiKey: string,
    visitId: string,
    userAgent: string,
    cookieBridge: WaaCookieBridge,
  ): Promise<WaaLoggingContextResult> {
    const headers = await this.buildRpcHeaders(this.loggingContextUrl, authUser, apiKey, visitId, userAgent, cookieBridge);
    const resp = await this.fetchImpl(this.loggingContextUrl, {
      method: 'POST',
      headers,
      body: '[]',
      redirect: 'manual',
      signal: AbortSignal.timeout(12_000),
    });
    const setCookies = getSetCookies(resp.headers);
    if (setCookies.length > 0) await cookieBridge.acceptSetCookies(this.loggingContextUrl, setCookies);
    const text = await resp.text();
    if (resp.status !== 200) throw this.classifyRpcError('GetLoggingContext', resp.status, text);
    const encoded = WaaProtocol.encodeJspbFields(text);
    return {
      extensionHeader: encoded.toString('base64'),
      acceptTermsBody: WaaProtocol.acceptTermsRequestBody(text),
    };
  }

  async submitAcceptTerms(
    authUser: number,
    apiKey: string,
    visitId: string,
    bodyJson: string,
    userAgent: string,
    cookieBridge: WaaCookieBridge,
  ): Promise<void> {
    const headers = await this.buildRpcHeaders(this.acceptTermsUrl, authUser, apiKey, visitId, userAgent, cookieBridge);
    const resp = await this.fetchImpl(this.acceptTermsUrl, {
      method: 'POST',
      headers,
      body: bodyJson,
      redirect: 'manual',
      signal: AbortSignal.timeout(12_000),
    });
    const setCookies = getSetCookies(resp.headers);
    if (setCookies.length > 0) await cookieBridge.acceptSetCookies(this.acceptTermsUrl, setCookies);
    if (resp.status !== 200) {
      throw this.classifyRpcError('AcceptTerms', resp.status, await resp.text());
    }
  }

  async createChallenge(
    authUser: number,
    refresh: [string, string] | null,
    userAgent: string,
    cookieBridge: WaaCookieBridge,
  ): Promise<WaaChallenge> {
    const headers = await this.buildRpcHeaders(this.createUrl, authUser, WaaProtocol.WAA_API_KEY, null, userAgent, cookieBridge);
    const payload = refresh ? [WaaProtocol.REQUEST_KEY, refresh[0], refresh[1]] : [WaaProtocol.REQUEST_KEY];
    const resp = await this.fetchImpl(this.createUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
    const setCookies = getSetCookies(resp.headers);
    if (setCookies.length > 0) await cookieBridge.acceptSetCookies(this.createUrl, setCookies);
    const text = await resp.text();
    if (resp.status !== 200) throw this.classifyRpcError('Waa/Create', resp.status, text);
    return WaaProtocol.parseChallenge(text);
  }

  async loadInterpreter(
    challenge: WaaChallenge,
    userAgent: string,
    cookieBridge: WaaCookieBridge,
    cache: WaaInterpreterCache,
  ): Promise<string> {
    if (challenge.interpreterJavaScript) {
      const actual = WaaProtocol.interpreterHash(Buffer.from(challenge.interpreterJavaScript, 'utf8'));
      if (actual !== challenge.interpreterHash) {
        throw new WaaFailure('HASH', `WAA 解释器摘要校验失败（期望 ${challenge.interpreterHash.slice(0, 12)}，实际 ${actual.slice(0, 12)}）。`);
      }
      await cache.store(challenge.interpreterJavaScript, challenge.interpreterHash);
      return challenge.interpreterJavaScript;
    }
    const cached = await cache.load(challenge.interpreterHash);
    if (cached) return cached;
    if (!challenge.interpreterUrl) throw new WaaFailure('INVALID', '缺少 WAA 解释器下载地址');

    const cookieHeader = await cookieBridge.cookiesFor(challenge.interpreterUrl);
    const headers: Record<string, string> = {
      accept: '*/*',
      referer: `${Playground.ORIGIN}/`,
      'user-agent': userAgent || BrowserUserAgent.FALLBACK,
      'accept-language': Intl.DateTimeFormat().resolvedOptions().locale || 'en-US',
      'sec-fetch-dest': 'script',
      'sec-fetch-mode': 'no-cors',
      'sec-fetch-site': 'same-site',
    };
    if (cookieHeader) headers.cookie = cookieHeader;

    const resp = await this.fetchImpl(challenge.interpreterUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
    });
    if (resp.status !== 200) {
      throw new WaaFailure('HTTP', `WAA 解释器返回 HTTP ${resp.status}：下载失败`, resp.status);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    const actual = WaaProtocol.interpreterHash(buf);
    if (actual !== challenge.interpreterHash) {
      throw new WaaFailure('HASH', `WAA 解释器摘要校验失败（期望 ${challenge.interpreterHash.slice(0, 12)}，实际 ${actual.slice(0, 12)}）。`);
    }
    const source = buf.toString('utf8');
    await cache.store(source, challenge.interpreterHash);
    return source;
  }

  private async buildRpcHeaders(
    url: string,
    authUser: number,
    apiKey: string,
    visitId: string | null,
    userAgent: string,
    cookieBridge: WaaCookieBridge,
  ): Promise<Record<string, string>> {
    const rawCookies = await cookieBridge.cookiesFor(url);
    const parsed = CookieImport.parseHeader(rawCookies);
    const authorization = computeSapisidAuthorization(parsed);
    if (!authorization) throw new WaaFailure('NOT_SIGNED_IN', '该账号尚未登录 Google AI Studio，请先网页登录或导入 Cookie。');
    const headers: Record<string, string> = {
      'content-type': 'application/json+protobuf',
      accept: '*/*',
      'accept-language': Intl.DateTimeFormat().resolvedOptions().locale || 'en-US',
      'sec-fetch-dest': 'empty',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-site',
      'x-user-agent': 'grpc-web-javascript/0.1',
      'x-goog-api-key': apiKey,
      'x-goog-authuser': String(Math.max(0, authUser)),
      authorization,
      cookie: parsed.map(([k, v]) => `${k}=${v}`).join('; '),
      origin: Playground.ORIGIN,
      referer: `${Playground.ORIGIN}/`,
      'user-agent': userAgent || BrowserUserAgent.FALLBACK,
    };
    if (visitId) headers['x-aistudio-visit-id'] = visitId;
    return headers;
  }

  private classifyRpcError(endpoint: string, statusCode: number, rawBody: string): WaaFailure {
    const f = new UpstreamFailure(statusCode, rawBody);
    if (f.kind === 'REGION') return new WaaFailure('REGION', f.message, statusCode);
    if (f.kind === 'VERIFICATION') return new WaaFailure('VERIFICATION', f.message, statusCode);
    if (f.kind === 'AUTH' && statusCode === 401) return new WaaFailure('AUTH', f.message, statusCode);
    return new WaaFailure('HTTP', `${endpoint} 返回 HTTP ${statusCode}：${f.message}`, statusCode);
  }
}
