import { app, safeStorage } from 'electron';
import fs from 'fs';
import path from 'path';
import { GatewayPreferences, InvocationRecord, ModelQuotaCap, QuotaUsageRecord } from '../shared/types';
import { defaultGatewayConfig, normalizeGatewayConfig } from '../gateway/stores';

const PREFS_ENC_FILE = 'preferences.enc';
const PREFS_PLAIN_FILE = 'preferences.json';
const QUOTAS_FILE = 'quotas.json';
const INVOCATIONS_FILE = 'invocations.json';

function dataDir(): string {
  const dir = path.join(app.getPath('userData'), 'gg-gateway-data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function loadPreferences(): GatewayPreferences {
  const dir = dataDir();
  const encPath = path.join(dir, PREFS_ENC_FILE);
  const plainPath = path.join(dir, PREFS_PLAIN_FILE);

  try {
    if (fs.existsSync(encPath) && safeStorage.isEncryptionAvailable()) {
      const buf = fs.readFileSync(encPath);
      const json = safeStorage.decryptString(buf);
      const parsed = JSON.parse(json) as Partial<GatewayPreferences>;
      return {
        config: normalizeGatewayConfig(parsed.config ?? {}),
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        regionPause: parsed.regionPause ?? null,
      };
    }
    if (fs.existsSync(plainPath)) {
      const json = fs.readFileSync(plainPath, 'utf8');
      const parsed = JSON.parse(json) as Partial<GatewayPreferences>;
      return {
        config: normalizeGatewayConfig(parsed.config ?? {}),
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        regionPause: parsed.regionPause ?? null,
      };
    }
  } catch {
    // fall through to defaults
  }

  return {
    config: defaultGatewayConfig(),
    accounts: [],
    regionPause: null,
  };
}

export function savePreferences(prefs: GatewayPreferences): void {
  const dir = dataDir();
  const encPath = path.join(dir, PREFS_ENC_FILE);
  const plainPath = path.join(dir, PREFS_PLAIN_FILE);
  const payload = JSON.stringify(prefs, null, 2);

  try {
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(payload);
      fs.writeFileSync(encPath, encrypted);
      if (fs.existsSync(plainPath)) fs.unlinkSync(plainPath);
    } else {
      fs.writeFileSync(plainPath, payload, 'utf8');
    }
  } catch {
    // best-effort fallback
    fs.writeFileSync(plainPath, payload, 'utf8');
  }
}

export interface PersistedQuotas {
  usageByDay: Record<string, Record<string, Record<string, QuotaUsageRecord>>>;
  caps: Record<string, Record<string, ModelQuotaCap>>;
}

export function loadQuotas(): PersistedQuotas {
  const file = path.join(dataDir(), QUOTAS_FILE);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        usageByDay: parsed.usageByDay ?? {},
        caps: parsed.caps ?? {},
      };
    }
  } catch {
    // ignore
  }
  return { usageByDay: {}, caps: {} };
}

export function saveQuotas(data: PersistedQuotas): void {
  const file = path.join(dataDir(), QUOTAS_FILE);
  try {
    fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  } catch {
    // ignore
  }
}

export function loadInvocations(): InvocationRecord[] {
  const file = path.join(dataDir(), INVOCATIONS_FILE);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore
  }
  return [];
}

export function saveInvocations(records: InvocationRecord[]): void {
  const dir = dataDir();
  const file = path.join(dir, INVOCATIONS_FILE);
  const tmp = path.join(dir, `${INVOCATIONS_FILE}.tmp`);
  const payload = JSON.stringify(records);
  try {
    fs.writeFileSync(tmp, payload, 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.writeFileSync(file, payload, 'utf8');
    } catch {
      // ignore
    }
  }
}

export function getWaaCacheDir(): string {
  const dir = path.join(dataDir(), 'waa-interpreters');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const CUSTOM_BG_EXTS = ['webp', 'jpg', 'jpeg', 'png', 'gif'] as const;
const CUSTOM_BG_MIME: Record<string, string> = {
  webp: 'image/webp',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

export function clearCustomBackgroundFile(): void {
  const dir = dataDir();
  for (const ext of CUSTOM_BG_EXTS) {
    const fp = path.join(dir, `custom-bg.${ext}`);
    try {
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    } catch {}
  }
}

export function saveCustomBackgroundFile(dataUrl: string): void {
  const m = /^data:image\/(png|jpe?g|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!m) throw new Error('仅支持 PNG / JPG / WebP / GIF 格式图片');
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
  if (buf.length === 0 || buf.length > 10 * 1024 * 1024) {
    throw new Error('背景图片大小需在 10 MB 以内');
  }
  clearCustomBackgroundFile();
  fs.writeFileSync(path.join(dataDir(), `custom-bg.${ext}`), buf);
}

export function loadCustomBackgroundDataUrl(): string | null {
  const dir = dataDir();
  for (const ext of CUSTOM_BG_EXTS) {
    const fp = path.join(dir, `custom-bg.${ext}`);
    if (fs.existsSync(fp)) {
      try {
        const b64 = fs.readFileSync(fp).toString('base64');
        return `data:${CUSTOM_BG_MIME[ext] || 'image/webp'};base64,${b64}`;
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function resolveResourcePath(filename: string): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'resources', filename),
    path.join(app.getAppPath(), 'resources', filename),
    path.join(process.cwd(), 'resources', filename),
  ];
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p;
  }
  return candidates[1];
}
