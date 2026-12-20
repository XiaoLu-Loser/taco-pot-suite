/**
 * 模块职责：塔可小锅饭分饭模块的纯工具与预设常量（主力/附加模型清单、时间与额度格式化、
 *          一键复制接入文案与 frpc 模板生成、本地文件导出、发卡/编辑表单初始态构造函数）。
 * 核心导出：HERO_MODELS, EXTRA_MODELS, ALL_MODELS, TUNNEL_MODE_OPTIONS, DEFAULT_PUBLIC_ACCESS,
 *          QuickGenState, EditModalState, LotteryPrizeItem, fmtTokens, fmtBjtShort, fmtBjtDateHour,
 *          fmtRemainingTime, fmtDur, fmtKeyShort, parseIntLimit, parseWanToTokens, fmtWan,
 *          toDatetimeLocal, buildShareCopyText, buildFrpcTemplate, downloadTextFile,
 *          defaultQuickGen, defaultBatchModelQuotas, makeEditModal, computeExpiryAndReset
 */

import {
  PublicAccessConfig,
  ShareKeyMemberType,
  ShareKeyResetMode,
  ShareKeySummary,
  TunnelMode,
} from '../../shared/types';

export const HERO_MODELS = [
  { upstream: 'gemini-4-carbon', short: '4C', title: '4C · Carbon', presets: [25, 30, 50, 75], defaultQty: 30 },
  { upstream: 'gemini-4-neon', short: '4N', title: '4N · Neon', presets: [25, 30, 50, 75], defaultQty: 50 },
  { upstream: 'gemini-helium', short: '4He', title: '4He · Helium', presets: [25, 30, 50, 100], defaultQty: 50 },
  { upstream: 'gemini-4-hydrogen', short: '4H', title: '4H · Hydrogen', presets: [25, 30, 50, 100], defaultQty: 50 },
  { upstream: 'wb:*', short: 'WB', title: 'WB · WorkBuddy', presets: [25, 50, 100, 200], defaultQty: 50 },
] as const;

export const EXTRA_MODELS = [
  { upstream: 'gemini-3.8-flash', short: '3.8F', label: '3.8F · Flash' },
  { upstream: 'gemini-3.6-flash', short: '3.6F', label: '3.6F · Flash' },
  { upstream: 'gemini-3.1-pro-preview', short: '3.1P', label: '3.1P · Pro' },
  { upstream: 'gemini-3.5-flash-lite', short: '3.5FL', label: '3.5FL · Lite' },
  { upstream: 'gemini-3-flash-preview', short: '3F', label: '3F · Flash' },
  { upstream: 'gemini-3.1-flash-lite', short: '3.1FL', label: '3.1FL · Lite' },
] as const;

export const ALL_MODELS = [
  ...HERO_MODELS.map((m) => ({ upstream: m.upstream, short: m.short, label: m.title })),
  ...EXTRA_MODELS,
];

export const TUNNEL_MODE_OPTIONS: Array<{ value: TunnelMode; label: string; desc: string }> = [
  { value: 'CLOUDFLARE_QUICK', label: '免费公网 HTTPS', desc: '免注册一键生成' },
  { value: 'CLOUDFLARE_NAMED', label: '固定域名隧道', desc: 'CF Token 固定地址' },
  { value: 'CUSTOM_URL', label: '自定义域名 / FRP', desc: '自建反代 / 公网 IP' },
  { value: 'OFF', label: '关闭公网', desc: '仅本地 / 局域网' },
];

export const DEFAULT_PUBLIC_ACCESS: PublicAccessConfig = {
  mode: 'CLOUDFLARE_QUICK',
  customBaseUrl: '',
  cfToken: '',
  cfHostname: '',
  cfProtocol: 'http2',
  proxyUrl: '',
  allowAnyPublicHost: false,
  guestPortalEnabled: true,
  autoStartTunnel: false,
  modelAliases: {},
  antiTruncationEnabled: true,
  antiTruncationMaxRounds: 4,
  pseudoStreamEnabled: true,
};

export type ExpiryMode = 'DAILY_1600' | 'ONE_CYCLE' | '1D' | '7D' | '30D';

export interface QuickGenState {
  name: string;
  expiryMode: ExpiryMode;
  memberType: ShareKeyMemberType;
  maxConcurrency: string;
  boundAccountId: string;
  selectedModels: Record<string, boolean>;
  modelQuotas: Record<string, string>;
  allowAllModels: boolean;
  dailyRequestsGlobal: string;
  dailyTokensWan: string;
  rpmLimit: string;
  refundOnUpstreamError: boolean;
  allowSubShare: boolean;
  showMoreOptions: boolean;
}

export interface EditModalState {
  id: string;
  name: string;
  note: string;
  enabled: boolean;
  memberType: ShareKeyMemberType;
  cycleReset: ShareKeyResetMode;
  expiresAtStr: string;
  maxConcurrency: string;
  boundAccountId: string;
  dailyRequests: string;
  totalRequests: string;
  dailyTokensWan: string;
  totalTokensWan: string;
  rpmLimit: string;
  refundOnUpstreamError: boolean;
  allowSubShare: boolean;
  allowAllModels: boolean;
  allowedModels: string[];
  modelQuotas: Record<string, string>;
}

export interface LotteryPrizeItem {
  id: string;
  name: string;
  modelTag: string;
  rarity: string;
  availableKeys: number;
}

export function fmtTokens(n: number | null | undefined): string {
  if (n == null || n < 0) return '-';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 1 : 2).replace(/\.?0+$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(n);
}

export function fmtBjtShort(ts: number): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ts));
    const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
    const hh = g('hour') === '24' ? '00' : g('hour');
    return `${g('month')}-${g('day')} ${hh}:${g('minute')}:${g('second')}`;
  } catch {
    return '';
  }
}

export function fmtBjtDateHour(ts: number): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date(ts));
    const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
    const hh = g('hour') === '24' ? '00' : g('hour');
    return `${g('year')}-${g('month')}-${g('day')} ${hh}:${g('minute')}`;
  } catch {
    return '';
  }
}

export function fmtRemainingTime(expiresAt: number): string {
  const diff = expiresAt - Date.now();
  if (diff <= 0) return '已到期';
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `约 ${Math.max(1, mins)}m 后到期`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 48) return `约 ${hrs}h ${mins % 60}m 后到期`;
  return `约 ${Math.floor(hrs / 24)} 天后到期`;
}

export function fmtDur(ms: number): string {
  if (!ms || ms < 1000) return `${ms || 0}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function fmtKeyShort(key: string): string {
  if (key.length <= 16) return key;
  return `${key.slice(0, 10)}…${key.slice(-6)}`;
}

export function parseIntLimit(raw: string): number {
  const s = raw.trim();
  if (!s) return -1;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return -1;
  return Math.floor(n);
}

export function parseWanToTokens(raw: string): number {
  const s = raw.trim();
  if (!s) return -1;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return -1;
  return Math.round(n * 10_000);
}

export function fmtWan(tokens: number): string {
  if (tokens < 0) return '';
  return String(Math.round((tokens / 10_000) * 100) / 100);
}

export function toDatetimeLocal(ts: number): string {
  const d = new Date(ts);
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function computeExpiryAndReset(
  expiryMode: ExpiryMode,
  cycleEndAt?: number,
): { cycleReset: ShareKeyResetMode; expiresAt: number | null } {
  const now = Date.now();
  if (expiryMode === 'ONE_CYCLE') {
    return { cycleReset: 'ONE_CYCLE', expiresAt: cycleEndAt ?? null };
  }
  if (expiryMode === '1D') {
    return { cycleReset: 'DAILY_1600', expiresAt: now + 86_400_000 };
  }
  if (expiryMode === '7D') {
    return { cycleReset: 'DAILY_1600', expiresAt: now + 7 * 86_400_000 };
  }
  if (expiryMode === '30D') {
    return { cycleReset: 'DAILY_1600', expiresAt: now + 30 * 86_400_000 };
  }
  return { cycleReset: 'DAILY_1600', expiresAt: null };
}

export function buildShareCopyText(
  k: ShareKeySummary,
  publicUrl: string | null,
  fallbackBaseUrl: string,
  modelAliases?: Record<string, string>,
): string {
  const base = (publicUrl || fallbackBaseUrl).replace(/\/+$/, '');
  const quotaUrl = `${base}/q?k=${encodeURIComponent(k.key)}`;
  const modelParts: string[] = [];
  const customNames: string[] = [];
  const handled = new Set<string>();
  const resolveTag = (up: string, fallbackShort: string) => {
    const custom = modelAliases?.[up]?.trim();
    if (custom) {
      customNames.push(custom);
      return `${fallbackShort}(${custom})`;
    }
    return fallbackShort;
  };
  for (const m of ALL_MODELS) {
    handled.add(m.upstream);
    const rule = k.modelLimits?.[m.upstream];
    if (rule && (rule.dailyRequests >= 0 || rule.totalRequests >= 0)) {
      const cap = rule.dailyRequests >= 0 ? rule.dailyRequests : rule.totalRequests;
      modelParts.push(`${resolveTag(m.upstream, m.short)} ${cap}次`);
    } else if (k.allowedModels.includes(m.upstream) && modelAliases?.[m.upstream]?.trim()) {
      customNames.push(modelAliases[m.upstream].trim());
    }
  }
  for (const [mKey, rule] of Object.entries(k.modelLimits || {})) {
    if (handled.has(mKey)) continue;
    if (rule && (rule.dailyRequests >= 0 || rule.totalRequests >= 0)) {
      const cap = rule.dailyRequests >= 0 ? rule.dailyRequests : rule.totalRequests;
      const custom = modelAliases?.[mKey]?.trim();
      if (custom) customNames.push(custom);
      modelParts.push(`${custom || mKey} ${cap}次`);
    }
  }
  const extraAllowed = k.allowedModels.filter((m) => !handled.has(m) && !k.modelLimits?.[m]);
  if (extraAllowed.length > 0) {
    modelParts.push(`WorkBuddy(${extraAllowed.length}模型)`);
  }
  const quotaLine =
    modelParts.length > 0
      ? modelParts.join(' · ')
      : k.dailyRequests >= 0
        ? `每日 ${k.dailyRequests} 次${k.dailyTokens >= 0 ? ` / ${fmtTokens(k.dailyTokens)} Token` : ''}`
        : k.totalRequests >= 0
          ? `累计 ${k.totalRequests} 次`
          : '不限次数';

  const uniqCustom = [...new Set(customNames)];
  const lines = [
    `🌮 塔可小锅饭 · 专属接入文案`,
    `• 备注：${k.name}${k.note ? `（${k.note}）` : ''}`,
    `• OpenAI 地址：${base}/v1`,
    `• Gemini 地址：${base}`,
    `• 专属 Key：${k.key}`,
    ...(uniqCustom.length > 0 ? [`• 专属模型名：${uniqCustom.join(' / ')}`] : []),
    `• 分配额度：${quotaLine}${k.maxConcurrency > 0 ? `（并发上限 ${k.maxConcurrency}）` : ''}`,
    `• 刷新/到期：${k.expiresAt ? `${fmtBjtDateHour(k.expiresAt)} BJT 到期` : '每日 16:00 BJT 自动刷新'}`,
    `• 查余量与报错日志：${quotaUrl}`,
  ];
  return lines.join('\n');
}

export function buildFrpcTemplate(port: number, customBaseUrl: string): string {
  const domain = customBaseUrl
    ? customBaseUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
    : 'api.example.com';
  return `# 塔可小锅饭 frpc.toml 参考配置\nserverAddr = "你的VPS公网IP"\nserverPort = 7000\nauth.token = "你的FRP令牌"\n\n[[proxies]]\nname = "taco-pot-api"\ntype = "http"\nlocalIP = "127.0.0.1"\nlocalPort = ${port}\ncustomDomains = ["${domain}"]\n`;
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function defaultQuickGen(): QuickGenState {
  return {
    name: '',
    expiryMode: 'DAILY_1600',
    memberType: 'REGULAR',
    maxConcurrency: '1',
    boundAccountId: '',
    selectedModels: {
      'gemini-4-carbon': true,
      'gemini-4-neon': false,
      'gemini-helium': false,
      'gemini-4-hydrogen': false,
      'wb:*': false,
    },
    modelQuotas: {
      'gemini-4-carbon': '30',
      'gemini-4-neon': '50',
      'gemini-helium': '50',
      'gemini-4-hydrogen': '50',
      'wb:*': '50',
      'gemini-3.8-flash': '50',
      'gemini-3.6-flash': '50',
      'gemini-3.1-pro-preview': '30',
      'gemini-3.5-flash-lite': '80',
      'gemini-3-flash-preview': '50',
      'gemini-3.1-flash-lite': '80',
    },
    allowAllModels: false,
    dailyRequestsGlobal: '',
    dailyTokensWan: '',
    rpmLimit: '',
    refundOnUpstreamError: false,
    allowSubShare: false,
    showMoreOptions: false,
  };
}

export function defaultBatchModelQuotas(): Record<string, string> {
  return {
    'gemini-4-carbon': '20',
    'gemini-4-neon': '30',
    'gemini-helium': '50',
    'gemini-4-hydrogen': '50',
    'wb:*': '50',
    'gemini-3.8-flash': '50',
    'gemini-3.6-flash': '50',
    'gemini-3.1-pro-preview': '30',
    'gemini-3.5-flash-lite': '80',
    'gemini-3-flash-preview': '50',
    'gemini-3.1-flash-lite': '80',
  };
}

export function makeEditModal(k: ShareKeySummary, extraModelIds: string[] = []): EditModalState {
  const mq: Record<string, string> = {};
  for (const m of ALL_MODELS) {
    const r = k.modelLimits?.[m.upstream];
    mq[m.upstream] = r && r.dailyRequests >= 0 ? String(r.dailyRequests) : '';
  }
  for (const id of [...extraModelIds, ...k.allowedModels, ...Object.keys(k.modelLimits || {})]) {
    if (id in mq) continue;
    const r = k.modelLimits?.[id];
    mq[id] = r && r.dailyRequests >= 0 ? String(r.dailyRequests) : '';
  }
  return {
    id: k.id,
    name: k.name,
    note: k.note,
    enabled: k.enabled,
    memberType: k.memberType ?? 'REGULAR',
    cycleReset: k.cycleReset,
    expiresAtStr: k.expiresAt ? toDatetimeLocal(k.expiresAt) : '',
    maxConcurrency: k.maxConcurrency > 0 ? String(k.maxConcurrency) : '',
    boundAccountId: k.boundAccountId || '',
    dailyRequests: k.dailyRequests >= 0 ? String(k.dailyRequests) : '',
    totalRequests: k.totalRequests >= 0 ? String(k.totalRequests) : '',
    dailyTokensWan: fmtWan(k.dailyTokens),
    totalTokensWan: fmtWan(k.totalTokens),
    rpmLimit: k.rpmLimit > 0 ? String(k.rpmLimit) : '',
    refundOnUpstreamError: false,
    allowSubShare: k.allowSubShare,
    allowAllModels: k.allowedModels.length === 0,
    allowedModels: [...k.allowedModels],
    modelQuotas: mq,
  };
}
