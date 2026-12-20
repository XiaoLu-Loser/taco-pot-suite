/**
 * 模块职责：Lite 服务端本地持久化与系统环境探测工具（原子 JSON 读写、偏好/饭票/额度/调用记录持久化、
 *          自定义背景图文件管理、同级旧版账号配置检测导入、Windows 系统代理探测与崩溃日志记录）。
 * 核心导出：resolveLitePaths, writeJsonAtomic, appendCrashLog, loadPrefs, savePrefs, loadShareKeys, saveShareKeys,
 *          loadQuotas, saveQuotas, loadInvocations, saveInvocations, findSiblingImportSource,
 *          copyLightweightProfileCookies, detectWindowsSystemProxy, findCustomBgFile, clearCustomBgFiles,
 *          saveCustomBgDataUrl, resolveThemeAccent
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  GatewayConfig,
  GatewayPreferences,
  InvocationRecord,
  ModelQuotaCap,
  QuotaUsageRecord,
  ShareKey,
} from '../shared/types';
import {
  defaultGatewayConfig,
  normalizeGatewayConfig,
  normalizePublicAccessConfig,
} from '../gateway/stores';

export interface LitePaths {
  rootDir: string;
  webDir: string;
  resourcesDir: string;
  dataDir: string;
  prefsFile: string;
  quotasFile: string;
  invocationsFile: string;
  shareKeysFile: string;
  runtimeErrLog: string;
}

export interface PersistedQuotaData {
  usageByDay: Record<string, Record<string, Record<string, QuotaUsageRecord>>>;
  caps: Record<string, Record<string, ModelQuotaCap>>;
}

export interface SiblingImportSource {
  path: string;
  dataDir: string;
  accountCount: number;
}

const CUSTOM_BG_EXTS = ['webp', 'jpg', 'jpeg', 'png', 'gif'] as const;

export function resolveLitePaths(rootDir: string): LitePaths {
  const dataDir = path.join(rootDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const webDir = fs.existsSync(path.join(rootDir, 'web'))
    ? path.join(rootDir, 'web')
    : path.join(rootDir, 'dist/renderer');
  return {
    rootDir,
    webDir,
    resourcesDir: path.join(rootDir, 'resources'),
    dataDir,
    prefsFile: path.join(dataDir, 'preferences.json'),
    quotasFile: path.join(dataDir, 'quotas.json'),
    invocationsFile: path.join(dataDir, 'invocations.json'),
    shareKeysFile: path.join(dataDir, 'share-keys.json'),
    runtimeErrLog: path.join(dataDir, 'runtime-error.log'),
  };
}

export function findCustomBgFile(dataDir: string): string | null {
  for (const ext of CUSTOM_BG_EXTS) {
    const p = path.join(dataDir, `custom-bg.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

export function clearCustomBgFiles(dataDir: string): void {
  for (const ext of CUSTOM_BG_EXTS) {
    const p = path.join(dataDir, `custom-bg.${ext}`);
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function saveCustomBgDataUrl(dataDir: string, dataUrl: string): void {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) throw new Error('仅支持 PNG / JPG / WebP / GIF 格式图片');
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
    throw new Error('背景图片大小需在 10 MB 以内');
  }
  clearCustomBgFiles(dataDir);
  fs.writeFileSync(path.join(dataDir, `custom-bg.${ext}`), buf);
}

export function resolveThemeAccent(cfg: GatewayConfig): { accent: string; isDark: boolean } {
  switch (cfg.appearance) {
    case 'MIKU':
      return { accent: '#39c5bb', isDark: false };
    case 'WATERCOLOR':
      return { accent: '#7c6fd6', isDark: false };
    case 'PHANTOM_BLADE':
      return { accent: '#ef3340', isDark: true };
    case 'LIGHT':
      return { accent: '#2563eb', isDark: false };
    case 'CUSTOM':
      return {
        accent: cfg.customBgPalette?.accent || '#60a5fa',
        isDark: cfg.customBgPalette?.isDark ?? true,
      };
    default:
      return { accent: '#60a5fa', isDark: true };
  }
}

export function appendCrashLog(runtimeErrLog: string, kind: string, err: unknown): void {
  try {
    const detail = err instanceof Error ? err.stack || err.message : String(err);
    const line = `[${new Date().toISOString()}] [${kind}] ${detail}\n`;
    if (fs.existsSync(runtimeErrLog) && fs.statSync(runtimeErrLog).size > 512 * 1024) {
      fs.writeFileSync(runtimeErrLog, line, 'utf8');
    } else {
      fs.appendFileSync(runtimeErrLog, line, 'utf8');
    }
  } catch {
    // ignore disk log errors
  }
}

export function writeJsonAtomic(filePath: string, payload: string): void {
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, payload, 'utf8');
    } catch {
      // ignore disk write errors
    }
  }
}

export function loadPrefs(
  prefsFile: string,
  isTacoPot: boolean,
  defaultEditionPort: number,
): GatewayPreferences {
  try {
    if (fs.existsSync(prefsFile)) {
      const parsed = JSON.parse(fs.readFileSync(prefsFile, 'utf8'));
      return {
        config: normalizeGatewayConfig(parsed.config ?? {}),
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        regionPause: parsed.regionPause ?? null,
      };
    }
  } catch {
    // fallback to defaults
  }
  const defaults = defaultGatewayConfig();
  if (isTacoPot) {
    defaults.port = defaultEditionPort;
    defaults.publicAccess = normalizePublicAccessConfig({
      mode: 'CLOUDFLARE_QUICK',
      guestPortalEnabled: true,
    });
  }
  return { config: defaults, accounts: [], regionPause: null };
}

export function savePrefs(prefsFile: string, prefs: GatewayPreferences): void {
  writeJsonAtomic(prefsFile, JSON.stringify(prefs, null, 2));
}

export function loadShareKeys(shareKeysFile: string): ShareKey[] {
  try {
    if (fs.existsSync(shareKeysFile)) {
      const parsed = JSON.parse(fs.readFileSync(shareKeysFile, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // fallback to empty
  }
  return [];
}

export function saveShareKeys(shareKeysFile: string, keys: ShareKey[]): void {
  writeJsonAtomic(shareKeysFile, JSON.stringify(keys, null, 2));
}

export function loadQuotas(quotasFile: string): PersistedQuotaData {
  try {
    if (fs.existsSync(quotasFile)) {
      const parsed = JSON.parse(fs.readFileSync(quotasFile, 'utf8'));
      return {
        usageByDay: parsed?.usageByDay && typeof parsed.usageByDay === 'object' ? parsed.usageByDay : {},
        caps: parsed?.caps && typeof parsed.caps === 'object' ? parsed.caps : {},
      };
    }
  } catch {
    // fallback to empty
  }
  return { usageByDay: {}, caps: {} };
}

export function saveQuotas(quotasFile: string, data: PersistedQuotaData): void {
  writeJsonAtomic(quotasFile, JSON.stringify(data));
}

export function loadInvocations(invocationsFile: string): InvocationRecord[] {
  try {
    if (fs.existsSync(invocationsFile)) {
      const parsed = JSON.parse(fs.readFileSync(invocationsFile, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // fallback to empty
  }
  return [];
}

export function saveInvocations(invocationsFile: string, records: InvocationRecord[]): void {
  writeJsonAtomic(invocationsFile, JSON.stringify(records));
}

export function findSiblingImportSource(rootDir: string, prefsFile: string): SiblingImportSource | null {
  const candidates = [
    path.resolve(rootDir, '..', '直接打开版', 'data', 'preferences.json'),
    path.resolve(rootDir, '发布版', '直接打开版', 'data', 'preferences.json'),
  ];
  for (const p of candidates) {
    if (path.resolve(p) === path.resolve(prefsFile)) continue;
    try {
      if (!fs.existsSync(p)) continue;
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      const accs: Array<{ signedIn?: boolean }> = Array.isArray(parsed?.accounts) ? parsed.accounts : [];
      const signedInCount = accs.filter((a) => a && a.signedIn).length;
      if (signedInCount > 0) {
        return { path: p, dataDir: path.dirname(p), accountCount: signedInCount };
      }
    } catch {
      // ignore invalid sibling config
    }
  }
  return null;
}

export function copyLightweightProfileCookies(srcProfileDir: string, dstProfileDir: string): void {
  if (!fs.existsSync(srcProfileDir)) return;
  try {
    fs.mkdirSync(dstProfileDir, { recursive: true });
    const filesToCopy = [
      'Local State',
      path.join('Default', 'Preferences'),
      path.join('Default', 'Network', 'Cookies'),
      path.join('Default', 'Network', 'Cookies-journal'),
    ];
    for (const rel of filesToCopy) {
      const src = path.join(srcProfileDir, rel);
      if (!fs.existsSync(src)) continue;
      const dst = path.join(dstProfileDir, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      try {
        fs.copyFileSync(src, dst);
      } catch {
        // ignore locked or missing cookie file
      }
    }
  } catch {
    // ignore profile copy error
  }
}

export function detectWindowsSystemProxy(): string | null {
  if (process.platform !== 'win32') return process.env.HTTPS_PROXY || process.env.HTTP_PROXY || null;
  try {
    const out = execFileSync(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', timeout: 2500, windowsHide: true },
    );
    const enabled = /ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(out);
    if (!enabled) return null;
    const m = /ProxyServer\s+REG_SZ\s+([^\r\n]+)/i.exec(out);
    if (!m) return null;
    let raw = m[1].trim();
    if (!raw) return null;
    if (raw.includes('=')) {
      const parts = raw.split(';');
      const httpsPart = parts.find((p) => p.toLowerCase().startsWith('https='));
      const httpPart = parts.find((p) => p.toLowerCase().startsWith('http='));
      raw = (httpsPart || httpPart || parts[0]).split('=').slice(1).join('=').trim();
    }
    if (!raw) return null;
    return /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  } catch {
    return null;
  }
}
