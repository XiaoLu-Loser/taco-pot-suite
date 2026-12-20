import { ChildProcess, spawn } from 'child_process';
import crypto from 'crypto';
import { EventEmitter } from 'events';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import tls from 'tls';
import {
  WorkBuddyAccountStatus,
  WorkBuddyConfig,
  WorkBuddyLoginPoll,
  WorkBuddyLoginStart,
  WorkBuddyModelInfo,
  WorkBuddyPhase,
  WorkBuddyStatus,
} from '../shared/types';
import { RuntimeLogStore } from '../gateway/stores';

const LOGIN_UA = 'CLI/2.63.2 CodeBuddy/2.63.2';
const LOGIN_TTL_MS = 5 * 60 * 1000;

interface LoginSession {
  id: string;
  realm: 'cn' | 'global';
  baseUrl: string;
  origin: string;
  state: string;
  authUrl: string;
  proxyUrl: string;
  createdAt: number;
  expiresAt: number;
  completed?: { uid: string; nickname: string; realm: string };
}

export interface WorkBuddyGatewayBridge {
  isEnabled: () => boolean;
  listModels: () => WorkBuddyModelInfo[];
  resolveModel: (requestedId: string) => { upstreamId: string; displayId: string; canonicalId: string } | null;
  openChatCompletion: (
    bodyJson: Record<string, any>,
    upstreamId: string,
    signal: AbortSignal,
  ) => Promise<{ status: number; contentType: string; res: http.IncomingMessage }>;
}

function sanitizeUidForFilename(uid: string): string {
  const cleaned = uid.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || `acct_${crypto.randomBytes(4).toString('hex')}`;
}

interface NormalizedWorkBuddyAuth {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  domain: string;
  realm: 'cn' | 'global';
  uid: string;
  enterpriseId: string;
  nickname: string;
  proxy?: string;
  deviceToken?: string;
  weight?: number;
}

function extractWorkBuddyAuthFields(item: any, fallbackUid = ''): NormalizedWorkBuddyAuth | null {
  if (!item || typeof item !== 'object') return null;
  const authObj = item.auth && typeof item.auth === 'object' ? item.auth : item;
  const acctObj = item.account && typeof item.account === 'object' ? item.account : item;

  const accessToken = String(authObj.accessToken || authObj.access_token || item.accessToken || item.access_token || '').trim();
  const refreshToken = String(authObj.refreshToken || authObj.refresh_token || item.refreshToken || item.refresh_token || '').trim();
  if (!accessToken && !refreshToken) return null;

  const uid = String(acctObj.uid || acctObj.UID || item.uid || item.UID || fallbackUid || '').trim();
  const finalUid = uid || `wb_${crypto.randomBytes(4).toString('hex')}`;
  const domain = String(authObj.domain || authObj.Domain || item.domain || item.Domain || '').trim();
  const rawRealm = String(authObj.realm || authObj.Realm || item.realm || item.Realm || '').trim().toLowerCase();
  const realm: 'cn' | 'global' = rawRealm === 'global' || domain.toLowerCase().includes('workbuddy.ai') ? 'global' : 'cn';
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresIn = Math.max(0, Math.floor(Number(authObj.expiresIn ?? authObj.expires_in ?? item.expiresIn ?? item.expires_in ?? 0) || 0));
  let expiresAt = Math.floor(Number(authObj.expiresAt ?? authObj.expires_at ?? item.expiresAt ?? item.expires_at ?? 0) || 0);
  if (expiresAt > 1e12) expiresAt = Math.floor(expiresAt / 1000);
  if (expiresAt <= 0 && expiresIn > 0) expiresAt = nowSec + expiresIn;

  const enterpriseId = String(
    acctObj.enterpriseId || acctObj.enterprise_id || item.enterpriseId || item.enterprise_id || '',
  ).trim();
  const nickname = String(acctObj.nickname || acctObj.Nickname || item.nickname || item.Nickname || finalUid).trim();
  const proxy = typeof item.proxy === 'string' && item.proxy.trim() ? item.proxy.trim() : undefined;
  const deviceToken = typeof item.device_token === 'string' && item.device_token.trim() ? item.device_token.trim() : undefined;
  const weightRaw = Number(item.weight);
  const weight = Number.isFinite(weightRaw) && weightRaw > 0 ? weightRaw : undefined;

  return {
    accessToken,
    refreshToken,
    expiresAt,
    domain,
    realm,
    uid: finalUid,
    enterpriseId,
    nickname,
    proxy,
    deviceToken,
    weight,
  };
}

/**
 * Formats WorkBuddy credentials into the exact nested camelCase JSON schema
 * parsed and written back by upstream workbuddy2api/internal/auth/auth.go.
 */
function buildWorkBuddyAuthDoc(fields: NormalizedWorkBuddyAuth): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    auth: {
      accessToken: fields.accessToken,
      refreshToken: fields.refreshToken,
      expiresAt: fields.expiresAt,
      domain: fields.domain,
      realm: fields.realm,
    },
    account: {
      uid: fields.uid,
      enterpriseId: fields.enterpriseId,
      nickname: fields.nickname,
    },
  };
  if (fields.proxy) doc.proxy = fields.proxy;
  if (fields.deviceToken) doc.device_token = fields.deviceToken;
  if (fields.weight && fields.weight > 0) doc.weight = fields.weight;
  return doc;
}

function writeFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    fs.writeFileSync(filePath, content, 'utf8');
  }
}

function httpJsonRequest(
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    proxyUrl?: string;
  } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string; json: any }> {
  const method = options.method || 'GET';
  const timeoutMs = options.timeoutMs ?? 15_000;
  const headers: Record<string, string> = { ...(options.headers || {}) };
  const bodyBuf = options.body !== undefined ? Buffer.from(options.body, 'utf8') : null;
  if (bodyBuf && !headers['Content-Length'] && !headers['content-length']) {
    headers['Content-Length'] = String(bodyBuf.length);
  }

  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const isHttps = target.protocol === 'https:';
    const isLoopback = target.hostname === '127.0.0.1' || target.hostname === 'localhost' || target.hostname === '::1';
    const proxyUrl = !isLoopback && options.proxyUrl ? options.proxyUrl.trim() : '';

    const handleRes = (res: http.IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any = null;
        try {
          json = text.trim() ? JSON.parse(text) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
      res.on('error', reject);
    };

    if (proxyUrl && /^https?:\/\//i.test(proxyUrl) && isHttps) {
      const proxy = new URL(proxyUrl);
      const connectReq = http.request({
        host: proxy.hostname,
        port: Number(proxy.port || 80),
        method: 'CONNECT',
        path: `${target.hostname}:${target.port || 443}`,
        timeout: timeoutMs,
      });
      connectReq.on('connect', (proxyRes, socket) => {
        if (proxyRes.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`代理 CONNECT 失败：HTTP ${proxyRes.statusCode}`));
          return;
        }
        const req = https.request(
          {
            host: target.hostname,
            port: Number(target.port || 443),
            path: `${target.pathname}${target.search}`,
            method,
            headers,
            timeout: timeoutMs,
            createConnection: () => tls.connect({ socket, servername: target.hostname }),
          },
          handleRes,
        );
        req.on('timeout', () => req.destroy(new Error('请求超时')));
        req.on('error', reject);
        if (bodyBuf) req.write(bodyBuf);
        req.end();
      });
      connectReq.on('timeout', () => connectReq.destroy(new Error('连接代理超时')));
      connectReq.on('error', reject);
      connectReq.end();
      return;
    }

    const mod = isHttps ? https : http;
    const req = mod.request(
      {
        hostname: target.hostname,
        port: Number(target.port || (isHttps ? 443 : 80)),
        path: `${target.pathname}${target.search}`,
        method,
        headers,
        timeout: timeoutMs,
      },
      handleRes,
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function openExternalUrl(url: string): void {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd', ['/c', 'start', '', url], {
        windowsHide: true,
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', () => {});
      child.unref();
    } else if (process.platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
      const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
      child.on('error', () => {});
      child.unref();
    }
  } catch {
    // ignore browser launch errors; user can still click/copy authUrl in UI
  }
}

export class WorkBuddyManager extends EventEmitter {
  private proc: ChildProcess | null = null;
  private phase: WorkBuddyPhase = 'STOPPED';
  private activeBaseUrl: string | null = null;
  private activeApiKey = '';
  private activeMode: WorkBuddyConfig['mode'] = 'MANAGED';
  private error: string | null = null;
  private startedAt: number | null = null;
  private lastSyncedAt: number | null = null;
  private generation = 0;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private logLines: string[] = [];

  private totalAccounts = 0;
  private healthyAccounts = 0;
  private coolingAccounts = 0;
  private disabledAccounts = 0;
  private inFlightFull = 0;
  private stickySessions = 0;
  private realmServable = { cn: false, global: false };
  private accounts: WorkBuddyAccountStatus[] = [];
  private models: WorkBuddyModelInfo[] = [];

  private loginSessions = new Map<string, LoginSession>();

  readonly wbDataDir: string;
  readonly authDir: string;
  readonly stateFile: string;
  readonly configFile: string;

  constructor(
    private readonly rootDir: string,
    private readonly dataDir: string,
    private readonly logs: RuntimeLogStore,
  ) {
    super();
    this.wbDataDir = path.join(this.dataDir, 'workbuddy');
    this.authDir = path.join(this.wbDataDir, 'auths');
    this.stateFile = path.join(this.wbDataDir, 'state.json');
    this.configFile = path.join(this.wbDataDir, 'config.json');
    fs.mkdirSync(this.authDir, { recursive: true });
    this.migrateLegacyAuthFiles();
  }

  /**
   * Auto-migrates any legacy snake_case auth files (access_token) in authDir
   * to upstream workbuddy2api's nested camelCase schema (auth.accessToken + account.uid).
   */
  migrateLegacyAuthFiles(): number {
    let migrated = 0;
    try {
      if (!fs.existsSync(this.authDir)) return 0;
      const files = fs.readdirSync(this.authDir).filter((f) => /^workbuddy.*\.json$/i.test(f));
      for (const fileName of files) {
        const full = path.join(this.authDir, fileName);
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          const hasValidNested =
            parsed?.auth && typeof parsed.auth.accessToken === 'string' && parsed.auth.accessToken.trim().length > 0;
          const hasValidFlatCamel = typeof parsed?.accessToken === 'string' && parsed.accessToken.trim().length > 0;
          if (hasValidNested || hasValidFlatCamel) continue;
          const fallbackUid = fileName.replace(/^workbuddy[-_]?/i, '').replace(/\.json$/i, '');
          const fields = extractWorkBuddyAuthFields(parsed, fallbackUid);
          if (!fields || !fields.accessToken) continue;
          writeFileAtomic(full, JSON.stringify(buildWorkBuddyAuthDoc(fields), null, 2));
          migrated++;
        } catch {
          // ignore malformed files
        }
      }
      if (migrated > 0) {
        this.logs.log('WorkBuddy', `已自动修复 ${migrated} 个 WorkBuddy 凭证文件格式以兼容引擎热加载`);
      }
    } catch {
      // ignore fs errors
    }
    return migrated;
  }

  private scheduleHotReloadRefreshes(cfg: WorkBuddyConfig): void {
    // workbuddy2api watches auths/ every 5s; poll promptly across that window
    for (const delayMs of [1200, 3200, 5800]) {
      const t = setTimeout(() => {
        void this.refresh(cfg).catch(() => {});
      }, delayMs);
      t.unref?.();
    }
  }

  private pushLog(line: string): void {
    const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!clean) return;
    this.logLines.push(clean);
    if (this.logLines.length > 60) {
      this.logLines.splice(0, this.logLines.length - 60);
    }
    this.emit('change');
  }

  findBinary(name: 'workbuddy2api' | 'workbuddy-signin'): string | null {
    const binName = process.platform === 'win32' ? `${name}.exe` : name;
    const candidates = [
      path.join(this.rootDir, 'runtime', binName),
      path.join(this.dataDir, 'bin', binName),
      path.join(this.rootDir, binName),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        try {
          if (fs.statSync(c).size > 500_000) return c;
        } catch {}
      }
    }
    return null;
  }

  private scanLocalAuthFiles(): Map<string, { fileName: string; uid: string; nickname: string; realm: string }> {
    const map = new Map<string, { fileName: string; uid: string; nickname: string; realm: string }>();
    try {
      if (!fs.existsSync(this.authDir)) return map;
      const files = fs.readdirSync(this.authDir).filter((f) => /^workbuddy.*\.json$/i.test(f));
      for (const fileName of files) {
        const full = path.join(this.authDir, fileName);
        try {
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
          const fallbackUid = fileName.replace(/^workbuddy[-_]?/i, '').replace(/\.json$/i, '');
          const fields = extractWorkBuddyAuthFields(parsed, fallbackUid);
          if (fields && fields.uid) {
            map.set(fields.uid, {
              fileName,
              uid: fields.uid,
              nickname: fields.nickname || fields.uid,
              realm: fields.realm,
            });
          }
        } catch {
          // ignore malformed file
        }
      }
    } catch {
      // ignore fs error
    }
    return map;
  }

  status(cfg: WorkBuddyConfig): WorkBuddyStatus {
    const binPath = this.findBinary('workbuddy2api');
    const signinPath = this.findBinary('workbuddy-signin');
    const localFiles = this.scanLocalAuthFiles();

    let accounts = this.accounts;
    let totalAccounts = this.totalAccounts;
    if (this.phase !== 'RUNNING' && cfg.mode === 'MANAGED') {
      accounts = [...localFiles.values()].map((f) => ({
        uid: f.uid,
        realm: f.realm,
        nickname: f.nickname,
        credits: 0,
        cooling: false,
        coolKind: '',
        coolRemainingSec: 0,
        reason: '',
        disabled: false,
        disabledReason: '',
        manualDisabled: false,
        manualReason: '',
        successCount: 0,
        errTotal: 0,
        inFlight: 0,
        fileName: f.fileName,
      }));
      totalAccounts = accounts.length;
    } else if (cfg.mode === 'MANAGED') {
      const merged = this.accounts.map((a) => ({
        ...a,
        fileName: localFiles.get(a.uid)?.fileName || a.fileName,
      }));
      const seenUids = new Set(merged.map((a) => a.uid));
      // Show newly added local auth files immediately while waiting for workbuddy2api's 5s watcher tick
      for (const f of localFiles.values()) {
        if (seenUids.has(f.uid)) continue;
        merged.push({
          uid: f.uid,
          realm: f.realm,
          nickname: f.nickname,
          credits: 0,
          cooling: false,
          coolKind: '',
          coolRemainingSec: 0,
          reason: '正在热加载到引擎…',
          disabled: false,
          disabledReason: '',
          manualDisabled: false,
          manualReason: '',
          successCount: 0,
          errTotal: 0,
          inFlight: 0,
          fileName: f.fileName,
        });
      }
      accounts = merged;
      totalAccounts = Math.max(this.totalAccounts, merged.length);
    }

    return {
      enabled: cfg.enabled,
      mode: this.phase === 'RUNNING' ? this.activeMode : cfg.mode,
      phase: this.phase,
      baseUrl: this.activeBaseUrl,
      error: this.error,
      binaryInstalled: Boolean(binPath),
      binaryPath: binPath,
      signinBinaryInstalled: Boolean(signinPath),
      authDir: this.authDir,
      totalAccounts,
      healthyAccounts: this.phase === 'RUNNING' ? this.healthyAccounts : 0,
      coolingAccounts: this.phase === 'RUNNING' ? this.coolingAccounts : 0,
      disabledAccounts: this.phase === 'RUNNING' ? this.disabledAccounts : 0,
      inFlightFull: this.phase === 'RUNNING' ? this.inFlightFull : 0,
      stickySessions: this.phase === 'RUNNING' ? this.stickySessions : 0,
      realmServable: this.phase === 'RUNNING' ? { ...this.realmServable } : { cn: false, global: false },
      accounts,
      models: this.phase === 'RUNNING' ? [...this.models] : [],
      startedAt: this.startedAt,
      lastSyncedAt: this.lastSyncedAt,
      logs: [...this.logLines],
    };
  }

  private writeManagedConfig(cfg: WorkBuddyConfig): void {
    fs.mkdirSync(this.authDir, { recursive: true });
    const configObj = {
      listen: `127.0.0.1:${cfg.localPort}`,
      api_key: cfg.internalApiKey,
      auth_dir: this.authDir,
      state_file: this.stateFile,
      admin: {
        enabled: true,
      },
      global: {
        enabled: cfg.globalEnabled,
      },
      schedule: {
        checkin_enabled: cfg.checkinEnabled,
        keepalive_enabled: cfg.keepaliveEnabled,
        travel_enabled: false,
        activity_enabled: false,
        school_enabled: false,
        cat_enabled: false,
      },
    };
    writeFileAtomic(this.configFile, JSON.stringify(configObj, null, 2));
  }

  private startSyncLoop(cfg: WorkBuddyConfig, gen: number): void {
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    this.syncTimer = setInterval(() => {
      if (gen !== this.generation || this.phase !== 'RUNNING') return;
      void this.refresh(cfg).catch(() => {});
    }, 15_000);
    this.syncTimer.unref?.();
  }

  async start(cfg: WorkBuddyConfig): Promise<WorkBuddyStatus> {
    await this.stop();
    const gen = ++this.generation;
    this.activeMode = cfg.mode;
    this.error = null;
    this.logLines = [];

    if (cfg.mode === 'EXTERNAL') {
      const base = cfg.externalUrl.trim().replace(/\/+$/, '');
      if (!base || !/^https?:\/\//i.test(base)) {
        this.phase = 'ERROR';
        this.error = '请填写有效的外部 WorkBuddy2API 地址（以 http:// 或 https:// 开头）';
        this.emit('change');
        throw new Error(this.error);
      }
      this.phase = 'STARTING';
      this.activeBaseUrl = base;
      this.activeApiKey = cfg.externalApiKey.trim();
      this.startedAt = Date.now();
      this.pushLog(`正在连接外部 WorkBuddy2API：${base}`);
      this.emit('change');

      try {
        await this.syncFromRemote(base, this.activeApiKey, true);
        if (gen !== this.generation) return this.status(cfg);
        this.phase = 'RUNNING';
        this.error = null;
        this.logs.log('WorkBuddy', `已连接外部 WorkBuddy2API：${base}（${this.models.length} 个模型）`);
        this.startSyncLoop(cfg, gen);
        this.emit('change');
        return this.status(cfg);
      } catch (err: any) {
        this.phase = 'ERROR';
        this.activeBaseUrl = null;
        this.error = `连接外部 WorkBuddy2API 失败：${err?.message || String(err)}`;
        this.pushLog(this.error);
        this.logs.log('WorkBuddy', this.error, 'WARN');
        this.emit('change');
        throw new Error(this.error);
      }
    }

    // MANAGED mode
    const binPath = this.findBinary('workbuddy2api');
    if (!binPath) {
      this.phase = 'ERROR';
      const binLabel = process.platform === 'win32' ? 'runtime\\workbuddy2api.exe' : 'runtime/workbuddy2api';
      this.error = `未找到内置 WorkBuddy 核心组件 (${binLabel})`;
      this.pushLog(this.error);
      this.emit('change');
      throw new Error(this.error);
    }

    this.migrateLegacyAuthFiles();
    this.writeManagedConfig(cfg);
    this.phase = 'STARTING';
    this.activeBaseUrl = `http://127.0.0.1:${cfg.localPort}`;
    this.activeApiKey = cfg.internalApiKey;
    this.startedAt = Date.now();
    this.pushLog(`正在启动内置 WorkBuddy 反代引擎（127.0.0.1:${cfg.localPort}）…`);
    this.logs.log('WorkBuddy', `正在启动内置 WorkBuddy2API（127.0.0.1:${cfg.localPort}）`);
    this.emit('change');

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (cfg.proxyUrl.trim()) {
      env.HTTP_PROXY = cfg.proxyUrl.trim();
      env.HTTPS_PROXY = cfg.proxyUrl.trim();
      env.ALL_PROXY = cfg.proxyUrl.trim();
      env.NO_PROXY = '127.0.0.1,localhost,::1';
    }

    const child = spawn(binPath, ['-config', this.configFile], {
      cwd: this.wbDataDir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = child;

    let earlyExitErr: string | null = null;
    const onData = (chunk: Buffer) => {
      if (gen !== this.generation) return;
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) this.pushLog(line);
      }
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (err) => {
      if (gen !== this.generation) return;
      earlyExitErr = `WorkBuddy 引擎启动失败：${err.message}`;
      this.phase = 'ERROR';
      this.error = earlyExitErr;
      this.proc = null;
      this.activeBaseUrl = null;
      this.pushLog(earlyExitErr);
      this.emit('change');
    });
    child.on('exit', (code) => {
      if (gen !== this.generation) return;
      this.proc = null;
      if (this.phase !== 'STOPPED') {
        const lastLog = this.logLines[this.logLines.length - 1] || '';
        earlyExitErr = `WorkBuddy 引擎已退出（退出码 ${code ?? '?'}）${lastLog ? `：${lastLog.slice(0, 120)}` : ''}`;
        this.phase = 'ERROR';
        this.error = earlyExitErr;
        this.activeBaseUrl = null;
        this.pushLog(earlyExitErr);
        this.logs.log('WorkBuddy', earlyExitErr, 'WARN');
        if (this.syncTimer) {
          clearInterval(this.syncTimer);
          this.syncTimer = null;
        }
        this.emit('change');
      }
    });

    // Wait for /healthz with X-Service: workbuddy2api (200 or 503 when 0 accounts)
    const deadline = Date.now() + 15_000;
    let ready = false;
    while (Date.now() < deadline) {
      if (gen !== this.generation) return this.status(cfg);
      if (earlyExitErr) throw new Error(earlyExitErr);
      try {
        const probe = await httpJsonRequest(`${this.activeBaseUrl}/healthz`, { timeoutMs: 1500 });
        const svcHeader = String(probe.headers['x-service'] || '').toLowerCase();
        const svcBody = String(probe.json?.service || '').toLowerCase();
        if (svcHeader === 'workbuddy2api' || svcBody === 'workbuddy2api') {
          ready = true;
          if (probe.json?.realm_servable) {
            this.realmServable = {
              cn: Boolean(probe.json.realm_servable.cn),
              global: Boolean(probe.json.realm_servable.global),
            };
          }
          break;
        }
      } catch {
        // still starting
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    if (!ready) {
      const msg = earlyExitErr || `等待 WorkBuddy 引擎就绪超时（端口 ${cfg.localPort} 可能被占用）`;
      await this.stop();
      this.phase = 'ERROR';
      this.error = msg;
      this.emit('change');
      throw new Error(msg);
    }

    if (gen !== this.generation) return this.status(cfg);
    this.phase = 'RUNNING';
    this.error = null;
    await this.syncFromRemote(this.activeBaseUrl, this.activeApiKey, false).catch(() => {});
    this.logs.log(
      'WorkBuddy',
      `WorkBuddy 反代引擎已就绪（127.0.0.1:${cfg.localPort}，账号 ${this.totalAccounts}，模型 ${this.models.length}）`,
    );
    this.startSyncLoop(cfg, gen);
    this.emit('change');
    return this.status(cfg);
  }

  async stop(): Promise<void> {
    this.generation++;
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    const p = this.proc;
    this.proc = null;
    this.phase = 'STOPPED';
    this.activeBaseUrl = null;
    this.activeApiKey = '';
    this.error = null;
    this.startedAt = null;
    this.models = [];
    this.accounts = [];
    this.totalAccounts = 0;
    this.healthyAccounts = 0;
    this.coolingAccounts = 0;
    this.disabledAccounts = 0;
    this.inFlightFull = 0;
    this.stickySessions = 0;
    this.realmServable = { cn: false, global: false };
    if (p && !p.killed) {
      try {
        p.kill();
      } catch {}
    }
    this.emit('change');
  }

  async refresh(cfg: WorkBuddyConfig): Promise<WorkBuddyStatus> {
    if (cfg.mode === 'MANAGED') {
      this.migrateLegacyAuthFiles();
    }
    if (this.phase !== 'RUNNING' || !this.activeBaseUrl) {
      this.emit('change');
      return this.status(cfg);
    }
    try {
      await this.syncFromRemote(this.activeBaseUrl, this.activeApiKey, false);
      this.error = null;
    } catch (err: any) {
      if (this.activeMode === 'EXTERNAL') {
        this.error = `同步外部 WorkBuddy 状态失败：${err?.message || String(err)}`;
      }
    }
    this.emit('change');
    return this.status(cfg);
  }

  private async syncFromRemote(baseUrl: string, apiKey: string, strict: boolean): Promise<void> {
    const authHeaders: Record<string, string> = {};
    if (apiKey) authHeaders.Authorization = `Bearer ${apiKey}`;

    let anySuccess = false;
    // 1. /healthz
    try {
      const hz = await httpJsonRequest(`${baseUrl}/healthz`, { timeoutMs: 4000 });
      if (hz.json && typeof hz.json === 'object') {
        anySuccess = true;
        if (hz.json.realm_servable) {
          this.realmServable = {
            cn: Boolean(hz.json.realm_servable.cn),
            global: Boolean(hz.json.realm_servable.global),
          };
        }
      }
    } catch {
      // external proxy might not expose /healthz
    }

    // 2. /status
    let statusErr: Error | null = null;
    try {
      const st = await httpJsonRequest(`${baseUrl}/status`, { headers: authHeaders, timeoutMs: 6000 });
      if (st.status === 401 || st.status === 403) {
        throw new Error(`API Key 鉴权失败（HTTP ${st.status}）`);
      }
      if (st.status >= 200 && st.status < 300 && st.json && typeof st.json === 'object') {
        anySuccess = true;
        const rawAccounts = Array.isArray(st.json.accounts) ? st.json.accounts : [];
        this.accounts = rawAccounts.map((a: any) => ({
          uid: String(a.uid || ''),
          realm: String(a.realm || 'cn'),
          nickname: String(a.nickname || a.uid || ''),
          credits: Number(a.credits || 0),
          cooling: Boolean(a.cooling),
          coolKind: String(a.cool_kind || ''),
          coolRemainingSec: Math.max(0, Math.round(Number(a.cool_remaining_sec || 0))),
          reason: String(a.reason || ''),
          disabled: Boolean(a.disabled),
          disabledReason: String(a.disabled_reason || ''),
          manualDisabled: Boolean(a.manual_disabled),
          manualReason: String(a.manual_reason || ''),
          successCount: Number(a.success_count || 0),
          errTotal: Number(a.err_total || 0),
          inFlight: Number(a.in_flight || 0),
        }));
        this.totalAccounts = Number(st.json.total ?? this.accounts.length);
        this.healthyAccounts = Number(st.json.healthy ?? 0);
        this.coolingAccounts = Number(st.json.cooling ?? 0);
        this.disabledAccounts = Number(st.json.disabled ?? 0);
        this.inFlightFull = Number(st.json.in_flight_full ?? 0);
        this.stickySessions = Number(st.json.sticky_sessions ?? 0);
      }
    } catch (err: any) {
      statusErr = err instanceof Error ? err : new Error(String(err));
      if (strict && /鉴权失败/.test(statusErr.message)) throw statusErr;
    }

    // 3. /v1/models
    let modelsErr: Error | null = null;
    try {
      const ml = await httpJsonRequest(`${baseUrl}/v1/models`, { headers: authHeaders, timeoutMs: 12_000 });
      if (ml.status === 401 || ml.status === 403) {
        throw new Error(`API Key 鉴权失败（HTTP ${ml.status}）`);
      }
      if (ml.status >= 200 && ml.status < 300 && ml.json && Array.isArray(ml.json.data)) {
        anySuccess = true;
        this.models = ml.json.data
          .filter((item: any) => item && typeof item.id === 'string' && item.id.trim())
          .map((item: any) => ({
            id: String(item.id).trim(),
            name: typeof item.name === 'string' ? item.name : undefined,
            description: typeof item.description === 'string' ? item.description : undefined,
            credits: typeof item.credits === 'string' ? item.credits : undefined,
            vendor: typeof item.vendor === 'string' ? item.vendor : undefined,
            tags: Array.isArray(item.tags) ? item.tags.map(String) : undefined,
            supportsImages: Boolean(item.supports_images),
            supportsReasoning: Boolean(item.supports_reasoning),
            supportsToolCall: Boolean(item.supports_tool_call),
            contextLength: typeof item.context_length === 'number' ? item.context_length : undefined,
            maxOutputTokens: typeof item.max_output_tokens === 'number' ? item.max_output_tokens : undefined,
            raw: item,
          }));
      }
    } catch (err: any) {
      modelsErr = err instanceof Error ? err : new Error(String(err));
    }

    if (strict && !anySuccess) {
      throw modelsErr || statusErr || new Error('目标地址无法连接或未返回有效响应');
    }
    if (anySuccess) {
      this.lastSyncedAt = Date.now();
    }
  }

  async startLogin(realm: 'cn' | 'global', proxyUrl = ''): Promise<WorkBuddyLoginStart> {
    const isGlobal = realm === 'global';
    const baseUrl = isGlobal ? 'https://www.workbuddy.ai' : 'https://copilot.tencent.com';
    const origin = isGlobal ? 'https://www.workbuddy.ai' : 'https://www.codebuddy.cn';

    const resp = await httpJsonRequest(`${baseUrl}/v2/plugin/auth/state?platform=CLI`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/plain, */*',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: origin,
        Referer: `${origin}/`,
        'User-Agent': LOGIN_UA,
      },
      body: '{}',
      timeoutMs: 15_000,
      proxyUrl,
    });

    if (resp.status < 200 || resp.status >= 300 || !resp.json) {
      throw new Error(`获取 WorkBuddy 登录链接失败（HTTP ${resp.status}）`);
    }
    if (resp.json.code !== 0 || !resp.json.data?.state || !resp.json.data?.authUrl) {
      throw new Error(`WorkBuddy 返回错误：${resp.json.msg || '未知错误'}`);
    }

    const sessionId = crypto.randomUUID();
    const now = Date.now();
    const session: LoginSession = {
      id: sessionId,
      realm: isGlobal ? 'global' : 'cn',
      baseUrl,
      origin,
      state: String(resp.json.data.state),
      authUrl: String(resp.json.data.authUrl),
      proxyUrl,
      createdAt: now,
      expiresAt: now + LOGIN_TTL_MS,
    };

    // Prune stale sessions
    for (const [k, s] of this.loginSessions.entries()) {
      if (now > s.expiresAt + 60_000) this.loginSessions.delete(k);
    }
    this.loginSessions.set(sessionId, session);

    openExternalUrl(session.authUrl);
    this.logs.log('WorkBuddy', `已发起 WorkBuddy（${isGlobal ? '国际版 Global' : '国内版 CN'}）扫码登录`);

    return {
      sessionId,
      realm: session.realm,
      authUrl: session.authUrl,
      expiresAt: session.expiresAt,
    };
  }

  async pollLogin(sessionId: string, cfg: WorkBuddyConfig): Promise<WorkBuddyLoginPoll> {
    const session = this.loginSessions.get(sessionId);
    if (!session) return { status: 'EXPIRED', error: '登录会话不存在或已失效' };
    if (session.completed) {
      return { status: 'SUCCESS', ...session.completed };
    }
    if (Date.now() > session.expiresAt) {
      this.loginSessions.delete(sessionId);
      return { status: 'EXPIRED', error: '登录已超时（5 分钟），请重新点击扫码登录' };
    }

    const headers: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      'X-Requested-With': 'XMLHttpRequest',
      Origin: session.origin,
      Referer: `${session.origin}/`,
      'User-Agent': LOGIN_UA,
    };

    try {
      const tokResp = await httpJsonRequest(
        `${session.baseUrl}/v2/plugin/auth/token?state=${encodeURIComponent(session.state)}`,
        { method: 'GET', headers, timeoutMs: 12_000, proxyUrl: session.proxyUrl },
      );
      if (!tokResp.json || tokResp.json.code !== 0 || !tokResp.json.data?.accessToken) {
        return { status: 'PENDING' };
      }

      const tok = tokResp.json.data;
      let uid = '';
      let enterpriseId = '';
      let nickname = '';
      try {
        const acctResp = await httpJsonRequest(
          `${session.baseUrl}/v2/plugin/login/account?state=${encodeURIComponent(session.state)}`,
          {
            method: 'GET',
            headers: {
              ...headers,
              Authorization: `Bearer ${tok.accessToken}`,
              'X-Domain': String(tok.domain || ''),
            },
            timeoutMs: 12_000,
            proxyUrl: session.proxyUrl,
          },
        );
        if (acctResp.json?.code === 0 && acctResp.json.data) {
          uid = String(acctResp.json.data.uid || '');
          enterpriseId = String(acctResp.json.data.enterpriseId || '');
          nickname = String(acctResp.json.data.nickname || '');
        }
      } catch {
        // account info optional
      }

      const finalUid = uid || `wb_${crypto.randomBytes(4).toString('hex')}`;
      const expiresIn = Math.max(0, Math.floor(Number(tok.expiresIn || 0)));
      const nowSec = Math.floor(Date.now() / 1000);
      const authDoc = buildWorkBuddyAuthDoc({
        accessToken: String(tok.accessToken),
        refreshToken: String(tok.refreshToken || ''),
        expiresAt: expiresIn > 0 ? nowSec + expiresIn : 0,
        domain: String(tok.domain || ''),
        realm: session.realm,
        uid: finalUid,
        enterpriseId,
        nickname: nickname || finalUid,
      });

      const fileName = `workbuddy-${sanitizeUidForFilename(finalUid)}.json`;
      writeFileAtomic(path.join(this.authDir, fileName), JSON.stringify(authDoc, null, 2));

      session.completed = {
        uid: finalUid,
        nickname: nickname || finalUid,
        realm: session.realm,
      };
      this.logs.log('WorkBuddy', `WorkBuddy 账号登录成功：${nickname || finalUid} (${session.realm})`);

      this.scheduleHotReloadRefreshes(cfg);
      this.emit('change');

      return { status: 'SUCCESS', ...session.completed };
    } catch (err: any) {
      return { status: 'ERROR', error: err?.message || String(err) };
    }
  }

  async importAuthJson(raw: string, cfg: WorkBuddyConfig): Promise<{ imported: number; nicknames: string[] }> {
    let parsed: any;
    try {
      parsed = JSON.parse(raw.trim());
    } catch {
      throw new Error('JSON 格式有误，请粘贴合法的 WorkBuddy 凭证 JSON（支持单个对象或数组）');
    }

    const items: any[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.accounts)
        ? parsed.accounts
        : [parsed];

    const nicknames: string[] = [];

    for (const item of items) {
      const fields = extractWorkBuddyAuthFields(item);
      if (!fields || !fields.accessToken) continue;

      const fileName = `workbuddy-${sanitizeUidForFilename(fields.uid)}.json`;
      writeFileAtomic(path.join(this.authDir, fileName), JSON.stringify(buildWorkBuddyAuthDoc(fields), null, 2));
      nicknames.push(fields.nickname);
    }

    if (nicknames.length === 0) {
      throw new Error('未识别到有效的 WorkBuddy 凭证（需包含 accessToken / access_token）');
    }

    this.logs.log('WorkBuddy', `已导入 ${nicknames.length} 个 WorkBuddy 账号：${nicknames.join(', ')}`);
    this.scheduleHotReloadRefreshes(cfg);
    this.emit('change');
    return { imported: nicknames.length, nicknames };
  }

  async accountAction(
    uid: string,
    action: 'disable' | 'enable' | 'revive' | 'delete',
    cfg: WorkBuddyConfig,
  ): Promise<WorkBuddyStatus> {
    const cleanUid = String(uid || '').trim();
    if (!cleanUid) throw new Error('账号 UID 不能为空');

    if (action === 'delete') {
      if (cfg.mode !== 'MANAGED') {
        throw new Error('外部连接模式下不支持删除远程凭证文件，请使用「停用」');
      }
      const files = fs.existsSync(this.authDir)
        ? fs.readdirSync(this.authDir).filter((f) => /^workbuddy.*\.json$/i.test(f))
        : [];
      let removed = 0;
      const sanitizedTarget = `workbuddy-${sanitizeUidForFilename(cleanUid)}.json`.toLowerCase();
      for (const f of files) {
        const full = path.join(this.authDir, f);
        let match = f.toLowerCase() === sanitizedTarget;
        if (!match) {
          try {
            const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
            const parsedUid = String(parsed?.account?.uid || parsed?.uid || parsed?.UID || '').trim();
            if (parsedUid === cleanUid) match = true;
          } catch {}
        }
        if (match) {
          try {
            fs.unlinkSync(full);
            removed++;
          } catch {}
        }
      }
      if (removed === 0) throw new Error('未找到对应的本地 WorkBuddy 凭证文件');
      this.logs.log('WorkBuddy', `已删除 WorkBuddy 账号凭证：${cleanUid}`);
      this.scheduleHotReloadRefreshes(cfg);
      await new Promise((r) => setTimeout(r, 600));
      return this.refresh(cfg);
    }

    if (this.phase !== 'RUNNING' || !this.activeBaseUrl) {
      throw new Error('请先启动 WorkBuddy 反代引擎后再操作账号状态');
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.activeApiKey) headers.Authorization = `Bearer ${this.activeApiKey}`;
    const resp = await httpJsonRequest(
      `${this.activeBaseUrl}/admin/accounts/${encodeURIComponent(cleanUid)}/${action}`,
      {
        method: 'POST',
        headers,
        body: action === 'disable' ? JSON.stringify({ reason: 'manual' }) : '{}',
        timeoutMs: 10_000,
      },
    );
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(resp.json?.error?.message || `操作失败（HTTP ${resp.status}）`);
    }
    this.logs.log('WorkBuddy', `账号 ${cleanUid} 已执行 ${action}`);
    return this.refresh(cfg);
  }

  async runCheckin(cfg: WorkBuddyConfig): Promise<{ ok: boolean; output: string }> {
    const signinBin = this.findBinary('workbuddy-signin');
    if (!signinBin) {
      const binLabel = process.platform === 'win32' ? 'runtime\\workbuddy-signin.exe' : 'runtime/workbuddy-signin';
      throw new Error(`未找到内置签到组件 (${binLabel})`);
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (cfg.proxyUrl.trim()) {
      env.HTTP_PROXY = cfg.proxyUrl.trim();
      env.HTTPS_PROXY = cfg.proxyUrl.trim();
      env.ALL_PROXY = cfg.proxyUrl.trim();
    }

    return new Promise((resolve, reject) => {
      const child = spawn(signinBin, [this.authDir], {
        cwd: this.wbDataDir,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const outChunks: Buffer[] = [];
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        try { child.kill(); } catch {}
        reject(new Error('一键签到执行超时（45 秒）'));
      }, 45_000);

      child.stdout?.on('data', (c: Buffer) => outChunks.push(c));
      child.stderr?.on('data', (c: Buffer) => outChunks.push(c));
      child.on('error', (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new Error(`启动签到程序失败：${err.message}`));
      });
      child.on('exit', (code) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        const output = Buffer.concat(outChunks).toString('utf8').replace(/\x1b\[[0-9;]*m/g, '').trim();
        this.logs.log('WorkBuddy', `一键签到执行完成（退出码 ${code ?? 0}）`);
        void this.refresh(cfg).catch(() => {});
        resolve({ ok: code === 0, output: output || '签到已执行，无额外输出。' });
      });
    });
  }

  createGatewayBridge(getConfig: () => WorkBuddyConfig): WorkBuddyGatewayBridge {
    return {
      isEnabled: () => {
        const cfg = getConfig();
        return cfg.enabled && this.phase === 'RUNNING' && Boolean(this.activeBaseUrl);
      },
      listModels: () => {
        const cfg = getConfig();
        if (!cfg.enabled || this.phase !== 'RUNNING') return [];
        const prefix = cfg.modelPrefix || '';
        return this.models.map((m) => ({
          ...m,
          id: prefix ? `${prefix}${m.id}` : m.id,
        }));
      },
      resolveModel: (requestedId: string) => {
        const cfg = getConfig();
        if (!cfg.enabled || this.phase !== 'RUNNING' || !this.activeBaseUrl) return null;
        const raw = requestedId.trim();
        if (!raw) return null;
        const prefix = cfg.modelPrefix || '';

        let stripped = raw;
        let explicitWb = false;
        if (prefix && stripped.startsWith(prefix)) {
          stripped = stripped.slice(prefix.length);
          explicitWb = true;
        } else if (stripped.startsWith('wb-')) {
          stripped = stripped.slice(3);
          explicitWb = true;
        }

        // 1. Exact match against cached WorkBuddy models
        const exact = this.models.find((m) => m.id === stripped || m.id.toLowerCase() === stripped.toLowerCase());
        if (exact) {
          const displayId = prefix ? `${prefix}${exact.id}` : exact.id;
          return { upstreamId: exact.id, displayId, canonicalId: exact.id };
        }

        // 2. Bare match against cn:<id> or global:<id> (if client omits realm prefix)
        if (!stripped.includes(':')) {
          const bareMatch = this.models.find((m) => {
            const idx = m.id.indexOf(':');
            const bare = idx >= 0 ? m.id.slice(idx + 1) : m.id;
            return bare.toLowerCase() === stripped.toLowerCase();
          });
          if (bareMatch) {
            const displayId = prefix ? `${prefix}${bareMatch.id}` : bareMatch.id;
            return { upstreamId: bareMatch.id, displayId, canonicalId: bareMatch.id };
          }
        }

        // 3. Explicit realm prefix (cn:* / global:*) or explicit wb- / modelPrefix
        if (explicitWb || stripped.startsWith('cn:') || stripped.startsWith('global:')) {
          const displayId = prefix ? `${prefix}${stripped}` : stripped;
          return { upstreamId: stripped, displayId, canonicalId: stripped };
        }

        return null;
      },
      openChatCompletion: async (bodyJson, upstreamId, signal) => {
        if (this.phase !== 'RUNNING' || !this.activeBaseUrl) {
          throw new Error('WorkBuddy 反代引擎尚未启动');
        }
        const forwardBody: Record<string, any> = {
          ...bodyJson,
          model: upstreamId,
        };
        if (forwardBody.stream === true) {
          forwardBody.stream_options = {
            ...(typeof forwardBody.stream_options === 'object' && forwardBody.stream_options ? forwardBody.stream_options : {}),
            include_usage: true,
          };
        }
        const payloadBuf = Buffer.from(JSON.stringify(forwardBody), 'utf8');
        const target = new URL(`${this.activeBaseUrl}/v1/chat/completions`);
        const isHttps = target.protocol === 'https:';
        const mod = isHttps ? https : http;
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'Content-Length': String(payloadBuf.length),
          Accept: forwardBody.stream === true ? 'text/event-stream' : 'application/json',
        };
        if (this.activeApiKey) {
          headers.Authorization = `Bearer ${this.activeApiKey}`;
        }

        return new Promise((resolve, reject) => {
          const req = mod.request(
            {
              hostname: target.hostname,
              port: Number(target.port || (isHttps ? 443 : 80)),
              path: `${target.pathname}${target.search}`,
              method: 'POST',
              headers,
            },
            (res) => {
              resolve({
                status: res.statusCode ?? 502,
                contentType: String(res.headers['content-type'] || 'application/json; charset=utf-8'),
                res,
              });
            },
          );

          const onAbort = () => {
            req.destroy(new Error('Client disconnected'));
          };
          if (signal.aborted) {
            onAbort();
            reject(new Error('Client disconnected'));
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
          req.on('close', () => signal.removeEventListener('abort', onAbort));
          req.on('error', (err) => {
            signal.removeEventListener('abort', onAbort);
            reject(err);
          });
          req.write(payloadBuf);
          req.end();
        });
      },
    };
  }
}
