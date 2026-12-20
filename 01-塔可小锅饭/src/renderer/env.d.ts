import {
  Account,
  AccountTier,
  CapturedTraffic,
  CustomThemePalette,
  DashboardSnapshot,
  GatewayConfig,
  GuestRequestLogItem,
  InvocationRecord,
  ModelQuotaCap,
  PublicAccessConfig,
  RuntimeLogEntry,
  ShareKey,
  ShareKeyInput,
  WorkBuddyConfig,
  WorkBuddyLoginPoll,
  WorkBuddyLoginStart,
} from '../shared/types';

export interface GatewayBridge {
  getSnapshot: () => Promise<DashboardSnapshot>;
  start: () => Promise<DashboardSnapshot>;
  stop: () => Promise<DashboardSnapshot>;
  clearRegionPause: () => Promise<DashboardSnapshot>;
  updateConfig: (patch: Partial<GatewayConfig>) => Promise<DashboardSnapshot>;
  regenerateApiKey: () => Promise<DashboardSnapshot>;
  setCustomBackground: (dataUrl: string, palette: CustomThemePalette) => Promise<DashboardSnapshot>;
  clearCustomBackground: () => Promise<DashboardSnapshot>;
  getCustomBackgroundUrl: (version: number) => Promise<string | null>;

  addAccount: (label?: string) => Promise<{ account: Account; snapshot: DashboardSnapshot }>;
  renameAccount: (id: string, label: string) => Promise<DashboardSnapshot>;
  toggleAccount: (id: string, enabled: boolean) => Promise<DashboardSnapshot>;
  deleteAccount: (id: string) => Promise<DashboardSnapshot>;
  reorderAccount: (id: string, destination: number) => Promise<DashboardSnapshot>;
  clearCooldowns: (id: string) => Promise<DashboardSnapshot>;
  openLoginWindow: (id: string) => Promise<DashboardSnapshot>;
  openInspectWindow: (id: string) => Promise<boolean>;
  importCookies: (id: string, raw: string) => Promise<{ count: number; email: string; warning?: string; snapshot: DashboardSnapshot }>;
  refreshAccount: (id: string) => Promise<DashboardSnapshot>;

  getLogs: () => Promise<RuntimeLogEntry[]>;
  deleteLog: (id: string) => Promise<boolean>;
  clearLogs: () => Promise<boolean>;

  getInvocations: () => Promise<InvocationRecord[]>;
  deleteInvocation: (id: string) => Promise<boolean>;
  clearInvocations: () => Promise<boolean>;
  getCapture: (id: string) => Promise<CapturedTraffic | null>;

  setQuotaCap: (tier: AccountTier, upstreamModel: string, cap: ModelQuotaCap) => Promise<DashboardSnapshot>;
  getQuotaSummaries: (period: 'CURRENT' | 'PREVIOUS') => Promise<DashboardSnapshot['quotaSummaries']>;
  exportQuotaJson: () => Promise<string>;
  importQuotaJson: (raw: string) => Promise<{ count: number; snapshot: DashboardSnapshot }>;
  resetQuotaCaps: () => Promise<DashboardSnapshot>;

  // Taco Pot public sharing & multi-key quota APIs (optional in Electron personal mode)
  updatePublicAccess?: (patch: Partial<PublicAccessConfig>) => Promise<DashboardSnapshot>;
  detectSystemProxy?: () => Promise<{ proxyUrl: string | null }>;
  downloadCloudflared?: (proxyUrl?: string) => Promise<DashboardSnapshot>;
  startTunnel?: () => Promise<DashboardSnapshot>;
  stopTunnel?: () => Promise<DashboardSnapshot>;
  createShareKey?: (input: ShareKeyInput) => Promise<{ key: ShareKey; snapshot: DashboardSnapshot }>;
  batchCreateShareKeys?: (
    count: number,
    namePrefix: string,
    input: Omit<ShareKeyInput, 'name' | 'key'>,
  ) => Promise<{ keys: ShareKey[]; snapshot: DashboardSnapshot }>;
  fetchLotteryPrizes?: (
    adminUrl: string,
    adminToken: string,
  ) => Promise<{
    prizes: Array<{ id: string; name: string; modelTag: string; rarity: string; availableKeys: number }>;
  }>;
  pushKeysToLottery?: (payload: {
    adminUrl: string;
    adminToken: string;
    prizeId?: string;
    createPrize?: { name: string; modelTag: string; rarity: string; weight: number; description: string };
    keys: Array<{ key: string; label: string; quotaHint: string; apiBaseUrl: string; quotaUrl: string }>;
  }) => Promise<{
    prizeId: string;
    prizeName: string;
    imported: number;
    duplicates: number;
    invalid: number;
    availableKeys: number;
    prizes?: Array<{ id: string; name: string; modelTag: string; rarity: string; availableKeys: number }>;
  }>;
  pushKeysToLiveLottery?: (payload: {
    liveUrl: string;
    hostPassword: string;
    prizeName: string;
    prizeDesc: string;
    rewards: string[];
  }) => Promise<{
    ok: boolean;
    pack: { id: string; prizeName: string; prizeDesc: string; rewards: string[]; createdAt: number };
    pendingCount: number;
  }>;
  updateShareKey?: (id: string, patch: Partial<ShareKeyInput>) => Promise<DashboardSnapshot>;
  deleteShareKey?: (id: string) => Promise<DashboardSnapshot>;
  regenerateShareKey?: (id: string) => Promise<DashboardSnapshot>;
  resetShareKeyUsage?: (id: string, scope: 'TODAY' | 'ALL') => Promise<DashboardSnapshot>;
  adjustShareKeyQuota?: (
    id: string,
    delta: { addTotalRequests?: number; addTotalTokens?: number; addDailyRequests?: number; addDailyTokens?: number },
  ) => Promise<DashboardSnapshot>;
  purgeExpiredShareKeys?: () => Promise<{ removed: number; snapshot: DashboardSnapshot }>;
  getShareKeyLogs?: (id: string) => Promise<GuestRequestLogItem[]>;
  importSiblingAccounts?: () => Promise<{ imported: number; snapshot: DashboardSnapshot }>;

  // WorkBuddy upstream proxy integration APIs
  updateWorkBuddyConfig?: (patch: Partial<WorkBuddyConfig>) => Promise<DashboardSnapshot>;
  startWorkBuddy?: () => Promise<DashboardSnapshot>;
  stopWorkBuddy?: () => Promise<DashboardSnapshot>;
  refreshWorkBuddy?: () => Promise<DashboardSnapshot>;
  workBuddyStartLogin?: (realm: 'cn' | 'global') => Promise<WorkBuddyLoginStart>;
  workBuddyPollLogin?: (sessionId: string) => Promise<WorkBuddyLoginPoll>;
  workBuddyImportAuth?: (raw: string) => Promise<{ imported: number; nicknames: string[]; snapshot: DashboardSnapshot }>;
  workBuddyAccountAction?: (uid: string, action: 'disable' | 'enable' | 'revive' | 'delete') => Promise<DashboardSnapshot>;
  workBuddyRunCheckin?: () => Promise<{ ok: boolean; output: string; snapshot: DashboardSnapshot }>;

  copyText: (text: string) => Promise<boolean>;

  onSnapshotUpdate: (cb: (snapshot: DashboardSnapshot) => void) => () => void;
  onLogEntry: (cb: (entry: RuntimeLogEntry) => void) => () => void;
  onInvocationUpdate: (cb: (record: InvocationRecord) => void) => () => void;
  onConnectionChange?: (cb: (connected: boolean) => void) => () => void;
}

declare global {
  interface Window {
    gatewayApi: GatewayBridge;
  }
}
