import http from 'http';
import http2 from 'http2';
import https from 'https';
import net from 'net';
import { PassThrough, Readable } from 'stream';
import tls from 'tls';
import zlib from 'zlib';

const CONNECT_TIMEOUT_MS = 15_000;
const TCP_KEEPALIVE_DELAY_MS = 15_000;
const H2_PING_INTERVAL_MS = 20_000;
const H2_PING_STALE_MS = 35_000;
const H2_REUSE_PING_THRESHOLD_MS = 10_000;
const H2_REUSE_PING_TIMEOUT_MS = 2_500;
const H2_IDLE_SESSION_TTL_MS = 240_000;

function createSafePassThrough(): PassThrough {
  const pt = new PassThrough();
  // Always keep a protective error sink attached so destroying the stream with an error
  // before a consumer begins iterating (or after early abort/timeout) never triggers an
  // uncaught "Unhandled 'error' event" that crashes the Node process. Consumers still
  // observe the failure via stream.errored / for-await / readStreamToText.
  pt.on('error', () => {});
  return pt;
}

const H2_FORBIDDEN_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'host',
]);

export class UpstreamNetworkError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retriable: boolean = true,
    readonly protocol: 'h2' | 'http/1.1' = 'h2',
    override readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'UpstreamNetworkError';
  }
}

export interface UpstreamHeaders {
  get(name: string): string | null;
  getSetCookie(): string[];
}

export interface UpstreamResponse {
  status: number;
  ok: boolean;
  protocol: 'h2' | 'http/1.1';
  headers: UpstreamHeaders;
  body: AsyncIterable<Uint8Array>;
  text(): Promise<string>;
  destroy(): void;
}

export interface UpstreamPostOptions {
  headers: Record<string, string>;
  body: string | Buffer;
  timeoutMs: number;
  signal?: AbortSignal;
  preferHttp1?: boolean;
  rejectUnauthorized?: boolean;
}

export function extractErrorCode(err: any): string {
  if (!err || typeof err !== 'object') return '';
  return String(err.code || err.cause?.code || err.errno || err.cause?.errno || '');
}

export function formatUpstreamNetworkError(err: any): string {
  if (err instanceof UpstreamNetworkError) {
    return err.message;
  }
  const code = extractErrorCode(err);
  const causeMsg = typeof err?.cause?.message === 'string' ? err.cause.message : '';
  const msg = typeof err?.message === 'string' ? err.message : String(err || '');
  const detail = causeMsg && causeMsg !== msg ? `${msg} (${causeMsg})` : msg;

  switch (code) {
    case 'ECONNRESET':
      return '连接被远端或代理重置 (ECONNRESET)';
    case 'ETIMEDOUT':
    case 'CONNECT_TIMEOUT':
      return '连接上游超时 (ETIMEDOUT)';
    case 'UND_ERR_HEADERS_TIMEOUT':
    case 'UND_ERR_BODY_TIMEOUT':
    case 'READ_TIMEOUT':
      return `等待上游响应超时 (${code})`;
    case 'PING_TIMEOUT':
      return 'HTTP/2 长连接心跳超时 (PING_TIMEOUT)';
    case 'UND_ERR_SOCKET':
    case 'ERR_STREAM_PREMATURE_CLOSE':
      return `上游连接意外中断 (${causeMsg || code})`;
    case 'EPIPE':
      return '写入请求时连接已关闭 (EPIPE)';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `无法解析上游域名 (${code})`;
    case 'ECONNREFUSED':
      return '上游或本地代理拒绝连接 (ECONNREFUSED)';
    default:
      if (code.startsWith('ERR_HTTP2_')) {
        return `HTTP/2 连接异常 (${code}${detail ? `: ${detail}` : ''})`;
      }
      if (code) {
        return `${detail || '网络异常'} (${code})`;
      }
      return detail || '网络异常';
  }
}

export function isTransientNetworkError(err: any): boolean {
  if (!err) return false;
  if (err instanceof UpstreamNetworkError) return err.retriable;
  const code = extractErrorCode(err);
  if (
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    code === 'CONNECT_TIMEOUT' ||
    code === 'PING_TIMEOUT' ||
    code.startsWith('ERR_HTTP2_')
  ) {
    return true;
  }
  const combined = `${err?.message || ''} ${err?.cause?.message || ''}`.toLowerCase();
  return (
    combined.includes('fetch failed') ||
    combined.includes('other side closed') ||
    combined.includes('socket hang up') ||
    combined.includes('econnreset') ||
    combined.includes('premature close') ||
    combined.includes('goaway')
  );
}

function makeHeadersAdapter(raw: Record<string, string | string[] | undefined>): UpstreamHeaders {
  const lowerMap = new Map<string, string | string[]>();
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    lowerMap.set(k.toLowerCase(), v);
  }
  return {
    get(name: string): string | null {
      const val = lowerMap.get(name.toLowerCase());
      if (val === undefined) return null;
      return Array.isArray(val) ? val.join(', ') : val;
    },
    getSetCookie(): string[] {
      const val = lowerMap.get('set-cookie');
      if (val === undefined) return [];
      return Array.isArray(val) ? val : [val];
    },
  };
}

function decodeContentStream(rawStream: Readable, encodingHeader: string | null): Readable {
  const enc = (encodingHeader || '').trim().toLowerCase();
  let decoder: NodeJS.ReadWriteStream | null = null;
  if (enc === 'gzip' || enc === 'x-gzip') {
    decoder = zlib.createGunzip();
  } else if (enc === 'br') {
    decoder = zlib.createBrotliDecompress();
  } else if (enc === 'deflate') {
    decoder = zlib.createInflate();
  }
  if (!decoder) return rawStream;

  const out = createSafePassThrough();
  const forwardErr = (err: Error) => {
    if (!out.destroyed) out.destroy(err);
  };
  if (rawStream.errored) {
    out.destroy(rawStream.errored);
    return out;
  }
  rawStream.on('error', forwardErr);
  decoder.on('error', forwardErr);
  rawStream.on('close', () => {
    if (!rawStream.readableEnded && !out.destroyed && !out.writableEnded) {
      out.destroy(
        rawStream.errored ||
          new UpstreamNetworkError('上游响应流意外关闭 (ERR_STREAM_PREMATURE_CLOSE)', 'ERR_STREAM_PREMATURE_CLOSE', true),
      );
    }
  });
  out.on('close', () => {
    const dec = decoder as any;
    if (dec && !dec.destroyed && typeof dec.destroy === 'function') dec.destroy();
    if (!rawStream.destroyed) rawStream.destroy();
  });
  rawStream.pipe(decoder).pipe(out);
  return out;
}

function readStreamToText(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    if (stream.errored) return reject(stream.errored);
    if (stream.destroyed && !stream.readableEnded) {
      return reject(
        new UpstreamNetworkError('上游响应流已提前关闭 (ERR_STREAM_PREMATURE_CLOSE)', 'ERR_STREAM_PREMATURE_CLOSE', true),
      );
    }
    const chunks: Buffer[] = [];
    let finished = false;
    const cleanup = () => {
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
      stream.off('close', onClose);
    };
    const onData = (c: Buffer | string) => {
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    };
    const onEnd = () => {
      if (finished) return;
      finished = true;
      cleanup();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const onError = (err: Error) => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(err);
    };
    const onClose = () => {
      if (finished) return;
      finished = true;
      cleanup();
      if (stream.readableEnded) {
        resolve(Buffer.concat(chunks).toString('utf8'));
      } else {
        reject(
          stream.errored ||
            new UpstreamNetworkError('上游响应流意外关闭 (ERR_STREAM_PREMATURE_CLOSE)', 'ERR_STREAM_PREMATURE_CLOSE', true),
        );
      }
    };
    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
    stream.on('close', onClose);
  });
}

function shouldBypassProxy(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower === '[::1]') {
    return true;
  }
  const noProxy = process.env.NO_PROXY || process.env.no_proxy || '';
  if (!noProxy) return false;
  for (const entry of noProxy.split(',')) {
    const pat = entry.trim().toLowerCase();
    if (!pat) continue;
    if (pat === '*') return true;
    const clean = pat.startsWith('.') ? pat.slice(1) : pat;
    if (lower === clean || lower.endsWith(`.${clean}`)) return true;
  }
  return false;
}

function resolveHttpProxyUrl(targetHost: string): URL | null {
  if (shouldBypassProxy(targetHost)) return null;
  const raw =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    '';
  if (!raw.trim()) return null;
  try {
    const u = new URL(raw.includes('://') ? raw.trim() : `http://${raw.trim()}`);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u;
  } catch {
    // Ignore malformed proxy env
  }
  return null;
}

function openConnectTunnel(
  proxyUrl: URL,
  targetHost: string,
  targetPort: number,
  signal?: AbortSignal,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Aborted'));
    const proxyPort = Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80);
    const headers: Record<string, string> = {
      Host: `${targetHost}:${targetPort}`,
    };
    if (proxyUrl.username || proxyUrl.password) {
      const auth = Buffer.from(
        `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`,
      ).toString('base64');
      headers['Proxy-Authorization'] = `Basic ${auth}`;
    }

    let settled = false;
    const req = http.request({
      host: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: 8_000,
    });

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      req.destroy(new Error('Aborted'));
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    req.on('connect', (res, socket) => {
      if (settled) {
        socket.destroy();
        return;
      }
      settled = true;
      cleanup();
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT returned HTTP ${res.statusCode}`));
        return;
      }
      socket.setKeepAlive(true, TCP_KEEPALIVE_DELAY_MS);
      socket.setNoDelay(true);
      resolve(socket);
    });
    req.on('timeout', () => {
      if (settled) return;
      settled = true;
      cleanup();
      req.destroy();
      reject(new UpstreamNetworkError('连接本地代理超时', 'CONNECT_TIMEOUT', true));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });
    req.on('close', () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new UpstreamNetworkError('代理隧道连接提前关闭 (ERR_STREAM_PREMATURE_CLOSE)', 'ERR_STREAM_PREMATURE_CLOSE', true));
    });
    req.end();
  });
}

async function openTlsSocket(
  host: string,
  port: number,
  alpnProtocols: string[],
  signal?: AbortSignal,
  rejectUnauthorized = true,
): Promise<tls.TLSSocket> {
  let tunnelSocket: net.Socket | undefined;
  const proxyUrl = resolveHttpProxyUrl(host);
  if (proxyUrl) {
    try {
      tunnelSocket = await openConnectTunnel(proxyUrl, host, port, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      tunnelSocket = undefined;
    }
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      tunnelSocket?.destroy();
      return reject(new Error('Aborted'));
    }

    let settled = false;
    const tlsOpts: tls.ConnectionOptions = {
      servername: net.isIP(host) ? undefined : host,
      ALPNProtocols: alpnProtocols,
      rejectUnauthorized,
    };
    if (tunnelSocket) {
      tlsOpts.socket = tunnelSocket;
    } else {
      tlsOpts.host = host;
      tlsOpts.port = port;
    }

    const sock = tls.connect(tlsOpts);
    sock.setKeepAlive(true, TCP_KEEPALIVE_DELAY_MS);
    sock.setNoDelay(true);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(new UpstreamNetworkError('TLS 握手连接超时 (CONNECT_TIMEOUT)', 'CONNECT_TIMEOUT', true));
    }, CONNECT_TIMEOUT_MS);

    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    sock.once('secureConnect', () => {
      if (settled) return;
      settled = true;
      cleanup();
      sock.setKeepAlive(true, TCP_KEEPALIVE_DELAY_MS);
      sock.setNoDelay(true);
      resolve(sock);
    });

    sock.on('error', (err: any) => {
      if (settled) return;
      settled = true;
      cleanup();
      sock.destroy();
      const code = extractErrorCode(err) || 'TLS_ERROR';
      reject(new UpstreamNetworkError(formatUpstreamNetworkError(err), code, isTransientNetworkError(err), 'h2', err));
    });

    sock.once('close', () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new UpstreamNetworkError(
          '上游 TLS 连接在握手完成前关闭 (ERR_STREAM_PREMATURE_CLOSE)',
          'ERR_STREAM_PREMATURE_CLOSE',
          true,
          'h2',
        ),
      );
    });
  });
}

interface PooledH2Session {
  origin: string;
  session: http2.ClientHttp2Session;
  lastActivityAt: number;
  activeStreams: number;
  pingInFlight: boolean;
  pingSentAt: number;
  /** True after GOAWAY(NO_ERROR): no new streams may be opened, but existing streams may finish. */
  draining: boolean;
  /** True once destroy() has run and cleaned up timers/listeners/session. */
  destroyed: boolean;
  pingTimer: ReturnType<typeof setInterval>;
  onFatalListeners: Set<(err: UpstreamNetworkError) => void>;
  destroy(err?: UpstreamNetworkError): void;
}

const h2Pool = new Map<string, PooledH2Session>();

export function closeAllUpstreamSessions(): void {
  for (const entry of [...h2Pool.values()]) {
    entry.destroy();
  }
  h2Pool.clear();
}

function createPooledH2Session(origin: string, tlsSocket: tls.TLSSocket): PooledH2Session {
  const session = http2.connect(origin, {
    createConnection: () => tlsSocket,
    settings: {
      initialWindowSize: 1024 * 1024,
      enablePush: false,
    },
  });

  const onFatalListeners = new Set<(err: UpstreamNetworkError) => void>();

  const entry: PooledH2Session = {
    origin,
    session,
    lastActivityAt: Date.now(),
    activeStreams: 0,
    pingInFlight: false,
    pingSentAt: 0,
    draining: false,
    destroyed: false,
    onFatalListeners,
    pingTimer: setInterval(() => {
      if (entry.destroyed || session.closed || session.destroyed) {
        entry.destroy(
          entry.activeStreams > 0
            ? new UpstreamNetworkError('上游 HTTP/2 会话已关闭', 'ERR_STREAM_PREMATURE_CLOSE', true, 'h2')
            : undefined,
        );
        return;
      }
      const now = Date.now();
      const idleMs = now - entry.lastActivityAt;
      if (entry.activeStreams === 0 && (entry.draining || idleMs > H2_IDLE_SESSION_TTL_MS)) {
        entry.destroy();
        return;
      }
      if (entry.pingInFlight && now - entry.pingSentAt >= H2_PING_STALE_MS) {
        entry.destroy(new UpstreamNetworkError('HTTP/2 长连接心跳超时 (PING_TIMEOUT)', 'PING_TIMEOUT', true, 'h2'));
        return;
      }
      if (entry.pingInFlight) return;
      entry.pingInFlight = true;
      entry.pingSentAt = now;
      try {
        session.ping((err) => {
          entry.pingInFlight = false;
          if (!err) {
            entry.lastActivityAt = Date.now();
          }
        });
      } catch {
        entry.pingInFlight = false;
      }
    }, H2_PING_INTERVAL_MS),
    destroy(err?: UpstreamNetworkError) {
      if (entry.destroyed) return;
      entry.draining = true;
      entry.destroyed = true;
      clearInterval(entry.pingTimer);
      if (h2Pool.get(origin) === entry) {
        h2Pool.delete(origin);
      }
      if (err) {
        for (const fn of [...onFatalListeners]) {
          try { fn(err); } catch {}
        }
      }
      onFatalListeners.clear();
      try {
        if (!session.destroyed) {
          if (err) session.destroy();
          else session.close();
        }
      } catch {
        // ignore
      }
    },
  };
  entry.pingTimer.unref?.();

  session.on('error', (err: any) => {
    const code = extractErrorCode(err) || 'ERR_HTTP2_SESSION_ERROR';
    entry.destroy(new UpstreamNetworkError(formatUpstreamNetworkError(err), code, true, 'h2', err));
  });

  session.on('goaway', (errorCode) => {
    entry.draining = true;
    if (h2Pool.get(origin) === entry) {
      h2Pool.delete(origin);
    }
    if (errorCode !== http2.constants.NGHTTP2_NO_ERROR) {
      entry.destroy(
        new UpstreamNetworkError(
          `HTTP/2 连接收到异常 GOAWAY (code=${errorCode})`,
          'ERR_HTTP2_GOAWAY_SESSION',
          true,
          'h2',
        ),
      );
    } else if (entry.activeStreams === 0) {
      entry.destroy();
    }
  });

  session.on('close', () => {
    entry.destroy(
      entry.activeStreams > 0
        ? new UpstreamNetworkError('上游 HTTP/2 会话意外关闭', 'ERR_STREAM_PREMATURE_CLOSE', true, 'h2')
        : undefined,
    );
  });

  h2Pool.set(origin, entry);
  return entry;
}

function quickPingCheck(entry: PooledH2Session): Promise<boolean> {
  return new Promise((resolve) => {
    if (entry.draining || entry.destroyed || entry.session.closed || entry.session.destroyed) {
      return resolve(false);
    }
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve(false);
      }
    }, H2_REUSE_PING_TIMEOUT_MS);
    timer.unref?.();

    try {
      entry.session.ping((err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!err) entry.lastActivityAt = Date.now();
        resolve(!err);
      });
    } catch {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve(false);
      }
    }
  });
}

function sendStreamOnH2Session(
  url: URL,
  entry: PooledH2Session,
  headers: Record<string, string>,
  bodyBuf: Buffer,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<UpstreamResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Aborted'));

    let settled = false;
    let streamDone = false;
    let streamFinishedCleanly = false;
    const outStream = createSafePassThrough();
    entry.activeStreams++;

    const releaseStream = (err?: Error) => {
      if (streamDone) return;
      streamDone = true;
      entry.activeStreams = Math.max(0, entry.activeStreams - 1);
      entry.onFatalListeners.delete(onSessionFatal);
      clearTimeout(callTimer);
      signal?.removeEventListener('abort', onAbort);
      if (!outStream.destroyed && !outStream.writableEnded) {
        if (err) {
          outStream.destroy(err);
        } else {
          outStream.destroy();
        }
      }
      if (entry.draining && entry.activeStreams === 0) {
        entry.destroy();
      }
    };

    const fail = (err: Error) => {
      if (!settled) {
        settled = true;
        releaseStream();
        reject(err);
      } else {
        releaseStream(err);
      }
    };

    const onSessionFatal = (err: UpstreamNetworkError) => {
      if (!streamFinishedCleanly) {
        fail(err);
      }
    };
    entry.onFatalListeners.add(onSessionFatal);

    const onAbort = () => {
      try { req.close(http2.constants.NGHTTP2_CANCEL); } catch {}
      fail(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const callTimer = setTimeout(() => {
      try { req.close(http2.constants.NGHTTP2_CANCEL); } catch {}
      fail(new UpstreamNetworkError('等待上游响应超时 (READ_TIMEOUT)', 'READ_TIMEOUT', true, 'h2'));
    }, timeoutMs);

    const h2Headers: http2.OutgoingHttpHeaders = {
      ':method': 'POST',
      ':path': `${url.pathname}${url.search}`,
      ':scheme': 'https',
      ':authority': url.host,
      'accept-encoding': 'gzip, deflate, br',
      'content-length': String(bodyBuf.byteLength),
    };
    for (const [k, v] of Object.entries(headers)) {
      const lower = k.toLowerCase();
      if (H2_FORBIDDEN_HEADERS.has(lower) || lower.startsWith(':')) continue;
      h2Headers[lower] = v;
    }

    let req: http2.ClientHttp2Stream;
    try {
      req = entry.session.request(h2Headers);
    } catch (err: any) {
      entry.destroy();
      const code = extractErrorCode(err) || 'ERR_HTTP2_STREAM_ERROR';
      fail(new UpstreamNetworkError(formatUpstreamNetworkError(err), code, true, 'h2', err));
      return;
    }

    req.on('response', (respHeaders) => {
      if (settled) return;
      settled = true;
      entry.lastActivityAt = Date.now();

      const status = Number(respHeaders[':status'] ?? 0);
      const rawMap: Record<string, string | string[] | undefined> = {};
      for (const [k, v] of Object.entries(respHeaders)) {
        if (k.startsWith(':') || v === undefined) continue;
        rawMap[k] = typeof v === 'number' ? String(v) : v;
      }
      const headersAdapter = makeHeadersAdapter(rawMap);
      const decoded = decodeContentStream(outStream, headersAdapter.get('content-encoding'));

      resolve({
        status,
        ok: status >= 200 && status < 300,
        protocol: 'h2',
        headers: headersAdapter,
        body: decoded as unknown as AsyncIterable<Uint8Array>,
        text: () => readStreamToText(decoded),
        destroy: () => {
          if (!streamFinishedCleanly) {
            try { req.close(http2.constants.NGHTTP2_CANCEL); } catch {}
          }
          if (!decoded.destroyed) decoded.destroy();
          releaseStream();
        },
      });
    });

    req.on('data', (chunk: Buffer) => {
      entry.lastActivityAt = Date.now();
      if (!outStream.destroyed && !outStream.writableEnded) {
        outStream.write(chunk);
      }
    });

    req.on('end', () => {
      if (!settled) {
        fail(
          new UpstreamNetworkError(
            '上游在返回响应头前结束了 HTTP/2 流 (ERR_STREAM_PREMATURE_CLOSE)',
            'ERR_STREAM_PREMATURE_CLOSE',
            true,
            'h2',
          ),
        );
        return;
      }
      streamFinishedCleanly = true;
      entry.lastActivityAt = Date.now();
      if (!outStream.destroyed && !outStream.writableEnded) {
        outStream.end();
      }
      releaseStream();
    });

    req.on('aborted', () => {
      if (!streamFinishedCleanly) {
        fail(
          new UpstreamNetworkError(
            '上游 HTTP/2 响应流意外中断 (ERR_STREAM_PREMATURE_CLOSE)',
            'ERR_STREAM_PREMATURE_CLOSE',
            true,
            'h2',
          ),
        );
      }
    });

    req.on('frameError', (frameType, errorCode) => {
      if (!streamFinishedCleanly) {
        fail(
          new UpstreamNetworkError(
            `HTTP/2 帧协议异常 (type=${frameType}, code=${errorCode})`,
            'ERR_HTTP2_FRAME_ERROR',
            true,
            'h2',
          ),
        );
      }
    });

    req.on('close', () => {
      if (!streamFinishedCleanly && !streamDone) {
        const rst = req.rstCode;
        const msg =
          rst && rst !== http2.constants.NGHTTP2_NO_ERROR
            ? `HTTP/2 流被远端重置 (RST_STREAM=${rst})`
            : '上游 HTTP/2 连接意外关闭 (ERR_STREAM_PREMATURE_CLOSE)';
        fail(
          new UpstreamNetworkError(
            msg,
            rst ? 'ERR_HTTP2_STREAM_ERROR' : 'ERR_STREAM_PREMATURE_CLOSE',
            true,
            'h2',
          ),
        );
      }
    });

    req.on('error', (err: any) => {
      if (streamFinishedCleanly) return;
      const code = extractErrorCode(err) || 'ERR_HTTP2_STREAM_ERROR';
      fail(new UpstreamNetworkError(formatUpstreamNetworkError(err), code, true, 'h2', err));
    });

    req.end(bodyBuf);
  });
}

function sendViaHttp1(
  url: URL,
  existingTlsSocket: tls.TLSSocket | null,
  headers: Record<string, string>,
  bodyBuf: Buffer,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<UpstreamResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      existingTlsSocket?.destroy();
      return reject(new Error('Aborted'));
    }
    let settled = false;
    let finishedCleanly = false;
    let activePass: PassThrough | null = null;
    const isHttps = url.protocol === 'https:';
    const outHeaders: Record<string, string> = {
      'accept-encoding': 'gzip, deflate, br',
      'content-length': String(bodyBuf.byteLength),
      connection: 'close',
    };
    for (const [k, v] of Object.entries(headers)) {
      outHeaders[k.toLowerCase()] = v;
    }

    const reqOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: Number(url.port) || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      headers: outHeaders,
      agent: false,
      timeout: timeoutMs,
    };
    if (isHttps && existingTlsSocket) {
      reqOptions.createConnection = () => existingTlsSocket;
    }

    const req = isHttps ? https.request(reqOptions) : http.request(reqOptions);

    const failBody = (err: Error) => {
      if (activePass && !activePass.destroyed && !activePass.writableEnded) {
        activePass.destroy(err);
      }
    };

    const callTimer = setTimeout(() => {
      cleanup();
      const err = new UpstreamNetworkError('等待上游响应超时 (READ_TIMEOUT)', 'READ_TIMEOUT', true, 'http/1.1');
      failBody(err);
      req.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    }, timeoutMs);

    const onAbort = () => {
      cleanup();
      const err = new Error('Aborted');
      failBody(err);
      req.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(callTimer);
      signal?.removeEventListener('abort', onAbort);
    };

    req.on('socket', (sock) => {
      sock.setKeepAlive(true, TCP_KEEPALIVE_DELAY_MS);
      sock.setNoDelay(true);
    });

    req.on('response', (res) => {
      if (settled) {
        res.destroy();
        return;
      }
      settled = true;
      const status = res.statusCode ?? 0;
      const headersAdapter = makeHeadersAdapter(res.headers as Record<string, string | string[] | undefined>);
      const pass = createSafePassThrough();
      activePass = pass;

      res.on('data', (chunk: Buffer) => {
        if (!pass.destroyed && !pass.writableEnded) pass.write(chunk);
      });
      res.on('end', () => {
        finishedCleanly = true;
        cleanup();
        if (!pass.destroyed && !pass.writableEnded) pass.end();
      });
      res.on('aborted', () => {
        if (!finishedCleanly) {
          cleanup();
          failBody(
            new UpstreamNetworkError(
              '上游 HTTP/1.1 响应流意外中断 (ERR_STREAM_PREMATURE_CLOSE)',
              'ERR_STREAM_PREMATURE_CLOSE',
              true,
              'http/1.1',
            ),
          );
        }
      });
      res.on('close', () => {
        if (!finishedCleanly) {
          cleanup();
          failBody(
            new UpstreamNetworkError(
              '上游 HTTP/1.1 连接意外关闭 (ERR_STREAM_PREMATURE_CLOSE)',
              'ERR_STREAM_PREMATURE_CLOSE',
              true,
              'http/1.1',
            ),
          );
        }
      });
      res.on('error', (err: any) => {
        cleanup();
        const code = extractErrorCode(err) || 'ECONNRESET';
        failBody(new UpstreamNetworkError(formatUpstreamNetworkError(err), code, true, 'http/1.1', err));
      });

      const decoded = decodeContentStream(pass, headersAdapter.get('content-encoding'));
      resolve({
        status,
        ok: status >= 200 && status < 300,
        protocol: 'http/1.1',
        headers: headersAdapter,
        body: decoded as unknown as AsyncIterable<Uint8Array>,
        text: () => readStreamToText(decoded),
        destroy: () => {
          cleanup();
          try { req.destroy(); } catch {}
          try { res.destroy(); } catch {}
          if (!decoded.destroyed) decoded.destroy();
          if (!pass.destroyed) pass.destroy();
        },
      });
    });

    req.on('timeout', () => {
      cleanup();
      const err = new UpstreamNetworkError('等待上游响应超时 (READ_TIMEOUT)', 'READ_TIMEOUT', true, 'http/1.1');
      failBody(err);
      req.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    req.on('error', (err: any) => {
      cleanup();
      const code = extractErrorCode(err) || 'ECONNRESET';
      const wrapped = new UpstreamNetworkError(
        formatUpstreamNetworkError(err),
        code,
        isTransientNetworkError(err),
        'http/1.1',
        err,
      );
      if (!settled) {
        settled = true;
        reject(wrapped);
      } else if (!finishedCleanly) {
        failBody(wrapped);
      }
    });

    req.on('close', () => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(
          new UpstreamNetworkError(
            '上游 HTTP/1.1 连接在返回响应前关闭 (ERR_STREAM_PREMATURE_CLOSE)',
            'ERR_STREAM_PREMATURE_CLOSE',
            true,
            'http/1.1',
          ),
        );
      }
    });

    req.end(bodyBuf);
  });
}

export async function upstreamPost(rawUrl: string, options: UpstreamPostOptions): Promise<UpstreamResponse> {
  const url = new URL(rawUrl);
  const bodyBuf = Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body, 'utf8');

  if (url.protocol === 'http:') {
    return sendViaHttp1(url, null, options.headers, bodyBuf, options.timeoutMs, options.signal);
  }

  const port = Number(url.port) || 443;
  const rejectUnauthorized = options.rejectUnauthorized ?? true;
  if (options.preferHttp1) {
    const tlsSocket = await openTlsSocket(url.hostname, port, ['http/1.1'], options.signal, rejectUnauthorized);
    return sendViaHttp1(url, tlsSocket, options.headers, bodyBuf, options.timeoutMs, options.signal);
  }

  // Reuse warm, ping-verified HTTP/2 session when available to avoid cold proxy dialer flakes
  const existing = h2Pool.get(url.origin);
  if (existing && !existing.draining && !existing.destroyed && !existing.session.closed && !existing.session.destroyed) {
    const idleMs = Date.now() - existing.lastActivityAt;
    const healthy = idleMs <= H2_REUSE_PING_THRESHOLD_MS ? true : await quickPingCheck(existing);
    if (healthy && !existing.draining && !existing.destroyed && !existing.session.closed && !existing.session.destroyed) {
      return sendStreamOnH2Session(url, existing, options.headers, bodyBuf, options.timeoutMs, options.signal);
    }
    existing.destroy();
  }

  const tlsSocket = await openTlsSocket(url.hostname, port, ['h2', 'http/1.1'], options.signal, rejectUnauthorized);
  if (tlsSocket.alpnProtocol === 'h2') {
    const pooled = createPooledH2Session(url.origin, tlsSocket);
    return sendStreamOnH2Session(url, pooled, options.headers, bodyBuf, options.timeoutMs, options.signal);
  }
  return sendViaHttp1(url, tlsSocket, options.headers, bodyBuf, options.timeoutMs, options.signal);
}
