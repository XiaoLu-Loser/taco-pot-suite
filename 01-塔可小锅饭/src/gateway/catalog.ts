import { Account, AccountTier, ApiProtocol, CatalogModel } from '../shared/types';

export const CANONICAL_THINKING_LEVELS = ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'] as const;
export const THINKING_SUFFIXES = ['-minimal', '-low', '-medium', '-high', '-xhigh'] as const;

const UNSUPPORTED_CAPABILITIES = new Set([20, 21, 26, 37, 46, 53, 74, 76, 77, 80, 81, 84]);
const VALID_MODEL_ID = /^[a-z0-9_.-]+$/;
const LIST_MODELS_THINKING_CODES: Record<number, string> = {
  1: 'LOW',
  2: 'MEDIUM',
  3: 'HIGH',
  4: 'MINIMAL',
  5: 'XHIGH',
};

const TIER_ORDER: Record<AccountTier, number> = {
  UNKNOWN: 0,
  FREE: 1,
  PRO: 2,
  ULTRA: 3,
};

export function tierAtLeast(tier: AccountTier, minimum: AccountTier | null | undefined): boolean {
  if (!minimum) return true;
  if (minimum === 'UNKNOWN') return false;
  return tier === 'UNKNOWN' || TIER_ORDER[tier] >= TIER_ORDER[minimum];
}

export function fallbackThinkingLevels(model: string): string[] {
  const lower = model.trim().toLowerCase();
  if (
    lower === 'gemini-helium' ||
    lower === 'gemini-4-helium' ||
    lower === 'gemini-4-hydrogen' ||
    lower === 'gemini-4-neon'
  ) {
    return ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'];
  }
  if (lower === 'gemini-4-carbon') {
    return ['LOW', 'MEDIUM', 'HIGH'];
  }
  if (lower.startsWith('gemini-3') || lower.startsWith('gemini-4')) {
    return ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'];
  }
  return [];
}

export function effectiveThinkingLevels(model: CatalogModel): string[] {
  const raw = model.thinkingLevels ?? fallbackThinkingLevels(model.name);
  const allowed = new Set(raw.map((s) => s.trim().toUpperCase()));
  return CANONICAL_THINKING_LEVELS.filter((level) => allowed.has(level));
}

export function supportsThinkingLevelControl(model: CatalogModel): boolean {
  return effectiveThinkingLevels(model).length > 0;
}

export function supportsThinkingVariant(model: CatalogModel, level: string): boolean {
  return effectiveThinkingLevels(model).includes(level.trim().toUpperCase());
}

export function modelId(model: CatalogModel): string {
  return `pg-${model.name}`;
}

export function totalOutputLimit(model: CatalogModel): number | null {
  return model.continuationLimit ?? model.outputLimit ?? null;
}

export function isExcludedAlias(upstreamModel: string): boolean {
  return upstreamModel.trim().toLowerCase().endsWith('-latest');
}

export const WORKBUDDY_WILDCARD = 'wb:*';
export const ANTI_TRUNCATION_SUFFIX = '-抗截断';
export const PSEUDO_STREAM_SUFFIX = '-假流式';

const ANTI_TRUNC_PREFIXES = ['流式抗截断/', '抗截断/', '流式抗截断-', '抗截断-'] as const;
const PSEUDO_STREAM_PREFIXES = ['假流式/', '伪流式/', '假流式-', '伪流式-'] as const;
const ANTI_TRUNC_SUFFIXES = ['-anti-truncation', '-antitrunc', '-抗截断', '-nodrop'] as const;
const PSEUDO_STREAM_SUFFIXES = [
  '-pseudo-stream',
  '-pseudostream',
  '-fake-stream',
  '-fakestream',
  '-假流式',
  '-伪流式',
] as const;

export function formatAntiTruncationModelId(baseExposedId: string): string {
  return `${baseExposedId}${ANTI_TRUNCATION_SUFFIX}`;
}

export function formatPseudoStreamModelId(baseExposedId: string): string {
  return `${baseExposedId}${PSEUDO_STREAM_SUFFIX}`;
}

export function stripModelModifiers(raw: string): {
  baseName: string;
  antiTruncation: boolean;
  pseudoStream: boolean;
} {
  let name = String(raw || '').trim().replace(/^models\//i, '');
  let antiTruncation = false;
  let pseudoStream = false;
  if (!name) return { baseName: '', antiTruncation: false, pseudoStream: false };

  // Strip any combination/order of prefixes
  while (true) {
    const lower = name.toLowerCase();
    let matched = false;
    for (const prefix of ANTI_TRUNC_PREFIXES) {
      if (lower.startsWith(prefix.toLowerCase())) {
        name = name.slice(prefix.length).trim();
        antiTruncation = true;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    for (const prefix of PSEUDO_STREAM_PREFIXES) {
      if (lower.startsWith(prefix.toLowerCase())) {
        name = name.slice(prefix.length).trim();
        pseudoStream = true;
        matched = true;
        break;
      }
    }
    if (!matched) break;
  }

  // Strip any combination/order of modifier suffixes while preserving thinking suffix
  let savedThinking = '';
  const hasModifierSuffix = (candidateLower: string): boolean =>
    ANTI_TRUNC_SUFFIXES.some((s) => candidateLower.endsWith(s)) ||
    PSEUDO_STREAM_SUFFIXES.some((s) => candidateLower.endsWith(s));

  while (true) {
    const lower = name.toLowerCase();
    const antiMatch = ANTI_TRUNC_SUFFIXES.find((s) => lower.endsWith(s));
    if (antiMatch) {
      name = name.slice(0, -antiMatch.length).trim();
      antiTruncation = true;
      continue;
    }
    const pseudoMatch = PSEUDO_STREAM_SUFFIXES.find((s) => lower.endsWith(s));
    if (pseudoMatch) {
      name = name.slice(0, -pseudoMatch.length).trim();
      pseudoStream = true;
      continue;
    }
    if (!savedThinking) {
      const thinkingMatch = THINKING_SUFFIXES.find((s) => lower.endsWith(s));
      if (thinkingMatch) {
        const before = name.slice(0, -thinkingMatch.length);
        if (hasModifierSuffix(before.toLowerCase())) {
          savedThinking = name.slice(-thinkingMatch.length);
          name = before.trim();
          continue;
        }
      }
    }
    break;
  }

  if (savedThinking) {
    name = `${name}${savedThinking}`;
  }

  return { baseName: name.trim(), antiTruncation, pseudoStream };
}

export function stripAntiTruncationSpec(raw: string): { baseName: string; antiTruncation: boolean } {
  const { baseName, antiTruncation } = stripModelModifiers(raw);
  return { baseName, antiTruncation };
}

export function isGeminiUpstreamModel(raw: string): boolean {
  const s = raw.trim().toLowerCase().replace(/^models\//, '');
  return s.startsWith('pg-') || s.startsWith('gemini-');
}

export function isWorkBuddyUpstreamModel(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  return s === WORKBUDDY_WILDCARD || !isGeminiUpstreamModel(s);
}

export function canonicalUpstreamModel(raw: string): string {
  let name = stripModelModifiers(raw).baseName;
  if (!name) return '';
  const lower = name.toLowerCase();
  if (lower === WORKBUDDY_WILDCARD || lower === 'workbuddy' || lower === 'workbuddy:*') {
    return WORKBUDDY_WILDCARD;
  }
  if (isGeminiUpstreamModel(name)) {
    const suffix = THINKING_SUFFIXES.find((s) => lower.endsWith(s));
    if (suffix) name = name.slice(0, -suffix.length);
    if (name.startsWith('pg-')) name = name.slice(3);
    if (name.toLowerCase() === 'gemini-4-helium') return 'gemini-helium';
    return name;
  }
  if (name.startsWith('wb-')) name = name.slice(3);
  return name;
}

export function canonicalDisplayModel(raw: string): string {
  const upstream = canonicalUpstreamModel(raw);
  if (!upstream) return '';
  if (upstream === WORKBUDDY_WILDCARD) return 'WorkBuddy';
  if (isGeminiUpstreamModel(upstream)) {
    return upstream.startsWith('pg-') ? upstream : `pg-${upstream}`;
  }
  return upstream;
}

export function sanitizeCustomModelAlias(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\x00-\x1f\x7f\s/:]+/g, '')
    .trim()
    .slice(0, 80);
}

export function normalizeModelAliases(raw?: Record<string, unknown> | null): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  const usedAliasesLower = new Set<string>();
  for (const [keyRaw, val] of Object.entries(raw)) {
    const trimmedKey = String(keyRaw || '').trim();
    if (!trimmedKey) continue;
    const canonical = canonicalUpstreamModel(trimmedKey);
    if (!canonical || canonical === WORKBUDDY_WILDCARD) continue;
    const alias = sanitizeCustomModelAlias(val);
    if (!alias) continue;
    const defaultId = canonicalDisplayModel(canonical);
    if (alias === defaultId) continue;
    const lower = alias.toLowerCase();
    if (usedAliasesLower.has(lower)) continue;
    usedAliasesLower.add(lower);
    out[canonical] = alias;
  }
  return out;
}

export function displayModelWithAlias(raw: string, aliases?: Record<string, string> | null): string {
  const canonical = canonicalUpstreamModel(raw);
  if (!canonical) return '';
  if (canonical === WORKBUDDY_WILDCARD) return 'WorkBuddy';
  const custom = aliases?.[canonical];
  if (typeof custom === 'string' && custom.trim()) {
    return custom.trim();
  }
  return canonicalDisplayModel(canonical);
}

export function resolveAliasedModelName(
  requestedRaw: string,
  aliases?: Record<string, string> | null,
): { upstream: string; thinkingSuffix: string; matchedAlias: string } | null {
  if (!aliases) return null;
  const entries = Object.entries(aliases).filter(
    ([k, v]) => Boolean(k) && typeof v === 'string' && v.trim().length > 0,
  );
  if (entries.length === 0) return null;
  const cleaned = String(requestedRaw || '').trim().replace(/^models\//, '');
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  for (const [upstream, aliasRaw] of entries) {
    const alias = aliasRaw.trim();
    if (lower === alias.toLowerCase()) {
      return { upstream, thinkingSuffix: '', matchedAlias: alias };
    }
  }
  for (const suffix of THINKING_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      const baseLower = lower.slice(0, -suffix.length);
      for (const [upstream, aliasRaw] of entries) {
        const alias = aliasRaw.trim();
        if (baseLower === alias.toLowerCase()) {
          return { upstream, thinkingSuffix: suffix, matchedAlias: alias };
        }
      }
    }
  }
  return null;
}

export function builtInTierAllows(upstreamModel: string, tier: AccountTier): boolean {
  const canonical = canonicalUpstreamModel(upstreamModel);
  if (canonical === 'gemini-4-argon') {
    return false;
  }
  if (tier === 'UNKNOWN') return true;
  if (canonical === 'gemini-4-neon' || canonical === 'gemini-3.1-pro-preview') {
    return tier === 'PRO' || tier === 'ULTRA';
  }
  if (canonical === 'gemini-4-carbon') {
    return tier === 'ULTRA';
  }
  return true;
}

export const MODEL_PRIORITY_LIST = [
  'gemini-4-carbon', // 4C
  'gemini-4-argon', // 4A
  'gemini-4-neon', // 4N
  'gemini-helium', // 4He
  'gemini-4-hydrogen', // 4H
  'gemini-3.8-flash', // 3.8F
  'gemini-3.6-flash', // 3.6F
  'gemini-3.1-pro-preview',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite',
] as const;

const MODEL_PRIORITY_RANK = new Map<string, number>(
  MODEL_PRIORITY_LIST.map((name, idx) => [name, idx]),
);

export function compareModelOrder(aName: string, bName: string): number {
  const ca = canonicalUpstreamModel(aName);
  const cb = canonicalUpstreamModel(bName);
  const ra = MODEL_PRIORITY_RANK.get(ca);
  const rb = MODEL_PRIORITY_RANK.get(cb);
  if (ra !== undefined && rb !== undefined) return ra - rb;
  if (ra !== undefined) return -1;
  if (rb !== undefined) return 1;
  return ca.localeCompare(cb);
}

export const BUILT_IN_MODELS: CatalogModel[] = [...MODEL_PRIORITY_LIST].map((name) => {
  const outputLimit =
    name === 'gemini-4-argon' || name === 'gemini-4-carbon'
      ? 32_768
      : name === 'gemini-helium' || name === 'gemini-4-hydrogen' || name === 'gemini-4-neon'
        ? 65_536
        : null;
  const minimumTier: AccountTier | null =
    name === 'gemini-4-neon' || name === 'gemini-3.1-pro-preview'
      ? 'PRO'
      : name === 'gemini-4-carbon'
        ? 'ULTRA'
        : null;
  return {
    name,
    displayName: name,
    outputLimit,
    continuationLimit: outputLimit ? 1_048_576 : null,
    minimumTier,
    thinkingLevels: fallbackThinkingLevels(name),
  };
});

export interface CatalogEntry {
  model: CatalogModel;
  accountIds: Set<string>;
}

export interface ModelSpec {
  requestId: string;
  model: CatalogModel;
  thinking: string | null;
  antiTruncation?: boolean;
  pseudoStream?: boolean;
}

export function entryRequiresTier(entry: CatalogEntry): AccountTier | null {
  return entry.accountIds.size === 0 ? entry.model.minimumTier ?? null : null;
}

export function entryAcceptsAccount(entry: CatalogEntry | undefined, account: Account, usesDefaults: boolean): boolean {
  if (!entry) return true;
  const directory = account.models?.filter((m) => !isExcludedAlias(m.name));
  if (directory && directory.length > 0) {
    return directory.some((m) => m.name === entry.model.name && tierAtLeast(account.tier, m.minimumTier));
  }
  return (directory === null || directory === undefined || usesDefaults) && tierAtLeast(account.tier, entry.model.minimumTier);
}

export function parseListModelsBody(body: string): CatalogModel[] {
  let cleaned = body.trim();
  if (cleaned.startsWith(")]}'")) cleaned = cleaned.slice(4).trim();
  const parsed = JSON.parse(cleaned);
  const rows = parsed?.[0];
  if (!Array.isArray(rows)) throw new Error('ListModels 返回了无法识别的模型目录');
  if (
    rows.length > 0 &&
    !rows.some((r: any) => typeof r?.[0] === 'string' && r[0].startsWith('models/') && Array.isArray(r?.[7]))
  ) {
    throw new Error('ListModels 返回了无法识别的模型目录');
  }
  const seen = new Set<string>();
  const result: CatalogModel[] = [];
  for (const row of rows) {
    const rawName = typeof row?.[0] === 'string' && row[0].startsWith('models/') ? row[0].slice(7) : null;
    if (!rawName || seen.has(rawName)) continue;
    const capabilities: number[] = Array.isArray(row?.[64]) ? row[64].filter((x: any) => typeof x === 'number') : [];
    const methods: string[] = Array.isArray(row?.[7]) ? row[7].filter((x: any) => typeof x === 'string') : [];
    if (
      !VALID_MODEL_ID.test(rawName) ||
      isExcludedAlias(rawName) ||
      !methods.includes('generateContent') ||
      !capabilities.includes(1) ||
      capabilities.some((c) => UNSUPPORTED_CAPABILITIES.has(c)) ||
      (Array.isArray(row?.[75]) && row[75].length > 0) ||
      (Array.isArray(row?.[76]) && row[76].length > 0) ||
      (row?.[78] !== null && row?.[78] !== undefined)
    ) {
      continue;
    }
    const outputLimit = typeof row?.[6] === 'number' ? row[6] : null;
    const modes: number[] = Array.isArray(row?.[82]) ? row[82].filter((x: any) => typeof x === 'number') : [];
    let thinkingLevels: string[] = [];
    if (capabilities.includes(52)) {
      const codes: number[] = Array.isArray(row?.[71]?.[6]) ? row[71][6].filter((x: any) => typeof x === 'number') : [];
      const mapped = new Set(codes.map((c) => LIST_MODELS_THINKING_CODES[c]).filter(Boolean));
      const parsedLevels = CANONICAL_THINKING_LEVELS.filter((l) => mapped.has(l));
      thinkingLevels =
        parsedLevels.length > 0
          ? parsedLevels
          : fallbackThinkingLevels(rawName).length > 0
            ? fallbackThinkingLevels(rawName)
            : ['LOW', 'MEDIUM', 'HIGH'];
    }
    const row85 = typeof row?.[85] === 'number' && row[85] > 0 ? row[85] : null;
    const contLimit = capabilities.includes(91) ? (row85 ?? (outputLimit && outputLimit > 0 ? outputLimit : null)) : null;
    const minimumTier: AccountTier | null = modes.includes(3) ? 'PRO' : modes.includes(4) ? 'ULTRA' : null;
    seen.add(rawName);
    result.push({
      name: rawName,
      displayName: typeof row?.[3] === 'string' ? row[3] : rawName,
      version: typeof row?.[2] === 'string' ? row[2] : null,
      description: typeof row?.[4] === 'string' ? row[4] : null,
      inputLimit: typeof row?.[5] === 'number' ? row[5] : null,
      outputLimit,
      continuationLimit: contLimit,
      minimumTier,
      thinkingLevels,
    });
  }
  return result;
}

export class Catalog {
  readonly entries: CatalogEntry[];
  readonly usesDefaults: boolean;

  constructor(entries: CatalogEntry[], usesDefaults: boolean) {
    this.entries = entries;
    this.usesDefaults = usesDefaults;
  }

  get models(): CatalogModel[] {
    return this.entries.filter((e) => entryRequiresTier(e) === null).map((e) => e.model);
  }

  resolve(raw: string, aliases?: Record<string, string> | null): ModelSpec | null {
    const requested = raw.trim().replace(/^models\//i, '');
    const { baseName, antiTruncation, pseudoStream } = stripModelModifiers(requested);
    const aliasHit = resolveAliasedModelName(baseName, aliases);
    let name = aliasHit
      ? `${aliasHit.upstream}${aliasHit.thinkingSuffix}`
      : baseName.startsWith('pg-')
        ? baseName.slice(3)
        : baseName;
    const suffix = THINKING_SUFFIXES.find((s) => name.toLowerCase().endsWith(s));
    const thinking = suffix ? suffix.slice(1).toUpperCase() : null;
    if (suffix) name = name.slice(0, -suffix.length);
    if (isExcludedAlias(name)) return null;
    const known =
      this.entries.find((e) => e.model.name === name)?.model ??
      (name === 'gemini-4-helium' ? this.entries.find((e) => e.model.name === 'gemini-helium')?.model : undefined);
    if (!known) return null;
    if (thinking && !supportsThinkingVariant(known, thinking)) return null;
    return { requestId: requested, model: known, thinking, antiTruncation, pseudoStream };
  }

  list(
    protocol: ApiProtocol,
    query: Record<string, string>,
    aliases?: Record<string, string> | null,
    variantOpts?: boolean | { includeAntiTruncation?: boolean; includePseudoStream?: boolean },
  ): Record<string, unknown> {
    const includeAntiTruncation =
      typeof variantOpts === 'boolean' ? variantOpts : Boolean(variantOpts?.includeAntiTruncation);
    const includePseudoStream =
      typeof variantOpts === 'boolean' ? false : Boolean(variantOpts?.includePseudoStream);

    const expanded: Array<{
      model: CatalogModel;
      variant: 'NORMAL' | 'ANTI_TRUNC' | 'PSEUDO_STREAM';
      exposedId: string;
      legacyId: string;
    }> = [];
    for (const m of this.models) {
      const baseExposed = displayModelWithAlias(m.name, aliases);
      const baseLegacy = modelId(m);
      expanded.push({ model: m, variant: 'NORMAL', exposedId: baseExposed, legacyId: baseLegacy });
      if (includeAntiTruncation) {
        expanded.push({
          model: m,
          variant: 'ANTI_TRUNC',
          exposedId: formatAntiTruncationModelId(baseExposed),
          legacyId: formatAntiTruncationModelId(baseLegacy),
        });
      }
      if (includePseudoStream) {
        expanded.push({
          model: m,
          variant: 'PSEUDO_STREAM',
          exposedId: formatPseudoStreamModelId(baseExposed),
          legacyId: formatPseudoStreamModelId(baseLegacy),
        });
      }
    }

    if (protocol === 'GEMINI') {
      let start = 0;
      if (query.pageToken) {
        const idx = expanded.findIndex(
          (item) => item.exposedId === query.pageToken || item.legacyId === query.pageToken,
        );
        if (idx < 0) throw new Error('Invalid model list pagination parameters');
        start = idx + 1;
      }
      let pageSize = 50;
      if (query.pageSize !== undefined) {
        const n = Number(query.pageSize);
        if (!Number.isInteger(n) || n <= 0) throw new Error('Invalid model list pagination parameters');
        pageSize = Math.min(n, 1000);
      }
      const candidates = expanded.slice(start);
      const page = candidates.slice(0, pageSize);
      const result: Record<string, unknown> = {
        models: page.map((item) => Catalog.details(item.model, protocol, aliases, item.variant)),
      };
      if (candidates.length > page.length && page.length > 0) {
        result.nextPageToken = page[page.length - 1].exposedId;
      }
      return result;
    }
    return {
      object: 'list',
      data: expanded.map((item) => Catalog.details(item.model, protocol, aliases, item.variant)),
    };
  }

  static merge(accounts: Account[]): Catalog {
    const loggedIn = accounts.filter((a) => a.enabled && a.signedIn && !a.loginRequired);
    const usesDefaults = !loggedIn.some((a) =>
      (a.models ?? []).some((m) => VALID_MODEL_ID.test(m.name) && !isExcludedAlias(m.name)),
    );
    const map = new Map<string, CatalogEntry>();
    for (const account of loggedIn) {
      const source = usesDefaults ? BUILT_IN_MODELS : (account.models ?? []);
      for (const candidate of source) {
        if (!VALID_MODEL_ID.test(candidate.name) || isExcludedAlias(candidate.name)) continue;
        const prev = map.get(candidate.name);
        const ids = new Set(prev?.accountIds ?? []);
        const eligible = tierAtLeast(account.tier, candidate.minimumTier);
        let model: CatalogModel;
        if (!prev || (ids.size === 0 && eligible)) {
          model = candidate;
        } else if (ids.size === 0 && candidate.minimumTier === 'PRO') {
          model = {
            ...prev.model,
            minimumTier: 'PRO',
            thinkingLevels: prev.model.thinkingLevels ?? candidate.thinkingLevels,
          };
        } else if ((eligible || ids.size === 0) && prev.model.thinkingLevels == null && candidate.thinkingLevels != null) {
          model = { ...prev.model, thinkingLevels: candidate.thinkingLevels };
        } else {
          model = prev.model;
        }
        if (eligible) ids.add(account.id);
        map.set(candidate.name, { model, accountIds: ids });
      }
    }
    if (usesDefaults && loggedIn.length === 0) {
      return new Catalog(
        BUILT_IN_MODELS.map((m) => ({ model: { ...m, minimumTier: null }, accountIds: new Set<string>() })),
        true,
      );
    }
    const entries = [...map.values()].sort((a, b) => compareModelOrder(a.model.name, b.model.name));
    return new Catalog(entries, usesDefaults);
  }

  static details(
    model: CatalogModel,
    protocol: ApiProtocol,
    aliases?: Record<string, string> | null,
    variant: boolean | 'NORMAL' | 'ANTI_TRUNC' | 'PSEUDO_STREAM' = 'NORMAL',
  ): Record<string, unknown> {
    const mode: 'NORMAL' | 'ANTI_TRUNC' | 'PSEUDO_STREAM' =
      variant === true ? 'ANTI_TRUNC' : variant === false ? 'NORMAL' : variant;
    const baseExposedId = displayModelWithAlias(model.name, aliases);
    const exposedId =
      mode === 'ANTI_TRUNC'
        ? formatAntiTruncationModelId(baseExposedId)
        : mode === 'PSEUDO_STREAM'
          ? formatPseudoStreamModelId(baseExposedId)
          : baseExposedId;
    const customAlias = aliases?.[model.name]?.trim() || '';
    if (protocol === 'GEMINI') {
      const baseDisplayName = customAlias || model.displayName;
      const displayName =
        mode === 'ANTI_TRUNC'
          ? `${baseDisplayName} (抗截断)`
          : mode === 'PSEUDO_STREAM'
            ? `${baseDisplayName} (假流式)`
            : baseDisplayName;
      const obj: Record<string, unknown> = {
        name: `models/${exposedId}`,
        baseModelId: model.name,
        displayName,
        supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
      };
      if (model.version != null) obj.version = model.version;
      if (model.description != null) obj.description = model.description;
      if (model.inputLimit != null) obj.inputTokenLimit = model.inputLimit;
      const out = totalOutputLimit(model);
      if (out != null) obj.outputTokenLimit = out;
      return obj;
    }
    return {
      id: exposedId,
      object: 'model',
      created: 1_700_000_000,
      owned_by: 'google-aistudio-playground',
    };
  }
}
