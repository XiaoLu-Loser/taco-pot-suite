import { ChildProcess, execFileSync, spawn } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import tls from 'tls';
import { PublicAccessConfig, TunnelMode, TunnelPhase, TunnelStatus } from '../shared/types';
import { RuntimeLogStore } from '../gateway/stores';

const CLOUDFLARED_WIN_URL =
  'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';
const CLOUDFLARED_LINUX_AMD64_URL =
  'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64';
const CLOUDFLARED_LINUX_ARM64_URL =
  'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64';
const TRY_CF_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

function resolveCloudflaredDownload(): { url: string; binName: string; label: string } {
  if (process.platform === 'win32') {
    return { url: CLOUDFLARED_WIN_URL, binName: 'cloudflared.exe', label: 'cloudflared-windows-amd64.exe' };
  }
  if (process.platform === 'linux' && process.arch === 'arm64') {
    return { url: CLOUDFLARED_LINUX_ARM64_URL, binName: 'cloudflared', label: 'cloudflared-linux-arm64' };
  }
  return { url: CLOUDFLARED_LINUX_AMD64_URL, binName: 'cloudflared', label: 'cloudflared-linux-amd64' };
}

export class PublicTunnelManager extends EventEmitter {
  private proc: ChildProcess | null = null;
  private mode: TunnelMode = 'OFF';
  private phase: TunnelPhase = 'STOPPED';
  private publicUrl: string | null = null;
  private error: string | null = null;
  private downloadProgress: number | null = null;
  private startedAt: number | null = null;
  private logLines: string[] = [];
  private downloading = false;
  private generation = 0;
  private pathLookupCache: { checkedAt: number; value: string | null } | null = null;

  constructor(
    private readonly rootDir: string,
    private readonly dataDir: string,
    private readonly logs: RuntimeLogStore,
  ) {
    super();
  }

  private pushLog(line: string): void {
    const clean = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!clean) return;
    this.logLines.push(clean);
    if (this.logLines.length > 40) {
      this.logLines.splice(0, this.logLines.length - 40);
    }
    this.emit('change');
  }

  findCloudflared(): string | null {
    const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const candidates = [
      path.join(this.rootDir, 'runtime', binName),
      path.join(this.dataDir, 'bin', binName),
      path.join(this.rootDir, binName),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        try {
          if (fs.statSync(c).size > 1_000_000) return c;
        } catch {}
      }
    }
    const now = Date.now();
    if (this.pathLookupCache && now - this.pathLookupCache.checkedAt < 30_000) {
      return this.pathLookupCache.value;
    }
    let found: string | null = null;
    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which';
      const out = execFileSync(cmd, [binName], {
        encoding: 'utf8',
        timeout: 2500,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && fs.existsSync(first)) found = first;
    } catch {
      // not in PATH
    }
    this.pathLookupCache = { checkedAt: now, value: found };
    return found;
  }

  status(cfg?: PublicAccessConfig): TunnelStatus {
    const cfPath = this.findCloudflared();
    let effectivePublicUrl = this.publicUrl;
    let effectiveMode = this.mode;
    let effectivePhase = this.phase;

    if (cfg && this.phase === 'STOPPED') {
      effectiveMode = cfg.mode;
      if (cfg.mode === 'CUSTOM_URL' && cfg.customBaseUrl) {
        effectivePublicUrl = cfg.customBaseUrl.replace(/\/+$/, '');
        effectivePhase = 'CONNECTED';
      }
    }

    return {
      mode: effectiveMode,
      phase: effectivePhase,
      publicUrl: effectivePublicUrl,
      error: this.error,
      cloudflaredInstalled: Boolean(cfPath),
      cloudflaredPath: cfPath,
      downloadProgress: this.downloadProgress,
      startedAt: this.startedAt,
      logs: [...this.logLines],
    };
  }

  activePublicUrl(cfg: PublicAccessConfig): string | null {
    if (this.phase === 'CONNECTED' && this.publicUrl) return this.publicUrl;
    if (cfg.mode === 'CUSTOM_URL' && cfg.customBaseUrl) return cfg.customBaseUrl.replace(/\/+$/, '');
    if (cfg.mode === 'CLOUDFLARE_NAMED' && this.phase === 'CONNECTED' && cfg.cfHostname) {
      return cfg.cfHostname.startsWith('http') ? cfg.cfHostname.replace(/\/+$/, '') : `https://${cfg.cfHostname}`;
    }
    return null;
  }

  activeAllowedHosts(cfg: PublicAccessConfig): string[] {
    const hosts = new Set<string>();
    const pushUrl = (raw: string | null | undefined) => {
      if (!raw) return;
      try {
        const normalized = raw.includes('://') ? raw : `https://${raw}`;
        const u = new URL(normalized);
        if (u.hostname) hosts.add(u.hostname.toLowerCase());
      } catch {}
    };
    pushUrl(this.publicUrl);
    pushUrl(cfg.customBaseUrl);
    pushUrl(cfg.cfHostname);
    return [...hosts];
  }

  isPublicTrafficEnabled(cfg: PublicAccessConfig): boolean {
    if (cfg.mode === 'CUSTOM_URL' && (Boolean(cfg.customBaseUrl) || cfg.allowAnyPublicHost)) return true;
    if (cfg.allowAnyPublicHost) return true;
    return this.phase === 'STARTING' || this.phase === 'CONNECTED';
  }

  async downloadCloudflared(proxyUrl?: string): Promise<string> {
    const existing = this.findCloudflared();
    if (existing) return existing;
    if (this.downloading) throw new Error('正在下载穿透组件，请稍候…');

    const dl = resolveCloudflaredDownload();
    this.downloading = true;
    this.phase = 'DOWNLOADING';
    this.error = null;
    this.downloadProgress = 0;
    this.pushLog(`开始下载 Cloudflare Tunnel 官方组件 (${dl.label})…`);
    this.emit('change');

    const binDir = path.join(this.dataDir, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const targetPath = path.join(binDir, dl.binName);
    const tmpPath = `${targetPath}.download`;

    try {
      await this.downloadFileWithRedirects(dl.url, tmpPath, proxyUrl?.trim() || '', 0);
      const sz = fs.statSync(tmpPath).size;
      if (sz < 5_000_000) {
        throw new Error(`下载的文件体积异常（仅 ${(sz / 1024).toFixed(0)} KB），请检查网络或配置代理`);
      }
      if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
      fs.renameSync(tmpPath, targetPath);
      if (process.platform !== 'win32') {
        try { fs.chmodSync(targetPath, 0o755); } catch {}
      }
      this.downloadProgress = 100;
      this.phase = 'STOPPED';
      this.pushLog(`cloudflared 组件下载完成（${(sz / 1024 / 1024).toFixed(1)} MB）`);
      this.logs.log('Tunnel', `已自动下载 Cloudflare 穿透组件：${targetPath}`);
      this.emit('change');
      return targetPath;
    } catch (err: any) {
      try { if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath); } catch {}
      this.phase = 'ERROR';
      this.downloadProgress = null;
      this.error = `下载穿透组件失败：${err?.message || String(err)}`;
      this.pushLog(this.error);
      this.logs.log('Tunnel', this.error, 'ERROR');
      this.emit('change');
      throw new Error(this.error);
    } finally {
      this.downloading = false;
    }
  }

  private downloadFileWithRedirects(url: string, destPath: string, proxyUrl: string, depth: number): Promise<void> {
    if (depth > 6) return Promise.reject(new Error('重定向次数过多'));
    return new Promise((resolve, reject) => {
      const target = new URL(url);
      const handleResponse = (res: http.IncomingMessage) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, url).toString();
          this.downloadFileWithRedirects(nextUrl, destPath, proxyUrl, depth + 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        const total = Number(res.headers['content-length'] || 0);
        let received = 0;
        let lastPct = -1;
        const ws = fs.createWriteStream(destPath);
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (total > 0) {
            const pct = Math.min(99, Math.floor((received / total) * 100));
            if (pct !== lastPct) {
              lastPct = pct;
              this.downloadProgress = pct;
              this.emit('change');
            }
          }
        });
        res.pipe(ws);
        ws.on('finish', () => ws.close(() => resolve()));
        ws.on('error', reject);
        res.on('error', reject);
      };

      // If user configured an HTTP proxy (e.g. http://127.0.0.1:7890), use CONNECT tunnel
      if (proxyUrl && /^https?:\/\//i.test(proxyUrl)) {
        const proxy = new URL(proxyUrl);
        const connectReq = http.request({
          host: proxy.hostname,
          port: Number(proxy.port || 80),
          method: 'CONNECT',
          path: `${target.hostname}:${target.port || 443}`,
          timeout: 20_000,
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
              method: 'GET',
              createConnection: () => tls.connect({ socket, servername: target.hostname }),
              headers: { 'User-Agent': 'TacoPot-Gateway/2.0' },
            },
            handleResponse,
          );
          req.on('error', reject);
          req.end();
        });
        connectReq.on('timeout', () => {
          connectReq.destroy(new Error('连接代理超时'));
        });
        connectReq.on('error', reject);
        connectReq.end();
        return;
      }

      const client = target.protocol === 'https:' ? https : http;
      const req = client.get(
        url,
        { headers: { 'User-Agent': 'TacoPot-Gateway/2.0' }, timeout: 25_000 },
        handleResponse,
      );
      req.on('timeout', () => req.destroy(new Error('下载超时，建议在公网设置中填入本机代理地址（如 http://127.0.0.1:7890）')));
      req.on('error', reject);
    });
  }

  async start(cfg: PublicAccessConfig, localPort: number): Promise<TunnelStatus> {
    await this.stop();
    const gen = ++this.generation;
    this.mode = cfg.mode;
    this.error = null;
    this.logLines = [];

    if (cfg.mode === 'OFF') {
      this.phase = 'STOPPED';
      this.publicUrl = null;
      this.emit('change');
      return this.status(cfg);
    }

    if (cfg.mode === 'CUSTOM_URL') {
      if (!cfg.customBaseUrl) {
        this.phase = 'ERROR';
        this.error = '请先填写您的自定义公网地址（如 https://taco.example.com）';
        this.emit('change');
        throw new Error(this.error);
      }
      this.publicUrl = cfg.customBaseUrl.replace(/\/+$/, '');
      this.phase = 'CONNECTED';
      this.startedAt = Date.now();
      this.pushLog(`已启用自定义公网入口：${this.publicUrl}`);
      this.logs.log('Tunnel', `公网自定义入口已就绪：${this.publicUrl}`);
      this.emit('change');
      return this.status(cfg);
    }

    // CLOUDFLARE_QUICK or CLOUDFLARE_NAMED
    let cfPath = this.findCloudflared();
    if (!cfPath) {
      cfPath = await this.downloadCloudflared(cfg.proxyUrl);
      if (gen !== this.generation) return this.status(cfg);
    }

    if (cfg.mode === 'CLOUDFLARE_NAMED' && !cfg.cfToken) {
      this.phase = 'ERROR';
      this.error = '使用固定域名隧道时，请先填入 Cloudflare Tunnel Token';
      this.emit('change');
      throw new Error(this.error);
    }

    this.phase = 'STARTING';
    this.publicUrl =
      cfg.mode === 'CLOUDFLARE_NAMED' && cfg.cfHostname
        ? (cfg.cfHostname.startsWith('http') ? cfg.cfHostname.replace(/\/+$/, '') : `https://${cfg.cfHostname}`)
        : null;
    this.startedAt = Date.now();
    this.emit('change');

    const args: string[] = ['tunnel', '--no-autoupdate'];
    if (cfg.cfProtocol && cfg.cfProtocol !== 'auto') {
      args.push('--protocol', cfg.cfProtocol);
    }
    if (cfg.mode === 'CLOUDFLARE_NAMED') {
      args.push('run', '--token', cfg.cfToken);
    } else {
      args.push('--url', `http://127.0.0.1:${localPort}`);
    }

    const env: NodeJS.ProcessEnv = { ...process.env };
    if (cfg.proxyUrl) {
      env.HTTP_PROXY = cfg.proxyUrl;
      env.HTTPS_PROXY = cfg.proxyUrl;
      env.ALL_PROXY = cfg.proxyUrl;
    }

    this.pushLog(`启动 Cloudflare 穿透（协议：${cfg.cfProtocol || 'http2'}，目标 127.0.0.1:${localPort}）…`);
    this.logs.log('Tunnel', `正在启动公网穿透（${cfg.mode === 'CLOUDFLARE_NAMED' ? '固定域名隧道' : '免费临时 HTTPS 隧道'}）`);

    const child = spawn(cfPath, args, {
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.proc = child;

    return new Promise((resolve, reject) => {
      let settled = false;
      const timeoutMs = 30_000;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (this.phase === 'STARTING') {
          this.error = '等待公网地址超时（30秒）。国内网络建议在下方「穿透代理」填入本机代理（如 http://127.0.0.1:7890）并选择 http2 协议。';
          this.phase = 'ERROR';
          this.pushLog(this.error);
          this.logs.log('Tunnel', this.error, 'WARN');
          this.emit('change');
          void this.stop();
          reject(new Error(this.error));
        }
      }, timeoutMs);

      const onOutput = (chunk: Buffer) => {
        if (gen !== this.generation) return;
        const text = chunk.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          if (!line.trim()) continue;
          this.pushLog(line);
          if (cfg.mode === 'CLOUDFLARE_QUICK') {
            const m = TRY_CF_RE.exec(line);
            if (m && !this.publicUrl) {
              this.publicUrl = m[0];
              this.phase = 'CONNECTED';
              this.error = null;
              this.logs.log('Tunnel', `公网 HTTPS 隧道已连通：${this.publicUrl}`);
              this.emit('change');
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(this.status(cfg));
              }
            }
          } else if (cfg.mode === 'CLOUDFLARE_NAMED') {
            if (/Registered tunnel connection/i.test(line)) {
              this.phase = 'CONNECTED';
              this.error = null;
              this.logs.log('Tunnel', `Cloudflare 固定域名隧道已连通${this.publicUrl ? `：${this.publicUrl}` : ''}`);
              this.emit('change');
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve(this.status(cfg));
              }
            }
          }
        }
      };

      child.stdout?.on('data', onOutput);
      child.stderr?.on('data', onOutput);
      child.on('error', (err) => {
        if (gen !== this.generation) return;
        clearTimeout(timer);
        this.phase = 'ERROR';
        this.error = `穿透进程启动失败：${err.message}`;
        this.proc = null;
        this.emit('change');
        if (!settled) {
          settled = true;
          reject(new Error(this.error));
        }
      });
      child.on('exit', (code) => {
        if (gen !== this.generation) return;
        clearTimeout(timer);
        const wasConnected = this.phase === 'CONNECTED';
        this.proc = null;
        if (this.phase !== 'STOPPED') {
          this.phase = 'ERROR';
          this.publicUrl = null;
          this.error = wasConnected
            ? `公网穿透已断开（退出码 ${code ?? '?'}），可点击重新开启`
            : `穿透启动失败（退出码 ${code ?? '?'}），请检查网络或配置穿透代理`;
          this.pushLog(this.error);
          this.logs.log('Tunnel', this.error, 'WARN');
          this.emit('change');
        }
        if (!settled) {
          settled = true;
          reject(new Error(this.error || '穿透已退出'));
        }
      });
    });
  }

  async stop(): Promise<void> {
    this.generation++;
    const p = this.proc;
    this.proc = null;
    this.phase = 'STOPPED';
    this.publicUrl = null;
    this.error = null;
    this.startedAt = null;
    this.downloadProgress = null;
    if (p && !p.killed) {
      try {
        p.kill();
      } catch {}
    }
    this.emit('change');
  }
}
