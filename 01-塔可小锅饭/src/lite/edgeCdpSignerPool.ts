import { ChildProcess, execFileSync, spawn } from 'child_process';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import fs from 'fs';
import net from 'net';
import path from 'path';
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

interface CdpMessage {
  id?: number;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string };
}

class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private eventHandlers = new Map<string, Set<(params: any) => void>>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as CdpMessage;
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
          else p.resolve(msg.result);
        } else if (msg.method && this.eventHandlers.has(msg.method)) {
          this.eventHandlers.get(msg.method)!.forEach((cb) => cb(msg.params));
        }
      } catch {
        // ignore
      }
    });
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const p of this.pending.values()) p.reject(new Error('CDP connection closed'));
      this.pending.clear();
    });
  }

  static connect(wsUrl: string): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('CDP connect timeout'));
      }, 10_000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(new CdpClient(ws));
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP connect failed'));
      });
    });
  }

  get isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  on(method: string, cb: (params: any) => void): void {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, new Set());
    this.eventHandlers.get(method)!.add(cb);
  }

  send(method: string, params: Record<string, any> = {}, timeoutMs = 20_000): Promise<any> {
    if (!this.isOpen) return Promise.reject(new Error('CDP not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evalJs(expression: string, timeoutMs = 20_000): Promise<any> {
    const res = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs,
    );
    if (res?.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS error';
      throw new Error(desc);
    }
    return res?.result?.value;
  }

  close(): void {
    this.closed = true;
    try { this.ws.close(); } catch {}
  }
}

/** Flags that stop Edge from downloading components/models/caches into account profiles (was ~350 MB per profile). */
const LEAN_EDGE_FLAGS = [
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-default-apps',
  '--disable-domain-reliability',
  '--disable-breakpad',
  '--disk-cache-size=8388608',
  '--media-cache-size=1048576',
  '--disable-features=msEdgeShopping,msWalletCheckout,EdgeWallet,msEntityExtraction,msEdgeCollections,OptimizationHints,OptimizationGuideModelDownloading,MediaRouter,Translate',
];

function linuxChromeFlags(headless: boolean): string[] {
  if (process.platform !== 'linux') return [];
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const flags = ['--disable-dev-shm-usage'];
  if (isRoot) flags.push('--no-sandbox', '--disable-setuid-sandbox');
  if (headless) flags.push('--disable-software-rasterizer');
  return flags;
}

export function findEdgeExecutable(): string {
  const envPath = (process.env.CHROME_PATH || process.env.EDGE_PATH || process.env.BROWSER_PATH || '').trim();
  if (envPath && fs.existsSync(envPath)) return envPath;

  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          path.join(process.env.LOCALAPPDATA || '', 'Microsoft\\Edge\\Application\\msedge.exe'),
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : [
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/usr/bin/google-chrome',
            '/usr/bin/google-chrome-stable',
            '/usr/bin/microsoft-edge',
            '/usr/bin/microsoft-edge-stable',
            '/snap/bin/chromium',
          ];

  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }

  if (process.platform !== 'win32') {
    for (const bin of ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable', 'microsoft-edge']) {
      try {
        const out = execFileSync('which', [bin], {
          encoding: 'utf8',
          timeout: 2000,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (out && fs.existsSync(out)) return out;
      } catch {
        // not found
      }
    }
  }

  throw new Error(
    process.platform === 'linux'
      ? '未找到 Chromium / Google Chrome 浏览器，请先安装（例如 apt install -y chromium 或设置 CHROME_PATH 环境变量）。'
      : '未找到 Microsoft Edge 或 Chrome 浏览器。',
  );
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function waitForCdpTarget(port: number, timeoutMs = 15_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (resp.ok) {
        const list = (await resp.json()) as Array<{ type: string; webSocketDebuggerUrl?: string }>;
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('等待浏览器调试接口超时');
}

interface EdgeSlot {
  accountId: string;
  mode: SignerMode;
  proc: ChildProcess;
  port: number;
  cdp: CdpClient;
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

export class EdgeCdpSignerPool extends EventEmitter implements AccountSigner {
  private readonly hookScript: string;
  private readonly fallbackApiKey: string;
  private readonly waaClient = new WaaNetworkClient();
  private readonly waaCache: WaaInterpreterCache;
  private readonly keepAlive: CookieKeepAliveManager;
  private readonly slots = new Map<string, EdgeSlot>();
  private readonly pendingSlots = new Map<string, Promise<EdgeSlot>>();
  private readonly editingAccounts = new Set<string>();
  private readonly statuses = new Map<string, string>();
  private readonly profilesDir: string;
  private cachedUserAgent = BrowserUserAgent.FALLBACK;
  private cachedLiveApiKey = '';

  constructor(
    private readonly state: GatewayState,
    private readonly logs: RuntimeLogStore,
    private readonly dataDir: string,
    resourcesDir: string,
    private readonly onAccountLoginUpdated: (accountId: string) => void,
    private readonly onRegionPaused: (message: string) => void,
  ) {
    super();
    this.profilesDir = path.join(dataDir, 'profiles');
    fs.mkdirSync(this.profilesDir, { recursive: true });
    this.waaCache = new WaaInterpreterCache(path.join(dataDir, 'waa-interpreters'));
    this.hookScript = fs.readFileSync(path.join(resourcesDir, 'playground-hook.js'), 'utf8');
    this.fallbackApiKey = fs.readFileSync(path.join(resourcesDir, 'playground-site-key.txt'), 'utf8').trim();
    this.keepAlive = new CookieKeepAliveManager(
      this.state,
      this.logs,
      this.waaClient,
      (acc) => this.userAgentFor(acc),
      (id) => this.isEditing(id),
      (acc) => this.createCookieBridge(acc, this.slots.get(acc.id)?.cdp),
      {
        browserFallback: (acc) => this.refreshCookiesViaBrowserTab(acc),
      },
    );
  }

  private userAgentFor(account?: Account): string {
    const live = account ? (this.state.account(account.id) ?? account) : undefined;
    if (live?.userAgent) return live.userAgent;
    const hasBrowserStudioCookies = (live?.storedCookies || []).some(
      (c) => c.domain.includes('aistudio.google.com') || c.domain.includes('console.cloud.google.com'),
    );
    return hasBrowserStudioCookies ? this.cachedUserAgent : BrowserUserAgent.FALLBACK;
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

  /**
   * Executes Google's RotateCookies directly inside a live authenticated Chrome/Edge tab
   * (using Chrome's real BoringSSL TLS profile, Sec-CH-UA headers, and cookie jar)
   * so short-lived __Secure-1PSIDTS / __Secure-3PSIDTS cookies are refreshed deterministically.
   */
  private async executeRotateInBrowser(
    accountId: string,
    cdp: CdpClient,
    forcePost = false,
  ): Promise<{ seeds: CookieSeed[]; hasTs: boolean; status: number }> {
    await cdp.send('Page.navigate', { url: WaaProtocol.ROTATE_COOKIES_PAGE_URL }, 12_000);
    let nonce: string | null = null;
    for (let i = 0; i < 10 && cdp.isOpen; i++) {
      await new Promise((r) => setTimeout(r, 350));
      const probe = await cdp
        .evalJs(
          `(() => ({
            href: String(location.href || ''),
            state: String(document.readyState || ''),
            html: document.documentElement ? document.documentElement.innerHTML.slice(0, 16000) : ''
          }))()`,
          4_000,
        )
        .catch(() => null);
      if (probe?.html) {
        nonce = WaaProtocol.extractRotateNonce(probe.html);
      }
      if (probe?.state === 'complete' && (nonce || i >= 4)) break;
    }

    let seeds = await this.syncCookiesFromCdp(accountId, cdp, true);
    let hasTs = seeds.some((c) => c.name === '__Secure-1PSIDTS' || c.name === '__Secure-3PSIDTS');
    let lastStatus = 0;

    if ((forcePost || !hasTs) && cdp.isOpen) {
      const payloads = nonce
        ? [JSON.stringify([0, nonce]), WaaProtocol.ROTATE_SENTINEL_BODY]
        : [WaaProtocol.ROTATE_SENTINEL_BODY];
      for (const body of payloads) {
        const res = await cdp
          .evalJs(
            `(async () => {
              try {
                const r = await fetch(${JSON.stringify(WaaProtocol.ROTATE_COOKIES_URL)}, {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'content-type': 'application/json' },
                  body: ${JSON.stringify(body)}
                });
                return { ok: r.ok, status: r.status };
              } catch (e) {
                return { ok: false, status: 0, err: String(e) };
              }
            })()`,
            10_000,
          )
          .catch(() => ({ ok: false, status: 0 }));
        lastStatus = Number(res?.status || 0);
        await new Promise((r) => setTimeout(r, 350));
        const nextSeeds = await this.syncCookiesFromCdp(accountId, cdp, true);
        if (nextSeeds.length > 0) seeds = nextSeeds;
        hasTs = seeds.some((c) => c.name === '__Secure-1PSIDTS' || c.name === '__Secure-3PSIDTS');
        if (lastStatus === 200 || lastStatus === 429) break;
      }
    }

    return { seeds, hasTs, status: lastStatus };
  }

  /**
   * Opens an isolated temporary tab inside real headless Chrome/Edge (never touching the WAA shell tab),
   * executes Google's RotateCookies natively using Chrome's real BoringSSL TLS profile and JS engine,
   * visits AI Studio to renew OSID / extract live WIZ metadata, and harvests rotated cookies into storedCookies.
   */
  private async refreshCookiesViaBrowserTab(account: Account): Promise<boolean> {
    const live = this.state.account(account.id) ?? account;
    if (!live.signedIn || this.isEditing(live.id)) return false;

    const existingSlot = this.slots.get(live.id);
    let tempProc: ChildProcess | null = null;
    let cdpPort = existingSlot?.cdp.isOpen ? existingSlot.port : 0;
    let targetId = '';
    let tempCdp: CdpClient | null = null;

    try {
      if (cdpPort > 0) {
        // Open an isolated secondary tab on the existing headless browser process
        const createResp = await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, {
          method: 'PUT',
          signal: AbortSignal.timeout(5_000),
        }).catch(() =>
          fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, {
            signal: AbortSignal.timeout(5_000),
          }),
        );
        if (!createResp.ok) return false;
        const target = (await createResp.json()) as { id?: string; webSocketDebuggerUrl?: string };
        if (!target?.id || !target?.webSocketDebuggerUrl) return false;
        targetId = target.id;
        tempCdp = await CdpClient.connect(target.webSocketDebuggerUrl);
      } else {
        const edgePath = findEdgeExecutable();
        cdpPort = await getFreePort();
        const profileDir = this.profileDirFor(live);
        const args = [
          '--headless=new',
          `--remote-debugging-port=${cdpPort}`,
          `--user-data-dir=${profileDir}`,
          ...LEAN_EDGE_FLAGS,
          '--disable-gpu',
          '--disable-extensions',
          ...linuxChromeFlags(true),
          'about:blank',
        ];
        tempProc = spawn(edgePath, args, { stdio: 'ignore', windowsHide: true });
        tempProc.on('error', () => {});
        const wsUrl = await waitForCdpTarget(cdpPort, 12_000);
        tempCdp = await CdpClient.connect(wsUrl);
      }

      await tempCdp.send('Network.enable');
      await tempCdp.send('Page.enable');
      if (live.storedCookies?.length) {
        await this.seedCookiesToCdp(tempCdp, live.storedCookies);
      }

      // Step 1: Load RotateCookiesPage and actively execute RotateCookies inside real Chrome with live nonce
      const rotRes = await this.executeRotateInBrowser(live.id, tempCdp, true).catch(() => ({
        seeds: [] as CookieSeed[],
        hasTs: false,
        status: 0,
      }));

      // Step 2: Visit AI Studio to trigger passive SetOSID handshake if needed, verify live session, and harvest WIZ metadata
      await tempCdp.send('Page.navigate', { url: Playground.chatUrl(live.authUser) }, 15_000);
      const deadline = Date.now() + 10_000;
      let landedOnStudio = false;
      let hitInteractiveLogin = false;

      while (Date.now() < deadline && tempCdp.isOpen) {
        const probe = await tempCdp
          .evalJs(
            `(() => {
              const d = window.WIZ_global_data || {};
              const email = typeof d.oPEP7c === 'string' && d.oPEP7c.includes('@') ? d.oPEP7c : '';
              const apiKey = typeof d.WIu0Nc === 'string' && d.WIu0Nc.length >= 10 ? d.WIu0Nc : '';
              const authUser = d.QrtxK != null ? String(d.QrtxK) : '';
              const hasApp = Boolean(document.querySelector('ms-prompt-box, ms-app, app-root'));
              return {
                href: String(location.href || ''),
                origin: String(location.origin || ''),
                state: String(document.readyState || ''),
                email,
                apiKey,
                authUser,
                hasApp,
              };
            })()`,
            4_000,
          )
          .catch(() => null);
        if (probe && typeof probe.href === 'string' && probe.href) {
          if (probe.origin === Playground.ORIGIN && probe.state === 'complete' && (probe.email || probe.hasApp)) {
            if (probe.apiKey) {
              this.cachedLiveApiKey = probe.apiKey;
              if (existingSlot) existingSlot.apiKey = probe.apiKey;
            }
            if (probe.email && probe.email !== live.email) {
              const nextAuthUser = /^\d+$/.test(probe.authUser) ? Number(probe.authUser) : live.authUser;
              await this.state.updateAccount(live.id, live.revision, (a) => ({
                ...a,
                email: probe.email,
                authUser: nextAuthUser,
              }));
            }
            landedOnStudio = true;
            break;
          }
          try {
            const u = new URL(probe.href);
            if (WaaProtocol.isGoogleAccountsHost(u.hostname) && WaaProtocol.isInteractiveAccountsUrl(u)) {
              hitInteractiveLogin = true;
              break;
            }
          } catch {}
        }
        await new Promise((r) => setTimeout(r, 450));
      }

      // Harvest all rotated Google cookies back into storedCookies
      const synced = await this.syncCookiesFromCdp(live.id, tempCdp, true);
      if (existingSlot?.cdp.isOpen && synced.length > 0) {
        await this.seedCookiesToCdp(existingSlot.cdp, synced).catch(() => {});
      }

      return (landedOnStudio || (rotRes.status === 200 && rotRes.hasTs)) && !hitInteractiveLogin;
    } catch {
      return false;
    } finally {
      tempCdp?.close();
      if (targetId && cdpPort > 0 && !tempProc) {
        await fetch(`http://127.0.0.1:${cdpPort}/json/close/${encodeURIComponent(targetId)}`, {
          signal: AbortSignal.timeout(3_000),
        }).catch(() => {});
      }
      if (tempProc) {
        try { tempProc.kill(); } catch {}
      }
    }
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

  private profileDirFor(account: Account): string {
    const dir = path.join(this.profilesDir, `acct_${account.profileId}`);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  /**
   * Remove regenerable Edge caches / component downloads from an (idle) account profile.
   * Keeps only what login state needs: Local State (cookie encryption key) and Default/{Network,Cookies,
   * Local Storage, IndexedDB, Session Storage, Preferences...}. Locked files (profile in use) are skipped.
   */
  static pruneProfileDir(dir: string): number {
    let freed = 0;
    const rm = (p: string) => {
      try {
        const st = fs.statSync(p);
        const size = st.isDirectory() ? EdgeCdpSignerPool.dirSize(p) : st.size;
        fs.rmSync(p, { recursive: true, force: true });
        freed += size;
      } catch {
        // in use or already gone
      }
    };
    if (!fs.existsSync(dir)) return 0;
    const KEEP_ROOT = new Set(['default', 'local state', 'first run', 'last version', 'last browser']);
    for (const name of fs.readdirSync(dir)) {
      if (!KEEP_ROOT.has(name.toLowerCase())) rm(path.join(dir, name));
    }
    const def = path.join(dir, 'Default');
    if (fs.existsSync(def)) {
      const DROP_DEFAULT = [
        'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'Service Worker',
        'Extensions', 'Extension State', 'Extension Rules', 'Extension Scripts', 'Local Extension Settings',
        'Sync Extension Settings', 'Managed Extension Settings', 'History', 'History-journal', 'Visited Links',
        'Top Sites', 'Top Sites-journal', 'Favicons', 'Favicons-journal', 'load_statistics.db',
        'load_statistics.db-wal', 'load_statistics.db-shm', 'EdgeCoupons', 'EdgeEDrop', 'EdgePushStorageWithConnectTokenAndKey',
        'Shared Dictionary', 'blob_storage', 'Download Service', 'shared_proto_db', 'DualEngine', 'SiteList.xml',
        'Collections', 'Nurturing', 'VideoDecodeStats', 'WebrtcVideoStats', 'BudgetDatabase', 'heavy_ad_intervention_opt_out.db',
        'Network Action Predictor', 'Network Action Predictor-journal', 'Shortcuts', 'Shortcuts-journal',
        'Asset Store', 'Feature Engagement Tracker', 'optimization_guide_hint_cache_store', 'PersistentOriginTrials',
        'Safe Browsing Network', 'commerce_subscription_db', 'discounts_db', 'parcel_tracking_db', 'Segmentation Platform',
        'AutofillStrikeDatabase', 'Edge Profile Picture', 'EntityExtraction', 'Edge Shopping', 'Edge Wallet',
      ];
      for (const name of DROP_DEFAULT) rm(path.join(def, name));
    }
    return freed;
  }

  static dirSize(p: string): number {
    let total = 0;
    try {
      for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
        const full = path.join(p, entry.name);
        if (entry.isDirectory()) total += EdgeCdpSignerPool.dirSize(full);
        else {
          try { total += fs.statSync(full).size; } catch {}
        }
      }
    } catch {}
    return total;
  }

  /** Prune every idle account profile (called at startup and periodically). */
  pruneIdleProfiles(): void {
    let freed = 0;
    try {
      const validProfileNames = new Set(
        this.state.snapshot.accounts.map((a) => `acct_${a.profileId}`),
      );
      const activeDirs = new Set(
        [...this.slots.values()].map((s) => path.join(this.profilesDir, `acct_${this.state.account(s.accountId)?.profileId ?? s.accountId}`)),
      );
      for (const name of fs.readdirSync(this.profilesDir)) {
        const dir = path.join(this.profilesDir, name);
        if (activeDirs.has(dir)) continue;
        if (name.startsWith('acct_') && !validProfileNames.has(name)) {
          try {
            const size = EdgeCdpSignerPool.dirSize(dir);
            fs.rmSync(dir, { recursive: true, force: true });
            freed += size;
          } catch {}
          continue;
        }
        freed += EdgeCdpSignerPool.pruneProfileDir(dir);
      }
    } catch {}
    if (freed > 1024 * 1024) {
      this.logs.log('Session', `已清理签名浏览器缓存 ${(freed / 1024 / 1024).toFixed(1)} MB`);
    }
  }

  private clearProfileCookieFiles(account: Account): void {
    const dir = this.profileDirFor(account);
    const cookieFiles = [
      path.join(dir, 'Default', 'Network', 'Cookies'),
      path.join(dir, 'Default', 'Network', 'Cookies-journal'),
      path.join(dir, 'Default', 'Cookies'),
      path.join(dir, 'Default', 'Cookies-journal'),
    ];
    for (const fp of cookieFiles) {
      try {
        if (fs.existsSync(fp)) fs.rmSync(fp, { force: true });
      } catch {
        // ignore if locked
      }
    }
  }

  private cookiesFromAccount(account: Account, url: string): string {
    return AccountCookieJar.header(account.storedCookies || [], url);
  }

  private async cookiesHeaderFor(account: Account, url: string, cdp?: CdpClient): Promise<string> {
    const live = this.isEditing(account.id) ? account : (this.state.account(account.id) ?? account);
    const jarHeader = this.cookiesFromAccount(live, url);
    const jarPairs = jarHeader ? CookieImport.parseHeader(jarHeader) : [];
    const jarHasCookies = jarPairs.length > 0;

    if (!cdp?.isOpen) return jarHeader;

    let cdpList: any[] = [];
    try {
      const res = await cdp.send('Network.getCookies', { urls: [url] });
      if (Array.isArray(res?.cookies)) cdpList = res.cookies;
    } catch {
      return jarHeader;
    }

    if (jarHasCookies) {
      // Authoritative storedCookies (imported + rotated via Set-Cookie / RotateCookies) always take precedence;
      // supplement only missing names from CDP so stale browser cache never overrides freshly rotated cookies.
      const byName = new Map<string, string>();
      for (const [k, v] of jarPairs) byName.set(k, v);
      for (const c of cdpList) {
        if (
          !c?.partitionKey &&
          typeof c?.name === 'string' &&
          typeof c?.value === 'string' &&
          c.value.length > 0 &&
          !byName.has(c.name)
        ) {
          byName.set(c.name, c.value);
        }
      }
      return [...byName.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }

    return cdpList
      .filter((c) => !c?.partitionKey && typeof c?.name === 'string' && typeof c?.value === 'string' && c.value.length > 0)
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
  }

  private async seedCookiesToCdp(cdp: CdpClient, seeds: CookieSeed[]): Promise<void> {
    const defaultExpiry = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    for (const c of seeds) {
      const host = c.domain.replace(/^\./, '');
      const isHostPrefix = c.name.startsWith('__Host-');
      const forceSecure = isHostPrefix || c.name.startsWith('__Secure-') || c.sameSite === 'None';
      const params: Record<string, any> = {
        url: `https://${host}${isHostPrefix ? '/' : c.path || '/'}`,
        name: c.name,
        value: c.content,
        path: isHostPrefix ? '/' : c.path || '/',
        secure: forceSecure ? true : c.secure,
        httpOnly: c.httpOnly,
        expires: c.expires != null ? c.expires : defaultExpiry,
      };
      if (c.domain.startsWith('.') && !isHostPrefix) params.domain = c.domain;
      if (c.sameSite === 'None' || c.sameSite === 'Lax' || c.sameSite === 'Strict') {
        params.sameSite = c.sameSite;
      }
      try {
        await cdp.send('Network.setCookie', params);
      } catch {
        // ignore un-settable cookie; AccountCookieJar still carries it
      }
    }
  }

  private async syncCookiesFromCdp(
    accountId: string,
    cdp: CdpClient,
    mergeWithExisting = true,
  ): Promise<CookieSeed[]> {
    const res = await cdp.send('Network.getAllCookies');
    const cookies: any[] = Array.isArray(res?.cookies) ? res.cookies : [];
    const cdpSeeds: CookieSeed[] = cookies
      .filter(
        (c) =>
          !c?.partitionKey &&
          typeof c?.name === 'string' &&
          c.name.length > 0 &&
          typeof c?.value === 'string' &&
          c.value.length > 0 &&
          typeof c.domain === 'string' &&
          (c.domain.endsWith('.google.com') || c.domain === 'google.com'),
      )
      .map((c) => ({
        name: String(c.name),
        content: String(c.value),
        domain: String(c.domain),
        path: String(c.path || '/'),
        expires: typeof c.expires === 'number' && c.expires > 0 ? Math.floor(c.expires) : null,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        sameSite: c.sameSite === 'None' || c.sameSite === 'Lax' || c.sameSite === 'Strict' ? c.sameSite : null,
      }));
    if (cdpSeeds.length > 0) {
      const live = this.state.account(accountId);
      const nextSeeds =
        mergeWithExisting && live?.storedCookies?.length
          ? AccountCookieJar.merge(live.storedCookies, cdpSeeds)
          : cdpSeeds;
      await this.state.updateAccount(accountId, null, (a) => ({ ...a, storedCookies: nextSeeds }));
      return nextSeeds;
    }
    return cdpSeeds;
  }

  private createCookieBridge(account: Account, cdp?: CdpClient): WaaCookieBridge {
    return {
      cookiesFor: (url: string) => this.cookiesHeaderFor(account, url, cdp),
      acceptSetCookies: async (url: string, headers: string[]) => {
        await this.acceptCookies(account, url, headers, true);
      },
    };
  }

  async material(account: Account, _allowOffline = false): Promise<SessionMaterial> {
    const live = this.state.account(account.id) ?? account;
    const slot = this.slots.get(account.id);
    const cdp = slot?.cdp.isOpen ? slot.cdp : undefined;
    const upstreamCookies = await this.cookiesHeaderFor(live, Playground.UPSTREAM, cdp);
    const studioCookies = await this.cookiesHeaderFor(live, Playground.ORIGIN, cdp);
    return new SessionMaterial(
      upstreamCookies || studioCookies,
      studioCookies,
      slot?.authUser ?? live.authUser,
      this.userAgentFor(live),
      slot?.apiKey || this.cachedLiveApiKey || this.fallbackApiKey,
      slot?.templateHeaders ?? {},
    );
  }

  async acceptCookies(account: Account, url: string, setCookieHeaders: string[], _allowOffline = false): Promise<void> {
    if (setCookieHeaders.length === 0) return;
    const live = this.state.account(account.id) ?? account;
    const merged = AccountCookieJar.accept(live.storedCookies || [], url, setCookieHeaders);
    await this.state.updateAccount(account.id, null, (a) => ({ ...a, storedCookies: merged }));

    const slot = this.slots.get(account.id);
    if (slot?.cdp.isOpen) {
      const updates = AccountCookieJar.parseSetCookies(url, setCookieHeaders);
      const toSet: CookieSeed[] = [];
      for (const upd of updates) {
        if (upd.deleted || !upd.seed) {
          await slot.cdp
            .send('Network.deleteCookies', { name: upd.name, domain: upd.domain, path: upd.path })
            .catch(() => {});
        } else {
          toSet.push(upd.seed);
        }
      }
      if (toSet.length > 0) {
        await this.seedCookiesToCdp(slot.cdp, toSet);
      }
    }
  }

  async sign(account: Account, digest: string, reload: boolean, promptSample = ''): Promise<SignedRequest> {
    const mode = this.state.snapshot.config.signerMode;
    let slot = this.slots.get(account.id);
    if (slot && (slot.mode !== mode || !slot.cdp.isOpen)) {
      this.destroySlot(account.id);
      slot = undefined;
    }

    if (!slot) {
      let pending = this.pendingSlots.get(account.id);
      if (!pending) {
        this.evictIfNeeded(account.id);
        pending = this.createSlot(account, mode)
          .then((created) => {
            this.slots.set(account.id, created);
            return created;
          })
          .finally(() => {
            if (this.pendingSlots.get(account.id) === pending) {
              this.pendingSlots.delete(account.id);
            }
          });
        this.pendingSlots.set(account.id, pending);
      }
      slot = await pending;
      if (slot.mode !== mode || !slot.cdp.isOpen) {
        this.destroySlot(account.id);
        slot = await this.createSlot(account, mode);
        this.slots.set(account.id, slot);
      }
    }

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

  private async createSlot(account: Account, mode: SignerMode): Promise<EdgeSlot> {
    const edgePath = findEdgeExecutable();
    const port = await getFreePort();
    const profileDir = this.profileDirFor(account);
    EdgeCdpSignerPool.pruneProfileDir(profileDir);

    const args = [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      ...LEAN_EDGE_FLAGS,
      '--disable-gpu',
      '--disable-extensions',
      ...linuxChromeFlags(true),
      'about:blank',
    ];
    const proc = spawn(edgePath, args, { stdio: 'ignore', windowsHide: true });
    proc.on('error', () => {});
    let cdp: CdpClient | null = null;
    try {
      const wsUrl = await waitForCdpTarget(port);
      cdp = await CdpClient.connect(wsUrl);
      await cdp.send('Network.enable');
      await cdp.send('Page.enable');
    } catch (err) {
      cdp?.close();
      try { proc.kill(); } catch {}
      throw err;
    }

    const ua = await cdp.evalJs('navigator.userAgent').catch(() => BrowserUserAgent.FALLBACK);
    if (typeof ua === 'string' && ua) this.cachedUserAgent = BrowserUserAgent.normalize(ua);

    // Seed stored cookies into Edge profile
    const live = this.state.account(account.id) ?? account;
    if (live.storedCookies?.length) {
      await this.seedCookiesToCdp(cdp, live.storedCookies);
    }

    const slot: EdgeSlot = {
      accountId: account.id,
      mode,
      proc,
      port,
      cdp,
      vmReadyAt: 0,
      vmMessageId: '',
      vmHash: '',
      apiKey: this.cachedLiveApiKey || this.fallbackApiKey,
      authUser: account.authUser,
      visitId: WaaProtocol.newVisitId(),
      templateHeaders: {},
      lastUsedAt: Date.now(),
      busy: Promise.resolve(),
    };

    if (mode === 'WAA_BRIDGE') {
      const shellUrl = Playground.chatUrl(account.authUser);
      await cdp.send('Fetch.enable', {
        patterns: [{ urlPattern: '*' }],
      });
      cdp.on('Fetch.requestPaused', async (params: any) => {
        const reqId = params?.requestId;
        const url = String(params?.request?.url || '');
        if (!reqId) return;
        try {
          if (url === shellUrl) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId: reqId,
              responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: 'text/html; charset=utf-8' },
                { name: 'Cache-Control', value: 'no-store' },
              ],
              body: Buffer.from(WaaShellBridge.SHELL_HTML, 'utf8').toString('base64'),
            });
          } else if (url.startsWith('https://aistudio.google.com/') && url.toLowerCase().includes('bscframe')) {
            await cdp.send('Fetch.fulfillRequest', {
              requestId: reqId,
              responseCode: 200,
              responseHeaders: [
                { name: 'Content-Type', value: 'text/html; charset=utf-8' },
                { name: 'Cache-Control', value: 'no-store' },
              ],
              body: Buffer.from(WaaShellBridge.SANDBOX_FRAME_HTML, 'utf8').toString('base64'),
            });
          } else {
            await cdp.send('Fetch.fulfillRequest', {
              requestId: reqId,
              responseCode: 204,
              responseHeaders: [{ name: 'Cache-Control', value: 'no-store' }],
              body: '',
            });
          }
        } catch {
          // ignore
        }
      });
      await cdp.send('Page.navigate', { url: shellUrl });
      await new Promise((r) => setTimeout(r, 800));
    } else {
      await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: this.hookScript }).catch(() => {});
      await cdp.send('Page.navigate', { url: Playground.chatUrl(account.authUser) });
      await this.waitForFullPageHook(account, cdp, 12_000).catch(() => {});
    }

    return slot;
  }

  private async waitForFullPageHook(account: Account, cdp: CdpClient, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const probe = await cdp
        .evalJs(
          `(() => ({
            href: String(location.href || ''),
            origin: String(location.origin || ''),
            ready: Boolean(window.__pgBridge),
            state: String(document.readyState || '')
          }))()`,
          5_000,
        )
        .catch(() => null);

      if (probe && typeof probe.href === 'string' && probe.href) {
        if (probe.origin === Playground.ORIGIN) {
          if (probe.ready) return;
          await cdp.evalJs(this.hookScript, 8_000).catch(() => {});
          const hasBridge = await cdp.evalJs('Boolean(window.__pgBridge)', 4_000).catch(() => false);
          if (hasBridge) return;
        } else {
          try {
            const curUrl = new URL(probe.href);
            if (WaaProtocol.isGoogleAccountsHost(curUrl.hostname) && WaaProtocol.isInteractiveAccountsUrl(curUrl)) {
              throw new AuthRequiredFailure('当前账号登录已失效，请重新登录 Google 账号。');
            }
          } catch (e) {
            if (e instanceof AuthRequiredFailure) throw e;
          }
        }
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  private async signWithWaaBridge(
    account: Account,
    slot: EdgeSlot,
    digest: string,
    reload: boolean,
    promptSample: string,
  ): Promise<SignedRequest> {
    const bridge = this.createCookieBridge(account, slot.cdp);
    const accountUa = this.userAgentFor(account);
    const now = Date.now();
    const vmExpired = !slot.vmReadyAt || now - slot.vmReadyAt > WaaProtocol.VM_LIFETIME_MS - 300_000;

    if (reload || vmExpired) {
      this.setStatus(account.id, '初始化 WAA 签名...');
      try {
        if (reload) {
          await this.refreshSession(account, true).catch(() => false);
        }
        try {
          const meta = await this.waaClient.fetchPageMetadata(account.authUser, accountUa, bridge);
          if (meta.apiKey) {
            slot.apiKey = meta.apiKey;
            this.cachedLiveApiKey = meta.apiKey;
          }
          if (meta.authUser !== null) slot.authUser = meta.authUser;
          if (meta.email && meta.email !== account.email) {
            await this.state.updateAccount(account.id, account.revision, (a) => ({
              ...a,
              email: meta.email,
              authUser: meta.authUser ?? a.authUser,
            }));
          }
        } catch (metaErr: any) {
          if (metaErr instanceof WaaFailure && (metaErr.kind === 'REGION' || metaErr.kind === 'VERIFICATION')) {
            throw metaErr;
          }
          // AI Studio HTML page (aistudio.google.com) can return HTTP 401 or redirect to ServiceLogin for Node fetch
          // even when *.clients6.google.com RPCs succeed using .google.com cookies + cached site API key.
          // Fall back to cachedLiveApiKey / fallbackApiKey and let GetLoggingContext + Waa/Create verify auth directly.
          if (this.cachedLiveApiKey) slot.apiKey = this.cachedLiveApiKey;
          this.logs.log(
            'Session',
            `[${account.label}] 页面元数据拉取受阻（${metaErr?.message || String(metaErr)}），已自动使用站点 Key 直连 WAA 初始化`,
            'INFO',
          );
        }

        const initRpcWithAuthRetry = async () => {
          slot.visitId = WaaProtocol.newVisitId();
          const logCtx = await this.waaClient.fetchLoggingContext(
            slot.authUser,
            slot.apiKey,
            slot.visitId,
            accountUa,
            bridge,
          );
          if (logCtx.acceptTermsBody) {
            try {
              await this.waaClient.submitAcceptTerms(
                slot.authUser,
                slot.apiKey,
                slot.visitId,
                logCtx.acceptTermsBody,
                accountUa,
                bridge,
              );
            } catch (termsErr: any) {
              if (termsErr instanceof WaaFailure && (termsErr.kind === 'REGION' || termsErr.kind === 'VERIFICATION')) {
                throw termsErr;
              }
              this.logs.log(
                'Session',
                `[${account.label}] AcceptTerms 非致命异常已忽略（${termsErr?.message || String(termsErr)}），继续初始化 WAA`,
                'WARN',
              );
            }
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
            accountUa,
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
              try {
                challenge = await initRpcWithAuthRetry();
              } catch (retryErr: any) {
                if (retryErr instanceof WaaFailure && retryErr.kind === 'AUTH') {
                  const browserOk = await this.refreshCookiesViaBrowserTab(account).catch(() => false);
                  if (browserOk) {
                    challenge = await initRpcWithAuthRetry();
                  } else {
                    throw retryErr;
                  }
                } else {
                  throw retryErr;
                }
              }
            } else {
              const browserOk = await this.refreshCookiesViaBrowserTab(account).catch(() => false);
              if (browserOk) {
                challenge = await initRpcWithAuthRetry();
              } else {
                throw rpcErr;
              }
            }
          } else {
            throw rpcErr;
          }
        }
        const interpreterSource = await this.waaClient.loadInterpreter(
          challenge,
          accountUa,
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
        await slot.cdp.evalJs(initExpr, 20_000);

        slot.vmReadyAt = Date.now();
        slot.vmMessageId = challenge.messageId;
        slot.vmHash = challenge.interpreterHash;
        this.setStatus(account.id, 'WAA 已就绪');
      } catch (err: any) {
        this.setStatus(account.id, 'WAA 初始化失败');
        if (err instanceof WaaFailure) {
          if (err.kind === 'REGION') {
            this.onRegionPaused(err.message);
            throw new RegionPaused(err.message);
          }
          if (err.kind === 'AUTH' || err.kind === 'NOT_SIGNED_IN') throw new AuthRequiredFailure(err.message);
          if (err.kind === 'VERIFICATION') throw new VerificationRequiredFailure(err.message);
          throw new GatewayFailure(err.statusCode || 502, err.message);
        }
        throw new GatewayFailure(502, `WAA 签名初始化失败：${err?.message || String(err)}`);
      }
    }

    const snapRes = await slot.cdp.evalJs(WaaShellBridge.snapshotExpression(digest, promptSample), 20_000);
    const proof = typeof snapRes?.proof === 'string' ? snapRes.proof : '';
    if (!proof.startsWith('!')) {
      const preview = proof.slice(0, 32).replace(/\r/g, '\\r').replace(/\n/g, '\\n');
      this.logs.log(
        'Session',
        `[${account.label}] WAA snapshot 返回无效值（len=${proof.length}, prefix=${preview || 'empty'}）`,
        'WARN',
      );
      slot.vmReadyAt = 0;
      slot.vmMessageId = '';
      slot.vmHash = '';
      if (!reload) {
        return this.signWithWaaBridge(account, slot, digest, true, promptSample);
      }
      throw new GatewayFailure(502, 'WAA 签名结果格式无效，请重试。');
    }
    return { proof, session: await this.material(account) };
  }

  private async signWithFullPage(
    account: Account,
    slot: EdgeSlot,
    digest: string,
    reload: boolean,
    promptSample = '',
  ): Promise<SignedRequest> {
    this.setStatus(account.id, '完整网页签名中...');
    try {
      if (reload) {
        await this.refreshSession(account, true).catch(() => false);
        await slot.cdp.send('Page.navigate', { url: Playground.chatUrl(account.authUser) });
      }
      await this.waitForFullPageHook(account, slot.cdp, 15_000);
      await slot.cdp.evalJs(this.hookScript, 8_000).catch(() => {});

      const probeHref = await slot.cdp.evalJs('String(location.href || "")', 4_000).catch(() => '');
      if (typeof probeHref === 'string' && probeHref && !probeHref.startsWith(Playground.ORIGIN)) {
        try {
          const curUrl = new URL(probeHref);
          if (WaaProtocol.isGoogleAccountsHost(curUrl.hostname)) {
            throw new AuthRequiredFailure('当前账号登录已失效，请重新登录 Google 账号。');
          }
        } catch (e) {
          if (e instanceof AuthRequiredFailure) throw e;
        }
        // Navigate back to AI Studio once if page drifted to about:blank or another page
        await slot.cdp.send('Page.navigate', { url: Playground.chatUrl(account.authUser) });
        await this.waitForFullPageHook(account, slot.cdp, 15_000);
        await slot.cdp.evalJs(this.hookScript, 8_000).catch(() => {});
      }

      const res = await slot.cdp.evalJs(
        `(async () => {
          if (!window.__pgBridge) throw new Error("AI Studio 挂钩脚本未就绪");
          return await window.__pgBridge.signDigest(${JSON.stringify(digest)});
        })()`,
        25_000,
      );
      const proof = typeof res?.proof === 'string' ? res.proof : '';
      if (!proof.startsWith('!')) throw new GatewayFailure(502, '完整网页签名结果无效');
      if (typeof res?.apiKey === 'string' && res.apiKey) slot.apiKey = res.apiKey;
      if (typeof res?.authuser === 'string' && /^\d+$/.test(res.authuser)) slot.authUser = Number(res.authuser);
      if (res?.templateHeaders && typeof res.templateHeaders === 'object') slot.templateHeaders = res.templateHeaders;
      if (typeof res?.email === 'string' && res?.email && res.email !== account.email) {
        await this.state.updateAccount(account.id, account.revision, (a) => ({
          ...a,
          email: res.email,
          authUser: slot.authUser,
        }));
      }
      await this.syncCookiesFromCdp(account.id, slot.cdp, true).catch(() => {});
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
    const seeds = CookieImport.parse(rawInput);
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
      this.clearProfileCookieFiles(account);
      let currentSeeds: CookieSeed[] = seeds;
      await this.state.updateAccount(accountId, null, (a) => ({ ...a, storedCookies: currentSeeds }));
      let detectedEmail = '';
      let detectedAuthUser = account.authUser;
      try {
        const stagedBridge: WaaCookieBridge = {
          cookiesFor: async (url: string) => AccountCookieJar.header(currentSeeds, url),
          acceptSetCookies: async (url: string, headers: string[]) => {
            if (headers.length === 0) return;
            currentSeeds = AccountCookieJar.accept(currentSeeds, url, headers);
          },
        };
        const meta = await this.waaClient.fetchPageMetadata(account.authUser, BrowserUserAgent.FALLBACK, stagedBridge);
        detectedEmail = meta.email;
        if (meta.apiKey) this.cachedLiveApiKey = meta.apiKey;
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
        userAgent: BrowserUserAgent.FALLBACK,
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
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      throw new Error('当前为 Linux 无桌面服务器环境，不支持弹出登录窗口；请点击「导入 Cookie」粘贴 Cookie 登录。');
    }
    const account = this.state.account(accountId);
    if (!account) throw new Error('账号不存在');

    this.editingAccounts.add(accountId);
    this.destroySlot(accountId);
    // Clear stale/revoked profile cookie files so Chrome cannot trigger a false-positive login with old expired SAPISID
    this.clearProfileCookieFiles(account);
    const edgePath = findEdgeExecutable();
    const port = await getFreePort();
    const profileDir = this.profileDirFor(account);

    const proc = spawn(
      edgePath,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        ...LEAN_EDGE_FLAGS,
        '--disable-extensions',
        ...linuxChromeFlags(false),
        `--app=${Playground.ORIGIN}/prompts/new_chat`,
      ],
      { stdio: 'ignore' },
    );

    const wsUrl = await waitForCdpTarget(port, 20_000);
    const cdp = await CdpClient.connect(wsUrl);
    await cdp.send('Network.enable');
    const rawLoginUa = await cdp.evalJs('navigator.userAgent').catch(() => '');
    const loginUserAgent =
      typeof rawLoginUa === 'string' && rawLoginUa
        ? BrowserUserAgent.normalize(rawLoginUa)
        : this.cachedUserAgent;
    this.cachedUserAgent = loginUserAgent;

    let readySince = 0;
    const timer = setInterval(async () => {
      if (!cdp.isOpen) {
        clearInterval(timer);
        this.editingAccounts.delete(accountId);
        return;
      }
      try {
        const probe = await cdp.evalJs(`(() => {
          const href = String(location.href || '');
          const state = String(document.readyState || '');
          const d = window.WIZ_global_data || {};
          const email = typeof d.oPEP7c === 'string' && d.oPEP7c.includes('@') ? d.oPEP7c : '';
          const apiKey = typeof d.WIu0Nc === 'string' && d.WIu0Nc.length >= 10 ? d.WIu0Nc : '';
          const authUser = d.QrtxK != null ? String(d.QrtxK) : '';
          const hasApp = Boolean(document.querySelector('ms-prompt-box, ms-app, app-root'));
          return { href, state, email, apiKey, authUser, hasApp };
        })()`);
        const href = probe?.href;
        if (typeof href !== 'string' || !href.startsWith(`${Playground.ORIGIN}/`)) {
          readySince = 0;
          return;
        }
        const pathname = new URL(href).pathname;
        if (!/^\/(?:u\/\d+\/)?(?:app\/)?prompts(?:\/|$)/.test(pathname)) {
          readySince = 0;
          return;
        }
        // Must genuinely finish loading AI Studio (not an HTTP 401 error page or in-flight redirect)
        if (probe.state !== 'complete' || (!probe.email && !probe.hasApp)) {
          readySince = 0;
          return;
        }
        // Give AI Studio 1.5s after full load to finish setting OSID / 1PSIDTS cookies
        if (!readySince) {
          readySince = Date.now();
          return;
        }
        if (Date.now() - readySince < 1500) return;

        if (probe.apiKey) this.cachedLiveApiKey = probe.apiKey;
        let seeds = await this.syncCookiesFromCdp(accountId, cdp, false);
        const hasAuth = seeds.some((c) => c.name === 'SAPISID' || c.name === '__Secure-1PAPISID' || c.name === '__Secure-3PAPISID');
        if (!hasAuth) return;

        const email = probe.email || '';
        let authUser = WaaProtocol.authUserInUrl(href) ?? 0;
        if (typeof probe.authUser === 'string' && /^\d+$/.test(probe.authUser)) {
          authUser = Number(probe.authUser);
        }

        clearInterval(timer);

        // If Chrome hasn't received __Secure-1PSIDTS / __Secure-3PSIDTS yet, actively run RotateCookies
        // inside this live authenticated Chrome window before closing so short-lived TS cookies are captured deterministically.
        let hasTs = seeds.some((c) => c.name === '__Secure-1PSIDTS' || c.name === '__Secure-3PSIDTS');
        if (!hasTs) {
          try {
            const rot = await this.executeRotateInBrowser(accountId, cdp, false);
            if (rot.seeds.length > 0) seeds = rot.seeds;
            hasTs = rot.hasTs;
          } catch {
            // proceed with captured seeds
          }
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
          storedCookies: seeds,
          userAgent: loginUserAgent,
        }));
        this.keepAlive.resetAccount(accountId, true);
        this.logs.log(
          'Account',
          `[${account.label}] 网页登录成功${email ? ` (${email})` : ''}，已同步 ${seeds.length} 条 Cookie（1PSIDTS=${hasTs ? '✓' : '✗'}）`,
        );
        this.editingAccounts.delete(accountId);
        this.onAccountLoginUpdated(accountId);
        await cdp.send('Browser.close').catch(() => {});
        cdp.close();
        setTimeout(() => {
          try { proc.kill(); } catch {}
        }, 500);
      } catch {
        // retry
      }
    }, 1500);

    proc.on('exit', () => {
      clearInterval(timer);
      cdp.close();
      this.editingAccounts.delete(accountId);
    });
  }

  async openInspectWindow(accountId: string): Promise<void> {
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      throw new Error('当前为 Linux 无桌面服务器环境，不支持弹出可视化浏览器窗口。');
    }
    const account = this.state.account(accountId);
    if (!account) throw new Error('账号不存在');
    // Release any headless slot holding this profile directory so a visible window can open
    this.destroySlot(accountId);
    const edgePath = findEdgeExecutable();
    const port = await getFreePort();
    const profileDir = this.profileDirFor(account);
    const targetUrl = Playground.chatUrl(account.authUser);

    const proc = spawn(
      edgePath,
      [
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profileDir}`,
        ...LEAN_EDGE_FLAGS,
        '--disable-extensions',
        '--disable-background-mode',
        ...linuxChromeFlags(false),
        `--app=${targetUrl}`,
      ],
      { stdio: 'ignore' },
    );

    void (async () => {
      try {
        const wsUrl = await waitForCdpTarget(port, 12_000);
        const cdp = await CdpClient.connect(wsUrl);
        await cdp.send('Network.enable');
        const rawInspectUa = await cdp.evalJs('navigator.userAgent').catch(() => '');
        const inspectUserAgent =
          typeof rawInspectUa === 'string' && rawInspectUa
            ? BrowserUserAgent.normalize(rawInspectUa)
            : this.cachedUserAgent;
        this.cachedUserAgent = inspectUserAgent;
        if (account.storedCookies?.length) {
          await this.seedCookiesToCdp(cdp, account.storedCookies);
          await cdp.send('Page.navigate', { url: targetUrl }).catch(() => {});
        }
        const syncTimer = setInterval(() => {
          if (!cdp.isOpen) {
            clearInterval(syncTimer);
            return;
          }
          void (async () => {
            try {
              const merged = await this.syncCookiesFromCdp(accountId, cdp, true);
              const probe = await cdp
                .evalJs(
                  `(() => {
                    const d = window.WIZ_global_data || {};
                    return {
                      href: String(location.href || ''),
                      state: String(document.readyState || ''),
                      email: typeof d.oPEP7c === 'string' && d.oPEP7c.includes('@') ? d.oPEP7c : '',
                      apiKey: typeof d.WIu0Nc === 'string' && d.WIu0Nc.length >= 10 ? d.WIu0Nc : '',
                      hasApp: Boolean(document.querySelector('ms-prompt-box, ms-app, app-root')),
                    };
                  })()`,
                )
                .catch(() => null);
              if (probe?.apiKey) this.cachedLiveApiKey = probe.apiKey;
              if (
                typeof probe?.href === 'string' &&
                probe.href.startsWith(`${Playground.ORIGIN}/`) &&
                /^\/(?:u\/\d+\/)?(?:app\/)?prompts(?:\/|$)/.test(new URL(probe.href).pathname) &&
                probe.state === 'complete' &&
                (probe.email || probe.hasApp) &&
                merged.some(
                  (c) => c.name === 'SAPISID' || c.name === '__Secure-1PAPISID' || c.name === '__Secure-3PAPISID',
                )
              ) {
                const cur = this.state.account(accountId);
                if (cur?.loginRequired || (probe.email && probe.email !== cur?.email) || cur?.userAgent !== inspectUserAgent) {
                  await this.state.updateAccount(accountId, null, (a) => ({
                    ...a,
                    signedIn: true,
                    loginRequired: false,
                    email: probe.email || a.email,
                    userAgent: inspectUserAgent,
                  }));
                  this.keepAlive.resetAccount(accountId, true);
                }
                if (this.statuses.get(accountId) === 'WAA 初始化失败') {
                  this.setStatus(accountId, '');
                }
              }
            } catch {
              // ignore
            }
          })();
        }, 4000);
        proc.on('exit', () => {
          clearInterval(syncTimer);
          cdp.close();
        });
      } catch {
        // ignore
      }
    })();
  }

  async clearAccountSession(account: Account): Promise<void> {
    this.keepAlive.resetAccount(account.id, false);
    this.destroySlot(account.id);
    const dir = this.profileDirFor(account);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }

  detachAll(): void {
    for (const id of [...this.slots.keys()]) this.destroySlot(id);
  }

  destroySlot(accountId: string): void {
    this.pendingSlots.delete(accountId);
    const slot = this.slots.get(accountId);
    if (!slot) return;
    this.slots.delete(accountId);
    this.setStatus(accountId, '');
    slot.cdp.close();
    try { slot.proc.kill(); } catch {}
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
