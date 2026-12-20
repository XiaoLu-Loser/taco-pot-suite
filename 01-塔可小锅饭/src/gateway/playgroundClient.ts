import crypto from 'crypto';
import { Account, AccountTier, InvocationRecord } from '../shared/types';
import { AccountSigner, CookieImport, parseBenefitTier, Playground, SessionMaterial, tierFromHeader } from './auth';
import { Catalog, entryAcceptsAccount, ModelSpec, parseListModelsBody } from './catalog';
import {
  AuthRequiredFailure,
  ClientDisconnected,
  GatewayFailure,
  RegionPaused,
  UpstreamFailure,
  VerificationRequiredFailure,
} from './errors';
import { OutputContinuation, OutputRound } from './outputContinuation';
import {
  activeAccountCooldown,
  GatewayState,
  isAccountAvailable,
  ModelQuotaStore,
  RawTrafficStore,
  RuntimeLogStore,
} from './stores';
import { chunkHasOutput, GenerationChunk, mergeUsage, Usage, WireDecoder } from './wireDecoder';
import { setSlot, WireEncoder } from './wireEncoder';
import {
  closeAllUpstreamSessions,
  formatUpstreamNetworkError,
  isTransientNetworkError,
  UpstreamHeaders,
  UpstreamNetworkError,
  upstreamPost,
  UpstreamResponse,
} from './upstreamHttp';

class AccountUnavailable extends Error {
  constructor() {
    super('Account unavailable');
    this.name = 'AccountUnavailable';
  }
}

export interface InvocationCallbacks {
  record: InvocationRecord;
  onUpdate: (patch: Partial<InvocationRecord>) => void;
  onSigned: (signMs: number) => void;
  onChunkObserved: (chunk: GenerationChunk) => void;
  onContinued: (round: number, limit: number) => void;
  onRetry: (reason: string) => void;
  onRawRound?: (wireBody: string, rawResponse: string) => void;
}

function getSetCookies(headers: Headers | UpstreamHeaders): string[] {
  if (typeof (headers as any).getSetCookie === 'function') {
    return (headers as any).getSetCookie();
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ClientDisconnected());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ClientDisconnected());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class PlaygroundClient {
  private activeControllers = new Map<AbortController, { accountId: string; accountCancelled: boolean }>();
  private consecutiveAuthFailures = new Map<string, number>();
  enabled = false;

  constructor(
    private readonly state: GatewayState,
    private readonly signer: AccountSigner,
    private readonly logs: RuntimeLogStore,
    private readonly captures: RawTrafficStore,
    private readonly quotas: ModelQuotaStore,
    private readonly rpcBase = Playground.RPC,
    private readonly onRegionPaused?: (message: string) => Promise<void> | void,
  ) {}

  enable(): void {
    this.enabled = true;
  }

  stop(): void {
    this.enabled = false;
    for (const ctrl of this.activeControllers.keys()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
    closeAllUpstreamSessions();
  }

  cancelAllForRegion(): void {
    for (const ctrl of this.activeControllers.keys()) {
      ctrl.abort();
    }
  }

  cancelAccount(accountId: string): void {
    for (const [ctrl, meta] of this.activeControllers.entries()) {
      if (meta.accountId === accountId) {
        meta.accountCancelled = true;
        ctrl.abort();
      }
    }
  }

  catalog(): Catalog {
    return Catalog.merge(
      this.state.snapshot.accounts.filter((a) => this.signer.supportsAccount(a) && !this.signer.isEditing(a.id)),
    );
  }

  async refreshAll(): Promise<void> {
    const accounts = this.state.snapshot.accounts.filter(
      (a) => a.enabled && a.signedIn && this.signer.supportsAccount(a) && !this.signer.isEditing(a.id),
    );
    const concurrency = 4;
    let index = 0;
    const workers = Array.from({ length: Math.min(concurrency, accounts.length) }, async () => {
      while (index < accounts.length) {
        const acc = accounts[index++];
        if (acc) await this.refresh(acc.id);
      }
    });
    await Promise.all(workers);
  }

  private isAuthError(err: any): boolean {
    return Boolean(
      err instanceof AuthRequiredFailure ||
        (err instanceof UpstreamFailure && (err.status === 401 || err.kind === 'AUTH')) ||
        (err instanceof GatewayFailure && err.status === 401) ||
        String(err?.message || '').includes('SESSION_COOKIE_INVALID'),
    );
  }

  async refresh(id: string, allowDisabled = false): Promise<boolean> {
    if (!this.enabled || this.state.snapshot.regionPause) return false;
    const account = this.state.account(id);
    if (!account || !account.signedIn || (!allowDisabled && !account.enabled)) return false;
    if (!this.signer.supportsAccount(account) || this.signer.isEditing(id)) return false;

    let session: SessionMaterial | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const live = this.state.account(id) ?? account;
        session = await this.signer.material(live);
        const tier = await this.fetchAccountTier(live, session, allowDisabled, true, attempt === 0);
        if (tier !== 'UNKNOWN') {
          await this.state.updateAccount(id, account.revision, (a) =>
            (allowDisabled || a.enabled) && !this.signer.isEditing(id) ? { ...a, tier, loginRequired: false } : a,
          );
        }
        const rawModels = await this.control(live, session, 'ListModels', allowDisabled);
        const models = parseListModelsBody(rawModels);
        await this.state.updateAccount(id, account.revision, (a) =>
          (allowDisabled || a.enabled) && !this.signer.isEditing(id) ? { ...a, models, loginRequired: false } : a,
        );
        this.logs.log('Upstream', `[${account.label}] 已载入 ${models.length} 个文本模型（等级=${tier}）`);
        return true;
      } catch (err: any) {
        if (err instanceof AccountUnavailable || err instanceof RegionPaused || !this.currentAccount(account, allowDisabled)) {
          return false;
        }
        if (attempt === 0 && this.isAuthError(err) && this.signer.refreshSession) {
          this.logs.log('Upstream', `[${account.label}] 检测到登录票据过期，正在自动续签 Cookie...`, 'INFO');
          const refreshed = await this.signer.refreshSession(account, true).catch(() => false);
          if (refreshed) continue;
        }
        if (err instanceof UpstreamFailure && err.kind === 'VERIFICATION') {
          await this.state.updateAccount(id, account.revision, (a) =>
            (allowDisabled || a.enabled) && !this.signer.isEditing(id) ? { ...a, verification: err.message } : a,
          );
        }
        this.logs.log('Upstream', `[${account.label}] 模型目录加载失败：${err?.message || String(err)}`, 'WARN');
        if (session && this.isAuthError(err)) {
          const live = this.state.account(id) ?? account;
          const diag = CookieImport.describeDiagnostics(
            session.cookies,
            live.storedCookies?.length ?? 0,
            session.authUser,
          );
          this.logs.log('Upstream', `[${account.label}] Cookie 诊断（已脱敏）：${diag.summary}`, 'WARN');
        }
        return false;
      }
    }
    return false;
  }

  async probeTier(id: string): Promise<AccountTier> {
    if (this.state.snapshot.regionPause) return 'UNKNOWN';
    const account = this.state.account(id);
    if (!account || !account.signedIn || !this.signer.supportsAccount(account) || this.signer.isEditing(id)) {
      return 'UNKNOWN';
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const live = this.state.account(id) ?? account;
        const session = await this.signer.material(live, true);
        const tier = await this.fetchAccountTier(live, session, true, false, attempt === 0);
        if (tier !== 'UNKNOWN') {
          await this.state.updateAccount(id, account.revision, (a) =>
            !this.signer.isEditing(id) ? { ...a, tier, loginRequired: false } : a,
          );
          this.logs.log('Upstream', `[${account.label}] 检测到等级：${tier}`);
        }
        return tier;
      } catch (err: any) {
        if (attempt === 0 && this.isAuthError(err) && this.signer.refreshSession) {
          const refreshed = await this.signer.refreshSession(account, true).catch(() => false);
          if (refreshed) continue;
        }
        if (err instanceof UpstreamFailure && err.kind === 'VERIFICATION') {
          await this.state.updateAccount(id, account.revision, (a) =>
            !this.signer.isEditing(id) ? { ...a, verification: err.message } : a,
          );
        }
        this.logs.log('Upstream', `[${account.label}] 账号等级检测失败：${err?.message || String(err)}`, 'WARN');
        return 'UNKNOWN';
      }
    }
    return 'UNKNOWN';
  }

  private async fetchAccountTier(
    account: Account,
    session: SessionMaterial,
    allowDisabled = false,
    requireEnabled = true,
    throwOnAuth = false,
  ): Promise<AccountTier> {
    try {
      const result = await this.control(account, session, 'GetAiStudioBenefitTier', allowDisabled, requireEnabled);
      return parseBenefitTier(result);
    } catch (err) {
      if (err instanceof RegionPaused) throw err;
      if (err instanceof UpstreamFailure && err.kind === 'VERIFICATION') throw err;
      if (throwOnAuth && this.isAuthError(err)) throw err;
      return 'UNKNOWN';
    }
  }

  private async resolveTierIfUnknown(account: Account, session: SessionMaterial): Promise<void> {
    const cur = this.currentAccount(account);
    if (!cur || cur.tier !== 'UNKNOWN') return;
    const tier = await this.fetchAccountTier(account, session);
    if (tier !== 'UNKNOWN') {
      await this.state.updateAccount(account.id, account.revision, (a) =>
        a.enabled && !this.signer.isEditing(account.id) ? { ...a, tier, loginRequired: false } : a,
      );
    }
  }

  private async control(
    account: Account,
    session: SessionMaterial,
    method: string,
    allowDisabled = false,
    requireEnabled = true,
  ): Promise<string> {
    const started = Date.now();
    return this.exchange(
      account,
      session,
      method,
      '[]',
      12_000,
      undefined,
      () => true,
      allowDisabled,
      requireEnabled,
      async (ctrl, resp) => {
        const raw = await resp.text();
        const durationMs = Math.max(0, Date.now() - started);
        if (this.state.snapshot.config.saveCaptures) {
          this.captures.save({
            id: crypto.randomUUID(),
            timestamp: Date.now(),
            method: 'POST',
            clientPath: `/$rpc/MakerSuiteService/${method}`,
            protocolKind: 'Debug',
            model: method,
            accountLabel: account.label,
            httpStatus: resp.status,
            durationMs,
            clientRequestBody: '[]',
            upstreamRawResponse: raw,
            clientRawResponse: raw,
          });
        }
        await this.requireSuccess(ctrl, resp, raw);
        await this.acceptCookies(account, method, resp, allowDisabled, !requireEnabled);
        return raw;
      },
    );
  }

  async generate(
    spec: ModelSpec,
    wire: any[],
    catalog: Catalog,
    trace: InvocationCallbacks,
    signal: AbortSignal | undefined,
    emit: (chunk: GenerationChunk) => Promise<void> | void,
    restrictToAccountId?: string | null,
  ): Promise<void> {
    this.ensureEnabled();
    const settings = this.state.snapshot.config;
    const model = spec.model.name;
    const unsupported = new Set(
      this.state.snapshot.accounts.filter((a) => !this.signer.supportsAccount(a)).map((a) => a.id),
    );
    const candidates = this.state.candidates(
      catalog,
      model,
      Date.now(),
      (id) =>
        unsupported.has(id) ||
        this.signer.isEditing(id) ||
        Boolean(restrictToAccountId && id !== restrictToAccountId),
    );
    const catalogEntry = catalog.entries.find((e) => e.model.name === model);

    const eligible = (acc: Account): boolean => {
      const live = this.currentAccount(acc);
      return Boolean(live && isAccountAvailable(live) && activeAccountCooldown(live, model) === null && entryAcceptsAccount(catalogEntry, live, catalog.usesDefaults));
    };

    if (candidates.length === 0) throw this.unavailable(catalog, catalogEntry, model);

    const digest = WireEncoder.digest(wire);
    const promptSample = WireEncoder.promptSample(wire);
    let lastFailure: GatewayFailure | null = null;
    let retries = settings.autoRetry ? settings.retryCount : 0;

    for (const candidate of candidates) {
      if (!eligible(candidate)) continue;
      const account = candidate;
      trace.onUpdate({ accountId: account.id, accountLabel: account.label, tier: account.tier });

      const continuation = OutputContinuation.create(spec.model, wire);
      let responseId: string | null = null;
      let cachedProof: string | null = null;
      let refreshed = false;
      let reload = false;
      let attempt = 0;
      let callCountedForAccount = false;
      let networkRetries = settings.autoRetry ? Math.max(3, Math.min(4, settings.retryCount + 2)) : 3;
      let netRetryStep = 0;
      let forceHttp1 = false;

      const countCallOnce = (succeeded: boolean) => {
        if (!callCountedForAccount) {
          callCountedForAccount = true;
          this.quotas.recordCall(account.id, model, 0, succeeded);
        } else if (succeeded) {
          this.quotas.recordSuccess(account.id, model);
        }
      };

      while (true) {
        this.ensureEnabled();
        if (signal?.aborted) throw new ClientDisconnected();
        const continuingAtStart = continuation !== null && continuation.number > 1;
        if (!eligible(account)) {
          if (continuingAtStart) throw new GatewayFailure(503, '账号状态已变更，本次调用已停止。');
          break;
        }

        let roundProduced = false;
        let roundTokensAccounted = 0;
        let upstreamRequestSent = false;
        attempt++;

        try {
          let proof: string;
          if (continuingAtStart && cachedProof && !reload) {
            proof = cachedProof;
          } else {
            const begin = Date.now();
            const signed = await this.signer.sign(account, digest, reload, promptSample);
            trace.onSigned(Date.now() - begin);
            await this.resolveTierIfUnknown(account, signed.session);
            cachedProof = signed.proof;
            proof = signed.proof;
          }

          let earlyUsage: Usage | null = null;
          while (true) {
            this.ensureEnabled();
            if (signal?.aborted) throw new ClientDisconnected();
            if (!eligible(account)) throw new AccountUnavailable();

            const reqWire = continuation ? continuation.request(wire) : [...wire];
            setSlot(reqWire, WireEncoder.PROOF, proof);
            if (continuation && continuation.number > 1) {
              trace.onContinued(continuation.number, continuation.roundLimit);
            }
            const round: OutputRound = new OutputRound(continuation, responseId);
            const bodyStr = JSON.stringify(reqWire);
            let rawCaptured = '';

            const material = await this.signer.material(account);
            this.logs.log(
              'Upstream',
              `发起第 ${attempt} 次上游请求 account=[${account.label}] model=${model} proofLen=${proof.length}`,
              'DEBUG',
            );

            try {
              upstreamRequestSent = true;
              await this.exchange(
                account,
                material,
                'GenerateContent',
                bodyStr,
                1_800_000,
                signal,
                () => eligible(account),
                false,
                true,
                async (ctrl, resp) => {
                  if (!resp.ok) {
                    const errText = (await resp.text()).slice(0, 1024 * 1024);
                    rawCaptured = errText;
                    if (resp.status === 403 || resp.status === 401) {
                      const liveAcc = this.state.account(account.id) ?? account;
                      const reqHeaders = material.headers(liveAcc.tier, true);
                      const snippet = errText.replace(/\s+/g, ' ').slice(0, 320);
                      this.logs.log(
                        'Upstream',
                        `[${account.label}] HTTP ${resp.status} 诊断：model=${model} tier=${liveAcc.tier} g1Tier=${reqHeaders['x-aistudio-g1-tier'] || 'none'} authUser=${material.authUser} hasExt=${Boolean(reqHeaders['x-goog-ext-519733851-bin'])} proofLen=${proof.length} mode=${settings.signerMode} raw=${snippet}`,
                        'WARN',
                      );
                    }
                    await this.requireSuccess(ctrl, resp, errText);
                  }
                  if ((continuation?.number ?? 1) === 1) {
                    countCallOnce(true);
                  }
                  await this.acceptCookies(account, 'GenerateContent', resp);
                  const headerTier = tierFromHeader(resp.headers.get('x-google-ai-studio-user-tier'));
                  if (headerTier !== 'UNKNOWN') {
                    await this.state.updateAccount(account.id, account.revision, (a) =>
                      a.enabled && !this.signer.isEditing(account.id) ? { ...a, tier: headerTier } : a,
                    );
                  }
                  if (!resp.body) throw new GatewayFailure(502, '上游响应为空。');

                  const decoder = new WireDecoder();
                  await decoder.consume(
                    resp.body as unknown as AsyncIterable<Uint8Array>,
                    async (original) => {
                      this.ensureCallActive(ctrl, account);
                      if (signal?.aborted) throw new ClientDisconnected();
                      const chunk = round.process(original);
                      const hasGrounding = Array.isArray(chunk.grounding) && chunk.grounding.length > 0;
                      if (!roundProduced && !chunkHasOutput(chunk) && !hasGrounding) {
                        if (chunk.usage) earlyUsage = mergeUsage(earlyUsage, chunk.usage);
                      } else {
                        const outgoing: GenerationChunk = {
                          ...chunk,
                          usage: chunk.usage ?? earlyUsage,
                        };
                        earlyUsage = null;
                        if (chunkHasOutput(outgoing) || hasGrounding) roundProduced = true;
                        trace.onChunkObserved(outgoing);
                        await emit(outgoing);
                      }
                    },
                    trace.onRawRound
                      ? (txt) => {
                          if (rawCaptured.length < 512 * 1024) rawCaptured += txt;
                        }
                      : undefined,
                  );
                },
                forceHttp1,
              );
            } finally {
              trace.onRawRound?.(bodyStr, rawCaptured);
            }

            const totalTok = round.cumulativeUsage?.total ?? 0;
            if (totalTok > roundTokensAccounted) {
              this.quotas.recordTokens(account.id, model, totalTok - roundTokensAccounted);
              roundTokensAccounted = totalTok;
            }

            responseId = round.responseId;
            const nextToken = round.next();
            if (!nextToken) {
              const tail = round.lengthFinish();
              if (tail) {
                roundProduced = true;
                const terminal: GenerationChunk = { ...tail, usage: tail.usage ?? earlyUsage };
                trace.onChunkObserved(terminal);
                await emit(terminal);
              }
              break;
            }
            continuation?.advance(nextToken, round.cumulativeUsage);
            roundProduced = false;
            refreshed = false;
            reload = false;
            earlyUsage = null;
          }

          if (signal?.aborted) throw new ClientDisconnected();
          this.ensureEnabled();
          if (!this.currentAccount(account)) throw new AccountUnavailable();
          this.consecutiveAuthFailures.delete(account.id);
          await this.state.updateAccount(
            account.id,
            account.revision,
            (a) => (a.enabled && !this.signer.isEditing(account.id) ? { ...a, successes: a.successes + 1 } : a),
            false,
          );
          return;
        } catch (err: any) {
          if (err instanceof RegionPaused) throw err;
          if (err instanceof ClientDisconnected || signal?.aborted) {
            if (upstreamRequestSent) {
              countCallOnce(false);
            }
            throw err instanceof ClientDisconnected ? err : new ClientDisconnected();
          }
          this.ensureEnabled();

          const continuingOutput = continuation !== null && continuation.number > 1;
          if (err instanceof AccountUnavailable || !this.currentAccount(account)) {
            if (roundProduced || continuingOutput) throw new GatewayFailure(503, '账号状态已变更，本次调用已停止。');
            break;
          }

          const failure: GatewayFailure =
            err instanceof GatewayFailure
              ? err
              : new GatewayFailure(502, `上游连接失败：${formatUpstreamNetworkError(err)}`);
          lastFailure = failure;
          countCallOnce(false);
          this.logs.log('Upstream', `[${account.label}] HTTP ${failure.status} ${failure.message}`, 'WARN');

          if (!roundProduced && networkRetries > 0 && !(err instanceof GatewayFailure) && isTransientNetworkError(err)) {
            networkRetries--;
            netRetryStep++;
            if (networkRetries === 0) {
              forceHttp1 = true;
            }
            const isLocalMock = this.rpcBase.startsWith('http://127.0.0.1:');
            const waitMs = isLocalMock ? 120 : [1_500, 2_500, 4_000][Math.min(2, netRetryStep - 1)];
            this.logs.log(
              'Upstream',
              `[${account.label}] 检测到上游网络中断（${formatUpstreamNetworkError(err)}），${(waitMs / 1000).toFixed(1)}s 后自动重连重试（剩余重连次数=${networkRetries}${forceHttp1 ? '，降级 HTTP/1.1' : ''}）`,
              'INFO',
            );
            await sleep(waitMs, signal);
            if (!eligible(account)) {
              if (continuingOutput) throw failure;
              break;
            }
            reload = false;
            trace.onRetry('网络重连');
            continue;
          }

          const isTransient404 =
            failure instanceof UpstreamFailure && failure.status === 404 && failure.kind === 'HIGH_DEMAND';
          if (failure.status === 400 || (failure.status === 404 && !isTransient404)) {
            throw failure;
          }

          const isAuthFail =
            failure.status === 401 ||
            failure instanceof AuthRequiredFailure ||
            (failure instanceof UpstreamFailure && failure.kind === 'AUTH');
          if (!roundProduced && !refreshed && isAuthFail) {
            refreshed = true;
            reload = true;
            trace.onRetry('刷新登录态');
            await this.signer.refreshSession?.(account, true).catch(() => false);
            continue;
          }

          const isUpstream503 = failure instanceof UpstreamFailure && failure.status === 503;

          if (
            !roundProduced &&
            retries > 0 &&
            failure instanceof UpstreamFailure &&
            !isUpstream503 &&
            (failure.kind === 'TEMPORARY_LIMIT' || failure.kind === 'HIGH_DEMAND')
          ) {
            await sleep(settings.retryIntervalMs, signal);
            if (!eligible(account)) {
              if (continuingOutput) throw failure;
              break;
            }
            retries--;
            reload = false;
            trace.onRetry(`HTTP ${failure.status}`);
            continue;
          }

          if (failure instanceof UpstreamFailure && failure.kind === 'DAILY_LIMIT') {
            const hitReq = failure.hitsDailyRequestLimit(model);
            const hitTok = failure.hitsDailyTokenLimit(model);
            this.quotas.recordDailyLimitHit(
              account.id,
              model,
              hitReq || !hitTok,
              hitTok,
            );
          }

          let newCooldown = failure instanceof UpstreamFailure ? failure.cooldown(model) : null;
          if (isUpstream503 && newCooldown) {
            this.logs.log(
              'Upstream',
              `[${account.label}] 触发 HTTP 503，已跳过同号自动重试并冷却模型 ${model} 10 分钟（自动切换池内其他可用账号）`,
              'WARN',
            );
          }
          const newVerification =
            failure instanceof VerificationRequiredFailure ||
            (failure instanceof UpstreamFailure && failure.kind === 'VERIFICATION')
              ? failure.message
              : null;

          let marksLoginRequired = false;
          if (refreshed && (failure.status === 401 || failure instanceof AuthRequiredFailure)) {
            if (failure instanceof AuthRequiredFailure) {
              marksLoginRequired = true;
            } else {
              const prevAuthCount = (this.consecutiveAuthFailures.get(account.id) ?? 0) + 1;
              this.consecutiveAuthFailures.set(account.id, prevAuthCount);
              if (prevAuthCount >= 2) {
                marksLoginRequired = true;
              } else {
                // Single transient HTTP 401 after refresh: apply a brief 90s cooldown and fail over instead of permanently marking loginRequired.
                if (!newCooldown) {
                  newCooldown = {
                    until: Date.now() + 90_000,
                    reason: '瞬时 401 鉴权抖动，90 秒后自动恢复',
                  };
                }
                this.logs.log(
                  'Session',
                  `[${account.label}] 首次 401 暂不标为登录失效，先短冷却 90 秒并切换其他账号（连续 2 次才会标失效）`,
                  'WARN',
                );
              }
            }
          }
          const durable = Boolean(marksLoginRequired || newVerification || newCooldown);

          await this.state.updateAccount(
            account.id,
            account.revision,
            (cur) => {
              if (!cur.enabled || this.signer.isEditing(account.id)) return cur;
              const next: Account = { ...cur, failures: cur.failures + 1 };
              if (marksLoginRequired) next.loginRequired = true;
              if (newVerification) next.verification = newVerification;
              if (newCooldown) {
                const existing = next.cooldowns[model];
                if (!existing || existing.until < newCooldown.until) {
                  next.cooldowns = { ...next.cooldowns, [model]: newCooldown };
                }
              }
              return next;
            },
            durable,
          );

          if (roundProduced || continuingOutput) throw failure;
          break;
        }
      }
    }

    this.ensureEnabled();
    throw lastFailure ?? this.unavailable(catalog, catalogEntry, model);
  }

  private unavailable(catalog: Catalog, entry: ReturnType<Catalog['entries']['find']>, model: string): GatewayFailure {
    const configured = this.state.snapshot.accounts.filter((a) => a.enabled && a.signedIn);
    const accounts = configured.filter((a) => this.signer.supportsAccount(a));
    if (accounts.length === 0 && configured.length > 0) {
      return new GatewayFailure(503, '无法读取已保存账号的登录状态，请重新登录或导入 Cookie。');
    }
    const relevant = accounts.filter((a) => entryAcceptsAccount(entry, a, catalog.usesDefaults));
    const usable = relevant.filter((a) => !this.signer.isEditing(a.id));
    const retryTimes = usable
      .filter(isAccountAvailable)
      .map((a) => activeAccountCooldown(a, model)?.until)
      .filter((t): t is number => t !== undefined);
    if (retryTimes.length > 0) {
      const earliest = Math.min(...retryTimes);
      const retryAfter = Math.max(1, Math.ceil((earliest - Date.now()) / 1000));
      return new GatewayFailure(429, '账号暂时受限，请稍后重试。', undefined, retryAfter);
    }
    const required = relevant.length === 0 && accounts.length > 0 ? entry?.model.minimumTier : null;
    if (required === 'UNKNOWN') return new GatewayFailure(403, '暂时无法识别此模型的账号等级要求。');
    if (required) return new GatewayFailure(403, `此模型需要 ${required} 账号。`);
    const verification = usable.find((a) => a.verification)?.verification;
    if (verification) return new GatewayFailure(403, verification);
    if (usable.some((a) => a.loginRequired)) return new GatewayFailure(401, '认证失败，请重新登录 Google 账号。');
    if (accounts.length > 0) return new GatewayFailure(503, '此模型暂无可用账号。');
    return new GatewayFailure(401, '请先添加并登录 Google 账号。');
  }

  private async acceptCookies(
    account: Account,
    endpoint: string,
    resp: Response | UpstreamResponse,
    allowDisabled = false,
    allowOffline = false,
  ): Promise<void> {
    const headers = getSetCookies(resp.headers);
    if (headers.length > 0 && this.currentAccount(account, allowDisabled)) {
      await this.signer.acceptCookies(account, `${this.rpcBase}/${endpoint}`, headers, allowOffline);
    }
  }

  private async requireSuccess(ctrl: AbortController, resp: Response | UpstreamResponse, body: string): Promise<void> {
    if (resp.ok) return;
    const failure = new UpstreamFailure(resp.status, body);
    if (failure.kind === 'REGION') {
      const msg = Playground.REGION_PAUSE_NOTICE;
      await this.state.update((prev) => ({ ...prev, regionPause: msg }));
      for (const c of this.activeControllers.keys()) {
        if (c !== ctrl) c.abort();
      }
      await this.onRegionPaused?.(msg);
      this.logs.log('Upstream', msg, 'ERROR');
      throw new RegionPaused(msg);
    }
    throw failure;
  }

  private ensureEnabled(requireEnabled = true): void {
    if (requireEnabled && !this.enabled) throw new GatewayFailure(503, '本地服务已停止。');
    if (this.state.snapshot.regionPause) throw new RegionPaused(this.state.snapshot.regionPause);
  }

  private currentAccount(account: Account, allowDisabled = false): Account | null {
    const live = this.state.account(account.id);
    if (
      !live ||
      live.revision !== account.revision ||
      (!allowDisabled && !live.enabled) ||
      !live.signedIn ||
      !this.signer.supportsAccount(live) ||
      this.signer.isEditing(account.id)
    ) {
      return null;
    }
    return live;
  }

  private ensureCallActive(ctrl: AbortController, account: Account, allowDisabled = false, requireEnabled = true): void {
    this.ensureEnabled(requireEnabled);
    if (this.activeControllers.get(ctrl)?.accountCancelled || !this.currentAccount(account, allowDisabled)) {
      throw new AccountUnavailable();
    }
  }

  private async exchange<T>(
    account: Account,
    session: SessionMaterial,
    endpoint: string,
    wireBody: string,
    timeoutMs: number,
    parentSignal: AbortSignal | undefined,
    canUse: () => boolean,
    allowDisabled: boolean,
    requireEnabled: boolean,
    process: (ctrl: AbortController, resp: UpstreamResponse) => Promise<T>,
    preferHttp1 = false,
  ): Promise<T> {
    this.ensureEnabled(requireEnabled);
    const latest = this.currentAccount(account, allowDisabled);
    if (!latest || !canUse()) throw new AccountUnavailable();

    const ctrl = new AbortController();
    const meta = { accountId: account.id, accountCancelled: false };
    this.activeControllers.set(ctrl, meta);

    const onParentAbort = () => ctrl.abort();
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, timeoutMs + 5_000);
    let resp: UpstreamResponse | null = null;

    try {
      this.ensureCallActive(ctrl, account, allowDisabled, requireEnabled);
      const isGeneration = endpoint === 'GenerateContent';
      const headers = session.headers(latest.tier, isGeneration);
      resp = await upstreamPost(`${this.rpcBase}/${endpoint}`, {
        headers,
        body: wireBody,
        timeoutMs,
        signal: ctrl.signal,
        preferHttp1,
      });
      this.ensureCallActive(ctrl, account, allowDisabled, requireEnabled);
      const result = await process(ctrl, resp);
      this.ensureCallActive(ctrl, account, allowDisabled, requireEnabled);
      return result;
    } catch (err: any) {
      if (parentSignal?.aborted) throw new ClientDisconnected(err);
      if (meta.accountCancelled) throw new AccountUnavailable();
      if (timedOut) {
        throw new UpstreamNetworkError('等待上游响应超时 (READ_TIMEOUT)', 'READ_TIMEOUT', false);
      }
      throw err;
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
      resp?.destroy();
      ctrl.abort();
      this.activeControllers.delete(ctrl);
    }
  }
}
