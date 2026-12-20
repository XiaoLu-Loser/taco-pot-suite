/**
 * 模块职责：渲染层通用格式化、时间与周期计算、模型排序与展示预设常量及剪贴板辅助函数。
 * 核心导出：TabKey, DASHBOARD_PREVIEW_MODELS, SHORT_TAG_BY_UPSTREAM, PRESET_MIN_TIER_BY_UPSTREAM,
 *          MODEL_SORT_PRIORITY, compareUiModelOrder, formatDuration, formatTime, localDayKey,
 *          formatDayHeading, activeCooldownCount, maskEmail, compactTokens, formatLivePacificCycle,
 *          copyWithToast, getErrorMessage
 */

import { Account, AccountTier } from '../../shared/types';

export type TabKey =
  | 'dashboard'
  | 'share'
  | 'workbuddy'
  | 'accounts'
  | 'models'
  | 'invocations'
  | 'logs'
  | 'settings';

export interface PreviewModelPreset {
  short: string;
  id: string;
  upstream: string;
  minimumTier: AccountTier | null;
  thinkingLevels: string[];
}

export const DASHBOARD_PREVIEW_MODELS: PreviewModelPreset[] = [
  { short: '4C', id: 'pg-gemini-4-carbon', upstream: 'gemini-4-carbon', minimumTier: 'ULTRA', thinkingLevels: ['LOW', 'MEDIUM', 'HIGH'] },
  { short: '4A', id: 'pg-gemini-4-argon', upstream: 'gemini-4-argon', minimumTier: null, thinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'] },
  { short: '4N', id: 'pg-gemini-4-neon', upstream: 'gemini-4-neon', minimumTier: 'PRO', thinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'] },
  { short: '4He', id: 'pg-gemini-helium', upstream: 'gemini-helium', minimumTier: null, thinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'] },
  { short: '4H', id: 'pg-gemini-4-hydrogen', upstream: 'gemini-4-hydrogen', minimumTier: null, thinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH'] },
  { short: '3.8F', id: 'pg-gemini-3.8-flash', upstream: 'gemini-3.8-flash', minimumTier: null, thinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'] },
  { short: '3.6F', id: 'pg-gemini-3.6-flash', upstream: 'gemini-3.6-flash', minimumTier: null, thinkingLevels: ['MINIMAL', 'LOW', 'MEDIUM', 'HIGH'] },
];

export const SHORT_TAG_BY_UPSTREAM: Record<string, string> = Object.fromEntries(
  DASHBOARD_PREVIEW_MODELS.map((p) => [p.upstream, p.short]),
);

export const PRESET_MIN_TIER_BY_UPSTREAM: Record<string, AccountTier | null> = {
  ...Object.fromEntries(DASHBOARD_PREVIEW_MODELS.map((p) => [p.upstream, p.minimumTier])),
  'gemini-3.1-pro-preview': 'PRO',
};

export const MODEL_SORT_PRIORITY = [
  'gemini-4-carbon',
  'gemini-4-argon',
  'gemini-4-neon',
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.1-pro-preview',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite',
];

export function compareUiModelOrder(aUpstream: string, bUpstream: string): number {
  const ia = MODEL_SORT_PRIORITY.indexOf(aUpstream);
  const ib = MODEL_SORT_PRIORITY.indexOf(bUpstream);
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return aUpstream.localeCompare(bUpstream);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return `${m}m ${rs}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
}

const WEEKDAYS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function localDayKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDayHeading(dayKey: string, nowTs = Date.now()): { badge: string | null; title: string } {
  const todayKey = localDayKey(nowTs);
  const yesterdayKey = localDayKey(nowTs - 86_400_000);
  const [y, m, d] = dayKey.split('-').map(Number);
  const dateObj = new Date(y, (m || 1) - 1, d || 1);
  const weekday = WEEKDAYS_ZH[dateObj.getDay()] ?? '';
  if (dayKey === todayKey) {
    return { badge: '今天', title: `${m}月${d}日 · ${weekday}` };
  }
  if (dayKey === yesterdayKey) {
    return { badge: '昨天', title: `${m}月${d}日 · ${weekday}` };
  }
  return { badge: null, title: `${dayKey} · ${weekday}` };
}

export function activeCooldownCount(acc: Account): number {
  const now = Date.now();
  return Object.values(acc.cooldowns || {}).filter((c) => c.until > now).length;
}

export function maskEmail(email: string): string {
  return email.replace(/[^@.]/g, '*');
}

export function compactTokens(count: number): string {
  if (count < 0) return '未知';
  if (count < 1000) return String(count);
  const units = ['K', 'M', 'B', 'T'];
  let scaled = count / 1000;
  let idx = 0;
  while (scaled >= 999.5 && idx < units.length - 1) {
    scaled /= 1000;
    idx++;
  }
  const str =
    scaled >= 100
      ? scaled.toFixed(0)
      : scaled >= 10
        ? scaled.toFixed(1).replace(/\.0$/, '')
        : scaled.toFixed(2).replace(/\.?0+$/, '');
  return `${str}${units[idx]}`;
}

export function formatLivePacificCycle(now: Date): { key: string; text: string } {
  const dateParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const key = `${dateParts.find((p) => p.type === 'year')?.value ?? '1970'}-${dateParts.find((p) => p.type === 'month')?.value ?? '01'}-${dateParts.find((p) => p.type === 'day')?.value ?? '01'}`;

  const ptParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const mo = ptParts.find((p) => p.type === 'month')?.value ?? '1';
  const da = ptParts.find((p) => p.type === 'day')?.value ?? '1';
  const h = Number(ptParts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const m = Number(ptParts.find((p) => p.type === 'minute')?.value ?? '0');
  const s = Number(ptParts.find((p) => p.type === 'second')?.value ?? '0');
  const pad = (n: number) => String(n).padStart(2, '0');

  const totalSecLeft = Math.max(0, 24 * 3600 - (h * 3600 + m * 60 + s));
  const rh = Math.floor(totalSecLeft / 3600);
  const rm = Math.floor((totalSecLeft % 3600) / 60);
  const rs = totalSecLeft % 60;
  const resetLabel =
    rh > 0
      ? `${rh} 小时 ${rm} 分 ${pad(rs)} 秒后重置`
      : rm > 0
        ? `${rm} 分 ${pad(rs)} 秒后重置`
        : `${rs} 秒后重置`;

  return {
    key,
    text: `太平洋时间 ${mo}/${da} ${pad(h)}:${pad(m)}:${pad(s)} · ${resetLabel}`,
  };
}

export async function copyWithToast(
  text: string,
  label: string,
  showToast: (msg: string) => void,
): Promise<void> {
  await window.gatewayApi.copyText(text);
  showToast(`已复制${label}`);
}

export function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
