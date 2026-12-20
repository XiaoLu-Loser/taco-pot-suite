import crypto from 'crypto';
import { BrowserWindow, Cookie, CookiesSetDetails, net, Session, session } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import { Account, CookieSeed, SignerMode } from '../shared/types';
import {
  AccountCookieJar,
  AccountSigner,
  BrowserUserAgent,
  CookieImport,
  Playground,
  SessionMaterial,
  SignedRequest,
} from '../gateway/auth';
import { AuthRequiredFailure, GatewayFailure, RegionPaused, VerificationRequiredFailure } from '../gateway/errors';
import { CookieKeepAliveManager } from '../gateway/cookieKeepAlive';
import { GatewayState, RuntimeLogStore } from '../gateway/stores';
import {
  WaaCookieBridge,
  WaaFailure,
  WaaInterpreterCache,
  WaaNetworkClient,
  WaaProtocol,
  WaaShellBridge,
} from '../gateway/waaProtocol';
import { getWaaCacheDir, resolveResourcePath } from './storage';

interface SignerSlot {
  accountId: string;
  mode: SignerMode;
  win: BrowserWindow;
  ses: Session;
  vmReadyAt: number;
  vmMessageId: string;
  vmHash: string;
  apiKey: string;
  authUser: number;
  visitId: string;
  templateHeaders: Record<string, string>;
  lastUsedAt: number;
  busy: Promise<any>;
}

function partitionFor(account: Account): string {
  return `persist:acct_${account.profileId}`;
}

function parseSetCookieLine(line: string, requestUrl: string): CookiesSetDetails | null {
  const parts = line.split(';').map((p) => p.trim());
  const first = parts.shift();
  if (!first) return null;
  const eq = first.indexOf('=');
  if (eq < 1) return null;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  if (!name) return null;

  const u = new URL(requestUrl);
  let domain: string | undefined;
  let cookiePath = '/';
  let secure = u.protocol === 'https:';
  let httpOnly = false;
  let expirationDate: number | undefined;
  let sameSite: CookiesSetDetails['sameSite'] = 'unspecified';

  for (const attr of parts) {
    const idx = attr.indexOf('=');
    const k = (idx >= 0 ? attr.slice(0, idx) : attr).trim().toLowerCase();
    const v = idx >= 0 ? attr.slice(idx + 1).trim() : '';
    if (k === 'domain' && v) domain = v.toLowerCase();
    else if (k === 'path' && v) cookiePath = v;
    else if (k === 'secure') secure = true;
    else if (k === 'httponly') httpOnly = true;
    else if (k === 'max-age') {
      const secs = Number(v);
      if (Number.isFinite(secs)) expirationDate = Math.floor(Date.now() / 1000) + secs;
    } else if (k === 'expires') {
      const t = Date.parse(v);
      if (!Number.isNaN(t)) expirationDate = Math.floor(t / 1000);
    } else if (k === 'samesite') {
      const s = v.toLowerCase();
      if (s === 'none') sameSite = 'no_restriction';
      else if (s === 'lax') sameSite = 'lax';
      else if (s === 'strict') sameSite = 'strict';
    }
  }

  const host = (domain || u.hostname).replace(/^\./, '');
  const isHostPrefix = name.startsWith('__Host-');
  const forceSecure = isHostPrefix || name.startsWith('__Secure-') || sameSite === 'no_restriction';
  const details: CookiesSetDetails = {
    url: `https://${host}${isHostPrefix ? '/' : cookiePath.startsWith('/') ? cookiePath : '/'}`,
    name,
    value,
    path: isHostPrefix ? '/' : cookiePath,
    secure: forceSecure ? true : secure,
    httpOnly,
    sameSite,
  };
  // Per RFC 6265, any explicit Domain attribute (with or without leading dot) is a domain cookie matching subdomains.
  if (domain && !isHostPrefix) details.domain = `.${domain.replace(/^\./, '')}`;
  if (expirationDate !== undefined) details.expirationDate = expirationDate;
  return details;
}

export class ElectronSignerPool extends EventEmitter implements AccountSigner {
  private readonly hookScript: string;
  private readonly fallbackApiKey: string;
  private readonly waaClient = new WaaNetworkClient();
  private readonly waaCache = new WaaInterpreterCache(getWaaCacheDir());
  private readonly keepAlive: CookieKeepAliveManager;
  private readonly slots = new Map<string, SignerSlot>();
  private readonly editingAccounts = new Set<string>();
  private readonly inspectingAccounts = new Set<string>();
  private readonly waaShellAccounts = new Set<string>();
  private readonly waaShellPendingUrls = new Map<string, string>();
  private readonly loginWindows = new Map<string, BrowserWindow>();
  private readonly statuses = new Map<string, string>();
  private cachedUserAgent = BrowserUserAgent.FALLBACK;

  constructor(
    private readonly state: GatewayState,
    private readonly logs: RuntimeLogStore,
    private readonly onAccountLoginUpdated: (accountId: string) => void,
    private readonly onRegionPaused: (message: string) => void,
  ) {
    super();
    this.hookScript = fs.readFileSync(resolveResourcePath('playground-hook.js'), 'utf8');
    this.fallbackApiKey = fs.readFileSync(resolveResourcePath('playground-site-key.txt'), 'utf8').trim();
    this.keepAlive = new CookieKeepAliveManager(
      this.state,
      this.logs,
      this.waaClient,
      () => this.cachedUserAgent,
      (id) => this.isEditing(id),
      (acc) => this.createCookieBridge(acc, this.sessionFor(acc)),
    );
  }

  startKeepAlive(): void {
    this.keepAlive.start();
  }

  stopKeepAlive(): void {
    this.keepAlive.stop();
  }

  async refreshSession(account: Account, force = false): Promise<boolean> {
    return this.keepAlive.refreshAccount(account, force);
  }

  get pageStatuses(): Record<string, string> {
    return Object.fromEntries(this.statuses.entries());
  }

  private setStatus(accountId: string, text: string): void {
    if (!text) this.statuses.delete(accountId);
    else this.statuses.set(accountId, text);
    this.emit('status', this.pageStatuses);
  }

  isEditing(accountId: string): boolean {
    return this.editingAccounts.has(accountId);
  }

  supportsAccount(_account: Account): boolean {
    return true;
  }

  private sessionFor(account: Account): Session {
    const ses = session.fromPartition(partitionFor(account));
    const ua = BrowserUserAgent.normalize(ses.getUserAgent());
    this.cachedUserAgent = ua;
    ses.setUserAgent(ua);
    return ses;
  }

  private async seedCookiesToSession(ses: Session, seeds: CookieSeed[]): Promise<void> {
    const defaultExpiry = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    for (const seed of seeds) {
      const host = seed.domain.replace(/^\./, '');
      const isHostPrefix = seed.name.startsWith('__Host-');
      const forceSecure = isHostPrefix || seed.name.startsWith('__Secure-') || seed.sameSite === 'None';
      const details: CookiesSetDetails = {
        url: `https://${host}${isHostPrefix ? '/' : seed.path || '/'}`,
        name: seed.name,
        value: seed.content,
        path: isHostPrefix ? '/' : seed.path || '/',
        secure: forceSecure ? true : seed.secure,
        httpOnly: seed.httpOnly,
        // Ensure imported session cookies persist across app restarts
        expirationDate: seed.expires != null ? seed.expires : defaultExpiry,
      };
      if (seed.domain.startsWith('.') && !isHostPrefix) details.domain = seed.domain;
      if (seed.sameSite === 'None') details.sameSite = 'no_restriction';
      else if (seed.sameSite === 'Lax') details.sameSite = 'lax';
      else if (seed.sameSite === 'Strict') details.sameSite = 'strict';
      try {
        await ses.cookies.set(details);
      } catch {
        // Retry with minimal compatible attributes while preserving domain scope for non-__Host- cookies
        const fallback: CookiesSetDetails = {
          url: `https://${host}/`,
          name: seed.name,
          value: seed.content,
          path: '/',
          secure: true,
          httpOnly: seed.httpOnly,
          expirationDate: details.expirationDate,
        };
        if (seed.domain.startsWith('.') && !isHostPrefix) fallback.domain = seed.domain;
        try {
          await ses.cookies.set(fallback);
        } catch {
          // ignore un-settable cookie; AccountCookieJar still carries it authoritatively
        }
      }
    }
    try {
      await ses.cookies.flushStore();
    } catch {
      // ignore
    }
  }

  private async snapshotSessionCookies(ses: Session): Promise<CookieSeed[]> {
    const allCookies = await ses.cookies.get({});
    return allCookies
      .filter((c) => typeof c.domain === 'string' && (c.domain.endsWith('google.com') || c.domain === 'google.com'))
      .map((c) => ({
        name: c.name,
        content: c.value,
        domain: c.domain || '.google.com',
        path: c.path || '/',
        expires: c.expirationDate ? Math.floor(c.expirationDate) : null,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        sameSite:
          c.sameSite === 'no_restriction'
            ? 'None'
            : c.sameSite === 'lax'
              ? 'Lax'
              : c.sameSite === 'strict'
                ? 'Strict'
                : null,
      }));
  }

  private async cookiesHeaderFor(account: Account, ses: Session, url: string): Promise<string> {
    const live = this.isEditing(account.id) ? account : (this.state.account(account.id) ?? account);
    const stored = live.storedCookies?.length ? live.storedCookies : [];
    const jarHeader = stored.length > 0 ? AccountCookieJar.header(stored, url) : '';
    const jarPairs = jarHeader ? CookieImport.parseHeader(jarHeader) : [];
    const jarHasAuth = jarPairs.some(
      ([k]) => k === 'SAPISID' || k === '__Secure-1PAPISID' || k === '__Secure-3PAPISID',
    );

    const browserCookies = await ses.cookies.get({ url });
    const browserHasSession = browserCookies.some(
      (c) => c.name === 'SID' || c.name === '__Secure-1PSID' || c.name === '__Secure-3PSID',
    );
    const browserHasAuth = browserCookies.some(
      (c) => c.name === 'SAPISID' || c.name === '__Secure-1PAPISID' || c.name === '__Secure-3PAPISID',
    );

    if ((!browserHasSession || !browserHasAuth) && stored.length > 0) {
      // Chromium session cookies were evicted or incomplete — repair partition from encrypted storedCookies
      await this.seedCookiesToSession(ses, stored);
    }

    if (jarHasAuth) {
      // Prefer authoritative storedCookies (imported + rotated via Set-Cookie), supplementing with any extra browser cookies
      const byName = new Map<string, string>();
      for (const [k, v] of jarPairs) byName.set(k, v);
      for (const c of browserCookies) {
        if (!byName.has(c.name)) byName.set(c.name, c.value);
      }
      return [...byName.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }

    if (browserCookies.length > 0) {
      const byName = new Map<string, string>();
      for (const c of browserCookies) byName.set(c.name, c.value);
      for (const [k, v] of jarPairs) {
        if (!byName.has(k)) byName.set(k, v);
      }
      return [...byName.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }

    return jarHeader;
  }

  private createCookieBridge(account: Account, ses: Session): WaaCookieBridge {
    return {
      cookiesFor: (url: string) => this.cookiesHeaderFor(account, ses, url),
      acceptSetCookies: async (url: string, headers: string[]) => {
        await this.acceptCookies(account, url, headers, true);
      },
    };
  }

  async material(account: Account, _allowOffline = false): Promise<SessionMaterial> {
    const ses = this.sessionFor(account);
    const upstreamCookies = await this.cookiesHeaderFor(account, ses, Playground.UPSTREAM);
    const studioCookies = await this.cookiesHeaderFor(account, ses, Playground.ORIGIN);
    const slot = this.slots.get(account.id);
    const apiKey = slot?.apiKey || this.fallbackApiKey;
    const authUser = slot?.authUser ?? account.authUser;
    const templateHeaders = slot?.templateHeaders ?? {};
    return new SessionMaterial(
      upstreamCookies || studioCookies,
      studioCookies,
      authUser,
      this.cachedUserAgent,
      apiKey,
      templateHeaders,
    );
  }

  async acceptCookies(account: Account, url: string, setCookieHeaders: string[], _allowOffline = false): Promise<void> {
    const ses = this.sessionFor(account);
    const defaultExpiry = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    for (const line of setCookieHeaders) {
      const details = parseSetCookieLine(line, url);
      if (!details) continue;
      if (details.expirationDate === undefined) details.expirationDate = defaultExpiry;
      try {
        await ses.cookies.set(details);
      } catch {
        // ignore invalid/expired set-cookie
      }
    }
    try {
      await ses.cookies.flushStore();
    } catch {
      // ignore
    }
    const live = this.state.account(account.id);
    if (live && live.storedCookies?.length) {
      const merged = AccountCookieJar.accept(live.storedCookies, url, setCookieHeaders);
      await this.state.updateAccount(account.id, live.revision, (a) => ({
        ...a,
        storedCookies: merged,
      }));
    }
  }

  async sign(account: Account, digest: string, reload: boolean, promptSample = ''): Promise<SignedRequest> {
    const mode = this.state.snapshot.config.signerMode;
    let slot = this.slots.get(account.id);
    if (slot && (slot.mode !== mode || slot.win.isDestroyed())) {
      this.destroySlot(account.id);
      slot = undefined;
    }

    if (!slot) {
      this.evictIfNeeded(account.id);
      slot = await this.createSlot(account, mode);
      this.slots.set(account.id, slot);
    }

    // Serialize signing per account slot
    const run = async (): Promise<SignedRequest> => {
      slot!.lastUsedAt = Date.now();
      if (mode === 'WAA_BRIDGE') {
        return this.signWithWaaBridge(account, slot!, digest, reload, promptSample);
      }
      return this.signWithFullPage(account, slot!, digest, reload, promptSample);
    };

    const next = slot.busy.catch(() => {}).then(run);
    slot.busy = next;
    return next;
  }

  private async createSlot(account: Account, mode: SignerMode): Promise<SignerSlot> {
    const ses = this.sessionFor(account);
    const partition = partitionFor(account);
    const win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        partition,
        nodeIntegration: false,
        contextIsolation: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    win.webContents.setUserAgent(this.cachedUserAgent);

    const slot: SignerSlot = {
      accountId: account.id,
      mode,
      win,
      ses,
      vmReadyAt: 0,
      vmMessageId: '',
      vmHash: '',
      apiKey: this.fallbackApiKey,
      authUser: account.authUser,
      visitId: WaaProtocol.newVisitId(),
      templateHeaders: {},
      lastUsedAt: Date.now(),
      busy: Promise.resolve(),
    };

    if (mode === 'WAA_BRIDGE') {
      await this.loadWaaShell(account.id, win, ses, account.authUser);
    } else {
      await this.loadFullPage(account.id, win, account.authUser);
    }

    return slot;
  }

  private async loadWaaShell(accountId: string, win: BrowserWindow, ses: Session, authUser: number): Promise<void> {
    const baseUrl = Playground.chatUrl(authUser);
    this.waaShellAccounts.add(accountId);
    this.waaShellPendingUrls.set(accountId, baseUrl);

    if (!ses.protocol.isProtocolHandled('https')) {
      ses.protocol.handle('https', async (request) => {
        const allowWaaIntercept =
          this.waaShellAccounts.has(accountId) &&
          !this.editingAccounts.has(accountId) &&
          !this.inspectingAccounts.has(accountId);
        if (!allowWaaIntercept) {
          return net.fetch(request, { bypassCustomProtocolHandlers: true });
        }
        try {
          const u = new URL(request.url);
          const pending = this.waaShellPendingUrls.get(accountId);
          if (pending && request.url === pending) {
            this.waaShellPendingUrls.delete(accountId);
            return new Response(WaaShellBridge.SHELL_HTML, {
              status: 200,
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
              },
            });
          }
          const accept = request.headers.get('accept') || '';
          const isBscFrame =
            u.hostname === 'aistudio.google.com' &&
            request.method.toUpperCase() === 'GET' &&
            (u.pathname.toLowerCase().includes('bscframe') || accept.toLowerCase().includes('text/html'));
          if (isBscFrame) {
            return new Response(WaaShellBridge.SANDBOX_FRAME_HTML, {
              status: 200,
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'no-store',
              },
            });
          }
          // Match Android WaaShellBridge.classifyCompatibilityShellRequest: block unexpected sub-requests with 204
          return new Response(null, {
            status: 204,
            headers: { 'cache-control': 'no-store' },
          });
        } catch {
          return new Response(null, { status: 204 });
        }
      });
    }
    try {
      await win.loadURL(baseUrl);
    } finally {
      this.waaShellPendingUrls.delete(accountId);
    }
  }

  private async loadFullPage(accountId: string, win: BrowserWindow, authUser: number): Promise<void> {
    this.waaShellAccounts.delete(accountId);
    this.waaShellPendingUrls.delete(accountId);
    const url = Playground.chatUrl(authUser);
    win.webContents.removeAllListeners('dom-ready');
    win.webContents.on('dom-ready', () => {
      void win.webContents.executeJavaScript(this.hookScript, true).catch(() => {});
    });
    await win.loadURL(url);
    await win.webContents.executeJavaScript(this.hookScript, true);
  }

  private async signWithWaaBridge(
    account: Account,
    slot: SignerSlot,
    digest: string,
    reload: boolean,
    promptSample: string,
  ): Promise<SignedRequest> {
    const bridge = this.createCookieBridge(account, slot.ses);
    const now = Date.now();
    const vmExpired = !slot.vmReadyAt || now - slot.vmReadyAt > WaaProtocol.VM_LIFETIME_MS - 300_000;

    if (reload || vmExpired) {
      this.setStatus(account.id, '初始化 WAA 签名...');
      try {
        if (reload) {
          await this.refreshSession(account, true).catch(() => false);
        }
        const meta = await this.waaClient.fetchPageMetadata(account.authUser, this.cachedUserAgent, bridge);
        if (meta.apiKey) slot.apiKey = meta.apiKey;
        if (meta.authUser !== null) slot.authUser = meta.authUser;
        if ((meta.email && meta.email !== account.email) || (meta.authUser !== null && meta.authUser !== account.authUser)) {
          await this.state.updateAccount(account.id, account.revision, (a) => ({
            ...a,
            email: meta.email || a.email,
            authUser: meta.authUser ?? a.authUser,
          }));
        }

        let lastLogCtx: { extensionHeader: string; acceptTermsBody: string | null } = {
          extensionHeader: '',
          acceptTermsBody: null,
        };
        const initRpcWithAuthRetry = async () => {
          slot.visitId = WaaProtocol.newVisitId();
          const logCtx = await this.waaClient.fetchLoggingContext(
            slot.authUser,
            slot.apiKey,
            slot.visitId,
            this.cachedUserAgent,
            bridge,
          );
          lastLogCtx = logCtx;
          if (logCtx.acceptTermsBody) {
            await this.waaClient.submitAcceptTerms(
              slot.authUser,
              slot.apiKey,
              slot.visitId,
              logCtx.acceptTermsBody,
              this.cachedUserAgent,
              bridge,
            );
            this.logs.log('Session', `[${account.label}] 已自动确认 AI Studio 使用条款`);
          }

          const nextTemplateHeaders: Record<string, string> = {
            'x-aistudio-visit-id': slot.visitId,
          };
          if (logCtx.extensionHeader) {
            nextTemplateHeaders['x-goog-ext-519733851-bin'] = logCtx.extensionHeader;
          }
          slot.templateHeaders = nextTemplateHeaders;

          return this.waaClient.createChallenge(
            slot.authUser,
            null,
            this.cachedUserAgent,
            bridge,
          );
        };

        let challenge;
        try {
          challenge = await initRpcWithAuthRetry();
        } catch (rpcErr: any) {
          if (rpcErr instanceof WaaFailure && rpcErr.kind === 'AUTH') {
            const refreshed = await this.refreshSession(account, true).catch(() => false);
            if (refreshed) {
              challenge = await initRpcWithAuthRetry();
            } else {
              throw rpcErr;
            }
          } else {
            throw rpcErr;
          }
        }
        const logCtx = lastLogCtx;
        const interpreterSource = await this.waaClient.loadInterpreter(
          challenge,
          this.cachedUserAgent,
          bridge,
          this.waaCache,
        );
        const signals = WaaProtocol.parseExperimentSignals(challenge.experimentsBlob);
        const initExpr = WaaShellBridge.initVmExpression(
          challenge.interpreterHash,
          interpreterSource,
          challenge.globalName,
          challenge.program,
          signals,
        );
        await slot.win.webContents.executeJavaScript(initExpr, true);

        slot.vmReadyAt = Date.now();
        slot.vmMessageId = challenge.messageId;
        slot.vmHash = challenge.interpreterHash;
        this.setStatus(account.id, 'WAA 已就绪');
        this.logs.log(
          'Session',
          `[${account.label}] WAA 桥接已就绪（hash=${challenge.interpreterHash.slice(0, 8)} authUser=${slot.authUser} hasPageKey=${Boolean(meta.apiKey)} hasExt=${Boolean(logCtx.extensionHeader)}）`,
        );
      } catch (err: any) {
        this.setStatus(account.id, 'WAA 初始化失败');
        if (err instanceof WaaFailure) {
          if (err.kind === 'REGION') {
            this.onRegionPaused(err.message);
            throw new RegionPaused(err.message);
          }
          if (err.kind === 'AUTH' || err.kind === 'NOT_SIGNED_IN') {
            throw new AuthRequiredFailure(err.message);
          }
          if (err.kind === 'VERIFICATION') {
            throw new VerificationRequiredFailure(err.message);
          }
          throw new GatewayFailure(err.statusCode || 502, err.message);
        }
        throw new GatewayFailure(502, `WAA 签名初始化失败：${err?.message || String(err)}`);
      }
    }

    const runSnapshot = async (): Promise<string> => {
      const snapRes = await slot.win.webContents.executeJavaScript(
        WaaShellBridge.snapshotExpression(digest, promptSample),
        true,
      );
      return typeof snapRes?.proof === 'string' ? snapRes.proof : '';
    };

    let proof = await runSnapshot();
    if (!proof.startsWith('!')) {
      const preview = proof.slice(0, 32).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
      this.logs.log(
        'Session',
        `[${account.label}] WAA snapshot 返回无效值（len=${proof.length}, prefix=${preview || 'empty'}），重建空壳重试`,
        'WARN',
      );
      slot.vmReadyAt = 0;
      slot.vmMessageId = '';
      slot.vmHash = '';
      await this.loadWaaShell(account.id, slot.win, slot.ses, slot.authUser);
      if (!reload) {
        return this.signWithWaaBridge(account, slot, digest, true, promptSample);
      }
      throw new GatewayFailure(502, 'WAA 签名结果格式无效，请重试。');
    }

    const sessionMat = await this.material(account);
    return { proof, session: sessionMat };
  }

  private async signWithFullPage(
    account: Account,
    slot: SignerSlot,
    digest: string,
    reload: boolean,
    promptSample = '',
  ): Promise<SignedRequest> {
    this.setStatus(account.id, '完整网页签名中...');
    try {
      if (reload) {
        await this.refreshSession(account, true).catch(() => false);
        await this.loadFullPage(account.id, slot.win, account.authUser);
      } else {
        const curHref = slot.win.webContents.getURL() || '';
        if (curHref && !curHref.startsWith(Playground.ORIGIN)) {
          try {
            const curUrl = new URL(curHref);
            if (WaaProtocol.isGoogleAccountsHost(curUrl.hostname)) {
              throw new AuthRequiredFailure('当前账号登录已失效，请重新登录 Google 账号。');
            }
          } catch (e) {
            if (e instanceof AuthRequiredFailure) throw e;
          }
          await this.loadFullPage(account.id, slot.win, account.authUser);
        }
        await slot.win.webContents.executeJavaScript(this.hookScript, true).catch(() => {});
      }
      const res = await slot.win.webContents.executeJavaScript(
        `(async () => {
          if (!window.__pgBridge) throw new Error("AI Studio 挂钩脚本未就绪");
          return await window.__pgBridge.signDigest(${JSON.stringify(digest)});
        })()`,
        true,
      );
      const proof = typeof res?.proof === 'string' ? res.proof : '';
      if (!proof.startsWith('!')) {
        throw new GatewayFailure(502, '完整网页签名结果无效');
      }
      if (typeof res?.apiKey === 'string' && res.apiKey) slot.apiKey = res.apiKey;
      if (typeof res?.authuser === 'string' && /^\d+$/.test(res.authuser)) slot.authUser = Number(res.authuser);
      if (res?.templateHeaders && typeof res.templateHeaders === 'object') {
        slot.templateHeaders = res.templateHeaders;
      }
      if (typeof res?.email === 'string' && res.email && res.email !== account.email) {
        await this.state.updateAccount(account.id, account.revision, (a) => ({
          ...a,
          email: res.email,
          authUser: slot.authUser,
        }));
      }
      try {
        const fresh = await this.snapshotSessionCookies(slot.ses);
        if (fresh.length > 0) {
          await this.state.updateAccount(account.id, account.revision, (a) => ({
            ...a,
            storedCookies: a.storedCookies?.length ? AccountCookieJar.merge(a.storedCookies, fresh) : fresh,
          }));
        }
      } catch {
        // ignore
      }
      this.setStatus(account.id, '网页签名已就绪');
      return { proof, session: await this.material(account) };
    } catch (err: any) {
      if (
        err instanceof AuthRequiredFailure ||
        err instanceof RegionPaused ||
        err instanceof VerificationRequiredFailure
      ) {
        throw err;
      }
      this.logs.log(
        'Session',
        `[${account.label}] 完整网页签名未就绪（${err?.message || String(err)}），自动切换 WAA 桥接兜底签名...`,
        'INFO',
      );
      return this.signWithWaaBridge(account, slot, digest, reload, promptSample);
    }
  }

  async importCookiesForAccount(
    accountId: string,
    rawInput: string,
  ): Promise<{ count: number; email: string; warning?: string }> {
    const seeds: CookieSeed[] = CookieImport.parse(rawInput);
    const account = this.state.account(accountId);
    if (!account) throw new Error('账号不存在');

    const upstreamPreview = AccountCookieJar.header(seeds, Playground.UPSTREAM);
    const diag = CookieImport.describeDiagnostics(
      upstreamPreview ? CookieImport.parseHeader(upstreamPreview) : seeds,
      seeds.length,
      account.authUser,
    );
    let warning: string | undefined;
    if (diag.missingHttpOnly) {
      warning =
        '缺少关键 HttpOnly 会话 Cookie（HSID / SSID / __Secure-1PSID 等），请勿使用 document.cookie；建议用扩展导出完整 JSON 或直接使用「网页登录」。';
    }

    this.editingAccounts.add(accountId);
    try {
      this.destroySlot(accountId);
      const ses = this.sessionFor(account);
      await ses.clearStorageData({ storages: ['cookies'] });
      await this.seedCookiesToSession(ses, seeds);

      // Probe page metadata using the freshly imported seeds and preserve any rotated Set-Cookie updates
      let currentSeeds: CookieSeed[] = seeds;
      let detectedEmail = '';
      let detectedAuthUser = account.authUser;
      try {
        const stagedBridge: WaaCookieBridge = {
          cookiesFor: async (url: string) => AccountCookieJar.header(currentSeeds, url),
          acceptSetCookies: async (url: string, headers: string[]) => {
            if (headers.length === 0) return;
            currentSeeds = AccountCookieJar.accept(currentSeeds, url, headers);
            const updates = AccountCookieJar.parseSetCookies(url, headers);
            const toSet = updates.filter((u) => !u.deleted && u.seed).map((u) => u.seed!);
            if (toSet.length > 0) await this.seedCookiesToSession(ses, toSet);
          },
        };
        const meta = await this.waaClient.fetchPageMetadata(account.authUser, this.cachedUserAgent, stagedBridge);
        detectedEmail = meta.email;
        if (meta.authUser !== null) detectedAuthUser = meta.authUser;
      } catch (err: any) {
        if (err instanceof WaaFailure && err.kind === 'AUTH') {
          warning =
            warning ||
            'Google 拒绝了该组 Cookie（访问 AI Studio 被跳转登录页），Cookie 可能已过期、被登出或缺少 HttpOnly 字段，请重新导出或使用「网页登录」。';
          this.logs.log('Account', `[${account.label}] 导入校验警告：${warning}`, 'WARN');
        }
      }

      await this.state.updateAccount(accountId, null, (a) => ({
        ...a,
        signedIn: true,
        email: detectedEmail || a.email,
        authUser: detectedAuthUser,
        revision: crypto.randomUUID(),
        tier: 'UNKNOWN',
        verification: null,
        loginRequired: false,
        cooldowns: {},
        cooldownClearedAt: Date.now(),
        models: null,
        storedCookies: currentSeeds,
      }));
      this.keepAlive.resetAccount(accountId, !warning);
      this.logs.log(
        'Account',
        `[${account.label}] 已导入 ${currentSeeds.length} 条 Cookie（${diag.summary}）`,
        warning ? 'WARN' : 'INFO',
      );
      this.onAccountLoginUpdated(accountId);
      return { count: currentSeeds.length, email: detectedEmail, warning };
    } finally {
      this.editingAccounts.delete(accountId);
    }
  }

  async openLoginWindow(accountId: string): Promise<void> {
    const account = this.state.account(accountId);
    if (!account) throw new Error('账号不存在');

    const existing = this.loginWindows.get(accountId);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return;
    }

    this.editingAccounts.add(accountId);
    this.destroySlot(accountId);
    const ses = this.sessionFor(account);
    const partition = partitionFor(account);

    const win = new BrowserWindow({
      width: 1080,
      height: 760,
      title: `登录 Google AI Studio - ${account.label}`,
      autoHideMenuBar: true,
      webPreferences: {
        partition,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    win.webContents.setUserAgent(this.cachedUserAgent);
    this.loginWindows.set(accountId, win);

    let finished = false;
    const checkLoggedIn = async () => {
      if (finished || win.isDestroyed()) return;
      const url = win.webContents.getURL();
      if (!url.startsWith(`${Playground.ORIGIN}/`)) return;

      const cookies = await ses.cookies.get({ url: Playground.UPSTREAM });
      const hasAuth = cookies.some((c) => c.name === 'SAPISID' || c.name === '__Secure-1PAPISID' || c.name === '__Secure-3PAPISID');
      if (!hasAuth) return;

      let email = '';
      let authUser = WaaProtocol.authUserInUrl(url) ?? 0;
      try {
        const info = await win.webContents.executeJavaScript(`(() => {
          const data = window.WIZ_global_data || {};
          return { email: data.oPEP7c || "", authUser: data.QrtxK != null ? String(data.QrtxK) : "" };
        })()`);
        if (typeof info?.email === 'string' && info.email.includes('@')) email = info.email;
        if (typeof info?.authUser === 'string' && /^\d+$/.test(info.authUser)) authUser = Number(info.authUser);
      } catch {
        // ignore
      }

      if (url.includes('/prompts')) {
        finished = true;
        const backupSeeds = await this.snapshotSessionCookies(ses);
        try {
          await ses.cookies.flushStore();
        } catch {
          // ignore
        }
        await this.state.updateAccount(accountId, null, (a) => ({
          ...a,
          signedIn: true,
          email: email || a.email,
          authUser,
          revision: crypto.randomUUID(),
          tier: 'UNKNOWN',
          verification: null,
          loginRequired: false,
          cooldowns: {},
          cooldownClearedAt: Date.now(),
          models: null,
          storedCookies: backupSeeds,
        }));
        this.keepAlive.resetAccount(accountId, true);
        this.logs.log('Account', `[${account.label}] 网页登录成功${email ? ` (${email})` : ''}`);
        this.editingAccounts.delete(accountId);
        this.onAccountLoginUpdated(accountId);
        if (!win.isDestroyed()) win.close();
      }
    };

    const timer = setInterval(() => {
      void checkLoggedIn();
    }, 1200);

    win.on('closed', () => {
      clearInterval(timer);
      this.loginWindows.delete(accountId);
      this.editingAccounts.delete(accountId);
    });

    await win.loadURL(`${Playground.ORIGIN}/prompts/new_chat`);
  }

  async openInspectWindow(accountId: string): Promise<void> {
    const account = this.state.account(accountId);
    if (!account) throw new Error('账号不存在');
    this.inspectingAccounts.add(accountId);
    const ses = this.sessionFor(account);
    if (account.storedCookies?.length) {
      await this.seedCookiesToSession(ses, account.storedCookies);
    }
    const win = new BrowserWindow({
      width: 1120,
      height: 780,
      title: `查看签名网页 - ${account.label}`,
      autoHideMenuBar: true,
      webPreferences: {
        partition: partitionFor(account),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      },
    });
    win.webContents.setUserAgent(this.cachedUserAgent);
    win.on('closed', () => {
      this.inspectingAccounts.delete(accountId);
      void (async () => {
        try {
          const fresh = await this.snapshotSessionCookies(ses);
          const hasAuth = fresh.some(
            (c) => c.name === 'SAPISID' || c.name === '__Secure-1PAPISID' || c.name === '__Secure-3PAPISID',
          );
          if (hasAuth) {
            await ses.cookies.flushStore().catch(() => {});
            await this.state.updateAccount(accountId, null, (a) => ({
              ...a,
              signedIn: true,
              loginRequired: false,
              storedCookies: a.storedCookies?.length ? AccountCookieJar.merge(a.storedCookies, fresh) : fresh,
            }));
            this.keepAlive.resetAccount(accountId, true);
          }
        } catch {
          // ignore
        }
      })();
    });
    await win.loadURL(Playground.chatUrl(account.authUser));
  }

  async clearAccountSession(account: Account): Promise<void> {
    this.keepAlive.resetAccount(account.id, false);
    this.destroySlot(account.id);
    const ses = session.fromPartition(partitionFor(account));
    await ses.clearStorageData();
  }

  detachAll(): void {
    for (const id of [...this.slots.keys()]) {
      this.destroySlot(id);
    }
  }

  destroySlot(accountId: string): void {
    this.waaShellAccounts.delete(accountId);
    this.waaShellPendingUrls.delete(accountId);
    const slot = this.slots.get(accountId);
    if (!slot) return;
    this.slots.delete(accountId);
    this.setStatus(accountId, '');
    if (!slot.win.isDestroyed()) {
      slot.win.destroy();
    }
  }

  private evictIfNeeded(incomingAccountId: string): void {
    const limit = this.state.snapshot.config.activeWebViews;
    while (this.slots.size >= limit) {
      let oldestId: string | null = null;
      let oldestTime = Infinity;
      for (const [id, slot] of this.slots.entries()) {
        if (id === incomingAccountId) continue;
        if (slot.lastUsedAt < oldestTime) {
          oldestTime = slot.lastUsedAt;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      this.destroySlot(oldestId);
    }
  }
}
