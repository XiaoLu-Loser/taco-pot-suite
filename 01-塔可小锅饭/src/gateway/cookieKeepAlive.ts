import { Account } from '../shared/types';
import { GatewayState, RuntimeLogStore } from './stores';
import { WaaCookieBridge, WaaNetworkClient } from './waaProtocol';

export interface CookieKeepAliveOptions {
  /** Target rotation cadence per account (default: 10 minutes). */
  intervalMs?: number;
  /** Wake-up check interval for detecting elapsed time / sleep wake (default: 60 seconds). */
  tickMs?: number;
  /** Delay before initial startup rotation pass (default: 5 seconds). */
  startupDelayMs?: number;
  /** Stagger delay between multiple accounts in one background tick (default: 1500 ms). */
  staggerMs?: number;
  /** Minimum spacing between forced refreshes for the same account (default: 15 seconds). */
  forceMinSpacingMs?: number;
  /** Cooldown after HTTP 429 from RotateCookies (default: 30 minutes). */
  rateLimitBackoffMs?: number;
  /** Cooldown after transient non-429 failure during background tick (default: 5 minutes). */
  errorBackoffMs?: number;
  /** Recovery probe cadence for accounts previously marked loginRequired (default: 15 minutes). */
  recoveryIntervalMs?: number;
  /** Periodic AI Studio OSID/page touch cadence per account (default: 45 minutes). */
  osidIntervalMs?: number;
  /** Random jitter added to background interval per account to avoid bot-like synchronized bursts (default: 3 minutes). */
  jitterMs?: number;
  /** Optional real-browser CDP fallback when Node fetch cannot rotate 1PSIDTS or gets HTTP 401. */
  browserFallback?: (account: Account) => Promise<boolean>;
  /** Injectable clock for deterministic tests. */
  now?: () => number;
}

interface AccountKeepAliveEntry {
  lastRotatedAt: number;
  lastOsidTouchAt: number;
  lastAttemptAt: number;
  backoffUntil: number;
  nextJitterMs: number;
  hfcrIntervalMs: number | null;
  rateLimited: boolean;
  lastSuccess: boolean;
  inFlight: Promise<boolean> | null;
}

const ACCOUNTS_HOST_COOKIES = new Set(['LSID', '__Host-1PLSID', '__Host-3PLSID', 'ACCOUNT_CHOOSER']);

function hasAccountsHostCookies(account: Account): boolean {
  return (account.storedCookies || []).some(
    (c) =>
      ACCOUNTS_HOST_COOKIES.has(c.name) ||
      c.domain.toLowerCase().replace(/^\./, '') === 'accounts.google.com',
  );
}

export class CookieKeepAliveManager {
  private readonly intervalMs: number;
  private readonly tickMs: number;
  private readonly startupDelayMs: number;
  private readonly staggerMs: number;
  private readonly forceMinSpacingMs: number;
  private readonly rateLimitBackoffMs: number;
  private readonly errorBackoffMs: number;
  private readonly recoveryIntervalMs: number;
  private readonly osidIntervalMs: number;
  private readonly jitterMs: number;
  private readonly browserFallback?: (account: Account) => Promise<boolean>;
  private readonly now: () => number;

  private readonly entries = new Map<string, AccountKeepAliveEntry>();
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tickRunning = false;
  private stopped = false;

  constructor(
    private readonly state: GatewayState,
    private readonly logs: RuntimeLogStore,
    private readonly waaClient: WaaNetworkClient,
    private readonly getUserAgent: (account?: Account) => string,
    private readonly isEditing: (accountId: string) => boolean,
    private readonly createBridge: (account: Account) => WaaCookieBridge,
    options: CookieKeepAliveOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? 7.5 * 60 * 1000;
    this.tickMs = options.tickMs ?? 60 * 1000;
    this.startupDelayMs = options.startupDelayMs ?? 5 * 1000;
    this.staggerMs = options.staggerMs ?? 3500;
    this.forceMinSpacingMs = options.forceMinSpacingMs ?? 15 * 1000;
    this.rateLimitBackoffMs = options.rateLimitBackoffMs ?? 30 * 60 * 1000;
    this.errorBackoffMs = options.errorBackoffMs ?? 5 * 60 * 1000;
    this.recoveryIntervalMs = options.recoveryIntervalMs ?? 20 * 60 * 1000;
    this.osidIntervalMs = options.osidIntervalMs ?? 45 * 60 * 1000;
    this.jitterMs = options.jitterMs ?? (options.now ? 0 : 45 * 1000);
    this.browserFallback = options.browserFallback;
    this.now = options.now ?? (() => Date.now());
  }

  private pickJitter(): number {
    if (this.jitterMs <= 0) return 0;
    return Math.floor(Math.random() * this.jitterMs);
  }

  start(): void {
    if (this.tickTimer || this.startupTimer) return;
    this.stopped = false;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.tick();
    }, this.startupDelayMs);
    this.startupTimer.unref?.();

    this.tickTimer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    this.tickTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  resetAccount(accountId: string, markFresh = false): void {
    if (!markFresh) {
      this.entries.delete(accountId);
      return;
    }
    const ts = this.now();
    // Imported cookies may already be several minutes into Google's 10-minute (600s) hfcr window;
    // schedule the first background rotation ~3 minutes after import/login instead of waiting a full cycle.
    const initialDelay = Math.min(this.intervalMs, 3 * 60 * 1000);
    this.entries.set(accountId, {
      lastRotatedAt: ts - this.intervalMs + initialDelay,
      lastOsidTouchAt: ts,
      lastAttemptAt: ts,
      backoffUntil: 0,
      nextJitterMs: this.pickJitter(),
      hfcrIntervalMs: null,
      rateLimited: false,
      lastSuccess: true,
      inFlight: null,
    });
  }

  async tick(): Promise<void> {
    if (this.stopped || this.tickRunning) return;
    if (this.state.snapshot.regionPause) return;
    this.tickRunning = true;
    try {
      const accounts = this.state.snapshot.accounts.filter(
        (a) =>
          a.enabled &&
          a.signedIn &&
          !this.isEditing(a.id) &&
          (a.storedCookies?.length ?? 0) > 0,
      );
      let ran = 0;
      for (const acc of accounts) {
        if (this.stopped || this.state.snapshot.regionPause) break;
        if (!this.isDueForBackground(acc)) continue;
        if (ran > 0 && this.staggerMs > 0) {
          await new Promise((r) => setTimeout(r, this.staggerMs));
          if (this.stopped) break;
        }
        ran++;
        await this.refreshAccount(acc, false).catch(() => false);
      }
    } finally {
      this.tickRunning = false;
    }
  }

  private getEntry(accountId: string): AccountKeepAliveEntry {
    let entry = this.entries.get(accountId);
    if (!entry) {
      entry = {
        lastRotatedAt: 0,
        lastOsidTouchAt: 0,
        lastAttemptAt: 0,
        backoffUntil: 0,
        nextJitterMs: this.pickJitter(),
        hfcrIntervalMs: null,
        rateLimited: false,
        lastSuccess: false,
        inFlight: null,
      };
      this.entries.set(accountId, entry);
    }
    return entry;
  }

  private effectiveIntervalMs(account: Account, entry: AccountKeepAliveEntry): number {
    if (account.loginRequired) return this.recoveryIntervalMs + entry.nextJitterMs;
    const base = entry.hfcrIntervalMs != null ? Math.min(this.intervalMs, entry.hfcrIntervalMs) : this.intervalMs;
    return base + entry.nextJitterMs;
  }

  private isDueForBackground(account: Account): boolean {
    const entry = this.entries.get(account.id);
    if (!entry) return true;
    if (entry.inFlight) return false;
    const ts = this.now();
    if (ts < entry.backoffUntil) return false;
    const cadence = this.effectiveIntervalMs(account, entry);
    const lastTs = account.loginRequired ? Math.max(entry.lastRotatedAt, entry.lastAttemptAt) : entry.lastRotatedAt;
    return ts - lastTs >= cadence;
  }

  async refreshAccount(account: Account, force = false): Promise<boolean> {
    const live = this.state.account(account.id) ?? account;
    if (!live.signedIn || this.isEditing(live.id)) return false;

    const entry = this.getEntry(live.id);
    if (entry.inFlight) return entry.inFlight;

    const ts = this.now();
    if (entry.rateLimited && ts < entry.backoffUntil) {
      return false;
    }
    if (!force) {
      const cadence = this.effectiveIntervalMs(live, entry);
      const lastTs = live.loginRequired ? Math.max(entry.lastRotatedAt, entry.lastAttemptAt) : entry.lastRotatedAt;
      if (ts < entry.backoffUntil || ts - lastTs < cadence) {
        return false;
      }
    } else if (ts - entry.lastAttemptAt < this.forceMinSpacingMs) {
      return entry.lastSuccess;
    }

    const task = this.executeRefresh(live, entry, force).finally(() => {
      entry.inFlight = null;
    });
    entry.inFlight = task;
    return task;
  }

  private async executeRefresh(
    account: Account,
    entry: AccountKeepAliveEntry,
    force: boolean,
  ): Promise<boolean> {
    entry.lastAttemptAt = this.now();
    const bridge = this.createBridge(account);
    const ua = this.getUserAgent(account);

    let rotateStatus = 0;
    let rotatedNames: string[] = [];
    let rotateOk = false;
    let rotateUnauthorized = false;

    try {
      const res = await this.waaClient.rotateCookies(ua, bridge);
      rotateStatus = res.status;
      rotatedNames = res.rotatedNames;
      rotateUnauthorized = res.unauthorized;
      if (res.hfcrSeconds && res.hfcrSeconds >= 60) {
        entry.hfcrIntervalMs = Math.max(180_000, Math.min(this.intervalMs, Math.floor(res.hfcrSeconds * 750)));
      }
      if (res.rateLimited) {
        entry.rateLimited = true;
        entry.backoffUntil = this.now() + this.rateLimitBackoffMs;
        entry.lastSuccess = false;
        this.logs.log(
          'Session',
          `[${account.label}] Cookie 自动保活触发频率限制 (HTTP 429)，已自动退避 ${Math.round(this.rateLimitBackoffMs / 60_000)} 分钟`,
          'WARN',
        );
        return false;
      }
      rotateOk = res.ok;
    } catch (err: any) {
      this.logs.log(
        'Session',
        `[${account.label}] Cookie 自动轮换网络异常：${err?.message || String(err)}`,
        force ? 'WARN' : 'DEBUG',
      );
    }

    const rotatedTs =
      rotatedNames.includes('__Secure-1PSIDTS') || rotatedNames.includes('__Secure-3PSIDTS');

    if (rotateOk) {
      const doneAt = this.now();
      entry.lastRotatedAt = doneAt;
      entry.nextJitterMs = this.pickJitter();
      entry.backoffUntil = 0;
      entry.rateLimited = false;
      entry.lastSuccess = true;
      if (account.loginRequired) {
        // Account was previously marked loginRequired; confirm AI Studio accepts the refreshed session before clearing the flag.
        try {
          const meta = await this.waaClient.fetchPageMetadata(account.authUser, ua, bridge, {
            allowRotateRecovery: false,
          });
          entry.lastOsidTouchAt = this.now();
          const latestAcc = this.state.account(account.id) ?? account;
          await this.state.updateAccount(latestAcc.id, latestAcc.revision, (a) => ({
            ...a,
            loginRequired: false,
            email: meta.email || a.email,
            authUser: meta.authUser ?? a.authUser,
          }));
          this.logs.log('Session', `[${account.label}] 后台保活已自动复活登录态，无需手动重新登录`, 'INFO');
          return true;
        } catch {
          if (this.browserFallback) {
            const revivedByBrowser = await this.browserFallback(account).catch(() => false);
            if (revivedByBrowser) {
              entry.lastOsidTouchAt = this.now();
              const latestAcc = this.state.account(account.id) ?? account;
              await this.state.updateAccount(latestAcc.id, latestAcc.revision, (a) => ({
                ...a,
                loginRequired: false,
              }));
              this.logs.log('Session', `[${account.label}] 已通过无头浏览器真实会话自动复活登录态`, 'INFO');
              return true;
            }
          }
          entry.backoffUntil = this.now() + this.recoveryIntervalMs;
          return false;
        }
      }
      if (rotatedNames.length > 0) {
        this.logs.log(
          'Session',
          `[${account.label}] 已自动保活续签 Cookie（${rotatedNames.join(', ')}）`,
          'INFO',
        );
      }

      // If RotateCookies did NOT rotate 1PSIDTS/3PSIDTS (e.g. only returned SIDCC) and either this is a forced
      // 401 recovery or the periodic 45m OSID touch is due, also verify/renew OSID and fall back to real browser CDP if needed.
      const osidDue =
        this.osidIntervalMs > 0 &&
        entry.lastOsidTouchAt > 0 &&
        doneAt - entry.lastOsidTouchAt >= this.osidIntervalMs;
      if (entry.lastOsidTouchAt === 0) entry.lastOsidTouchAt = doneAt;

      if (!rotatedTs && (force || osidDue)) {
        try {
          await this.waaClient.fetchPageMetadata(account.authUser, ua, bridge, { allowRotateRecovery: false });
          entry.lastOsidTouchAt = this.now();
        } catch {
          if (this.browserFallback) {
            if (force) {
              // Run slow headless browser recovery asynchronously so live user requests fail over immediately without 499
              void this.browserFallback(account)
                .then((browserOk) => {
                  if (browserOk) {
                    entry.lastOsidTouchAt = this.now();
                    this.logs.log('Session', `[${account.label}] 已通过无头浏览器后台刷新 1PSIDTS / OSID 登录态`, 'INFO');
                  }
                })
                .catch(() => {});
              return false;
            }
            const browserOk = await this.browserFallback(account).catch(() => false);
            if (browserOk) {
              entry.lastOsidTouchAt = this.now();
              this.logs.log('Session', `[${account.label}] 已通过无头浏览器后台刷新 1PSIDTS / OSID 登录态`, 'INFO');
              return true;
            }
          }
          if (force) return false;
        }
      }
      return true;
    }

    // RotateCookies did not succeed — try passive page check (follows accounts.google.com/ServiceLogin?passive=...)
    // when forced or when accounts.google.com cookies are available.
    const latest = this.state.account(account.id) ?? account;
    if (force || hasAccountsHostCookies(latest)) {
      try {
        const meta = await this.waaClient.fetchPageMetadata(latest.authUser, ua, bridge, {
          allowRotateRecovery: false,
        });
        const doneAt = this.now();
        entry.lastRotatedAt = doneAt;
        entry.lastOsidTouchAt = doneAt;
        entry.nextJitterMs = this.pickJitter();
        entry.backoffUntil = 0;
        entry.rateLimited = false;
        entry.lastSuccess = true;
        const wasLoginRequired = Boolean(latest.loginRequired);
        if (
          wasLoginRequired ||
          (meta.email && meta.email !== latest.email) ||
          (meta.authUser !== null && meta.authUser !== latest.authUser)
        ) {
          await this.state.updateAccount(latest.id, latest.revision, (a) => ({
            ...a,
            loginRequired: false,
            email: meta.email || a.email,
            authUser: meta.authUser ?? a.authUser,
          }));
        }
        this.logs.log(
          'Session',
          wasLoginRequired
            ? `[${account.label}] 已通过静默会话校验自动复活登录态`
            : `[${account.label}] 已通过静默会话校验续签登录态`,
          'INFO',
        );
        return true;
      } catch {
        // fall through to real browser CDP fallback
      }
    }

    if (this.browserFallback && !force && !rotateUnauthorized && hasAccountsHostCookies(latest)) {
      const browserOk = await this.browserFallback(latest).catch(() => false);
      if (browserOk) {
        const doneAt = this.now();
        entry.lastRotatedAt = doneAt;
        entry.lastOsidTouchAt = doneAt;
        entry.nextJitterMs = this.pickJitter();
        entry.backoffUntil = 0;
        entry.rateLimited = false;
        entry.lastSuccess = true;
        const wasLoginRequired = Boolean(latest.loginRequired);
        if (wasLoginRequired) {
          await this.state.updateAccount(latest.id, latest.revision, (a) => ({
            ...a,
            loginRequired: false,
          }));
        }
        this.logs.log(
          'Session',
          wasLoginRequired
            ? `[${account.label}] 已通过无头浏览器真实会话自动复活登录态`
            : `[${account.label}] 已通过无头浏览器真实会话续签 Cookie`,
          'INFO',
        );
        return true;
      }
    } else if (this.browserFallback && force && hasAccountsHostCookies(latest)) {
      // Trigger async background recovery instead of stalling the foreground request for 12s
      void this.browserFallback(latest)
        .then(async (browserOk) => {
          if (!browserOk) return;
          const doneAt = this.now();
          entry.lastRotatedAt = doneAt;
          entry.lastOsidTouchAt = doneAt;
          entry.backoffUntil = 0;
          entry.lastSuccess = true;
          const cur = this.state.account(latest.id);
          if (cur?.loginRequired) {
            await this.state.updateAccount(cur.id, cur.revision, (a) => ({ ...a, loginRequired: false }));
          }
          this.logs.log('Session', `[${account.label}] 已通过无头浏览器后台复活登录态`, 'INFO');
        })
        .catch(() => {});
    }

    entry.rateLimited = false;
    entry.backoffUntil = this.now() + (rotateUnauthorized ? this.recoveryIntervalMs : this.errorBackoffMs);
    entry.lastSuccess = false;
    this.logs.log(
      'Session',
      `[${account.label}] Cookie 自动续签暂未生效（HTTP ${rotateStatus || 'ERR'}），将在稍后重试`,
      force ? 'WARN' : 'DEBUG',
    );
    return false;
  }
}
