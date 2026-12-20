export type ApiProtocol = 'OPENAI' | 'GEMINI' | 'DEBUG';

export type AccountTier = 'UNKNOWN' | 'FREE' | 'PRO' | 'ULTRA';

export type RoutingStrategy = 'STICKY' | 'ROUND_ROBIN';

export type SignerMode = 'WAA_BRIDGE' | 'FULL_PAGE';

export type Appearance = 'SYSTEM' | 'LIGHT' | 'DARK' | 'MIKU' | 'WATERCOLOR' | 'PHANTOM_BLADE' | 'CUSTOM';

export type AppEdition = 'PERSONAL' | 'TACO_POT';

export type TunnelMode = 'OFF' | 'CLOUDFLARE_QUICK' | 'CLOUDFLARE_NAMED' | 'CUSTOM_URL';

export type TunnelPhase = 'STOPPED' | 'DOWNLOADING' | 'STARTING' | 'CONNECTED' | 'ERROR';

export interface ModelGateRule {
  paused: boolean;
  whitelistKeyIds: string[];
  notice?: string;
}

export interface PublicAccessConfig {
  mode: TunnelMode;
  customBaseUrl: string;
  cfToken: string;
  cfHostname: string;
  cfProtocol: 'http2' | 'quic' | 'auto';
  proxyUrl: string;
  allowAnyPublicHost: boolean;
  guestPortalEnabled: boolean;
  autoStartTunnel: boolean;
  modelGates?: Record<string, ModelGateRule>;
  modelAliases?: Record<string, string>;
  antiTruncationEnabled?: boolean;
  antiTruncationMaxRounds?: number;
  pseudoStreamEnabled?: boolean;
}

export interface TunnelStatus {
  mode: TunnelMode;
  phase: TunnelPhase;
  publicUrl: string | null;
  error: string | null;
  cloudflaredInstalled: boolean;
  cloudflaredPath: string | null;
  downloadProgress: number | null; // 0..100 while downloading
  startedAt: number | null;
  logs: string[];
}

export type WorkBuddyMode = 'MANAGED' | 'EXTERNAL';

export type WorkBuddyPhase = 'STOPPED' | 'STARTING' | 'RUNNING' | 'ERROR';

export interface WorkBuddyConfig {
  enabled: boolean;
  mode: WorkBuddyMode;
  autoStart: boolean;
  localPort: number;
  internalApiKey: string;
  externalUrl: string;
  externalApiKey: string;
  proxyUrl: string;
  globalEnabled: boolean;
  checkinEnabled: boolean;
  keepaliveEnabled: boolean;
  modelPrefix: string;
}

export interface WorkBuddyAccountStatus {
  uid: string;
  realm: string;
  nickname: string;
  credits: number;
  cooling: boolean;
  coolKind: string;
  coolRemainingSec: number;
  reason: string;
  disabled: boolean;
  disabledReason: string;
  manualDisabled: boolean;
  manualReason: string;
  successCount: number;
  errTotal: number;
  inFlight: number;
  fileName?: string;
}

export interface WorkBuddyModelInfo {
  id: string;
  name?: string;
  description?: string;
  credits?: string;
  vendor?: string;
  tags?: string[];
  supportsImages?: boolean;
  supportsReasoning?: boolean;
  supportsToolCall?: boolean;
  contextLength?: number;
  maxOutputTokens?: number;
  raw?: Record<string, unknown>;
}

export interface WorkBuddyStatus {
  enabled: boolean;
  mode: WorkBuddyMode;
  phase: WorkBuddyPhase;
  baseUrl: string | null;
  error: string | null;
  binaryInstalled: boolean;
  binaryPath: string | null;
  signinBinaryInstalled: boolean;
  authDir: string;
  totalAccounts: number;
  healthyAccounts: number;
  coolingAccounts: number;
  disabledAccounts: number;
  inFlightFull: number;
  stickySessions: number;
  realmServable: { cn: boolean; global: boolean };
  accounts: WorkBuddyAccountStatus[];
  models: WorkBuddyModelInfo[];
  startedAt: number | null;
  lastSyncedAt: number | null;
  logs: string[];
}

export interface WorkBuddyLoginStart {
  sessionId: string;
  realm: 'cn' | 'global';
  authUrl: string;
  expiresAt: number;
}

export interface WorkBuddyLoginPoll {
  status: 'PENDING' | 'SUCCESS' | 'EXPIRED' | 'ERROR';
  uid?: string;
  nickname?: string;
  realm?: string;
  error?: string;
}

export interface ModelLimitRule {
  dailyRequests: number; // -1 = unlimited, 0 = blocked
  totalRequests: number; // -1 = unlimited, 0 = blocked
  dailyTokens: number;   // -1 = unlimited, 0 = blocked
  totalTokens: number;   // -1 = unlimited, 0 = blocked
}

export interface ShareKeyDayUsage {
  requests: number;
  tokens: number;
  byModel: Record<string, { requests: number; tokens: number }>;
}

export type ShareKeyResetMode = 'DAILY_1600' | 'ONE_CYCLE' | 'NEVER';

export type ShareKeyMemberType = 'REGULAR' | 'LOTTERY';

export interface ShareKey {
  id: string;
  name: string;
  note: string;
  key: string;
  enabled: boolean;
  memberType?: ShareKeyMemberType;
  createdAt: number;
  expiresAt: number | null;
  cycleReset: ShareKeyResetMode;
  dailyRequests: number; // -1 = unlimited, 0 = blocked
  totalRequests: number; // -1 = unlimited, 0 = blocked
  dailyTokens: number;   // -1 = unlimited, 0 = blocked
  totalTokens: number;   // -1 = unlimited, 0 = blocked
  rpmLimit: number;      // -1 = unlimited
  maxConcurrency: number; // -1 = unlimited
  boundAccountId: string | null;
  refundOnUpstreamError: boolean;
  allowSubShare: boolean;
  parentKeyId: string | null;
  allowedModels: string[]; // empty = all available models
  modelLimits: Record<string, ModelLimitRule>;
  totalUsedRequests: number;
  totalUsedTokens: number;
  usageByDay: Record<string, ShareKeyDayUsage>;
  totalByModel: Record<string, { requests: number; tokens: number }>;
  lastUsedAt: number | null;
  lastModel: string | null;
}

export interface ShareKeySummary {
  id: string;
  name: string;
  note: string;
  key: string;
  enabled: boolean;
  expired: boolean;
  memberType: ShareKeyMemberType;
  createdAt: number;
  expiresAt: number | null;
  cycleReset: ShareKeyResetMode;
  dailyRequests: number;
  totalRequests: number;
  dailyTokens: number;
  totalTokens: number;
  rpmLimit: number;
  maxConcurrency: number;
  boundAccountId: string | null;
  refundOnUpstreamError: boolean;
  allowSubShare: boolean;
  parentKeyId: string | null;
  subKeyCount: number;
  allocatedTodayByModel: Record<string, number>;
  allowedModels: string[];
  modelLimits: Record<string, ModelLimitRule>;
  todayRequests: number;
  todayTokens: number;
  totalUsedRequests: number;
  totalUsedTokens: number;
  todayByModel: Record<string, { requests: number; tokens: number }>;
  totalByModel: Record<string, { requests: number; tokens: number }>;
  inFlight: number;
  lastUsedAt: number | null;
  lastModel: string | null;
  logCount?: number;
}

export interface ShareKeyInput {
  name: string;
  note?: string;
  key?: string;
  enabled?: boolean;
  memberType?: ShareKeyMemberType;
  expiresAt?: number | null;
  cycleReset?: ShareKeyResetMode;
  dailyRequests?: number;
  totalRequests?: number;
  dailyTokens?: number;
  totalTokens?: number;
  rpmLimit?: number;
  maxConcurrency?: number;
  boundAccountId?: string | null;
  refundOnUpstreamError?: boolean;
  allowSubShare?: boolean;
  parentKeyId?: string | null;
  allowedModels?: string[];
  modelLimits?: Record<string, Partial<ModelLimitRule>>;
}

export interface CycleModelCount {
  success: number;
  total: number;
}

export interface TacoCycleStats {
  cycleStartAt: number;
  cycleEndAt: number;
  cycleRangeBjt: string;
  activeInFlight: number;
  poolModels: Record<string, CycleModelCount>;
  poolErrors: Record<string, number>;
  byAccount: Array<{
    accountId: string;
    accountLabel: string;
    tier: AccountTier;
    enabled: boolean;
    signedIn: boolean;
    models: Record<string, CycleModelCount>;
    errors: Record<string, number>;
  }>;
}

export interface GuestRequestLogItem {
  id: string;
  startedAt: number;
  model: string;
  httpStatus: number;
  status: InvocationStatus;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number;
  note: string;
}

export interface CustomThemePalette {
  accent: string;
  accent2: string;
  accentHover: string;
  accentSoft: string;
  accentRgb: string;
  isDark: boolean;
  onAccent: string;
}

export type GatewayPhase = 'STOPPED' | 'STARTING' | 'RUNNING';

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export type InvocationStatus = 'ACTIVE' | 'SUCCESS' | 'ERROR' | 'CANCELLED';

export interface CatalogModel {
  name: string;
  displayName: string;
  version?: string | null;
  description?: string | null;
  inputLimit?: number | null;
  outputLimit?: number | null;
  continuationLimit?: number | null;
  minimumTier?: AccountTier | null;
  thinkingLevels?: string[] | null;
}

export interface Cooldown {
  until: number;
  reason: string;
}

export interface CookieSeed {
  name: string;
  content: string;
  domain: string;
  path: string;
  expires?: number | null;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: 'None' | 'Lax' | 'Strict' | null;
}

export interface Account {
  id: string;
  label: string;
  profileId: string;
  enabled: boolean;
  signedIn: boolean;
  email: string;
  authUser: number;
  tier: AccountTier;
  revision: string;
  verification?: string | null;
  loginRequired: boolean;
  successes: number;
  failures: number;
  cooldowns: Record<string, Cooldown>;
  cooldownClearedAt: number;
  models?: CatalogModel[] | null;
  storedCookies: CookieSeed[];
  userAgent?: string | null;
}

export interface GatewayConfig {
  port: number;
  ipv6Loopback: boolean;
  allowLan: boolean;
  apiKey: string;
  routing: RoutingStrategy;
  autoRetry: boolean;
  retryCount: number;
  retryIntervalMs: number;
  activeWebViews: number;
  signerMode: SignerMode;
  retainInvocations: boolean;
  invocationDays: number;
  retainLogs: boolean;
  logDays: number;
  saveCaptures: boolean;
  appearance: Appearance;
  customBgVersion?: number;
  customBgPalette?: CustomThemePalette | null;
  minimizeToTray: boolean;
  autoStartGateway: boolean;
  publicAccess?: PublicAccessConfig;
  workbuddy?: WorkBuddyConfig;
}

export interface GatewayPreferences {
  config: GatewayConfig;
  accounts: Account[];
  regionPause?: string | null;
}

export interface RuntimeLogEntry {
  id: string;
  timestamp: number;
  level: LogLevel;
  tag: string;
  message: string;
}

export interface InvocationRecord {
  id: string;
  startedAt: number;
  durationMs: number;
  path: string;
  protocol: ApiProtocol;
  model: string;
  upstreamModel: string;
  delivery: string;
  stream: boolean;
  status: InvocationStatus;
  httpStatus: number;
  accountId?: string;
  accountLabel: string;
  tier: AccountTier;
  thinking?: string | null;
  imageInput: boolean;
  groundingSources: number;
  inputTokens?: number | null;
  outputTokens?: number | null;
  thoughtTokens?: number | null;
  totalTokens?: number | null;
  signMs?: number | null;
  ttftMs?: number | null;
  continuationRounds: number;
  retries: number;
  error?: string | null;
  captureId?: string | null;
  callerKeyId?: string | null;
  callerName?: string | null;
}

export interface CapturedTraffic {
  id: string;
  timestamp: number;
  method: string;
  clientPath: string;
  protocolKind: string;
  model: string;
  accountLabel: string;
  httpStatus: number;
  durationMs: number;
  clientRequestHeaders?: string;
  clientRequestBody?: string;
  upstreamWireBody?: string;
  upstreamRawResponse?: string;
  clientRawResponse?: string;
  errorMessage?: string | null;
}

export interface ModelQuotaCap {
  maxRequests: number; // -1 = unknown, 0 = unavailable
  maxTokens: number;   // -1 = unknown, 0 = unavailable
}

export interface QuotaUsageRecord {
  calls: number;
  tokens: number;
  hitRequestLimit: boolean;
  hitTokenLimit: boolean;
  lastSuccessAt?: number;
  lastLimitAt?: number;
}

export interface ModelQuotaSummary {
  upstreamModel: string;
  displayModel: string;
  totalCalls: number;
  totalTokens: number;
  totalCapRequests: number; // -1 if unknown
  totalRemainingRequests: number; // -1 if unknown
  totalCapTokens: number; // -1 if unknown
  totalRemainingTokens: number; // -1 if unknown
  eligibleAccounts: number;
  restrictedAccounts: number;
  byAccount: Array<{
    accountId: string;
    accountLabel: string;
    tier: AccountTier;
    calls: number;
    tokens: number;
    capRequests: number;
    capTokens: number;
    restricted: boolean;
  }>;
}

export interface DashboardSnapshot {
  phase: GatewayPhase;
  runningSince: number | null;
  boundPort: number | null;
  baseUrl: string;
  lanUrl: string | null;
  config: GatewayConfig;
  accounts: Account[];
  regionPause: string | null;
  catalogModels: Array<{
    model: CatalogModel;
    id: string;
    accountIds: string[];
    requiresTier: AccountTier | null;
    effectiveThinkingLevels: string[];
  }>;
  usesDefaultCatalog: boolean;
  pageStatuses: Record<string, string>;
  quotaCycleText: string;
  quotaSummaries: ModelQuotaSummary[];
  edition?: AppEdition;
  brandName?: string;
  publicUrl?: string | null;
  tunnelStatus?: TunnelStatus;
  shareKeys?: ShareKeySummary[];
  tacoStats?: TacoCycleStats;
  siblingImportSource?: { path: string; accountCount: number } | null;
  workbuddyStatus?: WorkBuddyStatus;
}
