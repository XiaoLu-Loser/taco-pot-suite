import crypto from 'crypto';
import { EventEmitter } from 'events';
import {
  GuestRequestLogItem,
  InvocationRecord,
  ModelLimitRule,
  PublicAccessConfig,
  ShareKey,
  ShareKeyInput,
  ShareKeyMemberType,
  ShareKeyResetMode,
  ShareKeySummary,
} from '../shared/types';
import {
  canonicalDisplayModel,
  canonicalUpstreamModel,
  displayModelWithAlias,
  isWorkBuddyUpstreamModel,
  WORKBUDDY_WILDCARD,
} from './catalog';
import { findBlockingModelGate, LocalApiKey, QuotaDay } from './stores';

const SHARE_KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export interface AuthPrincipal {
  kind: 'ADMIN' | 'GUEST';
  keyId: string | null;
  callerName: string;
  shareKey?: ShareKey;
}

export interface QuotaReservation {
  keyId: string;
  upstreamModel: string;
  committed: boolean;
}

export interface GuestQuotaView {
  brandName: string;
  name: string;
  note: string;
  keyMasked: string;
  enabled: boolean;
  expired: boolean;
  expiresAt: number | null;
  cycleReset: ShareKeyResetMode;
  quotaCycleText: string;
  cycleRangeBjt: string;
  cycleEndAt: number;
  serverTime: number;
  inFlight: number;
  maxConcurrency: number;
  refundOnUpstreamError: boolean;
  allowSubShare: boolean;
  isSubKey: boolean;
  antiTruncationEnabled: boolean;
  pseudoStreamEnabled: boolean;
  workbuddySummary: {
    enabled: boolean;
    wildcard: boolean;
    allowedModelCount: number;
    dailyLimitRequests: number;
    totalLimitRequests: number;
    todayRequests: number;
    todayAllocatedToSubKeys: number;
    todayTokens: number;
    totalRequests: number;
    totalTokens: number;
    pausedByGate?: boolean;
    pauseNotice?: string;
  };
  limits: {
    dailyRequests: number;
    totalRequests: number;
    dailyTokens: number;
    totalTokens: number;
    rpmLimit: number;
  };
  usage: {
    todayRequests: number;
    todayTokens: number;
    totalRequests: number;
    totalTokens: number;
    lastUsedAt: number | null;
    lastModel: string | null;
  };
  allowedModels: string[];
  models: Array<{
    id: string;
    originalId?: string;
    upstreamModel: string;
    dailyLimitRequests: number;
    totalLimitRequests: number;
    dailyLimitTokens: number;
    totalLimitTokens: number;
    todayRequests: number;
    todayAllocatedToSubKeys: number;
    todayTokens: number;
    totalRequests: number;
    totalTokens: number;
    blocked: boolean;
    pausedByGate?: boolean;
    pauseNotice?: string;
  }>;
  subKeys: Array<{
    id: string;
    name: string;
    key: string;
    expiresAt: number | null;
    expired: boolean;
    enabled: boolean;
    todayRequests: number;
    modelLimits: Record<string, ModelLimitRule>;
  }>;
  recentLogs: GuestRequestLogItem[];
}

export function generateShareApiKey(prefix = 'taco'): string {
  const bytes = crypto.randomBytes(24);
  let body = '';
  for (let i = 0; i < 24; i++) {
    body += SHARE_KEY_ALPHABET[bytes[i] % SHARE_KEY_ALPHABET.length];
  }
  return `${prefix}-${body}`;
}

export function maskShareKey(key: string): string {
  if (key.length <= 14) return `${key.slice(0, 5)}****`;
  return `${key.slice(0, 10)}...${key.slice(-6)}`;
}

function normalizeLimit(raw: unknown, fallback = -1): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  if (n < 0) return -1;
  return Math.floor(n);
}

function normalizeResetMode(raw: unknown): ShareKeyResetMode {
  if (raw === 'ONE_CYCLE' || raw === 'NEVER' || raw === 'DAILY_1600') return raw;
  return 'DAILY_1600';
}

function normalizeModelLimitRule(raw?: Partial<ModelLimitRule> | null): ModelLimitRule {
  return {
    dailyRequests: normalizeLimit(raw?.dailyRequests, -1),
    totalRequests: normalizeLimit(raw?.totalRequests, -1),
    dailyTokens: normalizeLimit(raw?.dailyTokens, -1),
    totalTokens: normalizeLimit(raw?.totalTokens, -1),
  };
}

function normalizeAllowedModels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const canonical = canonicalUpstreamModel(item);
    if (canonical) out.add(canonical);
  }
  return [...out];
}

function normalizeModelLimits(raw: unknown): Record<string, ModelLimitRule> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ModelLimitRule> = {};
  for (const [k, v] of Object.entries(raw as Record<string, Partial<ModelLimitRule>>)) {
    const canonical = canonicalUpstreamModel(k);
    if (!canonical || !v || typeof v !== 'object') continue;
    const rule = normalizeModelLimitRule(v);
    if (
      rule.dailyRequests >= 0 ||
      rule.totalRequests >= 0 ||
      rule.dailyTokens >= 0 ||
      rule.totalTokens >= 0
    ) {
      out[canonical] = rule;
    }
  }
  return out;
}

export function inferShareKeyMemberType(
  k: Pick<ShareKey, 'memberType' | 'parentKeyId' | 'cycleReset' | 'expiresAt' | 'name' | 'note'>,
): ShareKeyMemberType {
  if (k.memberType === 'REGULAR' || k.memberType === 'LOTTERY') return k.memberType;
  if (
    k.parentKeyId ||
    k.cycleReset === 'ONE_CYCLE' ||
    k.expiresAt !== null ||
    /抽奖|盲盒|临时|中奖|批次/i.test(`${k.name || ''} ${k.note || ''}`)
  ) {
    return 'LOTTERY';
  }
  return 'REGULAR';
}

function normalizeStoredShareKey(raw: any): ShareKey | null {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.key !== 'string') {
    return null;
  }
  const key = LocalApiKey.normalize(raw.key);
  if (!LocalApiKey.valid(key)) return null;
  return {
    id: raw.id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : '未命名成员',
    note: typeof raw.note === 'string' ? raw.note.trim() : '',
    key,
    enabled: raw.enabled !== false,
    memberType: raw.memberType === 'REGULAR' || raw.memberType === 'LOTTERY' ? raw.memberType : undefined,
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    expiresAt:
      typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt) && raw.expiresAt > 0
        ? Math.floor(raw.expiresAt)
        : null,
    cycleReset: normalizeResetMode(raw.cycleReset),
    dailyRequests: normalizeLimit(raw.dailyRequests, -1),
    totalRequests: normalizeLimit(raw.totalRequests, -1),
    dailyTokens: normalizeLimit(raw.dailyTokens, -1),
    totalTokens: normalizeLimit(raw.totalTokens, -1),
    rpmLimit: normalizeLimit(raw.rpmLimit, -1),
    maxConcurrency: normalizeLimit(raw.maxConcurrency, -1),
    boundAccountId: typeof raw.boundAccountId === 'string' && raw.boundAccountId.trim() ? raw.boundAccountId.trim() : null,
    // 已取消「错退」机制：所有 Key 统一关闭报错退回次数
    refundOnUpstreamError: false,
    allowSubShare: Boolean(raw.allowSubShare),
    parentKeyId: typeof raw.parentKeyId === 'string' && raw.parentKeyId.trim() ? raw.parentKeyId.trim() : null,
    allowedModels: normalizeAllowedModels(raw.allowedModels),
    modelLimits: normalizeModelLimits(raw.modelLimits),
    totalUsedRequests: Math.max(0, Math.floor(Number(raw.totalUsedRequests) || 0)),
    totalUsedTokens: Math.max(0, Math.floor(Number(raw.totalUsedTokens) || 0)),
    usageByDay: raw.usageByDay && typeof raw.usageByDay === 'object' ? raw.usageByDay : {},
    totalByModel: raw.totalByModel && typeof raw.totalByModel === 'object' ? raw.totalByModel : {},
    lastUsedAt: typeof raw.lastUsedAt === 'number' && Number.isFinite(raw.lastUsedAt) ? raw.lastUsedAt : null,
    lastModel: typeof raw.lastModel === 'string' && raw.lastModel ? raw.lastModel : null,
  };
}

export function sanitizeGuestLogItem(rec: InvocationRecord): GuestRequestLogItem {
  let note = 'ok';
  if (rec.status === 'ACTIVE') {
    note = '进行中';
  } else if (rec.status === 'CANCELLED' || rec.httpStatus === 499) {
    note = rec.error && rec.error.startsWith('客户端中断') ? rec.error : '客户端中断';
  } else if (rec.error) {
    // Strip internal paths/cookies; show concise human-readable error
    note = rec.error.slice(0, 120);
  } else if (rec.httpStatus >= 400) {
    note = `HTTP ${rec.httpStatus}`;
  }
  return {
    id: rec.id,
    startedAt: rec.startedAt,
    model: rec.upstreamModel || rec.model || '-',
    httpStatus: rec.httpStatus,
    status: rec.status,
    inputTokens: rec.inputTokens ?? null,
    outputTokens: rec.outputTokens ?? null,
    totalTokens: rec.totalTokens ?? null,
    durationMs: rec.durationMs,
    note,
  };
}

export class ShareKeyStore extends EventEmitter {
  private keys: ShareKey[] = [];
  private inFlightByKey = new Map<string, number>();
  private inFlightByKeyModel = new Map<string, number>();
  private rpmWindows = new Map<string, number[]>();

  constructor(
    initialKeys?: ShareKey[],
    private readonly persistFn?: (keys: ShareKey[]) => void,
  ) {
    super();
    if (Array.isArray(initialKeys)) {
      this.keys = initialKeys
        .map((item) => normalizeStoredShareKey(item))
        .filter((item): item is ShareKey => item !== null);
    }
  }

  listRaw(): ShareKey[] {
    return this.keys;
  }

  get(id: string): ShareKey | undefined {
    return this.keys.find((k) => k.id === id);
  }

  totalInFlight(): number {
    let sum = 0;
    for (const v of this.inFlightByKey.values()) sum += v;
    return sum;
  }

  /**
   * Computes how many per-model daily requests have been carved out to active non-expired sub-keys
   * during the current cycle so a parent key cannot over-allocate beyond its own cap.
   */
  private allocatedToActiveSubKeys(parentId: string, now = Date.now()): { total: number; byModel: Record<string, number> } {
    const byModel: Record<string, number> = {};
    let total = 0;
    for (const child of this.keys) {
      if (child.parentKeyId !== parentId) continue;
      if (!child.enabled) continue;
      if (child.expiresAt && now >= child.expiresAt) continue;
      let childSum = 0;
      for (const [m, rule] of Object.entries(child.modelLimits)) {
        const cap = rule.dailyRequests >= 0 ? rule.dailyRequests : rule.totalRequests >= 0 ? rule.totalRequests : 0;
        if (cap > 0) {
          byModel[m] = (byModel[m] ?? 0) + cap;
          childSum += cap;
        }
      }
      if (childSum === 0 && child.dailyRequests > 0) {
        total += child.dailyRequests;
      } else {
        total += childSum;
      }
    }
    return { total, byModel };
  }

  private aggregateWorkBuddyMap(
    byModel?: Record<string, { requests: number; tokens: number }> | null,
  ): { requests: number; tokens: number } {
    let requests = 0;
    let tokens = 0;
    if (!byModel) return { requests, tokens };
    for (const [m, rec] of Object.entries(byModel)) {
      if (m === WORKBUDDY_WILDCARD || !isWorkBuddyUpstreamModel(m)) continue;
      requests += rec?.requests ?? 0;
      tokens += rec?.tokens ?? 0;
    }
    return { requests, tokens };
  }

  private workBuddyInFlight(keyId: string): number {
    const prefix = `${keyId}:`;
    let sum = 0;
    for (const [kmKey, count] of this.inFlightByKeyModel.entries()) {
      if (!kmKey.startsWith(prefix)) continue;
      const model = kmKey.slice(prefix.length);
      if (isWorkBuddyUpstreamModel(model)) sum += count;
    }
    return sum;
  }

  summaries(now = Date.now(), logCountByKey?: Record<string, number>): ShareKeySummary[] {
    const day = QuotaDay.key(new Date(now));
    return this.keys.map((k) => {
      const today = k.usageByDay[day];
      const alloc = this.allocatedToActiveSubKeys(k.id, now);
      const subKeyCount = this.keys.filter((c) => c.parentKeyId === k.id && (!c.expiresAt || c.expiresAt > now)).length;
      const todayByModel: Record<string, { requests: number; tokens: number }> = today?.byModel ? { ...today.byModel } : {};
      const totalByModel: Record<string, { requests: number; tokens: number }> = { ...k.totalByModel };
      const wbToday = this.aggregateWorkBuddyMap(today?.byModel);
      const wbTotal = this.aggregateWorkBuddyMap(k.totalByModel);
      if (wbToday.requests > 0 || wbToday.tokens > 0 || k.modelLimits[WORKBUDDY_WILDCARD] || k.allowedModels.includes(WORKBUDDY_WILDCARD)) {
        todayByModel[WORKBUDDY_WILDCARD] = wbToday;
      }
      if (wbTotal.requests > 0 || wbTotal.tokens > 0 || k.modelLimits[WORKBUDDY_WILDCARD] || k.allowedModels.includes(WORKBUDDY_WILDCARD)) {
        totalByModel[WORKBUDDY_WILDCARD] = wbTotal;
      }
      const allocatedTodayByModel: Record<string, number> = { ...alloc.byModel };
      let wbAllocSum = 0;
      for (const [m, qty] of Object.entries(alloc.byModel)) {
        if (isWorkBuddyUpstreamModel(m)) wbAllocSum += qty;
      }
      if (wbAllocSum > 0) allocatedTodayByModel[WORKBUDDY_WILDCARD] = wbAllocSum;

      return {
        id: k.id,
        name: k.name,
        note: k.note,
        key: k.key,
        enabled: k.enabled,
        expired: Boolean(k.expiresAt && now >= k.expiresAt),
        memberType: inferShareKeyMemberType(k),
        createdAt: k.createdAt,
        expiresAt: k.expiresAt,
        cycleReset: k.cycleReset,
        dailyRequests: k.dailyRequests,
        totalRequests: k.totalRequests,
        dailyTokens: k.dailyTokens,
        totalTokens: k.totalTokens,
        rpmLimit: k.rpmLimit,
        maxConcurrency: k.maxConcurrency,
        boundAccountId: k.boundAccountId,
        refundOnUpstreamError: k.refundOnUpstreamError,
        allowSubShare: k.allowSubShare,
        parentKeyId: k.parentKeyId,
        subKeyCount,
        allocatedTodayByModel,
        allowedModels: [...k.allowedModels],
        modelLimits: { ...k.modelLimits },
        todayRequests: today?.requests ?? 0,
        todayTokens: today?.tokens ?? 0,
        totalUsedRequests: k.totalUsedRequests,
        totalUsedTokens: k.totalUsedTokens,
        todayByModel,
        totalByModel,
        inFlight: this.inFlightByKey.get(k.id) ?? 0,
        lastUsedAt: k.lastUsedAt,
        lastModel: k.lastModel,
        logCount: logCountByKey?.[k.id] ?? 0,
      };
    });
  }

  authenticate(candidates: string[], masterKey: string): AuthPrincipal | null {
    const cleaned = candidates
      .map((c) => LocalApiKey.normalize(c || ''))
      .filter((c) => LocalApiKey.valid(c));
    if (cleaned.length === 0) return null;

    if (cleaned.some((c) => LocalApiKey.matches(masterKey, c))) {
      return { kind: 'ADMIN', keyId: null, callerName: '管理员' };
    }

    for (const shareKey of this.keys) {
      if (cleaned.some((c) => LocalApiKey.matches(shareKey.key, c))) {
        return {
          kind: 'GUEST',
          keyId: shareKey.id,
          callerName: shareKey.name,
          shareKey,
        };
      }
    }
    return null;
  }

  create(input: ShareKeyInput): ShareKey {
    const name = String(input.name || '').trim();
    if (!name) throw new Error('请填写成员昵称 / 备注');

    const defaultPrefix = input.parentKeyId ? 'taco-sub' : 'taco';
    const keyStr = input.key ? LocalApiKey.normalize(input.key) : generateShareApiKey(defaultPrefix);
    if (!LocalApiKey.valid(keyStr) || keyStr.length < 8) {
      throw new Error('自定义 Key 长度需至少 8 位且仅包含可见 ASCII 字符');
    }
    if (this.keys.some((k) => LocalApiKey.matches(k.key, keyStr))) {
      throw new Error('该 API Key 已存在，请更换或自动生成');
    }

    const cycleReset = normalizeResetMode(input.cycleReset);
    let expiresAt =
      typeof input.expiresAt === 'number' && Number.isFinite(input.expiresAt) && input.expiresAt > 0
        ? Math.floor(input.expiresAt)
        : null;
    if (cycleReset === 'ONE_CYCLE' && !expiresAt) {
      expiresAt = QuotaDay.nextResetAt();
    }

    const note = String(input.note || '').trim();
    const parentKeyId =
      typeof input.parentKeyId === 'string' && input.parentKeyId.trim() ? input.parentKeyId.trim() : null;
    const memberType: ShareKeyMemberType =
      input.memberType === 'REGULAR' || input.memberType === 'LOTTERY'
        ? input.memberType
        : inferShareKeyMemberType({
            memberType: undefined,
            parentKeyId,
            cycleReset,
            expiresAt,
            name,
            note,
          });

    const item: ShareKey = {
      id: crypto.randomUUID(),
      name,
      note,
      key: keyStr,
      enabled: input.enabled !== false,
      memberType,
      createdAt: Date.now(),
      expiresAt,
      cycleReset,
      dailyRequests: normalizeLimit(input.dailyRequests, -1),
      totalRequests: normalizeLimit(input.totalRequests, -1),
      dailyTokens: normalizeLimit(input.dailyTokens, -1),
      totalTokens: normalizeLimit(input.totalTokens, -1),
      rpmLimit: normalizeLimit(input.rpmLimit, -1),
      maxConcurrency: normalizeLimit(input.maxConcurrency, -1),
      boundAccountId: typeof input.boundAccountId === 'string' && input.boundAccountId.trim() ? input.boundAccountId.trim() : null,
      refundOnUpstreamError: false,
      allowSubShare: Boolean(input.allowSubShare) && !parentKeyId,
      parentKeyId,
      allowedModels: normalizeAllowedModels(input.allowedModels),
      modelLimits: normalizeModelLimits(input.modelLimits),
      totalUsedRequests: 0,
      totalUsedTokens: 0,
      usageByDay: {},
      totalByModel: {},
      lastUsedAt: null,
      lastModel: null,
    };
    this.keys.unshift(item);
    this.persist();
    return item;
  }

  createBatch(count: number, namePrefix: string, baseInput: Omit<ShareKeyInput, 'name' | 'key'>): ShareKey[] {
    const qty = Math.max(1, Math.min(200, Math.floor(Number(count) || 0)));
    const prefix = String(namePrefix || '').trim();
    if (!prefix) throw new Error('请填写批量饭票名称前缀');

    const cycleReset = normalizeResetMode(baseInput.cycleReset);
    let expiresAt =
      typeof baseInput.expiresAt === 'number' && Number.isFinite(baseInput.expiresAt) && baseInput.expiresAt > 0
        ? Math.floor(baseInput.expiresAt)
        : null;
    if (cycleReset === 'ONE_CYCLE' && !expiresAt) {
      expiresAt = QuotaDay.nextResetAt();
    }

    const existingKeys = new Set(this.keys.map((k) => k.key));
    const padWidth = qty >= 100 ? 3 : 2;
    const now = Date.now();
    const created: ShareKey[] = [];

    const batchMemberType: ShareKeyMemberType =
      baseInput.memberType === 'REGULAR' || baseInput.memberType === 'LOTTERY'
        ? baseInput.memberType
        : 'LOTTERY';

    for (let i = 1; i <= qty; i++) {
      let keyStr = '';
      for (let attempt = 0; attempt < 10; attempt++) {
        const candidate = generateShareApiKey('taco');
        if (!existingKeys.has(candidate)) {
          keyStr = candidate;
          existingKeys.add(candidate);
          break;
        }
      }
      if (!keyStr) throw new Error('生成唯一 Key 失败，请重试');

      const item: ShareKey = {
        id: crypto.randomUUID(),
        name: `${prefix}-${String(i).padStart(padWidth, '0')}`,
        note: String(baseInput.note || '').trim(),
        key: keyStr,
        enabled: baseInput.enabled !== false,
        memberType: batchMemberType,
        createdAt: now + i,
        expiresAt,
        cycleReset,
        dailyRequests: normalizeLimit(baseInput.dailyRequests, -1),
        totalRequests: normalizeLimit(baseInput.totalRequests, -1),
        dailyTokens: normalizeLimit(baseInput.dailyTokens, -1),
        totalTokens: normalizeLimit(baseInput.totalTokens, -1),
        rpmLimit: normalizeLimit(baseInput.rpmLimit, -1),
        maxConcurrency: normalizeLimit(baseInput.maxConcurrency, -1),
        boundAccountId:
          typeof baseInput.boundAccountId === 'string' && baseInput.boundAccountId.trim()
            ? baseInput.boundAccountId.trim()
            : null,
        refundOnUpstreamError: false,
        allowSubShare: Boolean(baseInput.allowSubShare),
        parentKeyId: null,
        allowedModels: normalizeAllowedModels(baseInput.allowedModels),
        modelLimits: normalizeModelLimits(baseInput.modelLimits),
        totalUsedRequests: 0,
        totalUsedTokens: 0,
        usageByDay: {},
        totalByModel: {},
        lastUsedAt: null,
        lastModel: null,
      };
      created.push(item);
    }

    for (let i = created.length - 1; i >= 0; i--) {
      this.keys.unshift(created[i]);
    }
    this.persist();
    return created;
  }

  /**
   * Allows a parent key with allowSubShare=true to split off a temporary sub-key ("分享孙Key")
   * expiring at the next 16:00 BJT reset, strictly bounded by the parent's remaining quota.
   */
  createSubShareKey(
    parentKey: ShareKey,
    req: { name?: string; modelQuotas: Record<string, number>; maxConcurrency?: number },
    now = Date.now(),
  ): ShareKey {
    if (!parentKey.enabled) throw new Error('当前主饭票已停用，无法分出临时孙 Key');
    if (parentKey.expiresAt && now >= parentKey.expiresAt) throw new Error('当前主饭票已过期');
    if (!parentKey.allowSubShare || parentKey.parentKeyId) {
      throw new Error('管理员未开放此饭票的临时分 Key 权限');
    }

    const entries = Object.entries(req.modelQuotas || {})
      .map(([m, q]) => [canonicalUpstreamModel(m), Math.floor(Number(q) || 0)] as const)
      .filter(([m, q]) => Boolean(m) && q > 0);
    if (entries.length === 0) {
      throw new Error('请至少为一个模型分配大于 0 的临时次数');
    }

    const day = QuotaDay.key(new Date(now));
    const parentToday = parentKey.usageByDay[day];
    const alloc = this.allocatedToActiveSubKeys(parentKey.id, now);
    const totalRequested = entries.reduce((sum, [, q]) => sum + q, 0);

    // Check global daily cap on parent if present
    if (parentKey.dailyRequests >= 0) {
      const parentRemGlobal = parentKey.dailyRequests - (parentToday?.requests ?? 0) - alloc.total;
      if (totalRequested > parentRemGlobal) {
        throw new Error(`超出本周期剩余总次数（当前还可分配 ${Math.max(0, parentRemGlobal)} 次）`);
      }
    }

    const allowedModels: string[] = [];
    const modelLimits: Record<string, ModelLimitRule> = {};
    for (const [m, qty] of entries) {
      if (!this.isModelAllowed(parentKey, m)) {
        throw new Error(`主饭票无权使用模型 ${canonicalDisplayModel(m)}`);
      }
      const pRule = parentKey.modelLimits[m];
      if (pRule && pRule.dailyRequests >= 0) {
        const used =
          m === WORKBUDDY_WILDCARD
            ? this.aggregateWorkBuddyMap(parentToday?.byModel).requests
            : (parentToday?.byModel?.[m]?.requests ?? 0);
        const alreadyAlloc =
          m === WORKBUDDY_WILDCARD
            ? Object.entries(alloc.byModel).reduce((s, [mk, v]) => (isWorkBuddyUpstreamModel(mk) ? s + v : s), 0)
            : (alloc.byModel[m] ?? 0);
        const rem = pRule.dailyRequests - used - alreadyAlloc;
        if (qty > rem) {
          throw new Error(`模型 ${canonicalDisplayModel(m)} 剩余可分次数不足（仅剩 ${Math.max(0, rem)} 次）`);
        }
      }
      allowedModels.push(m);
      modelLimits[m] = {
        dailyRequests: qty,
        totalRequests: qty,
        dailyTokens: -1,
        totalTokens: -1,
      };
    }

    const nextReset = QuotaDay.nextResetAt(new Date(now));
    const expiresAt = parentKey.expiresAt ? Math.min(parentKey.expiresAt, nextReset) : nextReset;
    const subConc =
      parentKey.maxConcurrency > 0
        ? Math.max(1, Math.min(parentKey.maxConcurrency, Math.floor(Number(req.maxConcurrency) || 1)))
        : normalizeLimit(req.maxConcurrency, 1);
    const label = String(req.name || '').trim() || `${parentKey.name}-share-${entries[0][1]}`;

    return this.create({
      name: label,
      note: `由 ${parentKey.name} 分出`,
      enabled: true,
      memberType: 'LOTTERY',
      expiresAt,
      cycleReset: 'ONE_CYCLE',
      dailyRequests: totalRequested,
      totalRequests: totalRequested,
      dailyTokens: -1,
      totalTokens: -1,
      rpmLimit: parentKey.rpmLimit,
      maxConcurrency: subConc,
      boundAccountId: parentKey.boundAccountId,
      refundOnUpstreamError: false,
      allowSubShare: false,
      parentKeyId: parentKey.id,
      allowedModels,
      modelLimits,
    });
  }

  update(id: string, patch: Partial<ShareKeyInput>): ShareKey {
    const existing = this.get(id);
    if (!existing) throw new Error('未找到对应的饭票 Key');

    if (patch.name !== undefined) {
      const name = String(patch.name).trim();
      if (!name) throw new Error('成员昵称不能为空');
      existing.name = name;
    }
    if (patch.note !== undefined) existing.note = String(patch.note).trim();
    if (patch.enabled !== undefined) existing.enabled = Boolean(patch.enabled);
    if (patch.memberType === 'REGULAR' || patch.memberType === 'LOTTERY') {
      existing.memberType = patch.memberType;
    }
    if (patch.cycleReset !== undefined) existing.cycleReset = normalizeResetMode(patch.cycleReset);
    if (patch.expiresAt !== undefined) {
      existing.expiresAt =
        typeof patch.expiresAt === 'number' && Number.isFinite(patch.expiresAt) && patch.expiresAt > 0
          ? Math.floor(patch.expiresAt)
          : null;
    }
    if (patch.dailyRequests !== undefined) existing.dailyRequests = normalizeLimit(patch.dailyRequests, -1);
    if (patch.totalRequests !== undefined) existing.totalRequests = normalizeLimit(patch.totalRequests, -1);
    if (patch.dailyTokens !== undefined) existing.dailyTokens = normalizeLimit(patch.dailyTokens, -1);
    if (patch.totalTokens !== undefined) existing.totalTokens = normalizeLimit(patch.totalTokens, -1);
    if (patch.rpmLimit !== undefined) existing.rpmLimit = normalizeLimit(patch.rpmLimit, -1);
    if (patch.maxConcurrency !== undefined) existing.maxConcurrency = normalizeLimit(patch.maxConcurrency, -1);
    if (patch.boundAccountId !== undefined) {
      existing.boundAccountId =
        typeof patch.boundAccountId === 'string' && patch.boundAccountId.trim() ? patch.boundAccountId.trim() : null;
    }
    if (patch.refundOnUpstreamError !== undefined) existing.refundOnUpstreamError = false;
    if (patch.allowSubShare !== undefined) existing.allowSubShare = Boolean(patch.allowSubShare) && !existing.parentKeyId;
    if (patch.allowedModels !== undefined) existing.allowedModels = normalizeAllowedModels(patch.allowedModels);
    if (patch.modelLimits !== undefined) existing.modelLimits = normalizeModelLimits(patch.modelLimits);
    if (patch.key !== undefined) {
      const nextKey = LocalApiKey.normalize(patch.key);
      if (!LocalApiKey.valid(nextKey) || nextKey.length < 8) {
        throw new Error('自定义 Key 长度需至少 8 位且仅包含可见 ASCII 字符');
      }
      if (this.keys.some((k) => k.id !== id && LocalApiKey.matches(k.key, nextKey))) {
        throw new Error('该 API Key 已被其他成员使用');
      }
      existing.key = nextKey;
    }
    this.persist();
    return existing;
  }

  regenerateKey(id: string): ShareKey {
    const existing = this.get(id);
    if (!existing) throw new Error('未找到对应的饭票 Key');
    existing.key = generateShareApiKey(existing.parentKeyId ? 'taco-sub' : 'taco');
    this.persist();
    return existing;
  }

  adjustQuota(
    id: string,
    delta: { addTotalRequests?: number; addTotalTokens?: number; addDailyRequests?: number; addDailyTokens?: number },
  ): ShareKey {
    const existing = this.get(id);
    if (!existing) throw new Error('未找到对应的饭票 Key');
    if (delta.addDailyRequests && existing.dailyRequests >= 0) {
      existing.dailyRequests = Math.max(0, existing.dailyRequests + Math.floor(delta.addDailyRequests));
    }
    if (delta.addTotalRequests && existing.totalRequests >= 0) {
      existing.totalRequests = Math.max(0, existing.totalRequests + Math.floor(delta.addTotalRequests));
    }
    if (delta.addDailyTokens && existing.dailyTokens >= 0) {
      existing.dailyTokens = Math.max(0, existing.dailyTokens + Math.floor(delta.addDailyTokens));
    }
    if (delta.addTotalTokens && existing.totalTokens >= 0) {
      existing.totalTokens = Math.max(0, existing.totalTokens + Math.floor(delta.addTotalTokens));
    }
    this.persist();
    return existing;
  }

  resetUsage(id: string, scope: 'TODAY' | 'ALL', now = Date.now()): ShareKey {
    const existing = this.get(id);
    if (!existing) throw new Error('未找到对应的饭票 Key');
    const day = QuotaDay.key(new Date(now));
    if (scope === 'TODAY') {
      delete existing.usageByDay[day];
    } else {
      existing.usageByDay = {};
      existing.totalUsedRequests = 0;
      existing.totalUsedTokens = 0;
      existing.totalByModel = {};
    }
    this.persist();
    return existing;
  }

  purgeExpired(now = Date.now()): number {
    const before = this.keys.length;
    const expiredIds = new Set(
      this.keys.filter((k) => Boolean(k.expiresAt && now >= k.expiresAt)).map((k) => k.id),
    );
    if (expiredIds.size === 0) return 0;
    this.keys = this.keys.filter((k) => !expiredIds.has(k.id));
    for (const id of expiredIds) {
      this.inFlightByKey.delete(id);
      this.rpmWindows.delete(id);
    }
    this.persist();
    return before - this.keys.length;
  }

  delete(id: string): boolean {
    const before = this.keys.length;
    this.keys = this.keys.filter((k) => k.id !== id);
    if (this.keys.length === before) return false;
    this.inFlightByKey.delete(id);
    this.rpmWindows.delete(id);
    this.persist();
    return true;
  }

  isModelAllowed(shareKey: ShareKey, upstreamModel: string): boolean {
    const canonical = canonicalUpstreamModel(upstreamModel);
    if (!canonical) return false;
    const isWb = isWorkBuddyUpstreamModel(canonical);
    if (shareKey.allowedModels.length > 0) {
      const directAllowed = shareKey.allowedModels.includes(canonical);
      const wildcardAllowed = isWb && shareKey.allowedModels.includes(WORKBUDDY_WILDCARD);
      if (!directAllowed && !wildcardAllowed) {
        return false;
      }
    }
    const rule = shareKey.modelLimits[canonical];
    if (rule) {
      if (rule.dailyRequests === 0 || rule.totalRequests === 0 || rule.dailyTokens === 0 || rule.totalTokens === 0) {
        return false;
      }
    }
    if (isWb && canonical !== WORKBUDDY_WILDCARD) {
      const wbRule = shareKey.modelLimits[WORKBUDDY_WILDCARD];
      if (
        wbRule &&
        (wbRule.dailyRequests === 0 || wbRule.totalRequests === 0 || wbRule.dailyTokens === 0 || wbRule.totalTokens === 0)
      ) {
        return false;
      }
    }
    return true;
  }

  reserveRequest(
    shareKey: ShareKey,
    upstreamModel: string,
    now = Date.now(),
  ): { ok: true; reservation: QuotaReservation } | { ok: false; status: number; message: string; retryAfter?: number } {
    if (!shareKey.enabled) {
      return { ok: false, status: 403, message: '此饭票 Key 已被管理员暂停使用。' };
    }
    if (shareKey.expiresAt && now >= shareKey.expiresAt) {
      return { ok: false, status: 403, message: '此饭票 Key 已过期，请联系管理员续期。' };
    }

    const canonical = canonicalUpstreamModel(upstreamModel);
    const displayName = canonicalDisplayModel(canonical);
    if (!this.isModelAllowed(shareKey, canonical)) {
      return {
        ok: false,
        status: 403,
        message: `此饭票 Key 未被授权使用模型 ${displayName}。`,
      };
    }

    const activeAll = this.inFlightByKey.get(shareKey.id) ?? 0;
    if (shareKey.maxConcurrency > 0 && activeAll >= shareKey.maxConcurrency) {
      return {
        ok: false,
        status: 429,
        message: `当前饭票并发已达上限（${activeAll}/${shareKey.maxConcurrency}），请等待前一条请求完成。`,
        retryAfter: 3,
      };
    }

    // RPM sliding window check (record timestamp only after all quota checks succeed)
    let rpmWindowNext: number[] | null = null;
    if (shareKey.rpmLimit > 0) {
      const cutoff = now - 60_000;
      const prev = (this.rpmWindows.get(shareKey.id) ?? []).filter((ts) => ts > cutoff);
      if (prev.length >= shareKey.rpmLimit) {
        const retryAfter = Math.max(1, Math.ceil((prev[0] + 60_000 - now) / 1000));
        this.rpmWindows.set(shareKey.id, prev);
        return {
          ok: false,
          status: 429,
          message: `请求过于频繁，当前饭票每分钟上限为 ${shareKey.rpmLimit} 次，请 ${retryAfter} 秒后重试。`,
          retryAfter,
        };
      }
      rpmWindowNext = [...prev, now];
    }

    const day = QuotaDay.key(new Date(now));
    const today = shareKey.usageByDay[day];
    const todayReq = today?.requests ?? 0;
    const todayTok = today?.tokens ?? 0;
    const alloc = this.allocatedToActiveSubKeys(shareKey.id, now);

    if (shareKey.dailyRequests >= 0 && todayReq + alloc.total + activeAll >= shareKey.dailyRequests) {
      return {
        ok: false,
        status: 429,
        message: `今日调用次数额度已用完（${todayReq + alloc.total}/${shareKey.dailyRequests}），将在次日周期重置。`,
      };
    }
    if (shareKey.totalRequests >= 0 && shareKey.totalUsedRequests + activeAll >= shareKey.totalRequests) {
      return {
        ok: false,
        status: 429,
        message: `总调用次数额度已用完（${shareKey.totalUsedRequests}/${shareKey.totalRequests}），请联系管理员补充额度。`,
      };
    }
    if (shareKey.dailyTokens >= 0 && todayTok >= shareKey.dailyTokens) {
      return {
        ok: false,
        status: 429,
        message: `今日 Token 额度已用完（${todayTok.toLocaleString()}/${shareKey.dailyTokens.toLocaleString()}），将在次日周期重置。`,
      };
    }
    if (shareKey.totalTokens >= 0 && shareKey.totalUsedTokens >= shareKey.totalTokens) {
      return {
        ok: false,
        status: 429,
        message: `总 Token 额度已用完（${shareKey.totalUsedTokens.toLocaleString()}/${shareKey.totalTokens.toLocaleString()}），请联系管理员补充额度。`,
      };
    }

    // Per-model fine-grained limit check (including active sub-key allocations)
    const modelRule = shareKey.modelLimits[canonical];
    const kmKey = `${shareKey.id}:${canonical}`;
    const activeModel = this.inFlightByKeyModel.get(kmKey) ?? 0;
    if (modelRule) {
      const mToday = today?.byModel?.[canonical];
      const mTodayReq = mToday?.requests ?? 0;
      const mTodayTok = mToday?.tokens ?? 0;
      const mAlloc = alloc.byModel[canonical] ?? 0;
      const mTotal = shareKey.totalByModel[canonical];
      const mTotalReq = mTotal?.requests ?? 0;
      const mTotalTok = mTotal?.tokens ?? 0;

      if (modelRule.dailyRequests >= 0 && mTodayReq + mAlloc + activeModel >= modelRule.dailyRequests) {
        return {
          ok: false,
          status: 429,
          message: `模型 ${displayName} 今日次数额度已用完（${mTodayReq + mAlloc}/${modelRule.dailyRequests}）。`,
        };
      }
      if (modelRule.totalRequests >= 0 && mTotalReq + activeModel >= modelRule.totalRequests) {
        return {
          ok: false,
          status: 429,
          message: `模型 ${displayName} 总次数额度已用完（${mTotalReq}/${modelRule.totalRequests}）。`,
        };
      }
      if (modelRule.dailyTokens >= 0 && mTodayTok >= modelRule.dailyTokens) {
        return {
          ok: false,
          status: 429,
          message: `模型 ${displayName} 今日 Token 额度已用完（${mTodayTok.toLocaleString()}/${modelRule.dailyTokens.toLocaleString()}）。`,
        };
      }
      if (modelRule.totalTokens >= 0 && mTotalTok >= modelRule.totalTokens) {
        return {
          ok: false,
          status: 429,
          message: `模型 ${displayName} 总 Token 额度已用完（${mTotalTok.toLocaleString()}/${modelRule.totalTokens.toLocaleString()}）。`,
        };
      }
    }

    // Shared WorkBuddy group cap (wb:*) applies across all WorkBuddy models
    const wbGroupRule = isWorkBuddyUpstreamModel(canonical) && canonical !== WORKBUDDY_WILDCARD
      ? shareKey.modelLimits[WORKBUDDY_WILDCARD]
      : undefined;
    if (wbGroupRule) {
      const wbToday = this.aggregateWorkBuddyMap(today?.byModel);
      const wbTotal = this.aggregateWorkBuddyMap(shareKey.totalByModel);
      const wbActive = this.workBuddyInFlight(shareKey.id);
      const wbAlloc = Object.entries(alloc.byModel).reduce(
        (sum, [mk, qty]) => (isWorkBuddyUpstreamModel(mk) ? sum + qty : sum),
        0,
      );
      if (wbGroupRule.dailyRequests >= 0 && wbToday.requests + wbAlloc + wbActive >= wbGroupRule.dailyRequests) {
        return {
          ok: false,
          status: 429,
          message: `WorkBuddy 今日次数额度已用完（${wbToday.requests + wbAlloc}/${wbGroupRule.dailyRequests}）。`,
        };
      }
      if (wbGroupRule.totalRequests >= 0 && wbTotal.requests + wbActive >= wbGroupRule.totalRequests) {
        return {
          ok: false,
          status: 429,
          message: `WorkBuddy 总次数额度已用完（${wbTotal.requests}/${wbGroupRule.totalRequests}）。`,
        };
      }
      if (wbGroupRule.dailyTokens >= 0 && wbToday.tokens >= wbGroupRule.dailyTokens) {
        return {
          ok: false,
          status: 429,
          message: `WorkBuddy 今日 Token 额度已用完（${wbToday.tokens.toLocaleString()}/${wbGroupRule.dailyTokens.toLocaleString()}）。`,
        };
      }
      if (wbGroupRule.totalTokens >= 0 && wbTotal.tokens >= wbGroupRule.totalTokens) {
        return {
          ok: false,
          status: 429,
          message: `WorkBuddy 总 Token 额度已用完（${wbTotal.tokens.toLocaleString()}/${wbGroupRule.totalTokens.toLocaleString()}）。`,
        };
      }
    }

    if (rpmWindowNext) this.rpmWindows.set(shareKey.id, rpmWindowNext);
    this.inFlightByKey.set(shareKey.id, activeAll + 1);
    this.inFlightByKeyModel.set(kmKey, activeModel + 1);
    this.emit('change');
    return {
      ok: true,
      reservation: {
        keyId: shareKey.id,
        upstreamModel: canonical,
        committed: false,
      },
    };
  }

  finishReservation(
    reservation: QuotaReservation,
    charge: boolean,
    tokens: number,
    now = Date.now(),
  ): void {
    if (reservation.committed) return;
    reservation.committed = true;

    const kmKey = `${reservation.keyId}:${reservation.upstreamModel}`;
    const curAll = this.inFlightByKey.get(reservation.keyId) ?? 0;
    if (curAll <= 1) this.inFlightByKey.delete(reservation.keyId);
    else this.inFlightByKey.set(reservation.keyId, curAll - 1);

    const curModel = this.inFlightByKeyModel.get(kmKey) ?? 0;
    if (curModel <= 1) this.inFlightByKeyModel.delete(kmKey);
    else this.inFlightByKeyModel.set(kmKey, curModel - 1);

    if (!charge) {
      this.emit('change');
      return;
    }

    const shareKey = this.get(reservation.keyId);
    if (!shareKey) {
      this.emit('change');
      return;
    }

    const safeTokens = Math.max(0, Math.floor(Number(tokens) || 0));
    const day = QuotaDay.key(new Date(now));
    if (!shareKey.usageByDay[day]) {
      shareKey.usageByDay[day] = { requests: 0, tokens: 0, byModel: {} };
    }
    const dayRec = shareKey.usageByDay[day];
    dayRec.requests += 1;
    dayRec.tokens += safeTokens;
    if (!dayRec.byModel[reservation.upstreamModel]) {
      dayRec.byModel[reservation.upstreamModel] = { requests: 0, tokens: 0 };
    }
    dayRec.byModel[reservation.upstreamModel].requests += 1;
    dayRec.byModel[reservation.upstreamModel].tokens += safeTokens;

    shareKey.totalUsedRequests += 1;
    shareKey.totalUsedTokens += safeTokens;
    if (!shareKey.totalByModel[reservation.upstreamModel]) {
      shareKey.totalByModel[reservation.upstreamModel] = { requests: 0, tokens: 0 };
    }
    shareKey.totalByModel[reservation.upstreamModel].requests += 1;
    shareKey.totalByModel[reservation.upstreamModel].tokens += safeTokens;
    shareKey.lastUsedAt = now;
    shareKey.lastModel = canonicalDisplayModel(reservation.upstreamModel);

    const dayKeys = Object.keys(shareKey.usageByDay).sort();
    while (dayKeys.length > 14) {
      const oldest = dayKeys.shift();
      if (oldest) delete shareKey.usageByDay[oldest];
    }

    this.persist();
  }

  buildGuestQuotaView(
    shareKey: ShareKey,
    availableUpstreamModels: string[],
    recentInvocations: InvocationRecord[] = [],
    brandName = '塔可小锅饭',
    now = Date.now(),
    publicAccess?: PublicAccessConfig | null,
  ): GuestQuotaView {
    const day = QuotaDay.key(new Date(now));
    const today = shareKey.usageByDay[day];
    const alloc = this.allocatedToActiveSubKeys(shareKey.id, now);
    const modelSet = new Set<string>(availableUpstreamModels.map((m) => canonicalUpstreamModel(m)).filter(Boolean));
    for (const m of shareKey.allowedModels) modelSet.add(m);
    for (const m of Object.keys(shareKey.modelLimits)) modelSet.add(m);

    const models = [...modelSet].map((m) => {
      const rule = shareKey.modelLimits[m];
      const allowed = this.isModelAllowed(shareKey, m);
      const gateBlock = allowed ? findBlockingModelGate(publicAccess, shareKey, m) : null;
      const pausedByGate = Boolean(gateBlock);
      const isWbGroup = m === WORKBUDDY_WILDCARD;
      const t = isWbGroup ? this.aggregateWorkBuddyMap(today?.byModel) : today?.byModel?.[m];
      const tot = isWbGroup ? this.aggregateWorkBuddyMap(shareKey.totalByModel) : shareKey.totalByModel[m];
      const subAlloc = isWbGroup
        ? Object.entries(alloc.byModel).reduce((s, [mk, v]) => (isWorkBuddyUpstreamModel(mk) ? s + v : s), 0)
        : (alloc.byModel[m] ?? 0);
      return {
        id: isWbGroup ? WORKBUDDY_WILDCARD : displayModelWithAlias(m, publicAccess?.modelAliases),
        originalId: isWbGroup ? WORKBUDDY_WILDCARD : canonicalDisplayModel(m),
        upstreamModel: m,
        dailyLimitRequests: rule?.dailyRequests ?? -1,
        totalLimitRequests: rule?.totalRequests ?? -1,
        dailyLimitTokens: rule?.dailyTokens ?? -1,
        totalLimitTokens: rule?.totalTokens ?? -1,
        todayRequests: t?.requests ?? 0,
        todayAllocatedToSubKeys: subAlloc,
        todayTokens: t?.tokens ?? 0,
        totalRequests: tot?.requests ?? 0,
        totalTokens: tot?.tokens ?? 0,
        blocked: !allowed || pausedByGate,
        pausedByGate,
        pauseNotice: gateBlock?.rule.notice || '',
      };
    });

    const subKeys = this.keys
      .filter((c) => c.parentKeyId === shareKey.id)
      .map((c) => ({
        id: c.id,
        name: c.name,
        key: c.key,
        expiresAt: c.expiresAt,
        expired: Boolean(c.expiresAt && now >= c.expiresAt),
        enabled: c.enabled,
        todayRequests: c.usageByDay[day]?.requests ?? 0,
        modelLimits: { ...c.modelLimits },
      }));

    const recentLogs = recentInvocations
      .filter((rec) => rec.callerKeyId === shareKey.id)
      .slice(0, 20)
      .map(sanitizeGuestLogItem);

    const wbToday = this.aggregateWorkBuddyMap(today?.byModel);
    const wbTotal = this.aggregateWorkBuddyMap(shareKey.totalByModel);
    const wbAlloc = Object.entries(alloc.byModel).reduce(
      (s, [mk, v]) => (isWorkBuddyUpstreamModel(mk) ? s + v : s),
      0,
    );
    const wbAllowedModels = models.filter(
      (m) => !m.blocked && m.upstreamModel !== WORKBUDDY_WILDCARD && isWorkBuddyUpstreamModel(m.upstreamModel),
    );
    const wbPausedModels = models.filter(
      (m) => m.pausedByGate && m.upstreamModel !== WORKBUDDY_WILDCARD && isWorkBuddyUpstreamModel(m.upstreamModel),
    );
    const wbRule = shareKey.modelLimits[WORKBUDDY_WILDCARD];
    const wbWildcard = shareKey.allowedModels.length === 0 || shareKey.allowedModels.includes(WORKBUDDY_WILDCARD);
    const wbBlockedByRule = Boolean(
      wbRule &&
        (wbRule.dailyRequests === 0 || wbRule.totalRequests === 0 || wbRule.dailyTokens === 0 || wbRule.totalTokens === 0),
    );
    const wbGateBlock = findBlockingModelGate(publicAccess, shareKey, WORKBUDDY_WILDCARD);
    const wbPausedByGate = Boolean(wbGateBlock) || (wbAllowedModels.length === 0 && wbPausedModels.length > 0);
    const wbEnabled =
      !wbBlockedByRule &&
      (wbAllowedModels.length > 0 || wbPausedModels.length > 0 || shareKey.allowedModels.includes(WORKBUDDY_WILDCARD));

    const cycleInfo = QuotaDay.cycleRangeBjt(new Date(now));

    return {
      brandName,
      name: shareKey.name,
      note: shareKey.note,
      keyMasked: maskShareKey(shareKey.key),
      enabled: shareKey.enabled,
      expired: Boolean(shareKey.expiresAt && now >= shareKey.expiresAt),
      expiresAt: shareKey.expiresAt,
      cycleReset: shareKey.cycleReset,
      quotaCycleText: QuotaDay.cycleRangeText(new Date(now)),
      cycleRangeBjt: cycleInfo.text,
      cycleEndAt: cycleInfo.endAt,
      serverTime: now,
      inFlight: this.inFlightByKey.get(shareKey.id) ?? 0,
      maxConcurrency: shareKey.maxConcurrency,
      refundOnUpstreamError: false,
      allowSubShare: shareKey.allowSubShare && !shareKey.parentKeyId,
      isSubKey: Boolean(shareKey.parentKeyId),
      antiTruncationEnabled: publicAccess?.antiTruncationEnabled !== false,
      pseudoStreamEnabled: publicAccess?.pseudoStreamEnabled !== false,
      workbuddySummary: {
        enabled: wbEnabled,
        wildcard: wbWildcard,
        allowedModelCount: wbAllowedModels.length,
        dailyLimitRequests: wbRule?.dailyRequests ?? -1,
        totalLimitRequests: wbRule?.totalRequests ?? -1,
        todayRequests: wbToday.requests,
        todayAllocatedToSubKeys: wbAlloc,
        todayTokens: wbToday.tokens,
        totalRequests: wbTotal.requests,
        totalTokens: wbTotal.tokens,
        pausedByGate: wbPausedByGate,
        pauseNotice: wbGateBlock?.rule.notice || wbPausedModels[0]?.pauseNotice || '',
      },
      limits: {
        dailyRequests: shareKey.dailyRequests,
        totalRequests: shareKey.totalRequests,
        dailyTokens: shareKey.dailyTokens,
        totalTokens: shareKey.totalTokens,
        rpmLimit: shareKey.rpmLimit,
      },
      usage: {
        todayRequests: today?.requests ?? 0,
        todayTokens: today?.tokens ?? 0,
        totalRequests: shareKey.totalUsedRequests,
        totalTokens: shareKey.totalUsedTokens,
        lastUsedAt: shareKey.lastUsedAt,
        lastModel: shareKey.lastModel,
      },
      allowedModels: [...shareKey.allowedModels],
      models,
      subKeys,
      recentLogs,
    };
  }

  private persist(): void {
    try {
      this.persistFn?.(this.keys);
    } catch {
      // ignore disk write errors
    }
    this.emit('change');
  }
}
