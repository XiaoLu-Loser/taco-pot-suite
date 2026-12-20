/**
 * 模块职责：Lite 控制台 HTTP API 路由、静态前端资源托管与 SSE 状态推送处理器，涵盖控制台密码鉴权、服务启停与配置、
 *          多账号池与 Cookie/登录管理、小锅饭饭票与公网隧道/抽奖站直推、WorkBuddy 引擎管理及日志/调用/额度接口。
 * 核心导出：MIME_TYPES, readJsonBody, sendJson, serveStaticAsset, createApiRouter, ApiRouterContext
 */

import crypto from 'crypto';
import fs from 'fs';
import { IncomingMessage, ServerResponse } from 'http';
import path from 'path';
import {
  Account,
  AccountTier,
  AppEdition,
  DashboardSnapshot,
  GatewayConfig,
  GuestRequestLogItem,
  ModelQuotaCap,
  PublicAccessConfig,
  ShareKeyInput,
  WorkBuddyConfig,
} from '../shared/types';
import { LocalGateway } from '../gateway/localGateway';
import { PlaygroundClient } from '../gateway/playgroundClient';
import { sanitizeGuestLogItem, ShareKeyStore } from '../gateway/shareStore';
import {
  GatewayState,
  InvocationStore,
  LocalApiKey,
  ModelQuotaStore,
  normalizeCustomPalette,
  normalizePublicAccessConfig,
  normalizeWorkBuddyConfig,
  RawTrafficStore,
  RuntimeLogStore,
} from '../gateway/stores';
import { EdgeCdpSignerPool } from './edgeCdpSignerPool';
import {
  clearCustomBgFiles,
  copyLightweightProfileCookies,
  detectWindowsSystemProxy,
  findCustomBgFile,
  findSiblingImportSource,
  LitePaths,
  resolveThemeAccent,
  saveCustomBgDataUrl,
} from './persistence';
import { PublicTunnelManager } from './tunnelManager';
import { UiAuthManager } from './uiAuth';
import { WorkBuddyManager } from './workbuddyManager';

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export interface ApiRouterContext {
  edition: AppEdition;
  brandName: string;
  paths: LitePaths;
  state: GatewayState;
  logs: RuntimeLogStore;
  invocations: InvocationStore;
  captures: RawTrafficStore;
  quotas: ModelQuotaStore;
  shareKeys: ShareKeyStore;
  tunnel: PublicTunnelManager;
  workbuddy: WorkBuddyManager;
  uiAuth: UiAuthManager;
  signer: EdgeCdpSignerPool;
  upstream: PlaygroundClient;
  gateway: LocalGateway;
  sseClients: Set<ServerResponse>;
  buildSnapshot: () => DashboardSnapshot;
  onShutdown: (res: ServerResponse) => Promise<void>;
}

type JsonRecord = Record<string, unknown>;

const UNHANDLED = Symbol('UNHANDLED');

export function readJsonBody(req: IncomingMessage): Promise<JsonRecord> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === 'object' ? (parsed as JsonRecord) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ============================================================================
// 1. 控制台密码鉴权路由与拦截门卫
// ============================================================================

async function handleAuthGate(
  ctx: ApiRouterContext,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
): Promise<boolean> {
  const { uiAuth, brandName } = ctx;

  if (pathname === '/api/auth/status' && method === 'GET') {
    sendJson(res, 200, {
      enabled: uiAuth.isEnabled(),
      authenticated: uiAuth.isAuthenticated(req),
    });
    return true;
  }

  if (pathname === '/api/auth/login' && method === 'POST') {
    if (!uiAuth.isEnabled()) {
      sendJson(res, 200, { ok: true, enabled: false });
      return true;
    }
    const rl = uiAuth.checkRateLimit();
    if (!rl.allowed) {
      sendJson(res, 429, { error: `尝试次数过多，请 ${rl.retryAfterSec} 秒后再试` });
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const pwd = String(body.password || '');
      if (!uiAuth.verifyCredentials(pwd)) {
        uiAuth.recordFailure();
        sendJson(res, 401, { error: '密码错误，请重试' });
        return true;
      }
      uiAuth.clearFailures();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': uiAuth.issueSessionCookie(req),
      });
      res.end(JSON.stringify({ ok: true }));
    } catch {
      sendJson(res, 400, { error: '请求格式错误' });
    }
    return true;
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': uiAuth.clearSessionCookie(req),
    });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (uiAuth.isEnabled() && !uiAuth.isAuthenticated(req)) {
    const publicStatic =
      pathname === '/favicon.ico' ||
      pathname === '/taco-icon-192.png' ||
      pathname === '/taco-icon-512.png' ||
      pathname === '/manifest.webmanifest';
    if (!publicStatic) {
      if (pathname.startsWith('/api/')) {
        sendJson(res, 401, { error: '请先登录管理控制台', authRequired: true });
        return true;
      }
      if (pathname === '/' || pathname === '/index.html') {
        uiAuth.sendLoginPage(res, brandName);
        return true;
      }
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Unauthorized');
      return true;
    }
  }

  if (pathname === '/api/auth/change-password' && method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (uiAuth.isEnabled() && !uiAuth.verifyCredentials(String(body.currentPassword || ''))) {
        sendJson(res, 400, { error: '当前密码不正确' });
        return true;
      }
      uiAuth.setPassword(String(body.newPassword || ''));
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': uiAuth.issueSessionCookie(req),
      });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      sendJson(res, 400, { error: errorMessage(err) || '修改密码失败' });
    }
    return true;
  }

  return false;
}

// ============================================================================
// 2. 概览状态 / 配置 / 自定义背景 / 服务启停
// ============================================================================

async function handleStatusAndConfigAction(
  ctx: ApiRouterContext,
  action: string,
  body: JsonRecord,
): Promise<unknown> {
  const { state, logs, invocations, tunnel, workbuddy, signer, gateway, buildSnapshot, paths, brandName, edition } = ctx;

  switch (action) {
    case 'getSnapshot':
      return buildSnapshot();
    case 'uiConfig': {
      const cfg = state.snapshot.config;
      const themeInfo = resolveThemeAccent(cfg);
      const pubCfg = normalizePublicAccessConfig(cfg.publicAccess);
      const tStatus = tunnel.status(pubCfg);
      return {
        minimizeToTray: cfg.minimizeToTray,
        appearance: cfg.appearance,
        accent: themeInfo.accent,
        isDark: themeInfo.isDark,
        brandName,
        edition,
        publicUrl: tunnel.activePublicUrl(pubCfg) || '',
        tunnelPhase: tStatus.phase,
      };
    }
    case 'setCustomBackground': {
      const rawUrl = String(body.dataUrl || '');
      const palette = normalizeCustomPalette(body.palette);
      saveCustomBgDataUrl(paths.dataDir, rawUrl);
      const version = Date.now();
      await state.update((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          appearance: 'CUSTOM',
          customBgVersion: version,
          customBgPalette: palette,
        },
      }));
      return buildSnapshot();
    }
    case 'clearCustomBackground': {
      clearCustomBgFiles(paths.dataDir);
      await state.update((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          appearance: prev.config.appearance === 'CUSTOM' ? 'SYSTEM' : prev.config.appearance,
          customBgVersion: 0,
          customBgPalette: null,
        },
      }));
      return buildSnapshot();
    }
    case 'start': {
      await gateway.start();
      const pubCfg = normalizePublicAccessConfig(state.snapshot.config.publicAccess);
      if (pubCfg.autoStartTunnel && pubCfg.mode !== 'OFF' && tunnel.status(pubCfg).phase === 'STOPPED') {
        void tunnel.start(pubCfg, gateway.boundPort ?? state.snapshot.config.port).catch(() => {});
      }
      const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      if (wbCfg.enabled && wbCfg.autoStart && workbuddy.status(wbCfg).phase === 'STOPPED') {
        void workbuddy.start(wbCfg).catch(() => {});
      }
      return buildSnapshot();
    }
    case 'stop':
      await tunnel.stop();
      await workbuddy.stop();
      await gateway.stop();
      invocations.flush();
      return buildSnapshot();
    case 'clearRegionPause':
      await state.update((prev) => ({ ...prev, regionPause: null }));
      logs.log('Gateway', '已手动解除地区暂停状态');
      return buildSnapshot();
    case 'updateConfig': {
      const patch = (body.patch || {}) as Partial<GatewayConfig>;
      const prevMode = state.snapshot.config.signerMode;
      await state.update((prev) => ({ ...prev, config: { ...prev.config, ...patch } }));
      if (patch.signerMode && patch.signerMode !== prevMode) {
        signer.detachAll();
        logs.log('Session', `签名模式已切换为：${patch.signerMode === 'WAA_BRIDGE' ? '轻量 WAA 桥接' : '完整网页兼容'}`);
      }
      return buildSnapshot();
    }
    case 'regenerateApiKey':
      await state.update((prev) => ({ ...prev, config: { ...prev.config, apiKey: LocalApiKey.generate() } }));
      logs.log('Gateway', '已重新生成本地 API Key');
      return buildSnapshot();
    default:
      return UNHANDLED;
  }
}

// ============================================================================
// 3. 账号池与登录 / Cookie / 同级导入
// ============================================================================

async function handleAccountAction(
  ctx: ApiRouterContext,
  action: string,
  body: JsonRecord,
): Promise<unknown> {
  const { state, logs, signer, upstream, gateway, buildSnapshot, paths, brandName } = ctx;
  const id = String(body.id || '');

  switch (action) {
    case 'addAccount': {
      const idx = state.snapshot.accounts.length + 1;
      const newId = crypto.randomUUID();
      const customLabel = body.label != null ? String(body.label).trim() : '';
      const acc: Account = {
        id: newId,
        label: customLabel || `账号 ${idx}`,
        profileId: newId,
        enabled: true,
        signedIn: false,
        email: '',
        authUser: 0,
        tier: 'UNKNOWN',
        revision: crypto.randomUUID(),
        verification: null,
        loginRequired: false,
        successes: 0,
        failures: 0,
        cooldowns: {},
        cooldownClearedAt: 0,
        models: null,
        storedCookies: [],
      };
      await state.update((prev) => ({ ...prev, accounts: [...prev.accounts, acc] }));
      logs.log('Account', `已创建新账号：${acc.label}`);
      return { account: acc, snapshot: buildSnapshot() };
    }
    case 'renameAccount': {
      const trimmed = String(body.label ?? '').trim();
      if (!trimmed) throw new Error('账号名称不能为空');
      await state.updateAccount(id, null, (a) => ({ ...a, label: trimmed }));
      return buildSnapshot();
    }
    case 'toggleAccount':
      if (!body.enabled) upstream.cancelAccount(id);
      await state.updateAccount(id, null, (a) => ({ ...a, enabled: Boolean(body.enabled) }));
      return buildSnapshot();
    case 'deleteAccount': {
      const acc = state.account(id);
      upstream.cancelAccount(id);
      if (acc) await signer.clearAccountSession(acc);
      await state.update((prev) => ({ ...prev, accounts: prev.accounts.filter((a) => a.id !== id) }));
      return buildSnapshot();
    }
    case 'reorderAccount':
      await state.reorderAccount(id, Number(body.destination));
      return buildSnapshot();
    case 'clearCooldowns':
      await state.updateAccount(id, null, (a) => ({
        ...a,
        cooldowns: {},
        verification: null,
        cooldownClearedAt: Date.now(),
      }));
      return buildSnapshot();
    case 'openLoginWindow':
      await signer.openLoginWindow(id);
      return buildSnapshot();
    case 'openInspectWindow':
      await signer.openInspectWindow(id);
      return true;
    case 'importCookies': {
      const r = await signer.importCookiesForAccount(id, String(body.raw || ''));
      return { ...r, snapshot: buildSnapshot() };
    }
    case 'refreshAccount':
      if (gateway.phase === 'RUNNING') await upstream.refresh(id, true);
      else await upstream.probeTier(id);
      return buildSnapshot();
    case 'importSiblingAccounts': {
      const src = findSiblingImportSource(paths.rootDir, paths.prefsFile);
      if (!src) throw new Error('未在同级「直接打开版」目录找到可导入的已登录账号');
      const parsed = JSON.parse(fs.readFileSync(src.path, 'utf8'));
      const srcAccounts: Account[] = Array.isArray(parsed?.accounts) ? parsed.accounts : [];
      const existingEmails = new Set(
        state.snapshot.accounts.map((a) => (a.email || '').trim().toLowerCase()).filter(Boolean),
      );
      const existingIds = new Set(state.snapshot.accounts.map((a) => a.id));
      let imported = 0;
      const added: Account[] = [];
      for (const rawAcc of srcAccounts) {
        if (!rawAcc || !rawAcc.signedIn) continue;
        const emailKey = (rawAcc.email || '').trim().toLowerCase();
        if ((emailKey && existingEmails.has(emailKey)) || existingIds.has(rawAcc.id)) continue;
        const newId = crypto.randomUUID();
        const clone: Account = {
          ...rawAcc,
          id: newId,
          profileId: newId,
          revision: crypto.randomUUID(),
          cooldowns: {},
          verification: null,
          loginRequired: false,
        };
        copyLightweightProfileCookies(
          path.join(src.dataDir, 'edge-profiles', rawAcc.profileId || rawAcc.id),
          path.join(paths.dataDir, 'edge-profiles', newId),
        );
        added.push(clone);
        if (emailKey) existingEmails.add(emailKey);
        imported++;
      }
      if (added.length > 0) {
        await state.update((prev) => ({ ...prev, accounts: [...prev.accounts, ...added] }));
        logs.log('Account', `已从「直接打开版」一键导入 ${imported} 个账号到${brandName}`);
      }
      return { imported, snapshot: buildSnapshot() };
    }
    default:
      return UNHANDLED;
  }
}

// ============================================================================
// 4. 日志 / 调用记录 / 抓包 / 每日额度
// ============================================================================

async function handleLogsAndQuotaAction(
  ctx: ApiRouterContext,
  action: string,
  body: JsonRecord,
): Promise<unknown> {
  const { state, logs, invocations, captures, quotas, upstream, buildSnapshot } = ctx;

  switch (action) {
    case 'getLogs':
      return logs.list();
    case 'deleteLog':
      return logs.delete(String(body.id || ''));
    case 'clearLogs':
      logs.clear();
      return true;
    case 'getInvocations':
      return invocations.list();
    case 'deleteInvocation': {
      const targetId = String(body.id || '');
      const ok = invocations.delete(targetId);
      captures.delete(targetId);
      return ok;
    }
    case 'clearInvocations':
      invocations.clear();
      captures.clear();
      return true;
    case 'getCapture':
      return captures.get(String(body.id || '')) ?? null;
    case 'setQuotaCap':
      quotas.setCap(body.tier as AccountTier, String(body.upstreamModel || ''), body.cap as ModelQuotaCap);
      return buildSnapshot();
    case 'getQuotaSummaries':
      return quotas.summaries(
        state.snapshot.accounts,
        upstream.catalog(),
        body.period === 'PREVIOUS' ? 'PREVIOUS' : 'CURRENT',
      );
    case 'exportQuotaJson':
      return quotas.exportCapsJson(upstream.catalog().entries.map((e) => e.model.name));
    case 'importQuotaJson': {
      const count = quotas.importCapsJson(String(body.raw || ''));
      return { count, snapshot: buildSnapshot() };
    }
    case 'resetQuotaCaps':
      quotas.resetCaps();
      return buildSnapshot();
    default:
      return UNHANDLED;
  }
}

// ============================================================================
// 5. 小锅饭分饭 / 公网隧道 / 抽奖站直推
// ============================================================================

async function handleShareAndTunnelAction(
  ctx: ApiRouterContext,
  action: string,
  body: JsonRecord,
): Promise<unknown> {
  const { state, logs, invocations, shareKeys, tunnel, gateway, buildSnapshot } = ctx;

  switch (action) {
    case 'updatePublicAccess': {
      const patch = (body.patch || {}) as Partial<PublicAccessConfig>;
      await state.update((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          publicAccess: normalizePublicAccessConfig({
            ...normalizePublicAccessConfig(prev.config.publicAccess),
            ...patch,
          }),
        },
      }));
      return buildSnapshot();
    }
    case 'detectSystemProxy':
      return { proxyUrl: detectWindowsSystemProxy() };
    case 'downloadCloudflared': {
      const pubCfg = normalizePublicAccessConfig(state.snapshot.config.publicAccess);
      const proxy = typeof body.proxyUrl === 'string' ? body.proxyUrl : pubCfg.proxyUrl;
      await tunnel.downloadCloudflared(proxy);
      return buildSnapshot();
    }
    case 'startTunnel': {
      const pubCfg = normalizePublicAccessConfig(state.snapshot.config.publicAccess);
      if (gateway.phase === 'STOPPED') {
        await gateway.start();
      }
      const port = gateway.boundPort ?? state.snapshot.config.port;
      await tunnel.start(pubCfg, port);
      return buildSnapshot();
    }
    case 'stopTunnel':
      await tunnel.stop();
      return buildSnapshot();
    case 'createShareKey': {
      const created = shareKeys.create(body.input as ShareKeyInput);
      logs.log('Share', `已新增小锅饭饭票：${created.name}`);
      return { key: created, snapshot: buildSnapshot() };
    }
    case 'batchCreateShareKeys': {
      const count = Number(body.count || 0);
      const namePrefix = String(body.namePrefix || '').trim();
      const created = shareKeys.createBatch(
        count,
        namePrefix,
        (body.input || {}) as Omit<ShareKeyInput, 'name' | 'key'>,
      );
      logs.log('Share', `已批量生成 ${created.length} 张小锅饭饭票（前缀：${namePrefix}）`);
      return { keys: created, snapshot: buildSnapshot() };
    }
    case 'fetchLotteryPrizes': {
      const adminUrl = String(body.adminUrl || '').trim().replace(/\/+$/, '');
      const adminToken = String(body.adminToken || '').trim();
      if (!/^https?:\/\//i.test(adminUrl)) throw new Error('请输入有效的抽奖站后台地址（http:// 或 https://）');
      if (!adminToken) throw new Error('请输入抽奖站直推 API Token');
      const resp = await fetch(`${adminUrl}/api/admin/prizes`, {
        method: 'GET',
        headers: { 'X-Admin-Token': adminToken },
        signal: AbortSignal.timeout(12_000),
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string; prizes?: unknown[] };
      if (!resp.ok) throw new Error(data.error || `连接抽奖站后台失败（HTTP ${resp.status}）`);
      return { prizes: Array.isArray(data.prizes) ? data.prizes : [] };
    }
    case 'pushKeysToLottery': {
      const adminUrl = String(body.adminUrl || '').trim().replace(/\/+$/, '');
      const adminToken = String(body.adminToken || '').trim();
      if (!/^https?:\/\//i.test(adminUrl)) throw new Error('请输入有效的抽奖站后台地址（http:// 或 https://）');
      if (!adminToken) throw new Error('请输入抽奖站直推 API Token');
      const keysArr = Array.isArray(body.keys) ? body.keys : [];
      if (keysArr.length === 0) throw new Error('没有可上传的 Key');
      const resp = await fetch(`${adminUrl}/api/admin/keys/import`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Token': adminToken,
        },
        body: JSON.stringify({
          prizeId: body.prizeId || '',
          createPrize: body.createPrize || undefined,
          keys: keysArr,
        }),
        signal: AbortSignal.timeout(20_000),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        imported?: number;
        prizeName?: string;
      };
      if (!resp.ok) throw new Error(data.error || `上传到抽奖站失败（HTTP ${resp.status}）`);
      logs.log(
        'Share',
        `已推送 ${data.imported ?? keysArr.length} 把 Key 到抽奖站奖池「${data.prizeName || String(body.prizeId || '新建')}」`,
      );
      return data;
    }
    case 'pushKeysToLiveLottery': {
      const liveUrl = String(body.liveUrl || '').trim().replace(/\/+$/, '');
      const hostPassword = String(body.hostPassword || '').trim();
      const prizeName = String(body.prizeName || '').trim();
      const prizeDesc = String(body.prizeDesc || '').trim();
      const rewards = Array.isArray(body.rewards)
        ? body.rewards.map((x: unknown) => String(x || '').trim()).filter(Boolean)
        : [];
      if (!/^https?:\/\//i.test(liveUrl)) throw new Error('请输入有效的直播开奖站地址（http:// 或 https://）');
      if (!hostPassword) throw new Error('请输入直播开奖站房主密码');
      if (!prizeName) throw new Error('请填写本轮奖品名称');
      if (rewards.length === 0) throw new Error('没有可推送的 Key');
      const resp = await fetch(`${liveUrl}/api/host/pending-packs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Host-Password': hostPassword,
        },
        body: JSON.stringify({
          prizeName,
          prizeDesc,
          rewards,
          source: 'taco-pot',
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string };
      if (!resp.ok) throw new Error(data.error || `推送到直播开奖站失败（HTTP ${resp.status}）`);
      logs.log('Share', `已推送 ${rewards.length} 把 Key 到直播开奖站待发队列「${prizeName}」`);
      return data;
    }
    case 'updateShareKey':
      shareKeys.update(String(body.id || ''), (body.patch || {}) as Partial<ShareKeyInput>);
      return buildSnapshot();
    case 'deleteShareKey':
      shareKeys.delete(String(body.id || ''));
      return buildSnapshot();
    case 'regenerateShareKey':
      shareKeys.regenerateKey(String(body.id || ''));
      return buildSnapshot();
    case 'resetShareKeyUsage': {
      const scope = body.scope === 'ALL' ? 'ALL' : 'TODAY';
      shareKeys.resetUsage(String(body.id || ''), scope);
      return buildSnapshot();
    }
    case 'adjustShareKeyQuota':
      shareKeys.adjustQuota(
        String(body.id || ''),
        (body.delta || {}) as {
          addTotalRequests?: number;
          addTotalTokens?: number;
          addDailyRequests?: number;
          addDailyTokens?: number;
        },
      );
      return buildSnapshot();
    case 'purgeExpiredShareKeys': {
      const removed = shareKeys.purgeExpired();
      return { removed, snapshot: buildSnapshot() };
    }
    case 'getShareKeyLogs': {
      const targetId = String(body.id || '');
      const items: GuestRequestLogItem[] = invocations
        .list(2000)
        .filter((rec) => rec.callerKeyId === targetId)
        .slice(0, 50)
        .map(sanitizeGuestLogItem);
      return items;
    }
    default:
      return UNHANDLED;
  }
}

// ============================================================================
// 6. WorkBuddy 反代引擎集成接口
// ============================================================================

async function handleWorkBuddyAction(
  ctx: ApiRouterContext,
  action: string,
  body: JsonRecord,
): Promise<unknown> {
  const { state, workbuddy, buildSnapshot } = ctx;

  switch (action) {
    case 'updateWorkBuddyConfig': {
      const patch = (body.patch || {}) as Partial<WorkBuddyConfig>;
      await state.update((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          workbuddy: normalizeWorkBuddyConfig({
            ...normalizeWorkBuddyConfig(prev.config.workbuddy),
            ...patch,
          }),
        },
      }));
      return buildSnapshot();
    }
    case 'startWorkBuddy': {
      let wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      if (!wbCfg.enabled) {
        await state.update((prev) => ({
          ...prev,
          config: {
            ...prev.config,
            workbuddy: normalizeWorkBuddyConfig({
              ...normalizeWorkBuddyConfig(prev.config.workbuddy),
              enabled: true,
            }),
          },
        }));
        wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      }
      await workbuddy.start(wbCfg);
      return buildSnapshot();
    }
    case 'stopWorkBuddy':
      await workbuddy.stop();
      return buildSnapshot();
    case 'refreshWorkBuddy': {
      const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      await workbuddy.refresh(wbCfg);
      return buildSnapshot();
    }
    case 'workBuddyStartLogin': {
      const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      const pubCfg = normalizePublicAccessConfig(state.snapshot.config.publicAccess);
      const realm = body.realm === 'global' ? 'global' : 'cn';
      return workbuddy.startLogin(realm, wbCfg.proxyUrl || pubCfg.proxyUrl || '');
    }
    case 'workBuddyPollLogin': {
      const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      return workbuddy.pollLogin(String(body.sessionId || ''), wbCfg);
    }
    case 'workBuddyImportAuth': {
      const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      const imported = await workbuddy.importAuthJson(String(body.raw || ''), wbCfg);
      return { ...imported, snapshot: buildSnapshot() };
    }
    case 'workBuddyAccountAction': {
      const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      const act = String(body.action || '');
      if (act !== 'disable' && act !== 'enable' && act !== 'revive' && act !== 'delete') {
        throw new Error(`不支持的 WorkBuddy 账号操作：${act}`);
      }
      await workbuddy.accountAction(String(body.uid || ''), act, wbCfg);
      return buildSnapshot();
    }
    case 'workBuddyRunCheckin': {
      const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
      const checkRes = await workbuddy.runCheckin(wbCfg);
      return { ...checkRes, snapshot: buildSnapshot() };
    }
    default:
      return UNHANDLED;
  }
}

// ============================================================================
// 7. 统一请求分发入口（返回 true 表示已处理响应）
// ============================================================================

export function createApiRouter(ctx: ApiRouterContext) {
  const domainHandlers = [
    handleStatusAndConfigAction,
    handleAccountAction,
    handleLogsAndQuotaAction,
    handleShareAndTunnelAction,
    handleWorkBuddyAction,
  ];

  return async function handleApiRequest(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    method: string,
  ): Promise<boolean> {
    if (await handleAuthGate(ctx, req, res, pathname, method)) {
      return true;
    }

    if (pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: snapshot\ndata: ${JSON.stringify(ctx.buildSnapshot())}\n\n`);
      ctx.sseClients.add(res);
      req.on('close', () => ctx.sseClients.delete(res));
      return true;
    }

    if (pathname === '/api/custom-bg' && method === 'GET') {
      const file = findCustomBgFile(ctx.paths.dataDir);
      if (!file) {
        res.writeHead(404);
        res.end('Not found');
        return true;
      }
      const ext = path.extname(file).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(file).pipe(res);
      return true;
    }

    if (!pathname.startsWith('/api/')) {
      return false;
    }

    try {
      const body = method === 'POST' ? await readJsonBody(req) : {};
      const action = pathname.slice(5);

      if (action === 'shutdown') {
        await ctx.onShutdown(res);
        return true;
      }

      for (const handler of domainHandlers) {
        const result = await handler(ctx, action, body);
        if (result !== UNHANDLED) {
          sendJson(res, 200, result);
          return true;
        }
      }

      sendJson(res, 404, { error: `Unknown action: ${action}` });
    } catch (err) {
      sendJson(res, 400, { error: errorMessage(err) });
    }
    return true;
  };
}

export function serveStaticAsset(res: ServerResponse, pathname: string, paths: LitePaths): void {
  const resolvedWeb = path.resolve(paths.webDir);
  let decodedRel = 'index.html';
  try {
    decodedRel = decodeURIComponent(pathname === '/' ? 'index.html' : pathname).replace(/^[/\\]+/, '');
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  const fullPath = path.resolve(resolvedWeb, decodedRel);
  const insideWeb = fullPath === resolvedWeb || fullPath.startsWith(resolvedWeb + path.sep);
  if (insideWeb && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(fullPath).pipe(res);
  } else if (pathname === '/favicon.ico' && fs.existsSync(path.join(paths.resourcesDir, 'icon.ico'))) {
    res.writeHead(200, { 'Content-Type': 'image/x-icon' });
    fs.createReadStream(path.join(paths.resourcesDir, 'icon.ico')).pipe(res);
  } else {
    res.writeHead(404);
    res.end('Not found');
  }
}
