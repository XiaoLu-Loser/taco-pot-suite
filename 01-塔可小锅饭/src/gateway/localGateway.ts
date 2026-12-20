import crypto from 'crypto';
import { EventEmitter } from 'events';
import http, { IncomingMessage, Server, ServerResponse } from 'http';
import os from 'os';
import { ApiProtocol, GatewayPhase, InvocationRecord, WorkBuddyModelInfo } from '../shared/types';
import { Playground } from './auth';
import {
  canonicalDisplayModel,
  canonicalUpstreamModel,
  Catalog,
  displayModelWithAlias,
  formatAntiTruncationModelId,
  formatPseudoStreamModelId,
  resolveAliasedModelName,
  stripModelModifiers,
} from './catalog';
import {
  buildGeminiContinuationBody,
  buildOpenAIContinuationBody,
  injectSentinelIntoGeminiBody,
  injectSentinelIntoOpenAIBody,
  OverlapDeduper,
  SentinelStreamFilter,
  shouldContinueGeneration,
  shouldUseSentinelForGemini,
  shouldUseSentinelForOpenAI,
} from './antiTruncation';
import { ClientDisconnected, clientError, GatewayFailure } from './errors';
import { PlaygroundClient } from './playgroundClient';
import { RequestConversion, ThoughtSignatures } from './requestConversion';
import { Delivery, deliveryLabel, OutputEvent, ResponseConversion } from './responseConversion';
import {
  DiagnosticRedaction,
  findBlockingModelGate,
  GatewayState,
  InvocationStore,
  LocalApiKey,
  QuotaDay,
  RawTrafficStore,
  RuntimeLogStore,
} from './stores';
import { AuthPrincipal, QuotaReservation, ShareKeyStore } from './shareStore';
import { chunkPromptBlocked, GenerationChunk, isSafetyFinish, mergeUsage, Usage } from './wireDecoder';
import { WireEncoder } from './wireEncoder';

const REQUEST_BODY_LIMIT = 32 * 1024 * 1024;
const GEMINI_TARGET_RE = /^\/v1(?:beta)?\/models\/(.+):(generateContent|streamGenerateContent)$/;

function normalizeChunkUsage(u: any): Usage | null {
  if (!u || typeof u !== 'object') return null;
  const input = typeof u.input === 'number' && Number.isFinite(u.input) ? u.input : 0;
  const output = typeof u.output === 'number' && Number.isFinite(u.output) ? u.output : 0;
  const cached = typeof u.cached === 'number' && Number.isFinite(u.cached) ? u.cached : 0;
  const thoughts = typeof u.thoughts === 'number' && Number.isFinite(u.thoughts) ? u.thoughts : 0;
  const tools = typeof u.tools === 'number' && Number.isFinite(u.tools) ? u.tools : 0;
  const totalRaw = typeof u.total === 'number' && Number.isFinite(u.total) ? u.total : 0;
  const total = totalRaw > 0 ? totalRaw : input + output + thoughts + tools;
  return { input, output, cached, thoughts, tools, total };
}

function combineAntiTruncUsage(prev: Usage | null, cur: Usage | null): Usage | null {
  if (!prev) return cur;
  if (!cur) return prev;
  return {
    input: prev.input + cur.input,
    output: prev.output + cur.output,
    cached: prev.cached + cur.cached,
    thoughts: prev.thoughts + cur.thoughts,
    tools: prev.tools + cur.tools,
    total: prev.total + cur.total,
  };
}

function sliceTextChunks(text: string, chunkSize = 128): string[] {
  if (!text) return [];
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + chunkSize);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end--;
      if (end <= i) end = Math.min(text.length, i + 2);
    }
    out.push(text.slice(i, end));
    i = end;
  }
  return out;
}

export function inferProtocol(pathname: string): ApiProtocol {
  if (pathname.startsWith('/v1beta/') || (pathname.startsWith('/v1/models/') && pathname.includes(':'))) {
    return 'GEMINI';
  }
  return 'OPENAI';
}

export function isPrivateLanIPv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  const octets: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || (p.length > 1 && p.startsWith('0'))) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
    octets.push(n);
  }
  const [a, b] = octets;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function preferredLanIPv4(): string | null {
  const ifaces = os.networkInterfaces();
  const candidates: Array<{ priority: number; name: string; ip: string }> = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    const lower = name.toLowerCase();
    if (lower.includes('vethernet') || lower.includes('vmware') || lower.includes('virtualbox') || lower.includes('loopback')) {
      continue;
    }
    const priority = lower.includes('wi-fi') || lower.includes('wlan') ? 0 : lower.includes('ethernet') || lower.includes('以太网') ? 1 : 2;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal && isPrivateLanIPv4(addr.address)) {
        candidates.push({ priority, name, ip: addr.address });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name) || a.ip.localeCompare(b.ip));
  return candidates[0]?.ip ?? null;
}

export interface WorkBuddyUpstreamBridge {
  isEnabled: () => boolean;
  listModels: () => WorkBuddyModelInfo[];
  resolveModel: (requestedId: string) => { upstreamId: string; displayId: string; canonicalId: string } | null;
  openChatCompletion: (
    bodyJson: Record<string, any>,
    upstreamId: string,
    signal: AbortSignal,
  ) => Promise<{ status: number; contentType: string; res: IncomingMessage }>;
}

export interface LocalGatewayPublicHooks {
  brandName?: string;
  isPublicEnabled?: () => boolean;
  allowedPublicHosts?: () => string[];
  renderGuestPortal?: () => string;
  workbuddy?: WorkBuddyUpstreamBridge;
  sseKeepAliveDelayMs?: number;
  sseKeepAliveIntervalMs?: number;
}

export function isAllowedLocalHost(host: string, port: number, allowLan: boolean, allowIpv6Loopback = true): boolean {
  const lower = host.toLowerCase();
  const suffix = `:${port}`;
  let hostname: string;
  if (lower.endsWith(suffix)) {
    hostname = lower.slice(0, -suffix.length);
  } else if (port === 80) {
    hostname = lower;
  } else {
    return false;
  }
  if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
  if (hostname === '[::1]') return allowIpv6Loopback;
  return allowLan && isPrivateLanIPv4(hostname);
}

export function extractHostName(rawHost: string): string {
  const lower = rawHost.trim().toLowerCase();
  if (!lower) return '';
  if (lower.startsWith('[')) {
    const end = lower.indexOf(']');
    return end > 0 ? lower.slice(0, end + 1) : lower;
  }
  const idx = lower.lastIndexOf(':');
  return idx > 0 ? lower.slice(0, idx) : lower;
}

export function isAllowedRequestHost(
  host: string,
  port: number,
  allowLan: boolean,
  allowIpv6Loopback: boolean,
  publicEnabled: boolean,
  allowedPublicHosts: string[],
  allowAnyPublicHost: boolean,
): boolean {
  if (isAllowedLocalHost(host, port, allowLan, allowIpv6Loopback)) return true;
  if (!publicEnabled && !allowAnyPublicHost) return false;
  const hostname = extractHostName(host);
  if (!hostname || /\s/.test(hostname)) return false;
  if (allowAnyPublicHost) return true;
  if (hostname.endsWith('.trycloudflare.com')) return true;
  if (allowedPublicHosts.some((h) => h.toLowerCase() === hostname)) return true;
  return false;
}

export class LocalGateway extends EventEmitter {
  phase: GatewayPhase = 'STOPPED';
  runningSince: number | null = null;
  boundPort: number | null = null;
  private generation = 0;
  private servers: Server[] = [];
  private activeControllers = new Set<AbortController>();
  private quotaSseClosers = new Set<() => void>();
  private readonly signatures = new ThoughtSignatures();

  constructor(
    private readonly state: GatewayState,
    readonly upstream: PlaygroundClient,
    readonly invocations: InvocationStore,
    readonly logs: RuntimeLogStore,
    readonly captures: RawTrafficStore,
    readonly shareKeys?: ShareKeyStore,
    private readonly publicHooks?: LocalGatewayPublicHooks,
  ) {
    super();
  }

  private setPhase(next: GatewayPhase): void {
    this.phase = next;
    this.emit('phase', next);
  }

  async start(): Promise<void> {
    if (this.phase !== 'STOPPED') return;
    this.setPhase('STARTING');
    const sessionGen = ++this.generation;
    const config = this.state.snapshot.config;
    this.upstream.enable();

    try {
      const pubCfg = config.publicAccess;
      const bindAll = config.allowLan || pubCfg?.mode === 'CUSTOM_URL' || Boolean(pubCfg?.allowAnyPublicHost);
      const bindHost = bindAll ? '0.0.0.0' : '127.0.0.1';
      await this.openListener(bindHost, config.port, sessionGen);
      this.boundPort = config.port;

      if (config.ipv6Loopback) {
        try {
          await this.openListener('::1', config.port, sessionGen);
        } catch (err: any) {
          if (!bindAll || err?.code !== 'EADDRINUSE') {
            this.logs.log('HTTP', `IPv6 回环监听失败：${err?.message || String(err)}`, 'WARN');
          }
        }
      }

      const baseUrl = `http://127.0.0.1:${config.port}`;
      if (config.allowLan) {
        const lan = preferredLanIPv4();
        this.logs.log('HTTP', `本地服务已启动：${baseUrl}${lan ? ` · 局域网 http://${lan}:${config.port}` : '（已开启局域网访问）'}`);
      } else {
        this.logs.log('HTTP', `本地服务已启动：${baseUrl}`);
      }

      await this.upstream.refreshAll();
      if (sessionGen === this.generation && (this.phase as GatewayPhase) === 'STARTING') {
        this.runningSince = Date.now();
        this.setPhase('RUNNING');
      }
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  async stop(): Promise<void> {
    const wasActive = this.phase !== 'STOPPED';
    this.generation++;
    this.setPhase('STOPPED');
    this.runningSince = null;
    this.boundPort = null;

    for (const ctrl of this.activeControllers) ctrl.abort();
    this.activeControllers.clear();

    for (const closeSse of [...this.quotaSseClosers]) {
      try { closeSse(); } catch {}
    }
    this.quotaSseClosers.clear();

    // Stop upstream requests/sessions immediately before waiting for HTTP server sockets to drain
    this.upstream.stop();

    const toClose = this.servers;
    this.servers = [];
    await Promise.all(
      toClose.map(
        (srv) =>
          new Promise<void>((resolve) => {
            if (!srv.listening) {
              resolve();
              return;
            }
            let done = false;
            const finish = () => {
              if (done) return;
              done = true;
              clearTimeout(fallbackTimer);
              resolve();
            };
            const fallbackTimer = setTimeout(finish, 2_000);
            fallbackTimer.unref?.();
            try {
              srv.close(() => finish());
              (srv as any).closeIdleConnections?.();
              (srv as any).closeAllConnections?.();
            } catch {
              finish();
            }
          }),
      ),
    );
    if (wasActive) this.logs.log('HTTP', '本地服务已停止');
  }

  private openListener(host: string, port: number, gen: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res, port, gen);
      });
      server.keepAliveTimeout = 65_000;
      server.requestTimeout = 1_830_000;
      server.once('error', (err) => reject(err));
      server.listen(port, host, () => {
        server.removeAllListeners('error');
        server.on('error', (err) => {
          this.logs.log('HTTP', `监听 ${host}:${port} 异常：${err.message}`, 'ERROR');
        });
        this.servers.push(server);
        resolve();
      });
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse, port: number, gen: number): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    const urlObj = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = urlObj.pathname;
    const protocol = inferProtocol(pathname);
    const config = this.state.snapshot.config;

    res.setHeader('Cache-Control', 'no-store');

    try {
      const pubCfg = config.publicAccess;
      const publicEnabled = Boolean(this.publicHooks?.isPublicEnabled?.());
      const allowedPublicHosts = this.publicHooks?.allowedPublicHosts?.() ?? [];
      const allowAnyPublicHost = Boolean(pubCfg?.allowAnyPublicHost);

      const origin = this.validateLocalOrigin(
        req,
        port,
        config.allowLan,
        config.ipv6Loopback,
        publicEnabled,
        allowedPublicHosts,
        allowAnyPublicHost,
      );
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
      } else if (publicEnabled || allowAnyPublicHost) {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
      }
      if (method === 'OPTIONS') {
        if (origin || publicEnabled || allowAnyPublicHost) {
          res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', '*, Authorization, Content-Type, X-API-Key, x-goog-api-key');
        } else {
          res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
        }
        res.writeHead(204);
        res.end();
        return;
      }

      const trimmedPath = pathname.replace(/\/+$/, '') || '/';
      if (
        method === 'GET' &&
        (trimmedPath === '/' ||
          trimmedPath === '/q' ||
          trimmedPath === '/quota' ||
          trimmedPath === '/me' ||
          trimmedPath.startsWith('/u/')) &&
        this.publicHooks?.renderGuestPortal &&
        pubCfg?.guestPortalEnabled !== false
      ) {
        const html = this.publicHooks.renderGuestPortal();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      const query: Record<string, string> = {};
      urlObj.searchParams.forEach((v, k) => {
        if (!(k in query)) query[k] = v;
      });

      const principal = this.authenticateRequest(req, query.key || query.k, config.apiKey);
      if (!principal) {
        throw new GatewayFailure(401, 'Invalid API key');
      }

      if ((method === 'GET' || method === 'POST') && (trimmedPath === '/v1/quota' || trimmedPath === '/quota/info')) {
        const payload = this.buildQuotaPayload(principal);
        if (!payload) throw new GatewayFailure(401, 'Invalid API key');
        this.sendJson(res, 200, payload);
        return;
      }

      if (method === 'GET' && (trimmedPath === '/v1/quota/stream' || trimmedPath === '/quota/stream')) {
        this.handleQuotaStream(req, res, principal);
        return;
      }

      if (method === 'POST' && trimmedPath === '/v1/quota/subkey') {
        if (principal.kind !== 'GUEST' || !principal.shareKey || !this.shareKeys) {
          throw new GatewayFailure(403, '仅支持已授权的成员饭票分出临时孙 Key');
        }
        const rawBody = await this.readBody(req);
        let parsed: any = {};
        try {
          parsed = rawBody.trim() ? JSON.parse(rawBody) : {};
        } catch {
          throw new GatewayFailure(400, '请求体须为合法 JSON');
        }
        try {
          const modelAliases = config.publicAccess?.modelAliases;
          const resolvedQuotas: Record<string, number> = {};
          if (parsed.modelQuotas && typeof parsed.modelQuotas === 'object') {
            for (const [mk, qty] of Object.entries(parsed.modelQuotas as Record<string, unknown>)) {
              const aliasHit = resolveAliasedModelName(mk, modelAliases);
              const canonicalKey = aliasHit ? aliasHit.upstream : mk;
              resolvedQuotas[canonicalKey] = Number(qty);
              if (Number(qty) <= 0) continue;
              const gateBlock = findBlockingModelGate(config.publicAccess, principal.shareKey, canonicalKey);
              if (gateBlock) {
                throw new GatewayFailure(
                  403,
                  gateBlock.rule.notice ||
                    `模型 ${displayModelWithAlias(canonicalKey, modelAliases)} 当前已由管理员临时关停发放，暂不支持分出临时孙 Key。`,
                );
              }
            }
          }
          const sub = this.shareKeys.createSubShareKey(principal.shareKey, {
            name: parsed.name,
            modelQuotas: resolvedQuotas,
            maxConcurrency: parsed.maxConcurrency,
          });
          this.logs.log('Share', `成员「${principal.shareKey.name}」分出了临时孙 Key：${sub.name}`);
          this.sendJson(res, 200, { ok: true, subKey: sub });
        } catch (err: any) {
          if (err instanceof GatewayFailure) throw err;
          throw new GatewayFailure(400, err?.message || '分出临时孙 Key 失败');
        }
        return;
      }

      if (method === 'DELETE' && trimmedPath === '/v1/quota/subkey') {
        if (principal.kind !== 'GUEST' || !principal.shareKey || !this.shareKeys) {
          throw new GatewayFailure(403, '无权限操作临时孙 Key');
        }
        const targetId = query.id || '';
        const target = this.shareKeys.get(targetId);
        if (!target || target.parentKeyId !== principal.shareKey.id) {
          throw new GatewayFailure(404, '未找到由本 Key 分出的临时孙 Key');
        }
        this.shareKeys.delete(target.id);
        this.sendJson(res, 200, { ok: true });
        return;
      }

      if (this.phase !== 'RUNNING') {
        throw new GatewayFailure(503, '本地服务正在启动，正在加载模型目录。');
      }

      const catalog = this.upstream.catalog();
      const modelAliases = config.publicAccess?.modelAliases;
      if (
        method === 'GET' &&
        (trimmedPath === '/v1/models' || trimmedPath === '/models' || trimmedPath === '/v1beta/models')
      ) {
        const includeAntiTrunc = config.publicAccess?.antiTruncationEnabled !== false;
        const includePseudoStream = config.publicAccess?.pseudoStreamEnabled !== false;
        const effectiveCatalog =
          principal.kind === 'GUEST' && principal.shareKey && this.shareKeys
            ? new Catalog(
                catalog.entries.filter(
                  (e) =>
                    this.shareKeys!.isModelAllowed(principal.shareKey!, e.model.name) &&
                    !findBlockingModelGate(config.publicAccess, principal.shareKey, e.model.name),
                ),
                catalog.usesDefaults,
              )
            : catalog;
        let payload: Record<string, unknown>;
        try {
          payload = effectiveCatalog.list(protocol, query, modelAliases, {
            includeAntiTruncation: includeAntiTrunc,
            includePseudoStream,
          });
        } catch (err: any) {
          throw new GatewayFailure(400, err?.message || 'Invalid model list query');
        }
        if (protocol === 'OPENAI' && this.publicHooks?.workbuddy?.isEnabled()) {
          const existingList = Array.isArray(payload.data) ? (payload.data as Record<string, unknown>[]) : [];
          const seen = new Set(existingList.map((item) => String(item.id || '')));
          const wbModels = this.publicHooks.workbuddy.listModels();
          for (const wm of wbModels) {
            const exposedId = displayModelWithAlias(wm.id, modelAliases);
            if (!exposedId || seen.has(exposedId)) continue;
            if (
              principal.kind === 'GUEST' &&
              principal.shareKey &&
              this.shareKeys &&
              (!this.shareKeys.isModelAllowed(principal.shareKey, wm.id) ||
                Boolean(findBlockingModelGate(config.publicAccess, principal.shareKey, wm.id)))
            ) {
              continue;
            }
            seen.add(exposedId);
            const entry: Record<string, unknown> = {
              ...(wm.raw && typeof wm.raw === 'object' ? wm.raw : {}),
              id: exposedId,
              object: 'model',
              created: typeof wm.raw?.created === 'number' ? wm.raw.created : 1_753_600_000,
              owned_by: 'workbuddy',
            };
            if (wm.name) entry.name = wm.name;
            if (wm.description) entry.description = wm.description;
            if (wm.credits) entry.credits = wm.credits;
            if (wm.vendor) entry.vendor = wm.vendor;
            existingList.push(entry);
            if (includeAntiTrunc) {
              const antiId = formatAntiTruncationModelId(exposedId);
              if (!seen.has(antiId)) {
                seen.add(antiId);
                existingList.push({
                  ...entry,
                  id: antiId,
                  ...(wm.name ? { name: `${wm.name} (抗截断)` } : {}),
                });
              }
            }
            if (includePseudoStream) {
              const pseudoId = formatPseudoStreamModelId(exposedId);
              if (!seen.has(pseudoId)) {
                seen.add(pseudoId);
                existingList.push({
                  ...entry,
                  id: pseudoId,
                  ...(wm.name ? { name: `${wm.name} (假流式)` } : {}),
                });
              }
            }
          }
          payload = { object: 'list', data: existingList };
        }
        this.sendJson(res, 200, payload);
        return;
      }

      if (
        method === 'POST' &&
        (trimmedPath === '/v1/chat/completions' || trimmedPath === '/chat/completions' || GEMINI_TARGET_RE.test(pathname))
      ) {
        await this.invoke(req, res, protocol, pathname, query, catalog, gen, principal);
        return;
      }

      throw new GatewayFailure(404, `Unsupported route: ${method} ${pathname}`);
    } catch (err: any) {
      if (err instanceof ClientDisconnected || res.writableEnded) return;
      if (err instanceof GatewayFailure) {
        if (!res.headersSent) {
          if (err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
          this.sendJson(res, err.status, clientError(protocol, err));
        }
        return;
      }
      this.logs.log('HTTP', `${method} ${pathname}：${err?.message || String(err)}`, 'WARN');
      if (!res.headersSent) {
        this.sendJson(res, 500, clientError(protocol, new GatewayFailure(500, 'Local gateway error')));
      }
    }
  }

  private async invoke(
    req: IncomingMessage,
    res: ServerResponse,
    protocol: ApiProtocol,
    pathname: string,
    query: Record<string, string>,
    catalog: Catalog,
    gen: number,
    principal: AuthPrincipal,
  ): Promise<void> {
    const match = GEMINI_TARGET_RE.exec(pathname);
    let decodedMatchModel = match?.[1] ?? '';
    if (decodedMatchModel) {
      try {
        decodedMatchModel = decodeURIComponent(decodedMatchModel);
      } catch {
        // keep raw token if malformed percent-encoding
      }
    }
    const requestedDelivery: Delivery | null = match
      ? match[2] === 'generateContent'
        ? 'ONE'
        : query.alt?.toLowerCase() === 'sse'
          ? 'SSE'
          : 'JSON_ARRAY'
      : null;

    const record: InvocationRecord = {
      id: crypto.randomUUID(),
      startedAt: Date.now(),
      durationMs: 0,
      path: pathname,
      protocol,
      model: decodedMatchModel,
      upstreamModel: '',
      delivery: deliveryLabel(requestedDelivery ?? 'ONE'),
      stream: requestedDelivery !== null && requestedDelivery !== 'ONE',
      status: 'ACTIVE',
      httpStatus: 200,
      accountLabel: '',
      tier: 'UNKNOWN',
      thinking: null,
      imageInput: false,
      groundingSources: 0,
      continuationRounds: 1,
      retries: 0,
      error: null,
      captureId: null,
      callerKeyId: principal.keyId,
      callerName: principal.callerName,
    };
    this.invocations.upsert(record);

    const ctrl = new AbortController();
    this.activeControllers.add(ctrl);
    const onAborted = () => {
      if (!res.writableEnded) ctrl.abort();
    };
    const onResClose = () => {
      if (!res.writableEnded) ctrl.abort();
    };
    req.on('aborted', onAborted);
    res.on('close', onResClose);

    const capturesOn = this.state.snapshot.config.saveCaptures;
    let rawRequestText = '';
    let lastWireBody = '';
    let lastUpstreamRaw = '';
    let clientRawResponse = '';
    let conversion: ResponseConversion | null = null;
    let statusCode = 200;
    let finalStatus: InvocationRecord['status'] = 'SUCCESS';
    let errorMessage: string | null = null;
    let reservation: QuotaReservation | null = null;
    let outputCommitted = false;
    let sseHeadersCommitted = false;
    let lastStreamWriteAt = 0;
    let keepAliveDelayTimer: ReturnType<typeof setTimeout> | null = null;
    let keepAliveHeartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const keepAliveDelayMs = Math.max(20, this.publicHooks?.sseKeepAliveDelayMs ?? 10_000);
    const keepAliveIntervalMs = Math.max(20, this.publicHooks?.sseKeepAliveIntervalMs ?? 15_000);

    const stopKeepAlive = () => {
      if (keepAliveDelayTimer) {
        clearTimeout(keepAliveDelayTimer);
        keepAliveDelayTimer = null;
      }
      if (keepAliveHeartbeatTimer) {
        clearInterval(keepAliveHeartbeatTimer);
        keepAliveHeartbeatTimer = null;
      }
    };

    const ensureSseHeartbeatLoop = (overrideIntervalMs?: number) => {
      const intervalMs = Math.max(20, overrideIntervalMs ?? keepAliveIntervalMs);
      if (keepAliveHeartbeatTimer) return;
      const tickMs = Math.max(20, Math.min(Math.floor(intervalMs / 2), 5_000));
      keepAliveHeartbeatTimer = setInterval(() => {
        if (!sseHeadersCommitted || ctrl.signal.aborted || res.destroyed || res.writableEnded) {
          stopKeepAlive();
          return;
        }
        if (Date.now() - lastStreamWriteAt >= intervalMs) {
          try {
            res.write(': keep-alive\n\n');
            lastStreamWriteAt = Date.now();
          } catch {
            stopKeepAlive();
          }
        }
      }, tickMs);
      keepAliveHeartbeatTimer.unref?.();
    };

    const commitSseHeaders = (overrideIntervalMs?: number) => {
      if (sseHeadersCommitted) return;
      sseHeadersCommitted = true;
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Accel-Buffering': 'no',
      });
      lastStreamWriteAt = Date.now();
      ensureSseHeartbeatLoop(overrideIntervalMs);
    };

    const startSseKeepAlive = () => {
      if (keepAliveDelayTimer || sseHeadersCommitted) {
        if (sseHeadersCommitted) ensureSseHeartbeatLoop();
        return;
      }
      keepAliveDelayTimer = setTimeout(() => {
        keepAliveDelayTimer = null;
        if (ctrl.signal.aborted || res.destroyed || res.writableEnded) return;
        if (!sseHeadersCommitted) {
          commitSseHeaders();
          try {
            res.write(': keep-alive\n\n');
            lastStreamWriteAt = Date.now();
          } catch {
            stopKeepAlive();
          }
        }
      }, keepAliveDelayMs);
      keepAliveDelayTimer.unref?.();
    };

    const updateRecord = (patch: Partial<InvocationRecord>) => {
      Object.assign(record, patch);
      this.invocations.upsert(record);
    };

    try {
      rawRequestText = await this.readBody(req);
      let requestJson: Record<string, any>;
      try {
        const parsed = JSON.parse(rawRequestText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
        requestJson = parsed;
      } catch {
        throw new GatewayFailure(400, 'Request body must be a JSON object');
      }

      const name =
        decodedMatchModel ||
        (typeof requestJson.model === 'string' && requestJson.model.trim() ? requestJson.model.trim() : '') ||
        `pg-${Playground.BOOTSTRAP_MODEL}`;
      const delivery: Delivery = requestedDelivery ?? (requestJson.stream === true ? 'SSE' : 'ONE');
      updateRecord({ model: name, delivery: deliveryLabel(delivery), stream: delivery !== 'ONE' });

      const modelAliases = this.state.snapshot.config.publicAccess?.modelAliases;
      const antiTruncEnabled = this.state.snapshot.config.publicAccess?.antiTruncationEnabled !== false;
      const pseudoStreamEnabled = this.state.snapshot.config.publicAccess?.pseudoStreamEnabled !== false;
      const maxAntiTruncRounds = Math.max(
        1,
        Math.min(8, Math.floor(this.state.snapshot.config.publicAccess?.antiTruncationMaxRounds ?? 4)),
      );
      const spec = catalog.resolve(name, modelAliases);
      if (!spec) {
        const wbBridge = this.publicHooks?.workbuddy;
        const {
          baseName: wbBaseRaw,
          antiTruncation: wbRequestedAntiTrunc,
          pseudoStream: wbRequestedPseudoStream,
        } = stripModelModifiers(name);
        const wbAliasHit = resolveAliasedModelName(wbBaseRaw, modelAliases);
        const wbLookupName = wbAliasHit ? wbAliasHit.upstream : wbBaseRaw;
        const wbTarget = protocol === 'OPENAI' && wbBridge?.isEnabled() ? wbBridge.resolveModel(wbLookupName) : null;
        if (!wbTarget || !wbBridge) {
          throw new GatewayFailure(404, `Model not found: ${name}`);
        }

        if (principal.kind === 'GUEST' && principal.shareKey && this.shareKeys) {
          const gateBlock = findBlockingModelGate(
            this.state.snapshot.config.publicAccess,
            principal.shareKey,
            wbTarget.canonicalId,
          );
          if (gateBlock) {
            throw new GatewayFailure(
              403,
              gateBlock.rule.notice ||
                `模型 ${displayModelWithAlias(wbTarget.canonicalId, modelAliases)} 当前已由管理员临时关停发放，请改用其他模型或等待恢复。`,
            );
          }
          const resv = this.shareKeys.reserveRequest(principal.shareKey, wbTarget.canonicalId);
          if (!resv.ok) {
            throw new GatewayFailure(
              resv.status,
              resv.message,
              resv.retryAfter !== undefined ? String(resv.retryAfter) : undefined,
            );
          }
          reservation = resv.reservation;
        }

        const wbHasImage =
          Array.isArray(requestJson.messages) &&
          requestJson.messages.some(
            (m: any) =>
              Array.isArray(m?.content) &&
              m.content.some((p: any) => p?.type === 'image_url' || p?.type === 'input_image'),
          );
        updateRecord({
          upstreamModel: wbTarget.upstreamId,
          accountLabel: 'WorkBuddy',
          tier: 'UNKNOWN',
          imageInput: wbHasImage,
        });

        const wbAntiTruncActive = Boolean(wbRequestedAntiTrunc && antiTruncEnabled);
        const wbPseudoStreamActive = Boolean(wbRequestedPseudoStream && pseudoStreamEnabled && delivery === 'SSE');

        if (wbPseudoStreamActive) {
          commitSseHeaders(Math.min(keepAliveIntervalMs, 4_000));
          const streamChunkId = 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
          const streamCreated = Math.floor(Date.now() / 1000);
          const writeWbPseudoChunk = (obj: Record<string, any>) => {
            if (res.destroyed || res.writableEnded) return;
            const payload = `data: ${JSON.stringify(obj)}\n\n`;
            res.write(payload);
            lastStreamWriteAt = Date.now();
            outputCommitted = true;
            if (capturesOn && clientRawResponse.length < 512 * 1024) {
              clientRawResponse += payload;
            }
          };

          // Immediately signal stream open with empty assistant role delta
          writeWbPseudoChunk({
            id: streamChunkId,
            object: 'chat.completion.chunk',
            created: streamCreated,
            model: name,
            choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
          });

          const wbPseudoBaseRaw: Record<string, any> = { ...requestJson, stream: false };
          delete wbPseudoBaseRaw.stream_options;
          const useSentinel = wbAntiTruncActive ? shouldUseSentinelForOpenAI(wbPseudoBaseRaw) : false;
          const baseWbBody = useSentinel ? injectSentinelIntoOpenAIBody(wbPseudoBaseRaw) : wbPseudoBaseRaw;
          const roundsLimit = wbAntiTruncActive ? maxAntiTruncRounds : 1;

          let currentWbBody = baseWbBody;
          let totalVisibleText = '';
          let totalReasoningText = '';
          let totalToolCalls: any[] = [];
          let firstChunkAt: number | null = null;
          let lastFinishReason: string | null = null;
          let anyBlocked = false;
          let anyHadToolCalls = false;
          let anySentinelFound = false;
          let sumPromptTok = 0;
          let sumCompTok = 0;
          let sumThoughtTok = 0;
          let sumTotalTok = 0;
          let hasAnyUsage = false;

          for (let round = 1; round <= roundsLimit; round++) {
            const sentinelFilter = useSentinel ? new SentinelStreamFilter() : null;
            const deduper = wbAntiTruncActive && round > 1 ? new OverlapDeduper(totalVisibleText) : null;
            let roundRawContent = '';
            let roundFinishReason: string | null = null;
            let roundHadToolCalls = false;
            let roundBlocked = false;
            let roundUsage: { prompt: number; comp: number; thought: number; total: number } | null = null;

            const recordRoundUsageSample = (usage: any) => {
              if (!usage || typeof usage !== 'object') return;
              const prompt = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0;
              const comp = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0;
              const thought =
                typeof usage.completion_tokens_details?.reasoning_tokens === 'number'
                  ? usage.completion_tokens_details.reasoning_tokens
                  : 0;
              const total =
                typeof usage.total_tokens === 'number' && usage.total_tokens > 0 ? usage.total_tokens : prompt + comp;
              if (!roundUsage) {
                roundUsage = { prompt, comp, thought, total };
              } else {
                roundUsage = {
                  prompt: Math.max(roundUsage.prompt, prompt),
                  comp: Math.max(roundUsage.comp, comp),
                  thought: Math.max(roundUsage.thought, thought),
                  total: Math.max(roundUsage.total, total),
                };
              }
            };

            let wbResp: { status: number; contentType: string; res: IncomingMessage };
            try {
              wbResp = await wbBridge.openChatCompletion(currentWbBody, wbTarget.upstreamId, ctrl.signal);
              this.ensureLive(gen);
            } catch (openErr: any) {
              if (ctrl.signal.aborted || openErr instanceof ClientDisconnected) {
                throw new ClientDisconnected(openErr);
              }
              if (round > 1 && totalVisibleText.trim().length > 0) break;
              throw openErr;
            }

            const isErrorStatus = wbResp.status < 200 || wbResp.status >= 300;
            if (isErrorStatus) {
              const errChunks: Buffer[] = [];
              let errLen = 0;
              for await (const chunk of wbResp.res) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                if (errLen < 64 * 1024) {
                  errChunks.push(buf);
                  errLen += buf.length;
                }
              }
              const errText = Buffer.concat(errChunks).toString('utf8');
              if (capturesOn) lastUpstreamRaw = errText;
              if (round > 1 && totalVisibleText.trim().length > 0) break;
              stopKeepAlive();
              let errMsg = `WorkBuddy 上游返回 HTTP ${wbResp.status}`;
              try {
                const parsedErr = JSON.parse(errText);
                if (typeof parsedErr?.error?.message === 'string' && parsedErr.error.message.trim()) {
                  errMsg = parsedErr.error.message.trim();
                } else if (typeof parsedErr?.message === 'string' && parsedErr.message.trim()) {
                  errMsg = parsedErr.message.trim();
                }
              } catch {
                if (errText.trim()) errMsg = errText.trim().slice(0, 300);
              }
              const retryAfter =
                typeof wbResp.res.headers['retry-after'] === 'string' ? wbResp.res.headers['retry-after'] : undefined;
              const failure = new GatewayFailure(wbResp.status, errMsg, retryAfter);
              statusCode = failure.status;
              finalStatus = 'ERROR';
              errorMessage = failure.message;
              try {
                if (!res.destroyed && !res.writableEnded) {
                  res.write(`data: ${JSON.stringify(clientError(protocol, failure))}\n\ndata: [DONE]\n\n`);
                  res.end();
                }
              } catch {}
              return;
            }

            const isUpstreamSse = wbResp.contentType.toLowerCase().includes('text/event-stream');
            if (isUpstreamSse) {
              // Gracefully assemble full response even if upstream returned SSE despite stream:false
              const toolMap = new Map<number, any>();
              let lineBuf = '';
              const consumeLine = (rawLine: string) => {
                const line = rawLine.trim();
                if (!line.startsWith('data:')) return;
                const payload = line.slice(5).trim();
                if (!payload || payload === '[DONE]') return;
                let obj: any;
                try {
                  obj = JSON.parse(payload);
                } catch {
                  return;
                }
                if (obj.usage) recordRoundUsageSample(obj.usage);
                const choice = obj.choices?.[0];
                if (!choice) return;
                if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
                  roundFinishReason = choice.finish_reason;
                  const frUpper = choice.finish_reason.toUpperCase();
                  if (frUpper === 'CONTENT_FILTER') roundBlocked = true;
                  if (frUpper === 'TOOL_CALLS' || frUpper === 'FUNCTION_CALL') roundHadToolCalls = true;
                }
                const delta = choice.delta;
                if (!delta || typeof delta !== 'object') return;
                if (typeof delta.reasoning_content === 'string') totalReasoningText += delta.reasoning_content;
                if (typeof delta.content === 'string') roundRawContent += delta.content;
                if (Array.isArray(delta.tool_calls)) {
                  roundHadToolCalls = true;
                  for (const tc of delta.tool_calls) {
                    const idx = typeof tc.index === 'number' ? tc.index : toolMap.size;
                    const existing = toolMap.get(idx) ?? {
                      index: idx,
                      id: tc.id || '',
                      type: tc.type || 'function',
                      function: { name: '', arguments: '' },
                    };
                    if (tc.id) existing.id = tc.id;
                    if (tc.type) existing.type = tc.type;
                    if (tc.function?.name) existing.function.name += tc.function.name;
                    if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
                    toolMap.set(idx, existing);
                  }
                }
              };
              for await (const chunk of wbResp.res) {
                this.ensureLive(gen);
                const str = (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)).toString('utf8');
                if (firstChunkAt === null) {
                  firstChunkAt = Date.now();
                  updateRecord({ ttftMs: Math.max(0, firstChunkAt - record.startedAt) });
                }
                if (capturesOn && lastUpstreamRaw.length < 512 * 1024) lastUpstreamRaw += str;
                lineBuf += str;
                let nlIdx = lineBuf.indexOf('\n');
                while (nlIdx >= 0) {
                  consumeLine(lineBuf.slice(0, nlIdx));
                  lineBuf = lineBuf.slice(nlIdx + 1);
                  nlIdx = lineBuf.indexOf('\n');
                }
              }
              if (lineBuf.trim()) consumeLine(lineBuf);
              if (toolMap.size > 0) {
                totalToolCalls.push(...[...toolMap.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v));
              }
            } else {
              const bodyChunks: Buffer[] = [];
              for await (const chunk of wbResp.res) {
                bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
              }
              this.ensureLive(gen);
              const bodyText = Buffer.concat(bodyChunks).toString('utf8');
              if (capturesOn) lastUpstreamRaw = bodyText;
              if (firstChunkAt === null) {
                firstChunkAt = Date.now();
                updateRecord({ ttftMs: Math.max(0, firstChunkAt - record.startedAt) });
              }
              let parsedBody: any = null;
              try {
                parsedBody = JSON.parse(bodyText);
              } catch {
                parsedBody = null;
              }
              if (parsedBody && typeof parsedBody === 'object') {
                if (parsedBody.usage) recordRoundUsageSample(parsedBody.usage);
                const choice = parsedBody.choices?.[0];
                if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
                  roundFinishReason = choice.finish_reason;
                  const frUpper = choice.finish_reason.toUpperCase();
                  if (frUpper === 'CONTENT_FILTER') roundBlocked = true;
                  if (frUpper === 'TOOL_CALLS' || frUpper === 'FUNCTION_CALL') roundHadToolCalls = true;
                }
                const msg = choice?.message;
                if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content) {
                  totalReasoningText += msg.reasoning_content;
                }
                if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) {
                  roundHadToolCalls = true;
                  totalToolCalls.push(...msg.tool_calls);
                }
                if (typeof msg?.content === 'string') {
                  roundRawContent = msg.content;
                }
              }
            }

            let roundVisibleText = roundRawContent;
            if (deduper) {
              roundVisibleText = deduper.push(roundVisibleText) + deduper.flush();
            }
            if (sentinelFilter) {
              roundVisibleText = sentinelFilter.push(roundVisibleText) + sentinelFilter.flush();
            }
            if (roundVisibleText) {
              totalVisibleText += roundVisibleText;
            }

            if (roundUsage) {
              const ru = roundUsage as { prompt: number; comp: number; thought: number; total: number };
              sumPromptTok += ru.prompt;
              sumCompTok += ru.comp;
              sumThoughtTok += ru.thought;
              sumTotalTok += ru.total;
              hasAnyUsage = true;
              updateRecord({
                inputTokens: sumPromptTok,
                outputTokens: sumCompTok,
                thoughtTokens: sumThoughtTok > 0 ? sumThoughtTok : null,
                totalTokens: sumTotalTok,
              });
            }
            if (roundFinishReason) lastFinishReason = roundFinishReason;
            if (roundBlocked) anyBlocked = true;
            if (roundHadToolCalls) anyHadToolCalls = true;
            if (sentinelFilter?.sentinelFound) anySentinelFound = true;

            if (
              wbAntiTruncActive &&
              shouldContinueGeneration({
                round,
                maxRounds: roundsLimit,
                useSentinel,
                sentinelFound: sentinelFilter?.sentinelFound ?? false,
                finishReason: roundFinishReason,
                hadToolCalls: roundHadToolCalls,
                blocked: roundBlocked,
                roundVisibleText,
                totalVisibleText,
                streamErrored: false,
              })
            ) {
              updateRecord({ continuationRounds: round + 1 });
              currentWbBody = buildOpenAIContinuationBody(baseWbBody, totalVisibleText, useSentinel);
              continue;
            }
            break;
          }

          stopKeepAlive();
          for (const piece of sliceTextChunks(totalReasoningText, 128)) {
            writeWbPseudoChunk({
              id: streamChunkId,
              object: 'chat.completion.chunk',
              created: streamCreated,
              model: name,
              choices: [{ index: 0, delta: { reasoning_content: piece }, finish_reason: null }],
            });
          }
          for (const piece of sliceTextChunks(totalVisibleText, 128)) {
            writeWbPseudoChunk({
              id: streamChunkId,
              object: 'chat.completion.chunk',
              created: streamCreated,
              model: name,
              choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
            });
          }
          if (totalToolCalls.length > 0) {
            const indexedTools = totalToolCalls.map((tc: any, idx: number) => ({
              ...tc,
              index: typeof tc.index === 'number' ? tc.index : idx,
            }));
            writeWbPseudoChunk({
              id: streamChunkId,
              object: 'chat.completion.chunk',
              created: streamCreated,
              model: name,
              choices: [{ index: 0, delta: { tool_calls: indexedTools }, finish_reason: null }],
            });
          }
          const finalWbFinish = anyBlocked
            ? 'content_filter'
            : anyHadToolCalls
              ? 'tool_calls'
              : anySentinelFound
                ? 'stop'
                : (lastFinishReason || 'stop');
          writeWbPseudoChunk({
            id: streamChunkId,
            object: 'chat.completion.chunk',
            created: streamCreated,
            model: name,
            choices: [{ index: 0, delta: {}, finish_reason: finalWbFinish }],
          });
          if (hasAnyUsage && (requestJson.stream_options?.include_usage ?? true)) {
            writeWbPseudoChunk({
              id: streamChunkId,
              object: 'chat.completion.chunk',
              created: streamCreated,
              model: name,
              choices: [],
              usage: {
                prompt_tokens: sumPromptTok,
                completion_tokens: sumCompTok,
                total_tokens: sumTotalTok,
                ...(sumThoughtTok > 0 ? { completion_tokens_details: { reasoning_tokens: sumThoughtTok } } : {}),
              },
            });
          }
          if (!res.destroyed && !res.writableEnded) {
            res.write('data: [DONE]\n\n');
            if (capturesOn && clientRawResponse.length < 512 * 1024) clientRawResponse += 'data: [DONE]\n\n';
            res.end();
          }
          return;
        }

        if (wbAntiTruncActive) {
          if (delivery === 'SSE') {
            startSseKeepAlive();
          }
          const useSentinel = shouldUseSentinelForOpenAI(requestJson);
          const baseWbBody = useSentinel ? injectSentinelIntoOpenAIBody(requestJson) : { ...requestJson };
          let currentWbBody = baseWbBody;
          let totalVisibleText = '';
          let totalReasoningText = '';
          let totalToolCalls: any[] = [];
          let firstChunkAt: number | null = null;
          let streamChunkId = 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
          let streamCreated = Math.floor(Date.now() / 1000);
          let lastFinishReason: string | null = null;
          let anyBlocked = false;
          let anyHadToolCalls = false;
          let anySentinelFound = false;
          let emittedRoleHeader = false;
          let handledAsSse = delivery === 'SSE';
          let sumPromptTok = 0;
          let sumCompTok = 0;
          let sumThoughtTok = 0;
          let sumTotalTok = 0;
          let hasAnyUsage = false;

          const updateCumulativeWbUsage = (roundUsage: { prompt: number; comp: number; thought: number; total: number } | null) => {
            if (!roundUsage) return;
            const p = sumPromptTok + roundUsage.prompt;
            const c = sumCompTok + roundUsage.comp;
            const th = sumThoughtTok + roundUsage.thought;
            const t = sumTotalTok + roundUsage.total;
            updateRecord({
              inputTokens: p,
              outputTokens: c,
              thoughtTokens: th > 0 ? th : null,
              totalTokens: t,
            });
          };

          const writeWbSseObj = (obj: Record<string, any>) => {
            if (res.destroyed || res.writableEnded) return;
            const payload = `data: ${JSON.stringify(obj)}\n\n`;
            res.write(payload);
            lastStreamWriteAt = Date.now();
            outputCommitted = true;
            if (capturesOn && clientRawResponse.length < 512 * 1024) {
              clientRawResponse += payload;
            }
          };

          for (let round = 1; round <= maxAntiTruncRounds; round++) {
            const sentinelFilter = useSentinel ? new SentinelStreamFilter() : null;
            const deduper = round > 1 ? new OverlapDeduper(totalVisibleText) : null;
            let roundVisibleText = '';
            let roundFinishReason: string | null = null;
            let roundHadToolCalls = false;
            let roundBlocked = false;
            let streamErrored = false;
            let roundUsage: { prompt: number; comp: number; thought: number; total: number } | null = null;

            const recordRoundUsageSample = (usage: any) => {
              if (!usage || typeof usage !== 'object') return;
              const prompt = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0;
              const comp = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0;
              const thought =
                typeof usage.completion_tokens_details?.reasoning_tokens === 'number'
                  ? usage.completion_tokens_details.reasoning_tokens
                  : 0;
              const total =
                typeof usage.total_tokens === 'number' && usage.total_tokens > 0
                  ? usage.total_tokens
                  : prompt + comp;
              if (!roundUsage) {
                roundUsage = { prompt, comp, thought, total };
              } else {
                roundUsage = {
                  prompt: Math.max(roundUsage.prompt, prompt),
                  comp: Math.max(roundUsage.comp, comp),
                  thought: Math.max(roundUsage.thought, thought),
                  total: Math.max(roundUsage.total, total),
                };
              }
              updateCumulativeWbUsage(roundUsage);
            };

            let wbResp: { status: number; contentType: string; res: IncomingMessage };
            try {
              wbResp = await wbBridge.openChatCompletion(currentWbBody, wbTarget.upstreamId, ctrl.signal);
              this.ensureLive(gen);
            } catch (openErr: any) {
              if (ctrl.signal.aborted || openErr instanceof ClientDisconnected) {
                throw new ClientDisconnected(openErr);
              }
              if (round > 1 && totalVisibleText.trim().length > 0) {
                this.logs.log(
                  'AntiTrunc',
                  `[${name}] WorkBuddy 第 ${round} 轮续写连接失败，保留前 ${round - 1} 轮内容正常结束：${openErr?.message || String(openErr)}`,
                  'WARN',
                );
                break;
              }
              throw openErr;
            }

            const isErrorStatus = wbResp.status < 200 || wbResp.status >= 300;
            if (isErrorStatus) {
              const errChunks: Buffer[] = [];
              let errLen = 0;
              for await (const chunk of wbResp.res) {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                if (errLen < 64 * 1024) {
                  errChunks.push(buf);
                  errLen += buf.length;
                }
              }
              const errText = Buffer.concat(errChunks).toString('utf8');
              if (capturesOn) lastUpstreamRaw = errText;
              if (round > 1 && totalVisibleText.trim().length > 0) {
                this.logs.log(
                  'AntiTrunc',
                  `[${name}] WorkBuddy 第 ${round} 轮续写返回 HTTP ${wbResp.status}，保留已生成内容正常结束`,
                  'WARN',
                );
                break;
              }
              stopKeepAlive();
              let errMsg = `WorkBuddy 上游返回 HTTP ${wbResp.status}`;
              try {
                const parsedErr = JSON.parse(errText);
                if (typeof parsedErr?.error?.message === 'string' && parsedErr.error.message.trim()) {
                  errMsg = parsedErr.error.message.trim();
                } else if (typeof parsedErr?.message === 'string' && parsedErr.message.trim()) {
                  errMsg = parsedErr.message.trim();
                }
              } catch {
                if (errText.trim()) errMsg = errText.trim().slice(0, 300);
              }
              const retryAfter =
                typeof wbResp.res.headers['retry-after'] === 'string' ? wbResp.res.headers['retry-after'] : undefined;
              const failure = new GatewayFailure(wbResp.status, errMsg, retryAfter);
              if (sseHeadersCommitted) {
                statusCode = failure.status;
                finalStatus = 'ERROR';
                errorMessage = failure.message;
                try {
                  if (!res.destroyed && !res.writableEnded) {
                    res.write(`data: ${JSON.stringify(clientError(protocol, failure))}\n\ndata: [DONE]\n\n`);
                    res.end();
                  }
                } catch {}
                return;
              }
              throw failure;
            }

            const isSseResp =
              delivery === 'SSE' && wbResp.contentType.toLowerCase().includes('text/event-stream');
            if (round === 1) handledAsSse = isSseResp;

            if (isSseResp) {
              commitSseHeaders();
              let lineBuf = '';
              let flushedRound = false;

              const emitTextPiece = (piece: string) => {
                if (!piece) return;
                roundVisibleText += piece;
                totalVisibleText += piece;
                const delta: Record<string, any> = { content: piece };
                if (!emittedRoleHeader) {
                  delta.role = 'assistant';
                  emittedRoleHeader = true;
                }
                writeWbSseObj({
                  id: streamChunkId,
                  object: 'chat.completion.chunk',
                  created: streamCreated,
                  model: name,
                  choices: [{ index: 0, delta, finish_reason: null }],
                });
              };

              const flushWbSseBuffers = () => {
                if (flushedRound) return;
                flushedRound = true;
                let tail = '';
                if (deduper) {
                  const dt = deduper.flush();
                  if (dt) tail += sentinelFilter ? sentinelFilter.push(dt) : dt;
                }
                if (sentinelFilter) tail += sentinelFilter.flush();
                if (tail) emitTextPiece(tail);
              };

              const processSseLine = (rawLine: string) => {
                const line = rawLine.trim();
                if (!line.startsWith('data:')) return;
                const payload = line.slice(5).trim();
                if (!payload || payload === '[DONE]') return;
                let obj: any;
                try {
                  obj = JSON.parse(payload);
                } catch {
                  return;
                }
                if (typeof obj.id === 'string' && obj.id && round === 1) streamChunkId = obj.id;
                if (typeof obj.created === 'number' && round === 1) streamCreated = obj.created;
                if (obj.usage) recordRoundUsageSample(obj.usage);

                const choice = obj.choices?.[0];
                if (!choice) return;
                if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
                  roundFinishReason = choice.finish_reason;
                  const frUpper = choice.finish_reason.toUpperCase();
                  if (frUpper === 'CONTENT_FILTER') roundBlocked = true;
                  if (frUpper === 'TOOL_CALLS' || frUpper === 'FUNCTION_CALL') roundHadToolCalls = true;
                }

                const delta = choice.delta;
                if (!delta || typeof delta !== 'object') return;

                const outDelta: Record<string, any> = {};
                if (delta.role && !emittedRoleHeader) {
                  outDelta.role = delta.role;
                  emittedRoleHeader = true;
                }
                if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
                  outDelta.reasoning_content = delta.reasoning_content;
                }
                if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
                  roundHadToolCalls = true;
                  outDelta.tool_calls = delta.tool_calls;
                }
                if (typeof delta.content === 'string' && delta.content.length > 0) {
                  let piece = delta.content;
                  if (deduper) piece = deduper.push(piece);
                  if (sentinelFilter && piece) piece = sentinelFilter.push(piece);
                  if (piece.length > 0) {
                    roundVisibleText += piece;
                    totalVisibleText += piece;
                    outDelta.content = piece;
                  }
                }
                if (Object.keys(outDelta).length > 0) {
                  if (!emittedRoleHeader) {
                    outDelta.role = 'assistant';
                    emittedRoleHeader = true;
                  }
                  writeWbSseObj({
                    id: streamChunkId,
                    object: 'chat.completion.chunk',
                    created: streamCreated,
                    model: name,
                    choices: [{ index: 0, delta: outDelta, finish_reason: null }],
                  });
                }
              };

              try {
                for await (const chunk of wbResp.res) {
                  this.ensureLive(gen);
                  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                  if (firstChunkAt === null) {
                    firstChunkAt = Date.now();
                    updateRecord({ ttftMs: firstChunkAt - record.startedAt });
                  }
                  const str = buf.toString('utf8');
                  if (capturesOn && lastUpstreamRaw.length < 512 * 1024) lastUpstreamRaw += str;
                  lineBuf += str;
                  let nlIdx = lineBuf.indexOf('\n');
                  while (nlIdx >= 0) {
                    processSseLine(lineBuf.slice(0, nlIdx));
                    lineBuf = lineBuf.slice(nlIdx + 1);
                    nlIdx = lineBuf.indexOf('\n');
                  }
                }
                if (lineBuf.trim()) processSseLine(lineBuf);
                flushWbSseBuffers();
              } catch (streamErr: any) {
                if (ctrl.signal.aborted || streamErr instanceof ClientDisconnected) {
                  throw new ClientDisconnected(streamErr);
                }
                flushWbSseBuffers();
                if (totalVisibleText.trim().length === 0) {
                  stopKeepAlive();
                  statusCode = 502;
                  finalStatus = 'ERROR';
                  errorMessage = streamErr?.message || 'WorkBuddy 流式响应中断';
                  try {
                    if (!res.destroyed && !res.writableEnded) {
                      res.write(
                        `data: ${JSON.stringify(clientError(protocol, new GatewayFailure(502, errorMessage!)))}\n\ndata: [DONE]\n\n`,
                      );
                      res.end();
                    }
                  } catch {}
                  return;
                }
                streamErrored = true;
                this.logs.log(
                  'AntiTrunc',
                  `[${name}] WorkBuddy 第 ${round} 轮流式中断（已收到 ${totalVisibleText.length} 字），尝试自动续写`,
                  'WARN',
                );
              }
            } else {
              // Non-stream JSON round for WorkBuddy
              const bodyChunks: Buffer[] = [];
              for await (const chunk of wbResp.res) {
                bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
              }
              this.ensureLive(gen);
              const bodyText = Buffer.concat(bodyChunks).toString('utf8');
              if (capturesOn) lastUpstreamRaw = bodyText;
              if (firstChunkAt === null) {
                firstChunkAt = Date.now();
                updateRecord({ ttftMs: Math.max(0, firstChunkAt - record.startedAt) });
              }
              let parsedBody: any = null;
              try {
                parsedBody = JSON.parse(bodyText);
              } catch {
                parsedBody = null;
              }
              if (parsedBody && typeof parsedBody === 'object') {
                if (typeof parsedBody.id === 'string' && parsedBody.id && round === 1) streamChunkId = parsedBody.id;
                if (typeof parsedBody.created === 'number' && round === 1) streamCreated = parsedBody.created;
                if (parsedBody.usage) recordRoundUsageSample(parsedBody.usage);
                const choice = parsedBody.choices?.[0];
                if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
                  roundFinishReason = choice.finish_reason;
                  const frUpper = choice.finish_reason.toUpperCase();
                  if (frUpper === 'CONTENT_FILTER') roundBlocked = true;
                  if (frUpper === 'TOOL_CALLS' || frUpper === 'FUNCTION_CALL') roundHadToolCalls = true;
                }
                const msg = choice?.message;
                if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content) {
                  totalReasoningText += msg.reasoning_content;
                }
                if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) {
                  roundHadToolCalls = true;
                  totalToolCalls.push(...msg.tool_calls);
                }
                const rawContent = typeof msg?.content === 'string' ? msg.content : '';
                let piece = rawContent;
                if (deduper) {
                  piece = deduper.push(piece) + deduper.flush();
                }
                if (sentinelFilter) {
                  piece = sentinelFilter.push(piece) + sentinelFilter.flush();
                }
                if (piece) {
                  roundVisibleText += piece;
                  totalVisibleText += piece;
                }
              }
            }

            if (roundUsage) {
              const ru = roundUsage as { prompt: number; comp: number; thought: number; total: number };
              sumPromptTok += ru.prompt;
              sumCompTok += ru.comp;
              sumThoughtTok += ru.thought;
              sumTotalTok += ru.total;
              hasAnyUsage = true;
              updateRecord({
                inputTokens: sumPromptTok,
                outputTokens: sumCompTok,
                thoughtTokens: sumThoughtTok > 0 ? sumThoughtTok : null,
                totalTokens: sumTotalTok,
              });
            }
            if (roundFinishReason) lastFinishReason = roundFinishReason;
            if (roundBlocked) anyBlocked = true;
            if (roundHadToolCalls) anyHadToolCalls = true;
            if (sentinelFilter?.sentinelFound) anySentinelFound = true;

            const needMore = shouldContinueGeneration({
              round,
              maxRounds: maxAntiTruncRounds,
              useSentinel,
              sentinelFound: sentinelFilter?.sentinelFound ?? false,
              finishReason: roundFinishReason,
              hadToolCalls: roundHadToolCalls,
              blocked: roundBlocked,
              roundVisibleText,
              totalVisibleText,
              streamErrored,
            });
            if (needMore) {
              updateRecord({ continuationRounds: round + 1 });
              this.logs.log(
                'AntiTrunc',
                `[${name}] WorkBuddy 第 ${round} 轮未完整结束（finish=${roundFinishReason ?? 'none'}, sentinel=${sentinelFilter?.sentinelFound ?? false}），自动续写第 ${round + 1}/${maxAntiTruncRounds} 轮`,
                'INFO',
              );
              currentWbBody = buildOpenAIContinuationBody(baseWbBody, totalVisibleText, useSentinel);
              continue;
            }
            break;
          }

          stopKeepAlive();
          const finalWbFinish = anyBlocked
            ? 'content_filter'
            : anyHadToolCalls
              ? 'tool_calls'
              : anySentinelFound
                ? 'stop'
                : (lastFinishReason || 'stop');
          const finalUsageObj = hasAnyUsage
            ? {
                prompt_tokens: sumPromptTok,
                completion_tokens: sumCompTok,
                total_tokens: sumTotalTok,
                ...(sumThoughtTok > 0 ? { completion_tokens_details: { reasoning_tokens: sumThoughtTok } } : {}),
              }
            : undefined;

          if (handledAsSse) {
            commitSseHeaders();
            if (!emittedRoleHeader) {
              writeWbSseObj({
                id: streamChunkId,
                object: 'chat.completion.chunk',
                created: streamCreated,
                model: name,
                choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
              });
            }
            writeWbSseObj({
              id: streamChunkId,
              object: 'chat.completion.chunk',
              created: streamCreated,
              model: name,
              choices: [{ index: 0, delta: {}, finish_reason: finalWbFinish }],
            });
            if (finalUsageObj && (requestJson.stream_options?.include_usage ?? true)) {
              writeWbSseObj({
                id: streamChunkId,
                object: 'chat.completion.chunk',
                created: streamCreated,
                model: name,
                choices: [],
                usage: finalUsageObj,
              });
            }
            if (!res.destroyed && !res.writableEnded) {
              res.write('data: [DONE]\n\n');
              if (capturesOn && clientRawResponse.length < 512 * 1024) clientRawResponse += 'data: [DONE]\n\n';
              res.end();
            }
          } else {
            const msgOut: Record<string, any> = { role: 'assistant', content: totalVisibleText };
            if (totalReasoningText) msgOut.reasoning_content = totalReasoningText;
            if (totalToolCalls.length > 0) msgOut.tool_calls = totalToolCalls;
            const outJson = JSON.stringify({
              id: streamChunkId,
              object: 'chat.completion',
              created: streamCreated,
              model: name,
              choices: [{ index: 0, message: msgOut, finish_reason: finalWbFinish }],
              ...(finalUsageObj ? { usage: finalUsageObj } : {}),
            });
            if (capturesOn) clientRawResponse = outJson;
            if (sseHeadersCommitted) {
              if (!res.destroyed && !res.writableEnded) {
                res.write(`data: ${outJson}\n\ndata: [DONE]\n\n`);
                res.end();
              }
            } else {
              this.sendJsonString(res, 200, outJson);
            }
            outputCommitted = true;
          }
          return;
        }

        if (delivery === 'SSE') {
          startSseKeepAlive();
        }
        const wbResp = await wbBridge.openChatCompletion(requestJson, wbTarget.upstreamId, ctrl.signal);
        this.ensureLive(gen);

        const isErrorStatus = wbResp.status < 200 || wbResp.status >= 300;
        const isSseResp = delivery === 'SSE' && !isErrorStatus && wbResp.contentType.toLowerCase().includes('text/event-stream');

        const applyOpenAiUsage = (usage: any) => {
          if (!usage || typeof usage !== 'object') return;
          const promptTok = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : null;
          const compTok = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : null;
          const totalTok =
            typeof usage.total_tokens === 'number'
              ? usage.total_tokens
              : promptTok !== null || compTok !== null
                ? (promptTok ?? 0) + (compTok ?? 0)
                : null;
          const thoughtTok =
            typeof usage.completion_tokens_details?.reasoning_tokens === 'number'
              ? usage.completion_tokens_details.reasoning_tokens
              : null;
          if (promptTok !== null || compTok !== null || totalTok !== null) {
            updateRecord({
              inputTokens: promptTok,
              outputTokens: compTok,
              thoughtTokens: thoughtTok,
              totalTokens: totalTok,
            });
          }
        };

        if (isErrorStatus) {
          stopKeepAlive();
          const errChunks: Buffer[] = [];
          let errLen = 0;
          for await (const chunk of wbResp.res) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (errLen < 64 * 1024) {
              errChunks.push(buf);
              errLen += buf.length;
            }
          }
          const errText = Buffer.concat(errChunks).toString('utf8');
          if (capturesOn) lastUpstreamRaw = errText;
          let errMsg = `WorkBuddy 上游返回 HTTP ${wbResp.status}`;
          try {
            const parsedErr = JSON.parse(errText);
            if (typeof parsedErr?.error?.message === 'string' && parsedErr.error.message.trim()) {
              errMsg = parsedErr.error.message.trim();
            } else if (typeof parsedErr?.message === 'string' && parsedErr.message.trim()) {
              errMsg = parsedErr.message.trim();
            }
          } catch {
            if (errText.trim()) errMsg = errText.trim().slice(0, 300);
          }
          const retryAfter = typeof wbResp.res.headers['retry-after'] === 'string' ? wbResp.res.headers['retry-after'] : undefined;
          const failure = new GatewayFailure(wbResp.status, errMsg, retryAfter);
          if (sseHeadersCommitted) {
            statusCode = failure.status;
            finalStatus = 'ERROR';
            errorMessage = failure.message;
            try {
              if (!res.destroyed && !res.writableEnded) {
                res.write(`data: ${JSON.stringify(clientError(protocol, failure))}\n\ndata: [DONE]\n\n`);
                res.end();
              }
            } catch {}
            return;
          }
          throw failure;
        }

        if (!isSseResp) {
          stopKeepAlive();
          const bodyChunks: Buffer[] = [];
          for await (const chunk of wbResp.res) {
            bodyChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          this.ensureLive(gen);
          const bodyText = Buffer.concat(bodyChunks).toString('utf8');
          if (capturesOn) {
            lastUpstreamRaw = bodyText;
            clientRawResponse = bodyText;
          }
          updateRecord({ ttftMs: Math.max(0, Date.now() - record.startedAt) });
          try {
            const parsedBody = JSON.parse(bodyText);
            applyOpenAiUsage(parsedBody?.usage);
          } catch {
            // non-JSON 200 passthrough
          }
          if (sseHeadersCommitted) {
            if (!res.destroyed && !res.writableEnded) {
              res.write(`data: ${bodyText}\n\ndata: [DONE]\n\n`);
              res.end();
            }
          } else {
            res.writeHead(wbResp.status, {
              'Content-Type': wbResp.contentType || 'application/json; charset=utf-8',
              'Cache-Control': 'no-store',
            });
            res.end(bodyText);
          }
          outputCommitted = true;
          return;
        }

        // Real-time SSE passthrough with zero-buffering forwarding, keep-alive & live usage sniffing
        commitSseHeaders();
        let firstChunkAt: number | null = null;
        let lineBuf = '';

        const sniffSseLines = (text: string) => {
          lineBuf += text;
          let nlIdx = lineBuf.indexOf('\n');
          while (nlIdx >= 0) {
            const line = lineBuf.slice(0, nlIdx).trim();
            lineBuf = lineBuf.slice(nlIdx + 1);
            if (line.startsWith('data:')) {
              const payload = line.slice(5).trim();
              if (payload && payload !== '[DONE]') {
                try {
                  const obj = JSON.parse(payload);
                  if (obj?.usage) applyOpenAiUsage(obj.usage);
                } catch {
                  // ignore non-JSON SSE data line
                }
              }
            }
            nlIdx = lineBuf.indexOf('\n');
          }
        };

        try {
          for await (const chunk of wbResp.res) {
            this.ensureLive(gen);
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (firstChunkAt === null) {
              firstChunkAt = Date.now();
              updateRecord({ ttftMs: firstChunkAt - record.startedAt });
            }
            outputCommitted = true;
            if (!res.destroyed && !res.writableEnded) {
              res.write(buf);
              lastStreamWriteAt = Date.now();
            }
            const str = buf.toString('utf8');
            sniffSseLines(str);
            if (capturesOn && clientRawResponse.length < 512 * 1024) {
              clientRawResponse += str;
            }
          }
          stopKeepAlive();
          if (lineBuf.trim()) sniffSseLines('\n');
          if (!res.destroyed && !res.writableEnded) res.end();
        } catch (streamErr: any) {
          stopKeepAlive();
          if (ctrl.signal.aborted) throw new ClientDisconnected(streamErr);
          statusCode = 502;
          finalStatus = 'ERROR';
          errorMessage = streamErr?.message || 'WorkBuddy 流式响应中断';
          try {
            if (!res.destroyed && !res.writableEnded) res.end();
          } catch {}
        }
        return;
      }

      if (principal.kind === 'GUEST' && principal.shareKey && this.shareKeys) {
        const gateBlock = findBlockingModelGate(
          this.state.snapshot.config.publicAccess,
          principal.shareKey,
          spec.model.name,
        );
        if (gateBlock) {
          throw new GatewayFailure(
            403,
            gateBlock.rule.notice ||
              `模型 ${displayModelWithAlias(spec.model.name, modelAliases)} 当前已由管理员临时关停发放，请改用其他模型或等待恢复。`,
          );
        }
        const resv = this.shareKeys.reserveRequest(principal.shareKey, spec.model.name);
        if (!resv.ok) {
          throw new GatewayFailure(
            resv.status,
            resv.message,
            resv.retryAfter !== undefined ? String(resv.retryAfter) : undefined,
          );
        }
        reservation = resv.reservation;
      }

      const geminiBody = RequestConversion.toGemini(protocol, requestJson, spec, this.signatures);
      const hasSearch = Array.isArray(geminiBody.tools) && geminiBody.tools.some((t: any) => t?.googleSearch != null);
      const wire = WireEncoder.encode(geminiBody, spec.model.name);
      const hasImage = Array.isArray(geminiBody.contents) &&
        geminiBody.contents.some((c: any) =>
          Array.isArray(c?.parts) &&
          c.parts.some((p: any) => {
            const mime = p?.inlineData?.mimeType || p?.fileData?.mimeType;
            return typeof mime === 'string' && mime.startsWith('image/');
          }),
        );

      updateRecord({
        upstreamModel: spec.model.name,
        thinking: geminiBody.generationConfig?.thinkingConfig?.thinkingLevel ?? null,
        imageInput: hasImage,
      });

      const includeUsage = requestJson.stream_options?.include_usage ?? true;
      const geminiAntiTruncActive = Boolean(spec.antiTruncation && antiTruncEnabled);
      const geminiPseudoStreamActive = Boolean(spec.pseudoStream && pseudoStreamEnabled && delivery !== 'ONE');
      conversion = new ResponseConversion(
        protocol,
        spec,
        delivery !== 'ONE' && !geminiPseudoStreamActive,
        includeUsage,
        hasSearch,
        capturesOn,
        this.signatures,
      );

      let firstChunkAt: number | null = null;
      const traceCallbacks = {
        record,
        onUpdate: updateRecord,
        onSigned: (signMs: number) => updateRecord({ signMs }),
        onChunkObserved: (chunk: any) => {
          if (firstChunkAt === null) {
            firstChunkAt = Date.now();
            updateRecord({ ttftMs: firstChunkAt - record.startedAt });
          }
          if (chunk.usage) {
            updateRecord({
              inputTokens: chunk.usage.input,
              outputTokens: chunk.usage.output,
              thoughtTokens: chunk.usage.thoughts,
              totalTokens: chunk.usage.total,
            });
          }
        },
        onContinued: (round: number) => updateRecord({ continuationRounds: round }),
        onRetry: () => updateRecord({ retries: record.retries + 1 }),
        onRawRound: capturesOn
          ? (wb: string, ur: string) => {
              lastWireBody = wb;
              lastUpstreamRaw = ur;
            }
          : undefined,
      };

      const restrictAccountId = principal.kind === 'GUEST' ? (principal.shareKey?.boundAccountId ?? null) : null;

      const runGeminiAntiTruncation = async (emitForConversion: (event: OutputEvent) => Promise<void> | void) => {
        const useSentinel = shouldUseSentinelForGemini(geminiBody);
        let baseBody: Record<string, any> = geminiBody;
        if (!baseBody.generationConfig?.maxOutputTokens && spec.model.continuationLimit && spec.model.continuationLimit > 0) {
          baseBody = {
            ...baseBody,
            generationConfig: {
              ...(baseBody.generationConfig ?? {}),
              maxOutputTokens: spec.model.continuationLimit,
            },
          };
        }
        if (useSentinel) {
          baseBody = injectSentinelIntoGeminiBody(baseBody);
        }

        let currentBody = baseBody;
        let totalVisibleText = '';
        let committedUsage: Usage | null = null;
        let firstResponseId: string | null = null;
        let finalFinishReason: string | null = null;
        let finalFinishMessage: string | null = null;
        let anyBlocked = false;
        let anySentinelFound = false;

        for (let round = 1; round <= maxAntiTruncRounds; round++) {
          const roundWire = WireEncoder.encode(currentBody, spec.model.name);
          const sentinelFilter = useSentinel ? new SentinelStreamFilter() : null;
          const deduper = round > 1 ? new OverlapDeduper(totalVisibleText) : null;
          let roundVisibleText = '';
          let roundFinishReason: string | null = null;
          let roundFinishMessage: string | null = null;
          let roundHadToolCalls = false;
          let roundBlocked = false;
          let roundUsage: Usage | null = null;
          let streamErrored = false;
          let roundFlushed = false;

          const flushRoundText = async () => {
            if (roundFlushed) return;
            roundFlushed = true;
            let tail = '';
            if (deduper) {
              const dTail = deduper.flush();
              if (dTail) {
                tail += sentinelFilter ? sentinelFilter.push(dTail) : dTail;
              }
            }
            if (sentinelFilter) {
              tail += sentinelFilter.flush();
            }
            if (tail.length > 0) {
              roundVisibleText += tail;
              totalVisibleText += tail;
              await conversion!.accept(
                {
                  parts: [{ text: tail }],
                  finish: null,
                  finishMessage: null,
                  feedback: null,
                  usage: null,
                  responseId: firstResponseId,
                  grounding: null,
                  checkpoint: null,
                },
                emitForConversion,
              );
            }
          };

          const roundTrace = {
            ...traceCallbacks,
            onChunkObserved: (_chunk: any) => {
              if (firstChunkAt === null) {
                firstChunkAt = Date.now();
                updateRecord({ ttftMs: firstChunkAt - record.startedAt });
              }
            },
            onContinued: (innerRound: number) => {
              updateRecord({ continuationRounds: Math.max(record.continuationRounds, round + innerRound - 1) });
            },
          };

          const onRoundChunk = async (rawChunk: GenerationChunk) => {
            if (firstChunkAt === null) {
              firstChunkAt = Date.now();
              updateRecord({ ttftMs: firstChunkAt - record.startedAt });
            }
            if (rawChunk.responseId && !firstResponseId) firstResponseId = rawChunk.responseId;
            const normUsage = normalizeChunkUsage(rawChunk.usage);
            if (normUsage) {
              roundUsage = mergeUsage(roundUsage, normUsage);
            }
            const effectiveUsage = normUsage ? combineAntiTruncUsage(committedUsage, roundUsage) : null;
            if (effectiveUsage) {
              updateRecord({
                inputTokens: effectiveUsage.input,
                outputTokens: effectiveUsage.output,
                thoughtTokens: effectiveUsage.thoughts,
                totalTokens: effectiveUsage.total,
              });
            }

            const chunkFinish: string | null = rawChunk.finish ?? (rawChunk as any).finishReason ?? null;
            if (chunkFinish) {
              roundFinishReason = chunkFinish;
              if (rawChunk.finishMessage) roundFinishMessage = rawChunk.finishMessage;
            }
            if (chunkPromptBlocked(rawChunk) || isSafetyFinish(chunkFinish)) {
              roundBlocked = true;
            }

            const outParts: Record<string, any>[] = [];
            for (const p of rawChunk.parts ?? []) {
              if (p.functionCall && typeof p.functionCall === 'object') {
                roundHadToolCalls = true;
                outParts.push(p);
                continue;
              }
              if (p.thought === true || typeof p.text !== 'string') {
                outParts.push(p);
                continue;
              }
              let piece = p.text;
              if (deduper) piece = deduper.push(piece);
              if (sentinelFilter && piece) piece = sentinelFilter.push(piece);
              if (piece.length > 0) {
                roundVisibleText += piece;
                totalVisibleText += piece;
                outParts.push({ ...p, text: piece });
              }
            }

            if (outParts.length > 0 || chunkPromptBlocked(rawChunk) || rawChunk.grounding != null || effectiveUsage !== null) {
              await conversion!.accept(
                {
                  parts: outParts,
                  finish: null,
                  finishMessage: null,
                  feedback: rawChunk.feedback ?? null,
                  usage: effectiveUsage,
                  responseId: firstResponseId ?? rawChunk.responseId ?? null,
                  grounding: rawChunk.grounding ?? null,
                  checkpoint: null,
                },
                emitForConversion,
              );
            }
          };

          try {
            await this.upstream.generate(
              spec,
              roundWire,
              catalog,
              roundTrace,
              ctrl.signal,
              onRoundChunk,
              restrictAccountId,
            );
          } catch (roundErr: any) {
            const isAbort = roundErr instanceof ClientDisconnected || ctrl.signal.aborted;
            const isHardClientErr =
              roundErr instanceof GatewayFailure &&
              (roundErr.status === 400 ||
                roundErr.status === 401 ||
                roundErr.status === 403 ||
                roundErr.status === 404);
            if (!isAbort && !isHardClientErr) {
              await flushRoundText();
            }
            if (isAbort || isHardClientErr || totalVisibleText.trim().length === 0) {
              throw roundErr;
            }
            streamErrored = true;
            this.logs.log(
              'AntiTrunc',
              `[${spec.requestId}] 第 ${round} 轮流式中断（已累计 ${totalVisibleText.length} 字）：${roundErr?.message || String(roundErr)}，尝试自动续写`,
              'WARN',
            );
          }

          await flushRoundText();
          committedUsage = combineAntiTruncUsage(committedUsage, roundUsage);
          if (committedUsage) {
            updateRecord({
              inputTokens: committedUsage.input,
              outputTokens: committedUsage.output,
              thoughtTokens: committedUsage.thoughts,
              totalTokens: committedUsage.total,
            });
          }
          if (roundFinishReason) finalFinishReason = roundFinishReason;
          if (roundFinishMessage) finalFinishMessage = roundFinishMessage;
          if (roundBlocked) anyBlocked = true;
          if (sentinelFilter?.sentinelFound) anySentinelFound = true;

          const needMore = shouldContinueGeneration({
            round,
            maxRounds: maxAntiTruncRounds,
            useSentinel,
            sentinelFound: sentinelFilter?.sentinelFound ?? false,
            finishReason: roundFinishReason,
            hadToolCalls: roundHadToolCalls,
            blocked: roundBlocked || conversion!.blocked,
            roundVisibleText,
            totalVisibleText,
            streamErrored,
          });
          if (needMore) {
            updateRecord({ continuationRounds: round + 1 });
            this.logs.log(
              'AntiTrunc',
              `[${spec.requestId}] 第 ${round} 轮未完整结束（finish=${roundFinishReason ?? 'none'}, sentinel=${sentinelFilter?.sentinelFound ?? false}, errored=${streamErrored}），自动续写第 ${round + 1}/${maxAntiTruncRounds} 轮（已累计 ${totalVisibleText.length} 字）`,
              'INFO',
            );
            currentBody = buildGeminiContinuationBody(baseBody, totalVisibleText, useSentinel);
            continue;
          }
          break;
        }

        const terminalFinish =
          anyBlocked || conversion!.blocked
            ? (finalFinishReason || 'SAFETY')
            : anySentinelFound
              ? 'STOP'
              : (finalFinishReason || 'STOP');
        await conversion!.accept(
          {
            parts: [],
            finish: terminalFinish,
            finishMessage: finalFinishMessage,
            feedback: null,
            usage: committedUsage,
            responseId: firstResponseId,
            grounding: null,
            checkpoint: null,
          },
          emitForConversion,
        );
      };

      if (delivery === 'ONE') {
        if (geminiAntiTruncActive) {
          await runGeminiAntiTruncation(() => {});
        } else {
          await this.upstream.generate(
            spec,
            wire,
            catalog,
            traceCallbacks,
            ctrl.signal,
            async (chunk) => {
              await conversion!.accept(chunk, () => {});
            },
            restrictAccountId,
          );
        }
        this.ensureLive(gen);
        const payload = conversion.clientResponse();
        if (!payload) throw new GatewayFailure(502, '上游响应为空。');
        const text = JSON.stringify(payload);
        if (capturesOn) clientRawResponse = text;
        this.sendJsonString(res, 200, text);
        outputCommitted = true;
        conversion.commitSignatures();
      } else {
        let jsonArrayHeadersCommitted = false;
        let anyFrame = false;

        const isHeadersCommitted = () => (delivery === 'SSE' ? sseHeadersCommitted : jsonArrayHeadersCommitted);

        const commitStreamHeaders = () => {
          if (delivery === 'SSE') {
            commitSseHeaders();
            return;
          }
          if (jsonArrayHeadersCommitted) return;
          jsonArrayHeadersCommitted = true;
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Accel-Buffering': 'no',
          });
          res.write('[');
          if (capturesOn) clientRawResponse += '[';
        };

        const emitEvent = async (event: OutputEvent) => {
          this.ensureLive(gen);
          commitStreamHeaders();
          const json = JSON.stringify(event.body);
          const payload = delivery === 'SSE' ? `data: ${json}\n\n` : (anyFrame ? ',' : '') + json;
          res.write(payload);
          lastStreamWriteAt = Date.now();
          anyFrame = true;
          outputCommitted = true;
          if (capturesOn && clientRawResponse.length < 512 * 1024) clientRawResponse += payload;
        };

        if (geminiPseudoStreamActive) {
          const pseudoId = 'chatcmpl-' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
          const pseudoCreated = Math.floor(Date.now() / 1000);
          if (delivery === 'SSE') {
            commitSseHeaders(Math.min(keepAliveIntervalMs, 4_000));
            if (protocol === 'OPENAI') {
              await emitEvent({
                body: {
                  id: pseudoId,
                  object: 'chat.completion.chunk',
                  created: pseudoCreated,
                  model: spec.requestId,
                  choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
                },
              });
            }
          }

          try {
            if (geminiAntiTruncActive) {
              await runGeminiAntiTruncation(() => {});
            } else {
              await this.upstream.generate(
                spec,
                wire,
                catalog,
                traceCallbacks,
                ctrl.signal,
                async (rawChunk) => {
                  if (firstChunkAt === null) {
                    firstChunkAt = Date.now();
                    updateRecord({ ttftMs: firstChunkAt - record.startedAt });
                  }
                  const normUsage = normalizeChunkUsage(rawChunk.usage);
                  if (normUsage) {
                    updateRecord({
                      inputTokens: normUsage.input,
                      outputTokens: normUsage.output,
                      thoughtTokens: normUsage.thoughts,
                      totalTokens: normUsage.total,
                    });
                  }
                  await conversion!.accept(
                    {
                      parts: rawChunk.parts ?? [],
                      finish: rawChunk.finish ?? (rawChunk as any).finishReason ?? null,
                      finishMessage: rawChunk.finishMessage ?? null,
                      feedback: rawChunk.feedback ?? null,
                      usage: normUsage,
                      responseId: rawChunk.responseId ?? null,
                      grounding: rawChunk.grounding ?? null,
                      checkpoint: rawChunk.checkpoint ?? null,
                    },
                    () => {},
                  );
                },
                restrictAccountId,
              );
            }
            this.ensureLive(gen);
            stopKeepAlive();

            if (protocol === 'OPENAI') {
              const full = conversion.clientResponse();
              if (!full) throw new GatewayFailure(502, '上游响应为空。');
              const choice = full.choices?.[0];
              const msg = choice?.message ?? {};
              if (typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0) {
                for (const piece of sliceTextChunks(msg.reasoning_content, 128)) {
                  await emitEvent({
                    body: {
                      id: pseudoId,
                      object: 'chat.completion.chunk',
                      created: pseudoCreated,
                      model: spec.requestId,
                      choices: [{ index: 0, delta: { reasoning_content: piece }, finish_reason: null }],
                    },
                  });
                }
              }
              if (typeof msg.content === 'string' && msg.content.length > 0) {
                for (const piece of sliceTextChunks(msg.content, 128)) {
                  await emitEvent({
                    body: {
                      id: pseudoId,
                      object: 'chat.completion.chunk',
                      created: pseudoCreated,
                      model: spec.requestId,
                      choices: [{ index: 0, delta: { content: piece }, finish_reason: null }],
                    },
                  });
                }
              }
              if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
                const indexedTools = msg.tool_calls.map((tc: any, idx: number) => ({
                  ...tc,
                  index: typeof tc.index === 'number' ? tc.index : idx,
                }));
                await emitEvent({
                  body: {
                    id: pseudoId,
                    object: 'chat.completion.chunk',
                    created: pseudoCreated,
                    model: spec.requestId,
                    choices: [{ index: 0, delta: { tool_calls: indexedTools }, finish_reason: null }],
                  },
                });
              }
              if (Array.isArray(msg.annotations) && msg.annotations.length > 0) {
                await emitEvent({
                  body: {
                    id: pseudoId,
                    object: 'chat.completion.chunk',
                    created: pseudoCreated,
                    model: spec.requestId,
                    choices: [{ index: 0, delta: { annotations: msg.annotations }, finish_reason: null }],
                  },
                });
              }
              await emitEvent({
                body: {
                  id: pseudoId,
                  object: 'chat.completion.chunk',
                  created: pseudoCreated,
                  model: spec.requestId,
                  choices: [{ index: 0, delta: {}, finish_reason: choice?.finish_reason ?? 'stop' }],
                },
              });
              if (includeUsage && full.usage) {
                await emitEvent({
                  body: {
                    id: pseudoId,
                    object: 'chat.completion.chunk',
                    created: pseudoCreated,
                    model: spec.requestId,
                    choices: [],
                    usage: full.usage,
                  },
                });
              }
              res.write('data: [DONE]\n\n');
              if (capturesOn && clientRawResponse.length < 512 * 1024) clientRawResponse += 'data: [DONE]\n\n';
              res.end();
            } else {
              const merged = conversion.mergedGemini();
              if (!merged) throw new GatewayFailure(502, '上游响应为空。');
              await emitEvent({ body: merged });
              if (delivery === 'JSON_ARRAY') {
                res.write(']');
                if (capturesOn && clientRawResponse.length < 512 * 1024) clientRawResponse += ']';
              }
              res.end();
            }
            conversion.commitSignatures();
          } catch (streamErr: any) {
            stopKeepAlive();
            if (isHeadersCommitted() && !(streamErr instanceof ClientDisconnected) && !ctrl.signal.aborted) {
              const failure =
                streamErr instanceof GatewayFailure
                  ? streamErr
                  : new GatewayFailure(502, streamErr?.message || 'Generation failed');
              statusCode = failure.status;
              finalStatus = 'ERROR';
              errorMessage = failure.message;
              const errJson = JSON.stringify(clientError(protocol, failure));
              const payload = delivery === 'SSE' ? `data: ${errJson}\n\n` : (anyFrame ? ',' : '') + errJson;
              try {
                if (!res.destroyed && !res.writableEnded) {
                  res.write(payload);
                  if (delivery === 'JSON_ARRAY') res.write(']');
                  else if (protocol === 'OPENAI') res.write('data: [DONE]\n\n');
                  res.end();
                }
              } catch {
                // ignore broken pipe on closing client socket
              }
              return;
            }
            throw streamErr;
          }
        } else {
          if (delivery === 'SSE') {
            startSseKeepAlive();
          }

          try {
            if (geminiAntiTruncActive) {
              await runGeminiAntiTruncation(emitEvent);
            } else {
              await this.upstream.generate(
                spec,
                wire,
                catalog,
                traceCallbacks,
                ctrl.signal,
                async (chunk) => {
                  await conversion!.accept(chunk, emitEvent);
                },
                restrictAccountId,
              );
            }
            this.ensureLive(gen);
            await conversion.finish(emitEvent);
            stopKeepAlive();
            if (!anyFrame) throw new GatewayFailure(502, '上游响应为空。');
            if (delivery === 'JSON_ARRAY') {
              res.write(']');
              if (capturesOn) clientRawResponse += ']';
            } else if (protocol === 'OPENAI') {
              res.write('data: [DONE]\n\n');
              if (capturesOn) clientRawResponse += 'data: [DONE]\n\n';
            }
            res.end();
            conversion.commitSignatures();
          } catch (streamErr: any) {
            stopKeepAlive();
            if (isHeadersCommitted() && !(streamErr instanceof ClientDisconnected) && !ctrl.signal.aborted) {
              const failure =
                streamErr instanceof GatewayFailure
                  ? streamErr
                  : new GatewayFailure(502, streamErr?.message || 'Generation failed');
              statusCode = failure.status;
              finalStatus = 'ERROR';
              errorMessage = failure.message;
              const errJson = JSON.stringify(clientError(protocol, failure));
              const payload = delivery === 'SSE' ? `data: ${errJson}\n\n` : (anyFrame ? ',' : '') + errJson;
              try {
                if (!res.destroyed && !res.writableEnded) {
                  res.write(payload);
                  if (delivery === 'JSON_ARRAY') res.write(']');
                  else if (protocol === 'OPENAI') res.write('data: [DONE]\n\n');
                  res.end();
                }
              } catch {
                // ignore broken pipe on closing client socket
              }
              return;
            }
            throw streamErr;
          }
        }
      }
    } catch (err: any) {
      stopKeepAlive();
      if (err instanceof ClientDisconnected || ctrl.signal.aborted) {
        const stopped = gen !== this.generation || this.phase === 'STOPPED';
        statusCode = stopped ? 503 : 499;
        finalStatus = stopped ? 'ERROR' : 'CANCELLED';
        errorMessage = stopped
          ? '本地服务已停止。'
          : outputCommitted || (record.totalTokens ?? 0) > 0
            ? '客户端中断（已生成部分内容）'
            : '客户端中断（未收到首字）';
      } else {
        const failure =
          err instanceof GatewayFailure
            ? err
            : new GatewayFailure(502, err?.message || 'Generation failed');
        statusCode = failure.status;
        finalStatus = 'ERROR';
        errorMessage = failure.message;
        if (!res.headersSent) {
          if (failure.retryAfter) res.setHeader('Retry-After', String(failure.retryAfter));
          const payload = JSON.stringify(clientError(protocol, failure));
          if (capturesOn) clientRawResponse = payload;
          this.sendJsonString(res, statusCode, payload);
        } else if (sseHeadersCommitted && !res.destroyed && !res.writableEnded) {
          try {
            const errJson = JSON.stringify(clientError(protocol, failure));
            res.write(`data: ${errJson}\n\n`);
            if (protocol === 'OPENAI') res.write('data: [DONE]\n\n');
            res.end();
          } catch {}
        }
      }
    } finally {
      stopKeepAlive();
      req.off('aborted', onAborted);
      res.off('close', onResClose);
      this.activeControllers.delete(ctrl);

      if (reservation && this.shareKeys) {
        // 已取消「错退」机制：所有进入上游转发的请求（含报错或中断）一律计入额度，不退回次数
        this.shareKeys.finishReservation(reservation, true, record.totalTokens ?? 0);
      }

      const durationMs = Math.max(0, Date.now() - record.startedAt);
      let captureId: string | null = null;
      if (capturesOn) {
        captureId = record.id;
        const headerLines = Object.entries(req.headers)
          .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v ?? ''}`)
          .join('\n');
        this.captures.save({
          id: captureId,
          timestamp: record.startedAt,
          method: 'POST',
          clientPath: pathname,
          protocolKind: protocol,
          model: record.model,
          accountLabel: record.accountLabel,
          httpStatus: statusCode,
          durationMs,
          clientRequestHeaders: DiagnosticRedaction.sanitize(headerLines),
          clientRequestBody: rawRequestText.slice(0, 512 * 1024),
          upstreamWireBody: lastWireBody.slice(0, 512 * 1024),
          upstreamRawResponse: lastUpstreamRaw.slice(0, 512 * 1024),
          clientRawResponse: clientRawResponse.slice(0, 512 * 1024),
          errorMessage: errorMessage ? DiagnosticRedaction.sanitize(errorMessage) : null,
        });
      }

      updateRecord({
        durationMs,
        status: finalStatus,
        httpStatus: statusCode,
        error: errorMessage,
        captureId,
        groundingSources: conversion?.groundingSources ?? 0,
      });

      if (finalStatus !== 'SUCCESS') {
        this.logs.log('Request', `[${record.id.slice(0, 6)}] HTTP ${statusCode} ${errorMessage}`, 'WARN');
      }
    }
  }

  private buildQuotaPayload(principal: AuthPrincipal): Record<string, unknown> | null {
    const catalog = this.upstream.catalog();
    const wbModels = this.publicHooks?.workbuddy?.isEnabled()
      ? this.publicHooks.workbuddy.listModels().map((m) => m.id)
      : [];
    const availableModels = [...catalog.models.map((m) => m.name), ...wbModels];
    const brandName = this.publicHooks?.brandName || '塔可小锅饭';

    if (principal.kind === 'GUEST' && principal.keyId && this.shareKeys) {
      const latestKey = this.shareKeys.get(principal.keyId);
      if (!latestKey) return null;
      return this.shareKeys.buildGuestQuotaView(
        latestKey,
        availableModels,
        this.invocations.list(500),
        brandName,
        Date.now(),
        this.state.snapshot.config.publicAccess,
      ) as unknown as Record<string, unknown>;
    }

    const now = Date.now();
    const cycle = QuotaDay.cycleRangeBjt(new Date(now));
    return {
      brandName,
      name: '管理员主 Key',
      note: '无配额限制 · 完整模型权限',
      keyMasked: 'admin-master',
      enabled: true,
      expired: false,
      expiresAt: null,
      cycleReset: 'DAILY_1600',
      quotaCycleText: QuotaDay.cycleRangeText(new Date(now)),
      cycleRangeBjt: cycle.text,
      cycleEndAt: cycle.endAt,
      serverTime: now,
      inFlight: 0,
      maxConcurrency: -1,
      refundOnUpstreamError: false,
      allowSubShare: false,
      isSubKey: false,
      antiTruncationEnabled: this.state.snapshot.config.publicAccess?.antiTruncationEnabled !== false,
      pseudoStreamEnabled: this.state.snapshot.config.publicAccess?.pseudoStreamEnabled !== false,
      workbuddySummary: {
        enabled: wbModels.length > 0,
        wildcard: true,
        allowedModelCount: wbModels.length,
        dailyLimitRequests: -1,
        totalLimitRequests: -1,
        todayRequests: 0,
        todayAllocatedToSubKeys: 0,
        todayTokens: 0,
        totalRequests: 0,
        totalTokens: 0,
      },
      limits: { dailyRequests: -1, totalRequests: -1, dailyTokens: -1, totalTokens: -1, rpmLimit: -1 },
      usage: { todayRequests: 0, todayTokens: 0, totalRequests: 0, totalTokens: 0, lastUsedAt: null, lastModel: null },
      allowedModels: [],
      models: availableModels.map((m) => ({
        id: displayModelWithAlias(m, this.state.snapshot.config.publicAccess?.modelAliases),
        originalId: canonicalDisplayModel(m),
        upstreamModel: m,
        dailyLimitRequests: -1,
        totalLimitRequests: -1,
        dailyLimitTokens: -1,
        totalLimitTokens: -1,
        todayRequests: 0,
        todayAllocatedToSubKeys: 0,
        todayTokens: 0,
        totalRequests: 0,
        totalTokens: 0,
        blocked: false,
      })),
      subKeys: [],
      recentLogs: [],
    };
  }

  private handleQuotaStream(req: IncomingMessage, res: ServerResponse, principal: AuthPrincipal): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    let closed = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const pushLatest = () => {
      if (closed || res.destroyed || res.writableEnded) return;
      const payload = this.buildQuotaPayload(principal);
      if (!payload) {
        try {
          res.write(`event: revoked\ndata: ${JSON.stringify({ message: '此饭票 Key 已被管理员删除' })}\n\n`);
        } catch {}
        cleanup();
        return;
      }
      try {
        res.write(`event: quota\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        cleanup();
      }
    };

    const schedulePush = () => {
      if (closed || debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        pushLatest();
      }, 120);
    };

    const onShareChange = () => schedulePush();
    const onInvocationChange = (rec?: InvocationRecord) => {
      if (principal.kind === 'GUEST' && rec && rec.callerKeyId && rec.callerKeyId !== principal.keyId) {
        return;
      }
      schedulePush();
    };

    const heartbeat = setInterval(() => {
      if (closed || res.destroyed || res.writableEnded) return;
      try {
        res.write(': ping\n\n');
      } catch {
        cleanup();
      }
    }, 20_000);
    heartbeat.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      clearInterval(heartbeat);
      this.shareKeys?.off('change', onShareChange);
      this.state.off('change', onShareChange);
      this.invocations.off('change', onInvocationChange);
      this.invocations.off('clear', onShareChange);
      this.invocations.off('delete', onShareChange);
      this.quotaSseClosers.delete(cleanup);
      try {
        if (!res.destroyed && !res.writableEnded) res.end();
      } catch {}
    };

    this.quotaSseClosers.add(cleanup);
    this.shareKeys?.on('change', onShareChange);
    this.state.on('change', onShareChange);
    this.invocations.on('change', onInvocationChange);
    this.invocations.on('clear', onShareChange);
    this.invocations.on('delete', onShareChange);
    req.on('close', cleanup);
    res.on('close', cleanup);

    // Send immediate initial snapshot
    pushLatest();
  }

  private ensureLive(gen: number): void {
    if (gen !== this.generation || this.phase === 'STOPPED') {
      throw new GatewayFailure(503, '本地服务已停止。');
    }
  }

  private readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      const timer = setTimeout(() => {
        reject(new GatewayFailure(408, 'Request read timed out'));
      }, 30_000);
      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > REQUEST_BODY_LIMIT) {
          clearTimeout(timer);
          reject(new GatewayFailure(413, 'Request body exceeds 32 MB'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(new ClientDisconnected(err));
      });
    });
  }

  private authenticateRequest(req: IncomingMessage, queryKey: string | undefined, expectedMaster: string): AuthPrincipal | null {
    const candidates: string[] = [];
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
      candidates.push(auth.slice(7));
    }
    const xApiKey = req.headers['x-api-key'];
    if (typeof xApiKey === 'string') candidates.push(xApiKey);
    const xGoogKey = req.headers['x-goog-api-key'];
    if (typeof xGoogKey === 'string') candidates.push(xGoogKey);
    if (typeof queryKey === 'string' && queryKey) candidates.push(queryKey);

    if (this.shareKeys) {
      return this.shareKeys.authenticate(candidates, expectedMaster);
    }
    if (candidates.some((c) => LocalApiKey.matches(expectedMaster, c))) {
      return { kind: 'ADMIN', keyId: null, callerName: '管理员' };
    }
    return null;
  }

  private validateLocalOrigin(
    req: IncomingMessage,
    port: number,
    allowLan: boolean,
    allowIpv6Loopback: boolean,
    publicEnabled = false,
    allowedPublicHosts: string[] = [],
    allowAnyPublicHost = false,
  ): string | null {
    const host = req.headers.host;
    if (!host) throw new GatewayFailure(400, 'Missing Host header');
    if (
      !isAllowedRequestHost(
        host,
        port,
        allowLan,
        allowIpv6Loopback,
        publicEnabled,
        allowedPublicHosts,
        allowAnyPublicHost,
      )
    ) {
      throw new GatewayFailure(403, allowLan || publicEnabled ? 'Host is not allowed' : 'Only loopback hosts are allowed');
    }
    const origin = req.headers.origin;
    const site = req.headers['sec-fetch-site'];
    if (!origin && site !== 'same-site' && site !== 'cross-site') return null;
    if (!origin) return null;
    try {
      const u = new URL(origin);
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) {
        throw new GatewayFailure(403, 'Cross-origin request denied');
      }
      return origin;
    } catch {
      throw new GatewayFailure(403, 'Cross-origin request denied');
    }
  }

  private sendJson(res: ServerResponse, status: number, body: Record<string, unknown>): void {
    this.sendJsonString(res, status, JSON.stringify(body));
  }

  private sendJsonString(res: ServerResponse, status: number, text: string): void {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(text);
  }
}
