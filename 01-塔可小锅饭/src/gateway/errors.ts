import { ApiProtocol, Cooldown } from '../shared/types';
import { canonicalUpstreamModel } from './catalog';

export class GatewayFailure extends Error {
  readonly status: number;
  readonly rpcStatus?: string;
  readonly retryAfter?: number;

  constructor(status: number, message: string, rpcStatus?: string, retryAfter?: number) {
    super(message);
    this.name = 'GatewayFailure';
    this.status = status;
    this.rpcStatus = rpcStatus;
    this.retryAfter = retryAfter;
  }
}

export class RegionPaused extends GatewayFailure {
  constructor(message: string) {
    super(403, message, 'PERMISSION_DENIED');
    this.name = 'RegionPaused';
  }
}

export class VerificationRequiredFailure extends GatewayFailure {
  constructor(message: string) {
    super(403, message, 'PERMISSION_DENIED');
    this.name = 'VerificationRequiredFailure';
  }
}

export class AuthRequiredFailure extends GatewayFailure {
  constructor(message: string) {
    super(401, message, 'UNAUTHENTICATED');
    this.name = 'AuthRequiredFailure';
  }
}

export class ClientDisconnected extends Error {
  constructor(cause?: unknown) {
    super('Client disconnected');
    this.name = 'ClientDisconnected';
    if (cause) (this as any).cause = cause;
  }
}

export type UpstreamFailureKind =
  | 'AUTH'
  | 'VERIFICATION'
  | 'REGION'
  | 'HIGH_DEMAND'
  | 'TEMPORARY_LIMIT'
  | 'DAILY_LIMIT'
  | 'OTHER';

interface QuotaViolation {
  model: string | null;
  until: number;
  reason: string;
}

function parseErrorPayload(raw: string): { errorObj: any; rpcArr: any[] | null } {
  let body = raw.trim();
  if (body.startsWith(")]}'")) body = body.slice(4).trimStart();
  if (body.startsWith('[,')) body = '[null,' + body.slice(2);
  let json: any = null;
  try {
    json = JSON.parse(body);
  } catch {
    return { errorObj: null, rpcArr: null };
  }
  const errorObj = json && typeof json === 'object' && !Array.isArray(json) ? json.error : null;
  let rpcArr: any[] | null = null;
  if (Array.isArray(json)) {
    if (typeof json[0] === 'number' && typeof json[1] === 'string') {
      rpcArr = json;
    } else {
      for (const item of json) {
        if (Array.isArray(item) && typeof item[0] === 'number' && typeof item[1] === 'string') {
          rpcArr = item;
          break;
        }
      }
    }
  }
  return { errorObj, rpcArr };
}

function extractErrorInfoReason(rpcArr: any[] | null): string | null {
  const details = Array.isArray(rpcArr?.[2]) ? rpcArr[2] : [];
  for (const d of details) {
    if (Array.isArray(d) && d[0] === 'type.googleapis.com/google.rpc.ErrorInfo' && Array.isArray(d[1])) {
      const reason = typeof d[1][0] === 'string' ? d[1][0] : '';
      const meta = Array.isArray(d[1][2]) ? d[1][2] : [];
      const cookieEntry = meta.find((m: any) => Array.isArray(m) && m[0] === 'cookie');
      const cookieInfo = cookieEntry && typeof cookieEntry[1] === 'string' ? ` (cookie=${cookieEntry[1]})` : '';
      if (reason) return `${reason}${cookieInfo}`;
    }
  }
  return null;
}

function extractMessage(raw: string, status: number): string {
  const { errorObj, rpcArr } = parseErrorPayload(raw);
  const fromError = typeof errorObj?.message === 'string' && errorObj.message.trim() ? errorObj.message : null;
  const fromRpc = typeof rpcArr?.[1] === 'string' && rpcArr[1].trim() ? rpcArr[1] : null;
  const reason = extractErrorInfoReason(rpcArr);
  if (fromRpc && reason) return `${reason}: ${fromRpc}`;
  return fromError || fromRpc || raw.trim() || `Upstream HTTP ${status}`;
}

function extractRpcName(raw: string): string | undefined {
  const { errorObj, rpcArr } = parseErrorPayload(raw);
  if (typeof errorObj?.status === 'string') return errorObj.status;
  switch (rpcArr?.[0]) {
    case 3: return 'INVALID_ARGUMENT';
    case 4: return 'DEADLINE_EXCEEDED';
    case 5: return 'NOT_FOUND';
    case 7: return 'PERMISSION_DENIED';
    case 8: return 'RESOURCE_EXHAUSTED';
    case 9: return 'FAILED_PRECONDITION';
    case 11: return 'OUT_OF_RANGE';
    case 13: return 'INTERNAL';
    case 16: return 'UNAUTHENTICATED';
    default: return undefined;
  }
}

export const UPSTREAM_503_COOLDOWN_MS = 10 * 60_000;

export class UpstreamFailure extends GatewayFailure {
  readonly kind: UpstreamFailureKind;
  private readonly details: any[];
  private readonly normalized: string;
  private readonly quotas: QuotaViolation[];

  constructor(status: number, body: string) {
    const msg = extractMessage(body, status);
    super(status, msg, extractRpcName(body));
    this.name = 'UpstreamFailure';
    const { errorObj, rpcArr } = parseErrorPayload(body);
    this.details = Array.isArray(rpcArr?.[2])
      ? rpcArr[2]
      : Array.isArray(errorObj?.details)
        ? errorObj.details
        : [];
    this.normalized = msg.trim().replace(/\s+/g, ' ').toLowerCase();
    const sentence = this.normalized.replace(/\.+$/, '');
    this.quotas = status === 429 ? this.parseQuotas() : [];

    if ((status === 400 || status === 403) && (sentence === 'region not supported' || sentence === 'user location is not supported for the api use')) {
      this.kind = 'REGION';
    } else if (status === 403 && this.normalized.startsWith('your account must be verified before it can continue using the gemini api')) {
      this.kind = 'VERIFICATION';
    } else if (status === 401 || (status === 403 && sentence === 'the caller does not have permission')) {
      this.kind = 'AUTH';
    } else if (
      (status === 503 && this.normalized.startsWith('this model is currently experiencing high demand')) ||
      (status === 404 && this.normalized.startsWith('ambiguous request for service'))
    ) {
      this.kind = 'HIGH_DEMAND';
    } else if (this.quotas.length > 0) {
      this.kind = 'DAILY_LIMIT';
    } else if (
      status === 429 &&
      (['per minute', 'reached your usage limit for this model', 'resets in '].some((s) => this.normalized.includes(s)) ||
        this.hasRateLimitDetail())
    ) {
      this.kind = 'TEMPORARY_LIMIT';
    } else {
      this.kind = 'OTHER';
    }
  }

  private matchingQuotas(model: string): QuotaViolation[] {
    const canonical = canonicalUpstreamModel(model);
    const exact = this.quotas.filter((q) => q.model && canonicalUpstreamModel(q.model) === canonical);
    if (exact.length > 0) return exact;
    return this.quotas.filter((q) => !q.model);
  }

  hitsDailyRequestLimit(model: string): boolean {
    return this.matchingQuotas(model).some((q) => q.reason.includes('日请求'));
  }

  hitsDailyTokenLimit(model: string): boolean {
    return this.matchingQuotas(model).some((q) => q.reason.toLowerCase().includes('日 token'));
  }

  cooldown(model: string, now = Date.now()): Cooldown | null {
    if (this.status === 429 && this.kind !== 'TEMPORARY_LIMIT') {
      const matching = this.matchingQuotas(model);
      if (matching.length > 0) {
        const combinedReason = [...new Set(matching.map((q) => q.reason))].join(' · ');
        const validResets = matching.filter((q) => q.until > now && q.until <= now + 172_800_000);
        const until = validResets.length > 0 ? Math.max(...validResets.map((q) => q.until)) : now + 60_000;
        return { until, reason: combinedReason };
      }
      return { until: now + 60_000, reason: '配额或速率受限 (HTTP 429)' };
    }
    if (this.status === 503) {
      return {
        until: now + UPSTREAM_503_COOLDOWN_MS,
        reason:
          this.kind === 'HIGH_DEMAND'
            ? '上游高负载 (HTTP 503)，自动冷却该模型 10 分钟'
            : '上游服务异常 (HTTP 503)，自动冷却该模型 10 分钟',
      };
    }
    if (this.status >= 500 && this.status <= 599 && this.kind !== 'HIGH_DEMAND') {
      return { until: now + 15_000, reason: `上游服务异常 (HTTP ${this.status})` };
    }
    return null;
  }

  private hasRateLimitDetail(): boolean {
    const geminiDetailType = 'type.googleapis.com/google.internal.alkali.applications.makersuite.v1.GeminiApiErrorDetails';
    for (const detail of this.details) {
      if (detail?.[1]?.[0] === 'RATE_LIMIT_EXCEEDED' || detail?.reason === 'RATE_LIMIT_EXCEEDED') return true;
      if (detail?.[0] === geminiDetailType && Array.isArray(detail?.[1])) {
        const slots = detail[1];
        for (const idx of [28, 29]) {
          const arr = Array.isArray(slots[idx]?.[0]) ? slots[idx][0] : [];
          if (
            arr.some(
              (v: any) =>
                (typeof v?.[4] === 'string' && v[4].toLowerCase().includes('perminute')) ||
                (typeof v?.[1] === 'string' && v[1].toLowerCase().includes('per minute')),
            )
          ) {
            return true;
          }
        }
      }
    }
    return false;
  }

  private parseQuotas(): QuotaViolation[] {
    const detailType = 'type.googleapis.com/google.internal.alkali.applications.makersuite.v1.GeminiApiErrorDetails';
    const target = this.details.find((d) => d?.[0] === detailType);
    const slots: any[] = Array.isArray(target?.[1]) ? target[1] : [];
    if (slots.length === 0) return [];

    const violationTitle = (violation: any): string | null => {
      const quotaId = typeof violation?.[4] === 'string' ? violation[4].trim() : '';
      if (quotaId) {
        if (quotaId === 'GenerateRequestsPerProjectPerUserPerModelPerDay') return '日请求额度已用尽';
        if (quotaId === 'GenerateContentTokensPerProjectPerUserPerModelPerDay') return '日 token 额度已用尽';
        const lowerId = quotaId.toLowerCase();
        if (!lowerId.includes('perday')) return null;
        if (lowerId.includes('token')) return '日 token 额度已用尽';
        if (lowerId.includes('request')) return '日请求额度已用尽';
        return null;
      }
      const desc = typeof violation?.[1] === 'string' ? violation[1].toLowerCase() : '';
      if (!desc.includes('per day') || desc.includes('per minute')) return null;
      const metric = typeof violation?.[3] === 'string' ? violation[3].toLowerCase() : '';
      if (metric.includes('generate_content_tokens_per_model_per_user')) return '日 token 额度已用尽';
      if (metric.includes('generate_requests_per_model_per_user')) return '日请求额度已用尽';
      return null;
    };

    const candidates = [28, 29, ...slots.map((_, i) => i).filter((i) => i !== 28 && i !== 29)];
    const violationSlot = candidates.find((idx) => {
      const list = slots[idx]?.[0];
      return Array.isArray(list) && list.some((v: any) => violationTitle(v) !== null);
    });
    if (violationSlot === undefined) return [];

    const resetSlot = violationSlot + 4;
    let rawSeconds: number | null = typeof slots[resetSlot]?.[0] === 'number' ? slots[resetSlot][0] : null;
    if (rawSeconds === null) {
      for (let i = violationSlot + 1; i < slots.length; i++) {
        const n = slots[i]?.[0];
        if (typeof n === 'number' && n > 1_700_000_000) {
          rawSeconds = n;
          break;
        }
      }
    }
    const seconds = rawSeconds !== null && rawSeconds >= 0 ? rawSeconds : 0;
    const violations: any[] = Array.isArray(slots[violationSlot]?.[0]) ? slots[violationSlot][0] : [];
    const results: QuotaViolation[] = [];
    for (const violation of violations) {
      const title = violationTitle(violation);
      if (!title) continue;
      const dims = Array.isArray(violation?.[5]) ? violation[5] : [];
      const modelEntry = dims.find((d: any) => d?.[0] === 'model');
      const model = typeof modelEntry?.[1] === 'string' ? modelEntry[1] : null;
      const limit = typeof violation?.[6] === 'number' ? violation[6] : null;
      results.push({
        model,
        until: seconds * 1000,
        reason: limit === null ? title : `${title}（${limit}）`,
      });
    }
    return results;
  }
}

export function clientError(protocol: ApiProtocol, failure: GatewayFailure): Record<string, unknown> {
  const message = failure.message || '';
  if (protocol === 'GEMINI') {
    const rpcStatus =
      failure.rpcStatus ||
      ({
        400: 'INVALID_ARGUMENT',
        401: 'UNAUTHENTICATED',
        403: 'PERMISSION_DENIED',
        404: 'NOT_FOUND',
        429: 'RESOURCE_EXHAUSTED',
        500: 'INTERNAL',
        502: 'UNAVAILABLE',
        503: 'UNAVAILABLE',
        504: 'DEADLINE_EXCEEDED',
      }[failure.status] ?? 'UNKNOWN');
    return {
      error: {
        code: failure.status,
        message,
        status: rpcStatus,
      },
    };
  }
  const type =
    failure.status === 400 || failure.status === 404
      ? 'invalid_request_error'
      : failure.status === 401 || failure.status === 403
        ? 'authentication_error'
        : failure.status === 429
          ? 'rate_limit_error'
          : 'api_error';
  return {
    error: {
      message,
      type,
      param: null,
      code: protocol === 'OPENAI' && failure.status === 404 ? 'model_not_found' : null,
    },
  };
}
