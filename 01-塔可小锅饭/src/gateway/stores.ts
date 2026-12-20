import crypto from 'crypto';
import { EventEmitter } from 'events';
import {
  Account,
  AccountTier,
  Appearance,
  CapturedTraffic,
  Cooldown,
  CustomThemePalette,
  GatewayConfig,
  GatewayPreferences,
  InvocationRecord,
  LogLevel,
  ModelGateRule,
  ModelQuotaCap,
  ModelQuotaSummary,
  PublicAccessConfig,
  QuotaUsageRecord,
  RuntimeLogEntry,
  ShareKey,
  TunnelMode,
  WorkBuddyConfig,
  WorkBuddyMode,
} from '../shared/types';
import {
  BUILT_IN_MODELS,
  Catalog,
  CatalogEntry,
  canonicalDisplayModel,
  canonicalUpstreamModel,
  compareModelOrder,
  entryAcceptsAccount,
  isWorkBuddyUpstreamModel,
  normalizeModelAliases,
  tierAtLeast,
  WORKBUDDY_WILDCARD,
} from './catalog';

const VALID_APPEARANCES = new Set<Appearance>([
  'SYSTEM',
  'LIGHT',
  'DARK',
  'MIKU',
  'WATERCOLOR',
  'PHANTOM_BLADE',
  'CUSTOM',
]);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const RGB_TRIPLET_RE = /^\d{1,3},\s*\d{1,3},\s*\d{1,3}$/;

export function normalizeCustomPalette(raw: unknown): CustomThemePalette | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Partial<CustomThemePalette>;
  if (
    typeof p.accent !== 'string' || !HEX_COLOR_RE.test(p.accent) ||
    typeof p.accent2 !== 'string' || !HEX_COLOR_RE.test(p.accent2) ||
    typeof p.accentHover !== 'string' || !HEX_COLOR_RE.test(p.accentHover) ||
    typeof p.accentSoft !== 'string' || p.accentSoft.length > 64 ||
    typeof p.accentRgb !== 'string' || !RGB_TRIPLET_RE.test(p.accentRgb) ||
    typeof p.onAccent !== 'string' || !HEX_COLOR_RE.test(p.onAccent)
  ) {
    return null;
  }
  return {
    accent: p.accent,
    accent2: p.accent2,
    accentHover: p.accentHover,
    accentSoft: p.accentSoft,
    accentRgb: p.accentRgb,
    isDark: Boolean(p.isDark),
    onAccent: p.onAccent,
  };
}

const API_KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export const LocalApiKey = {
  generate(): string {
    const bytes = crypto.randomBytes(32);
    let body = '';
    for (let i = 0; i < 32; i++) {
      body += API_KEY_ALPHABET[bytes[i] % API_KEY_ALPHABET.length];
    }
    return `gemini-${body}`;
  },

  normalize(key: string): string {
    return key.replace(/[\x00-\x1f\x7f]/g, '').trim();
  },

  valid(key: string): boolean {
    if (!key) return false;
    for (let i = 0; i < key.length; i++) {
      const c = key.charCodeAt(i);
      if (c < 0x21 || c > 0x7e) return false;
    }
    return true;
  },

  matches(expected: string, candidate: string | null | undefined): boolean {
    const key = LocalApiKey.normalize(expected);
    if (!LocalApiKey.valid(key) || !candidate) return false;
    const cand = LocalApiKey.normalize(candidate);
    const a = Buffer.from(key, 'utf8');
    const b = Buffer.from(cand, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  },
};

export const DEFAULT_PORT = 18080;
export const DEFAULT_WORKBUDDY_PORT = 18095;

const VALID_TUNNEL_MODES = new Set<TunnelMode>(['OFF', 'CLOUDFLARE_QUICK', 'CLOUDFLARE_NAMED', 'CUSTOM_URL']);
const VALID_WORKBUDDY_MODES = new Set<WorkBuddyMode>(['MANAGED', 'EXTERNAL']);

function generateWorkBuddyKey(): string {
  const bytes = crypto.randomBytes(24);
  let body = '';
  for (let i = 0; i < 24; i++) {
    body += API_KEY_ALPHABET[bytes[i] % API_KEY_ALPHABET.length];
  }
  return `wb-${body}`;
}

export function defaultWorkBuddyConfig(): WorkBuddyConfig {
  return {
    enabled: false,
    mode: 'MANAGED',
    autoStart: true,
    localPort: DEFAULT_WORKBUDDY_PORT,
    internalApiKey: generateWorkBuddyKey(),
    externalUrl: '',
    externalApiKey: '',
    proxyUrl: '',
    globalEnabled: true,
    checkinEnabled: true,
    keepaliveEnabled: true,
    modelPrefix: '',
  };
}

export function normalizeWorkBuddyConfig(raw?: Partial<WorkBuddyConfig> | null): WorkBuddyConfig {
  const base = defaultWorkBuddyConfig();
  if (!raw || typeof raw !== 'object') return base;
  const mode = VALID_WORKBUDDY_MODES.has(raw.mode as WorkBuddyMode) ? (raw.mode as WorkBuddyMode) : base.mode;
  const port = Number(raw.localPort);
  const internalKey = LocalApiKey.normalize(typeof raw.internalApiKey === 'string' ? raw.internalApiKey : '');
  const cleanUrl = (v: unknown) => (typeof v === 'string' ? v.trim().replace(/\/+$/, '') : '');
  const prefixRaw = typeof raw.modelPrefix === 'string' ? raw.modelPrefix.trim().replace(/[^a-zA-Z0-9_:-]/g, '') : '';
  return {
    enabled: Boolean(raw.enabled),
    mode,
    autoStart: raw.autoStart !== false,
    localPort: Number.isInteger(port) && port >= 1025 && port <= 65535 ? port : DEFAULT_WORKBUDDY_PORT,
    internalApiKey: LocalApiKey.valid(internalKey) && internalKey.length >= 8 ? internalKey : base.internalApiKey,
    externalUrl: cleanUrl(raw.externalUrl),
    externalApiKey: typeof raw.externalApiKey === 'string' ? raw.externalApiKey.trim() : '',
    proxyUrl: typeof raw.proxyUrl === 'string' ? raw.proxyUrl.trim() : '',
    globalEnabled: raw.globalEnabled !== false,
    checkinEnabled: raw.checkinEnabled !== false,
    keepaliveEnabled: raw.keepaliveEnabled !== false,
    modelPrefix: prefixRaw.slice(0, 16),
  };
}

export function normalizeModelGates(
  raw?: Record<string, Partial<ModelGateRule>> | null,
): Record<string, ModelGateRule> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ModelGateRule> = {};
  for (const [keyRaw, val] of Object.entries(raw)) {
    if (!val || typeof val !== 'object') continue;
    const trimmed = keyRaw.trim();
    if (!trimmed) continue;
    const canonical =
      trimmed.toLowerCase() === WORKBUDDY_WILDCARD ? WORKBUDDY_WILDCARD : canonicalUpstreamModel(trimmed);
    if (!canonical) continue;
    const paused = Boolean(val.paused);
    const whitelistKeyIds = Array.isArray(val.whitelistKeyIds)
      ? [
          ...new Set(
            val.whitelistKeyIds
              .map((id) => (typeof id === 'string' ? id.trim() : ''))
              .filter(Boolean),
          ),
        ]
      : [];
    const notice = typeof val.notice === 'string' ? val.notice.trim().slice(0, 160) : '';
    if (!paused && whitelistKeyIds.length === 0 && !notice) continue;
    out[canonical] = notice ? { paused, whitelistKeyIds, notice } : { paused, whitelistKeyIds };
  }
  return out;
}

export function findBlockingModelGate(
  publicAccess: PublicAccessConfig | null | undefined,
  shareKey: Pick<ShareKey, 'id'> | null | undefined,
  upstreamModel: string,
): { modelKey: string; rule: ModelGateRule } | null {
  const gates = publicAccess?.modelGates;
  if (!gates || !shareKey) return null;
  const trimmed = String(upstreamModel || '').trim();
  if (!trimmed) return null;
  const canonical =
    trimmed.toLowerCase() === WORKBUDDY_WILDCARD ? WORKBUDDY_WILDCARD : canonicalUpstreamModel(trimmed);
  if (!canonical) return null;

  const direct = gates[canonical];
  if (direct?.paused && !direct.whitelistKeyIds.includes(shareKey.id)) {
    return { modelKey: canonical, rule: direct };
  }
  if (isWorkBuddyUpstreamModel(canonical) && canonical !== WORKBUDDY_WILDCARD) {
    const wbGate = gates[WORKBUDDY_WILDCARD];
    if (wbGate?.paused && !wbGate.whitelistKeyIds.includes(shareKey.id)) {
      return { modelKey: WORKBUDDY_WILDCARD, rule: wbGate };
    }
  }
  return null;
}

export function defaultPublicAccessConfig(): PublicAccessConfig {
  return {
    mode: 'OFF',
    customBaseUrl: '',
    cfToken: '',
    cfHostname: '',
    cfProtocol: 'http2',
    proxyUrl: '',
    allowAnyPublicHost: false,
    guestPortalEnabled: true,
    autoStartTunnel: false,
    modelGates: {},
    modelAliases: {},
    antiTruncationEnabled: true,
    antiTruncationMaxRounds: 4,
    pseudoStreamEnabled: true,
  };
}

export function normalizePublicAccessConfig(raw?: Partial<PublicAccessConfig> | null): PublicAccessConfig {
  const base = defaultPublicAccessConfig();
  if (!raw || typeof raw !== 'object') return base;
  const mode = VALID_TUNNEL_MODES.has(raw.mode as TunnelMode) ? (raw.mode as TunnelMode) : base.mode;
  const cfProtocol =
    raw.cfProtocol === 'quic' || raw.cfProtocol === 'auto' || raw.cfProtocol === 'http2'
      ? raw.cfProtocol
      : 'http2';
  const cleanUrl = (v: unknown) =>
    typeof v === 'string' ? v.trim().replace(/\/+$/, '') : '';
  const rawMaxRounds = Number(raw.antiTruncationMaxRounds);
  const antiTruncationMaxRounds =
    Number.isFinite(rawMaxRounds) && rawMaxRounds >= 1
      ? Math.max(1, Math.min(8, Math.floor(rawMaxRounds)))
      : 4;
  return {
    mode,
    customBaseUrl: cleanUrl(raw.customBaseUrl),
    cfToken: typeof raw.cfToken === 'string' ? raw.cfToken.trim() : '',
    cfHostname: cleanUrl(raw.cfHostname),
    cfProtocol,
    proxyUrl: typeof raw.proxyUrl === 'string' ? raw.proxyUrl.trim() : '',
    allowAnyPublicHost: Boolean(raw.allowAnyPublicHost),
    guestPortalEnabled: raw.guestPortalEnabled !== false,
    autoStartTunnel: Boolean(raw.autoStartTunnel),
    modelGates: normalizeModelGates(raw.modelGates),
    modelAliases: normalizeModelAliases(raw.modelAliases),
    antiTruncationEnabled: raw.antiTruncationEnabled !== false,
    antiTruncationMaxRounds,
    pseudoStreamEnabled: raw.pseudoStreamEnabled !== false,
  };
}

export function defaultGatewayConfig(): GatewayConfig {
  return {
    port: DEFAULT_PORT,
    ipv6Loopback: true,
    allowLan: false,
    apiKey: LocalApiKey.generate(),
    routing: 'STICKY',
    autoRetry: false,
    retryCount: 1,
    retryIntervalMs: 5000,
    activeWebViews: 2,
    signerMode: 'WAA_BRIDGE',
    retainInvocations: true,
    invocationDays: 30,
    retainLogs: true,
    logDays: 30,
    saveCaptures: false,
    appearance: 'SYSTEM',
    customBgVersion: 0,
    customBgPalette: null,
    minimizeToTray: true,
    autoStartGateway: false,
    publicAccess: defaultPublicAccessConfig(),
    workbuddy: defaultWorkBuddyConfig(),
  };
}

export function normalizeGatewayConfig(raw: Partial<GatewayConfig>): GatewayConfig {
  const base = defaultGatewayConfig();
  const merged = { ...base, ...raw };
  const key = LocalApiKey.normalize(merged.apiKey || '');
  const customBgVersion =
    typeof merged.customBgVersion === 'number' && Number.isFinite(merged.customBgVersion) && merged.customBgVersion > 0
      ? Math.floor(merged.customBgVersion)
      : 0;
  return {
    ...merged,
    port: Number.isInteger(merged.port) && merged.port >= 1025 && merged.port <= 65535 ? merged.port : DEFAULT_PORT,
    apiKey: LocalApiKey.valid(key) ? key : LocalApiKey.generate(),
    retryCount: Math.max(1, Math.min(5, Math.floor(merged.retryCount || 1))),
    retryIntervalMs: Math.max(0, Math.min(60_000, Math.floor(merged.retryIntervalMs ?? 5000))),
    activeWebViews: Math.max(1, Math.min(99, Math.floor(merged.activeWebViews || 2))),
    invocationDays: Math.max(1, Math.min(365, Math.floor(merged.invocationDays || 30))),
    logDays: Math.max(1, Math.min(365, Math.floor(merged.logDays || 30))),
    appearance: VALID_APPEARANCES.has(merged.appearance as Appearance) ? (merged.appearance as Appearance) : 'SYSTEM',
    customBgVersion,
    customBgPalette: normalizeCustomPalette(merged.customBgPalette),
    publicAccess: normalizePublicAccessConfig(merged.publicAccess),
    workbuddy: normalizeWorkBuddyConfig(merged.workbuddy),
  };
}

export function isAccountAvailable(account: Account): boolean {
  return account.enabled && account.signedIn && !account.loginRequired && !account.verification;
}

export function activeAccountCooldown(account: Account, model: string, now = Date.now()): Cooldown | null {
  const candidates = [account.cooldowns[''], account.cooldowns[model]].filter(
    (c): c is Cooldown => Boolean(c && c.until > now),
  );
  if (candidates.length === 0) return null;
  return candidates.reduce((best, cur) => (cur.until > best.until ? cur : best));
}

export function maskEmail(email: string): string {
  return email
    .split('')
    .map((ch) => (ch === '@' || ch === '.' ? ch : '*'))
    .join('');
}

export const DiagnosticRedaction = {
  sanitize(input: string): string {
    return input
      .replace(/(authorization\s*:\s*)(?:bearer\s+)?[^\r\n]+/gi, '$1[REDACTED]')
      .replace(/(cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
      .replace(/(x-api-key\s*:\s*|x-goog-api-key\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]')
      .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]')
      .replace(/(SAPISID(?:1P|3P)?HASH\s+)[A-Za-z0-9_]+/g, '$1[REDACTED]');
  },
};

export class GatewayState extends EventEmitter {
  private current: GatewayPreferences;
  private cursor = 0;

  constructor(
    initial: GatewayPreferences,
    private readonly persistFn: (prefs: GatewayPreferences) => Promise<void> | void,
  ) {
    super();
    this.current = {
      config: normalizeGatewayConfig(initial.config),
      accounts: initial.accounts ?? [],
      regionPause: initial.regionPause ?? null,
    };
  }

  get snapshot(): GatewayPreferences {
    return this.current;
  }

  async update(change: (prev: GatewayPreferences) => GatewayPreferences, persist = true): Promise<void> {
    const next = change(this.current);
    this.current = {
      ...next,
      config: normalizeGatewayConfig(next.config),
    };
    if (persist) {
      await this.persistFn(this.current);
    }
    this.emit('change', this.current);
  }

  account(id: string): Account | undefined {
    return this.current.accounts.find((a) => a.id === id);
  }

  async updateAccount(
    id: string,
    revision: string | null,
    change: (acc: Account) => Account,
    persist = true,
  ): Promise<void> {
    await this.update(
      (prev) => ({
        ...prev,
        accounts: prev.accounts.map((a) =>
          a.id === id && (revision === null || a.revision === revision) ? change(a) : a,
        ),
      }),
      persist,
    );
  }

  async pruneExpiredCooldowns(now = Date.now()): Promise<void> {
    const hasExpired = this.current.accounts.some((a) =>
      Object.values(a.cooldowns).some((c) => c.until <= now),
    );
    if (!hasExpired) return;
    await this.update((prev) => ({
      ...prev,
      accounts: prev.accounts.map((a) => {
        const nextCd: Record<string, Cooldown> = {};
        for (const [k, v] of Object.entries(a.cooldowns)) {
          if (v.until > now) nextCd[k] = v;
        }
        return { ...a, cooldowns: nextCd };
      }),
    }));
  }

  async reorderAccount(accountId: string, destination: number): Promise<void> {
    await this.update((prev) => {
      const src = prev.accounts.findIndex((a) => a.id === accountId);
      if (src < 0 || destination < 0 || destination >= prev.accounts.length || src === destination) {
        return prev;
      }
      const next = [...prev.accounts];
      const [moved] = next.splice(src, 1);
      next.splice(destination, 0, moved);
      return { ...prev, accounts: next };
    });
    this.cursor = 0;
  }

  candidates(
    catalog: Catalog,
    model: string,
    now = Date.now(),
    excluding: (id: string) => boolean = () => false,
  ): Account[] {
    const entry = catalog.entries.find((e) => e.model.name === model);
    const allowed = this.current.accounts.filter(
      (a) =>
        isAccountAvailable(a) &&
        !excluding(a.id) &&
        activeAccountCooldown(a, model, now) === null &&
        entryAcceptsAccount(entry, a, catalog.usesDefaults),
    );
    if (allowed.length === 0 || this.current.config.routing === 'STICKY') return allowed;
    const idx = this.cursor++ % allowed.length;
    return [...allowed.slice(idx), ...allowed.slice(0, idx)];
  }
}

export class RuntimeLogStore extends EventEmitter {
  private entries: RuntimeLogEntry[] = [];
  private readonly maxEntries = 2000;

  log(tag: string, message: string, level: LogLevel = 'INFO'): void {
    const entry: RuntimeLogEntry = {
      id: crypto.randomUUID(),
      timestamp: Date.now(),
      level,
      tag,
      message: DiagnosticRedaction.sanitize(message),
    };
    this.entries.unshift(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.length = this.maxEntries;
    }
    this.emit('log', entry);
  }

  list(limit = 500): RuntimeLogEntry[] {
    return this.entries.slice(0, limit);
  }

  delete(id: string): boolean {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.id !== id);
    return this.entries.length !== before;
  }

  clear(): void {
    this.entries = [];
    this.emit('clear');
  }
}

export class InvocationStore extends EventEmitter {
  private records: InvocationRecord[] = [];
  private readonly maxRecords = 2000;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    initialRecords?: InvocationRecord[],
    private readonly persistFn?: (records: InvocationRecord[]) => void,
  ) {
    super();
    if (Array.isArray(initialRecords) && initialRecords.length > 0) {
      let dirty = false;
      this.records = initialRecords
        .filter((r) => r && typeof r.id === 'string' && typeof r.startedAt === 'number')
        .map((r) => {
          if (r.status === 'ACTIVE') {
            dirty = true;
            return {
              ...r,
              status: 'CANCELLED' as const,
              httpStatus: 499,
              error: r.error || '上次运行未完成（服务已重启）',
            };
          }
          return { ...r };
        })
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, this.maxRecords);
      if (dirty) this.flush();
    }
  }

  private schedulePersist(immediate = false): void {
    if (!this.persistFn) return;
    if (immediate) {
      this.flush();
      return;
    }
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flush();
    }, 220);
  }

  flush(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (!this.persistFn) return;
    try {
      this.persistFn(this.records);
    } catch {
      // ignore disk write errors
    }
  }

  upsert(record: InvocationRecord): void {
    const idx = this.records.findIndex((r) => r.id === record.id);
    if (idx >= 0) {
      this.records[idx] = { ...record };
    } else {
      this.records.unshift({ ...record });
      if (this.records.length > this.maxRecords) {
        this.records.length = this.maxRecords;
      }
    }
    this.schedulePersist(record.status !== 'ACTIVE');
    this.emit('change', record);
  }

  delete(id: string): boolean {
    const before = this.records.length;
    this.records = this.records.filter((r) => r.id !== id);
    if (this.records.length === before) return false;
    this.flush();
    this.emit('delete', id);
    return true;
  }

  list(limit = 2000): InvocationRecord[] {
    return this.records.slice(0, limit);
  }

  clear(): void {
    this.records = [];
    this.flush();
    this.emit('clear');
  }
}

export class RawTrafficStore extends EventEmitter {
  private items = new Map<string, CapturedTraffic>();
  private readonly maxItems = 200;

  save(item: CapturedTraffic): void {
    this.items.set(item.id, item);
    while (this.items.size > this.maxItems) {
      const oldest = this.items.keys().next().value;
      if (oldest !== undefined) this.items.delete(oldest);
    }
    this.emit('save', item);
  }

  get(id: string): CapturedTraffic | undefined {
    return this.items.get(id);
  }

  delete(id: string): void {
    this.items.delete(id);
  }

  clear(): void {
    this.items.clear();
  }
}

export const QuotaDay = {
  /** Pacific time YYYY-MM-DD key */
  key(now = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value ?? '1970';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${d}`;
  },

  previousKey(now = new Date()): string {
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return QuotaDay.key(yesterday);
  },

  nextResetAt(now = new Date()): number {
    const todayKey = QuotaDay.key(now);
    let lo = now.getTime();
    let hi = lo + 26 * 3600 * 1000;
    while (QuotaDay.key(new Date(hi)) === todayKey) hi += 3600 * 1000;
    while (hi - lo > 60_000) {
      const mid = Math.floor((lo + hi) / 2);
      if (QuotaDay.key(new Date(mid)) === todayKey) lo = mid;
      else hi = mid;
    }
    return Math.ceil(hi / 60_000) * 60_000;
  },

  cycleStartAt(now = new Date()): number {
    const todayKey = QuotaDay.key(now);
    let hi = now.getTime();
    let lo = hi - 26 * 3600 * 1000;
    while (QuotaDay.key(new Date(lo)) === todayKey) lo -= 3600 * 1000;
    while (hi - lo > 60_000) {
      const mid = Math.floor((lo + hi) / 2);
      if (QuotaDay.key(new Date(mid)) === todayKey) hi = mid;
      else lo = mid;
    }
    return Math.floor(hi / 60_000) * 60_000;
  },

  formatBjt(ts: number): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ts));
    const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return `${get('year')}-${get('month')}-${get('day')} ${hh}:${get('minute')}`;
  },

  cycleRangeBjt(now = new Date()): { startAt: number; endAt: number; text: string } {
    const startAt = QuotaDay.cycleStartAt(now);
    const endAt = QuotaDay.nextResetAt(now);
    const remMins = Math.max(0, Math.round((endAt - now.getTime()) / 60_000));
    const rh = Math.floor(remMins / 60);
    const rm = remMins % 60;
    const resetLabel = rh > 0 ? `${rh} 小时 ${rm} 分钟` : `${rm} 分钟`;
    return {
      startAt,
      endAt,
      text: `${QuotaDay.formatBjt(startAt)} → ${QuotaDay.formatBjt(endAt)} BJT（距自动刷新还剩 ${resetLabel}）`,
    };
  },

  cycleRangeText(now = new Date()): string {
    const ptStr = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'America/Los_Angeles',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
    // Calculate approximate remaining time until PT midnight
    const ptParts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const h = Number(ptParts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
    const min = Number(ptParts.find((p) => p.type === 'minute')?.value ?? '0');
    const remMins = Math.max(0, 24 * 60 - (h * 60 + min));
    const rh = Math.floor(remMins / 60);
    const rm = remMins % 60;
    const resetLabel = rh > 0 ? `${rh} 小时 ${rm} 分后重置` : `${rm} 分后重置`;
    return `太平洋时间 ${ptStr} · ${resetLabel}`;
  },
};

export function builtInQuotaCap(upstreamModel: string, tier: AccountTier): ModelQuotaCap {
  const m = canonicalUpstreamModel(upstreamModel).toLowerCase();
  const effective: AccountTier = tier === 'PRO' || tier === 'ULTRA' ? tier : 'FREE';
  const pick = (
    free: [number, number],
    pro: [number, number],
    ultra: [number, number],
  ): ModelQuotaCap => {
    const [maxRequests, maxTokens] = effective === 'ULTRA' ? ultra : effective === 'PRO' ? pro : free;
    return { maxRequests, maxTokens };
  };

  switch (m) {
    case 'gemini-4-argon':
      return pick([0, 0], [0, 0], [0, 0]);
    case 'gemini-4-carbon':
      return pick([0, 0], [0, 0], [150, 20_000_000]);
    case 'gemini-4-neon':
      return pick([0, 0], [50, 15_000_000], [100, 20_000_000]);
    case 'gemini-helium':
    case 'gemini-4-helium':
    case 'gemini-4-hydrogen':
      return pick([50, 10_000_000], [100, 25_000_000], [150, 35_000_000]);
    case 'gemini-3.1-pro-preview':
      return pick([0, 0], [50, 13_000_000], [100, 16_000_000]);
    case 'gemini-3.8-flash':
    case 'gemini-3.6-flash':
      return pick([50, 5_000_000], [100, 25_000_000], [150, 30_000_000]);
    case 'gemini-3-flash-preview':
      return pick([50, 5_000_000], [100, 11_000_000], [150, 15_000_000]);
    case 'gemini-3.5-flash-lite':
      return pick([100, 11_000_000], [100, 25_000_000], [150, 30_000_000]);
    case 'gemini-3.1-flash-lite':
      return pick([100, 5_000_000], [100, 11_000_000], [150, 15_000_000]);
    default:
      return { maxRequests: -1, maxTokens: -1 };
  }
}

export class ModelQuotaStore extends EventEmitter {
  // dayKey -> accountId -> upstreamModel -> QuotaUsageRecord
  private usageByDay: Record<string, Record<string, Record<string, QuotaUsageRecord>>> = {};
  // tier -> upstreamModel -> ModelQuotaCap
  private caps: Record<string, Record<string, ModelQuotaCap>> = {};

  constructor(
    initialUsage?: Record<string, Record<string, Record<string, QuotaUsageRecord>>>,
    initialCaps?: Record<string, Record<string, ModelQuotaCap>>,
    private readonly persistFn?: (data: {
      usageByDay: Record<string, Record<string, Record<string, QuotaUsageRecord>>>;
      caps: Record<string, Record<string, ModelQuotaCap>>;
    }) => void,
  ) {
    super();
    if (initialUsage) this.usageByDay = initialUsage;
    if (initialCaps) this.caps = initialCaps;
  }

  recordCall(accountId: string, upstreamModel: string, tokens = 0, succeeded = true): void {
    const day = QuotaDay.key();
    const canonical = canonicalUpstreamModel(upstreamModel);
    if (!canonical) return;
    const rec = this.ensureRecord(day, accountId, canonical);
    rec.calls += 1;
    rec.tokens += Math.max(0, tokens);
    if (succeeded) rec.lastSuccessAt = Math.max(Date.now(), (rec.lastLimitAt ?? 0) + 1);
    this.persist();
  }

  recordSuccess(accountId: string, upstreamModel: string): void {
    const day = QuotaDay.key();
    const canonical = canonicalUpstreamModel(upstreamModel);
    if (!canonical) return;
    const rec = this.ensureRecord(day, accountId, canonical);
    rec.lastSuccessAt = Math.max(Date.now(), (rec.lastLimitAt ?? 0) + 1);
    this.persist();
  }

  recordTokens(accountId: string, upstreamModel: string, tokens: number): void {
    if (tokens <= 0) return;
    const day = QuotaDay.key();
    const canonical = canonicalUpstreamModel(upstreamModel);
    if (!canonical) return;
    const rec = this.ensureRecord(day, accountId, canonical);
    rec.tokens += tokens;
    this.persist();
  }

  recordDailyLimitHit(accountId: string, upstreamModel: string, hitRequests: boolean, hitTokens: boolean): void {
    const day = QuotaDay.key();
    const canonical = canonicalUpstreamModel(upstreamModel);
    if (!canonical) return;
    const rec = this.ensureRecord(day, accountId, canonical);
    if (hitRequests) rec.hitRequestLimit = true;
    if (hitTokens) rec.hitTokenLimit = true;
    rec.lastLimitAt = Math.max(Date.now(), (rec.lastSuccessAt ?? 0) + 1);
    this.persist();
  }

  setCap(tier: AccountTier, upstreamModel: string, cap: ModelQuotaCap): void {
    const canonical = canonicalUpstreamModel(upstreamModel);
    if (!canonical) return;
    const effectiveTier: AccountTier = tier === 'PRO' || tier === 'ULTRA' ? tier : 'FREE';
    if (!this.caps[effectiveTier]) this.caps[effectiveTier] = {};
    this.caps[effectiveTier][canonical] = {
      maxRequests: cap.maxRequests < 0 ? -1 : Math.floor(cap.maxRequests),
      maxTokens: cap.maxTokens < 0 ? -1 : Math.floor(cap.maxTokens),
    };
    this.persist();
  }

  resetCaps(): void {
    this.caps = {};
    this.persist();
  }

  exportCapsJson(upstreamModels: string[]): string {
    const tiers: AccountTier[] = ['FREE', 'PRO', 'ULTRA'];
    const allModels = [...new Set([
      ...upstreamModels.map((m) => canonicalUpstreamModel(m)).filter(Boolean),
      ...Object.values(this.caps).flatMap((m) => Object.keys(m)),
    ])].sort();
    const out: Record<string, Record<string, ModelQuotaCap>> = {};
    for (const t of tiers) {
      out[t] = {};
      for (const m of allModels) {
        out[t][m] = this.getCap(t, m);
      }
    }
    return JSON.stringify(out, null, 2);
  }

  importCapsJson(raw: string): number {
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error('无效的 JSON 格式，请检查后重试。');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('配额 JSON 顶层必须是按等级（FREE / PRO / ULTRA）分组的对象。');
    }
    let updated = 0;
    for (const [tierRaw, modelsObj] of Object.entries(parsed)) {
      const upper = tierRaw.trim().toUpperCase();
      const tier: AccountTier | null =
        upper === 'FREE' || upper === 'TIER0'
          ? 'FREE'
          : upper === 'PRO' || upper === 'TIER1'
            ? 'PRO'
            : upper === 'ULTRA' || upper === 'TIER2'
              ? 'ULTRA'
              : null;
      if (!tier || !modelsObj || typeof modelsObj !== 'object' || Array.isArray(modelsObj)) continue;
      for (const [modelKey, val] of Object.entries(modelsObj as Record<string, any>)) {
        const canonical = canonicalUpstreamModel(modelKey);
        if (!canonical || !val || typeof val !== 'object') continue;
        const mr = Number(val.maxRequests ?? val.max_requests ?? -1);
        const mt = Number(val.maxTokens ?? val.max_tokens ?? -1);
        if (!Number.isFinite(mr) || !Number.isFinite(mt)) continue;
        if (!this.caps[tier]) this.caps[tier] = {};
        this.caps[tier][canonical] = {
          maxRequests: mr < 0 ? -1 : Math.floor(mr),
          maxTokens: mt < 0 ? -1 : Math.floor(mt),
        };
        updated++;
      }
    }
    if (updated === 0) throw new Error('未在 JSON 中找到有效的配额上限条目。');
    this.persist();
    return updated;
  }

  getCap(tier: AccountTier, upstreamModel: string): ModelQuotaCap {
    const canonical = canonicalUpstreamModel(upstreamModel);
    const effectiveTier: AccountTier = tier === 'PRO' || tier === 'ULTRA' ? tier : 'FREE';
    return this.caps[effectiveTier]?.[canonical] ?? builtInQuotaCap(canonical, effectiveTier);
  }

  summaries(accounts: Account[], catalog: Catalog, period: 'CURRENT' | 'PREVIOUS' = 'CURRENT'): ModelQuotaSummary[] {
    const day = period === 'PREVIOUS' ? QuotaDay.previousKey() : QuotaDay.key();
    const dayUsage = this.usageByDay[day] ?? {};
    const now = Date.now();
    const result: ModelQuotaSummary[] = [];

    // Ensure built-in models (4C, 4A, 4N, 4He, 4H, 3.8F, 3.6F, etc.) are always present in quota summaries
    const builtInByName = new Map(BUILT_IN_MODELS.map((m) => [m.name, m]));
    const entriesByModel = new Map<string, CatalogEntry>();
    for (const entry of catalog.entries) {
      entriesByModel.set(entry.model.name, entry);
    }
    for (const builtIn of BUILT_IN_MODELS) {
      if (!entriesByModel.has(builtIn.name)) {
        entriesByModel.set(builtIn.name, { model: builtIn, accountIds: new Set() });
      }
    }

    for (const entry of entriesByModel.values()) {
      const upstream = entry.model.name;
      const effectiveMinTier = entry.model.minimumTier ?? builtInByName.get(upstream)?.minimumTier ?? null;
      let totalCalls = 0;
      let totalTokens = 0;
      let totalCapRequests = 0;
      let totalCapTokens = 0;
      let usableRemainingRequests = 0;
      let usableRemainingTokens = 0;
      let hasUnknownReqCap = false;
      let hasUnknownTokCap = false;
      let hasUnknownRemReq = false;
      let hasUnknownRemTok = false;
      let eligibleAccounts = 0;
      let restrictedAccounts = 0;
      const byAccount: ModelQuotaSummary['byAccount'] = [];

      for (const acc of accounts) {
        if (!acc.signedIn) continue;
        const usage = dayUsage[acc.id]?.[upstream];
        const cap = this.getCap(acc.tier, upstream);
        const capUnavailable = cap.maxRequests === 0 && cap.maxTokens === 0;
        const eligible =
          acc.enabled &&
          !acc.loginRequired &&
          !acc.verification &&
          tierAtLeast(acc.tier, effectiveMinTier) &&
          !capUnavailable;
        const cd = period === 'CURRENT' ? activeAccountCooldown(acc, upstream, now) : null;
        const restricted = Boolean(
          cd ||
            (usage?.hitRequestLimit && (!usage.lastSuccessAt || (usage.lastLimitAt ?? 0) > usage.lastSuccessAt)) ||
            (usage?.hitTokenLimit && (!usage.lastSuccessAt || (usage.lastLimitAt ?? 0) > usage.lastSuccessAt)),
        );
        const calls = usage?.calls ?? 0;
        const tokens = usage?.tokens ?? 0;
        if (eligible) {
          eligibleAccounts++;
          if (restricted) restrictedAccounts++;
          if (cap.maxRequests < 0) hasUnknownReqCap = true;
          else totalCapRequests += cap.maxRequests;
          if (cap.maxTokens < 0) hasUnknownTokCap = true;
          else totalCapTokens += cap.maxTokens;

          // Only unrestricted eligible accounts contribute real usable remaining quota.
          // Restricted accounts (429 daily limit / active cooldown) contribute 0 so the dashboard never shows phantom headroom.
          if (!restricted) {
            if (cap.maxRequests < 0) hasUnknownRemReq = true;
            else usableRemainingRequests += Math.max(0, cap.maxRequests - calls);
            if (cap.maxTokens < 0) hasUnknownRemTok = true;
            else usableRemainingTokens += Math.max(0, cap.maxTokens - tokens);
          }
        }
        totalCalls += calls;
        totalTokens += tokens;
        byAccount.push({
          accountId: acc.id,
          accountLabel: acc.label,
          tier: acc.tier,
          calls,
          tokens,
          capRequests: cap.maxRequests,
          capTokens: cap.maxTokens,
          restricted,
        });
      }

      if (eligibleAccounts === 0) {
        // No signed-in eligible accounts for this model -> quota is 0/0
        result.push({
          upstreamModel: upstream,
          displayModel: canonicalDisplayModel(upstream),
          totalCalls,
          totalTokens,
          totalCapRequests: 0,
          totalRemainingRequests: 0,
          totalCapTokens: 0,
          totalRemainingTokens: 0,
          eligibleAccounts: 0,
          restrictedAccounts: 0,
          byAccount,
        });
        continue;
      }

      const finalCapReq = hasUnknownReqCap ? -1 : totalCapRequests;
      const finalCapTok = hasUnknownTokCap ? -1 : totalCapTokens;
      const allRestricted = restrictedAccounts >= eligibleAccounts;
      const remReq = allRestricted ? 0 : hasUnknownRemReq ? -1 : usableRemainingRequests;
      const remTok = allRestricted ? 0 : hasUnknownRemTok ? -1 : usableRemainingTokens;

      result.push({
        upstreamModel: upstream,
        displayModel: canonicalDisplayModel(upstream),
        totalCalls,
        totalTokens,
        totalCapRequests: finalCapReq,
        totalRemainingRequests: remReq,
        totalCapTokens: finalCapTok,
        totalRemainingTokens: remTok,
        eligibleAccounts,
        restrictedAccounts,
        byAccount,
      });
    }
    result.sort((a, b) => compareModelOrder(a.upstreamModel, b.upstreamModel));
    return result;
  }

  private ensureRecord(day: string, accountId: string, model: string): QuotaUsageRecord {
    if (!this.usageByDay[day]) this.usageByDay[day] = {};
    if (!this.usageByDay[day][accountId]) this.usageByDay[day][accountId] = {};
    if (!this.usageByDay[day][accountId][model]) {
      this.usageByDay[day][accountId][model] = {
        calls: 0,
        tokens: 0,
        hitRequestLimit: false,
        hitTokenLimit: false,
      };
    }
    return this.usageByDay[day][accountId][model];
  }

  private persist(): void {
    // Keep only recent 7 days
    const keys = Object.keys(this.usageByDay).sort();
    while (keys.length > 7) {
      const oldest = keys.shift();
      if (oldest) delete this.usageByDay[oldest];
    }
    this.persistFn?.({ usageByDay: this.usageByDay, caps: this.caps });
    this.emit('change');
  }
}
