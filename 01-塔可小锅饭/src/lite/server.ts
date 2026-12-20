/**
 * 模块职责：Lite 独立服务端组合根（打包入口），负责装配持久化层、Gateway 代理核心、公网隧道与 WorkBuddy 引擎、
 *          SSE 事件广播、挂载控制台 API 与静态资源托管，以及定时任务与优雅退出。
 * 核心导出：无（独立 Node.js 进程入口，由 esbuild 打包至 app/lite/server.js）
 */

import fs from 'fs';
import http, { ServerResponse } from 'http';
import path from 'path';
import { AppEdition, DashboardSnapshot } from '../shared/types';
import { displayModelWithAlias, effectiveThinkingLevels, entryRequiresTier } from '../gateway/catalog';
import { LocalGateway, preferredLanIPv4 } from '../gateway/localGateway';
import { PlaygroundClient } from '../gateway/playgroundClient';
import { ShareKeyStore } from '../gateway/shareStore';
import {
  GatewayState,
  InvocationStore,
  ModelQuotaStore,
  normalizePublicAccessConfig,
  normalizeWorkBuddyConfig,
  QuotaDay,
  RawTrafficStore,
  RuntimeLogStore,
} from '../gateway/stores';
import { createApiRouter, sendJson, serveStaticAsset } from './apiRouter';
import { computeTacoCycleStats } from './cycleStats';
import { EdgeCdpSignerPool } from './edgeCdpSignerPool';
import { renderGuestPortalHtml } from './guestPortal';
import {
  appendCrashLog,
  findSiblingImportSource,
  loadInvocations,
  loadPrefs,
  loadQuotas,
  loadShareKeys,
  resolveLitePaths,
  saveInvocations,
  savePrefs,
  saveQuotas,
  saveShareKeys,
} from './persistence';
import { PublicTunnelManager } from './tunnelManager';
import { UiAuthManager } from './uiAuth';
import { WorkBuddyManager } from './workbuddyManager';

const ROOT_DIR = path.resolve(__dirname, '../..');
const IS_TACO_POT =
  process.env.GG_EDITION === 'TACO_POT' || fs.existsSync(path.join(ROOT_DIR, 'taco-pot.edition'));
const EDITION: AppEdition = IS_TACO_POT ? 'TACO_POT' : 'PERSONAL';
const BRAND_NAME = IS_TACO_POT ? '塔可小锅饭' : 'GG Gateway';
const DEFAULT_EDITION_PORT = IS_TACO_POT ? 18090 : 18080;
const UI_PORT = Number(process.env.GG_UI_PORT || (IS_TACO_POT ? 18099 : 18089));
const UI_HOST = (process.env.GG_UI_HOST || '127.0.0.1').trim() || '127.0.0.1';

const paths = resolveLitePaths(ROOT_DIR);

// 状态存储与核心服务装配
const initialQuotas = loadQuotas(paths.quotasFile);
const state = new GatewayState(loadPrefs(paths.prefsFile, IS_TACO_POT, DEFAULT_EDITION_PORT), (p) =>
  savePrefs(paths.prefsFile, p),
);
const logs = new RuntimeLogStore();
const invocations = new InvocationStore(loadInvocations(paths.invocationsFile), (r) =>
  saveInvocations(paths.invocationsFile, r),
);
const captures = new RawTrafficStore();
const quotas = new ModelQuotaStore(initialQuotas.usageByDay, initialQuotas.caps, (d) =>
  saveQuotas(paths.quotasFile, d),
);
const shareKeys = new ShareKeyStore(loadShareKeys(paths.shareKeysFile), (k) =>
  saveShareKeys(paths.shareKeysFile, k),
);
const tunnel = new PublicTunnelManager(paths.rootDir, paths.dataDir, logs);
const workbuddy = new WorkBuddyManager(paths.rootDir, paths.dataDir, logs);
const uiAuth = new UiAuthManager(paths.dataDir);

const signer = new EdgeCdpSignerPool(
  state,
  logs,
  paths.dataDir,
  paths.resourcesDir,
  (accountId) => {
    if (gateway.phase === 'RUNNING') void upstream.refresh(accountId);
    else void upstream.probeTier(accountId);
  },
  (msg) => {
    void state.update((prev) => ({ ...prev, regionPause: msg }));
    upstream.cancelAllForRegion();
  },
);

const upstream = new PlaygroundClient(state, signer, logs, captures, quotas, undefined, (msg) => {
  logs.log('Gateway', msg, 'ERROR');
});

const gateway = new LocalGateway(state, upstream, invocations, logs, captures, shareKeys, {
  brandName: BRAND_NAME,
  isPublicEnabled: () => tunnel.isPublicTrafficEnabled(normalizePublicAccessConfig(state.snapshot.config.publicAccess)),
  allowedPublicHosts: () => tunnel.activeAllowedHosts(normalizePublicAccessConfig(state.snapshot.config.publicAccess)),
  renderGuestPortal: () => renderGuestPortalHtml(BRAND_NAME),
  workbuddy: workbuddy.createGatewayBridge(() => normalizeWorkBuddyConfig(state.snapshot.config.workbuddy)),
});

function buildSnapshot(): DashboardSnapshot {
  const prefs = state.snapshot;
  const catalog = upstream.catalog();
  const port = gateway.boundPort ?? prefs.config.port;
  const lanIp = prefs.config.allowLan ? preferredLanIPv4() : null;
  const pubCfg = normalizePublicAccessConfig(prefs.config.publicAccess);
  const wbCfg = normalizeWorkBuddyConfig(prefs.config.workbuddy);
  const sibling = findSiblingImportSource(paths.rootDir, paths.prefsFile);
  const { tacoStats, logCountByKey } = computeTacoCycleStats(
    prefs.accounts,
    invocations.list(2000),
    shareKeys.totalInFlight(),
  );
  return {
    phase: gateway.phase,
    runningSince: gateway.runningSince,
    boundPort: gateway.boundPort,
    baseUrl: `http://127.0.0.1:${port}`,
    lanUrl: lanIp ? `http://${lanIp}:${port}` : null,
    config: prefs.config,
    accounts: prefs.accounts,
    regionPause: prefs.regionPause ?? null,
    catalogModels: catalog.entries.map((entry) => ({
      model: entry.model,
      id: displayModelWithAlias(entry.model.name, pubCfg.modelAliases),
      accountIds: [...entry.accountIds],
      requiresTier: entryRequiresTier(entry),
      effectiveThinkingLevels: effectiveThinkingLevels(entry.model),
    })),
    usesDefaultCatalog: catalog.usesDefaults,
    pageStatuses: signer.pageStatuses,
    quotaCycleText: QuotaDay.cycleRangeText(),
    quotaSummaries: quotas.summaries(prefs.accounts, catalog),
    edition: EDITION,
    brandName: BRAND_NAME,
    publicUrl: tunnel.activePublicUrl(pubCfg),
    tunnelStatus: tunnel.status(pubCfg),
    shareKeys: shareKeys.summaries(Date.now(), logCountByKey),
    tacoStats,
    siblingImportSource: sibling ? { path: sibling.path, accountCount: sibling.accountCount } : null,
    workbuddyStatus: workbuddy.status(wbCfg),
  };
}

// SSE 事件广播与订阅
const sseClients = new Set<ServerResponse>();
function pushEvent(event: string, data: unknown): void {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try { res.write(payload); } catch { sseClients.delete(res); }
  }
}

state.on('change', () => pushEvent('snapshot', buildSnapshot()));
gateway.on('phase', () => pushEvent('snapshot', buildSnapshot()));
signer.on('status', () => pushEvent('snapshot', buildSnapshot()));
quotas.on('change', () => pushEvent('snapshot', buildSnapshot()));
shareKeys.on('change', () => pushEvent('snapshot', buildSnapshot()));
tunnel.on('change', () => pushEvent('snapshot', buildSnapshot()));
workbuddy.on('change', () => pushEvent('snapshot', buildSnapshot()));
logs.on('log', (entry) => pushEvent('log', entry));
invocations.on('change', (rec) => pushEvent('invocation', rec));

// 控制台 HTTP 服务与 API 路由挂载
const handleApiRequest = createApiRouter({
  edition: EDITION,
  brandName: BRAND_NAME,
  paths,
  state,
  logs,
  invocations,
  captures,
  quotas,
  shareKeys,
  tunnel,
  workbuddy,
  uiAuth,
  signer,
  upstream,
  gateway,
  sseClients,
  buildSnapshot,
  onShutdown: async (res) => {
    invocations.flush();
    await tunnel.stop().catch(() => {});
    await workbuddy.stop().catch(() => {});
    for (const client of [...sseClients]) {
      try { client.write('event: shutdown\ndata: {}\n\n'); client.end(); } catch {}
      sseClients.delete(client);
    }
    sendJson(res, 200, { ok: true });
    setTimeout(() => process.exit(0), 600).unref();
    await stopRuntimeServices();
    try { uiServer.close(); } catch {}
    process.exit(0);
  },
});

const uiServer = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url || '/', `http://127.0.0.1:${UI_PORT}`);
  const method = (req.method || 'GET').toUpperCase();
  if (await handleApiRequest(req, res, urlObj.pathname, method)) return;
  serveStaticAsset(res, urlObj.pathname, paths);
});

uiServer.on('error', (err: Error) => {
  appendCrashLog(paths.runtimeErrLog, 'uiServer.error', err);
  logs.log('HTTP', `控制台监听异常：${err?.message || String(err)}`, 'ERROR');
});

uiServer.listen(UI_PORT, UI_HOST, () => {
  console.log(`[${BRAND_NAME}] Console ready at http://${UI_HOST}:${UI_PORT}`);
  signer.pruneIdleProfiles();
  signer.startKeepAlive();
  if (state.snapshot.config.autoStartGateway) {
    void gateway
      .start()
      .then(() => {
        const pubCfg = normalizePublicAccessConfig(state.snapshot.config.publicAccess);
        if (pubCfg.autoStartTunnel && pubCfg.mode !== 'OFF') {
          void tunnel.start(pubCfg, gateway.boundPort ?? state.snapshot.config.port).catch(() => {});
        }
        const wbCfg = normalizeWorkBuddyConfig(state.snapshot.config.workbuddy);
        if (wbCfg.enabled && wbCfg.autoStart) {
          void workbuddy.start(wbCfg).catch(() => {});
        }
      })
      .catch((e: unknown) => {
        logs.log('HTTP', `自动启动失败：${e instanceof Error ? e.message : String(e)}`, 'ERROR');
      });
  }
});

// 后台定时器、异常兜底与优雅关闭
const sseHeartbeatTimer = setInterval(() => {
  for (const res of [...sseClients]) {
    try { res.write(': ping\n\n'); } catch { sseClients.delete(res); }
  }
}, 25_000);
sseHeartbeatTimer.unref?.();

const cooldownPruneTimer = setInterval(() => void state.pruneExpiredCooldowns(), 30_000);
cooldownPruneTimer.unref?.();

const profilePruneTimer = setInterval(() => signer.pruneIdleProfiles(), 6 * 3600_000);
profilePruneTimer.unref?.();

async function stopRuntimeServices(): Promise<void> {
  clearInterval(sseHeartbeatTimer);
  clearInterval(cooldownPruneTimer);
  clearInterval(profilePruneTimer);
  signer.stopKeepAlive();
  invocations.flush();
  await tunnel.stop().catch(() => {});
  await workbuddy.stop().catch(() => {});
  await gateway.stop().catch(() => {});
  signer.detachAll();
}

process.on('uncaughtException', (err) => {
  appendCrashLog(paths.runtimeErrLog, 'uncaughtException', err);
  logs.log('System', `捕获未处理异常（已拦截防止服务退出）：${err?.message || String(err)}`, 'ERROR');
});

process.on('unhandledRejection', (reason: unknown) => {
  appendCrashLog(paths.runtimeErrLog, 'unhandledRejection', reason);
  logs.log('System', `捕获未处理 Promise 拒绝：${reason instanceof Error ? reason.message : String(reason)}`, 'ERROR');
});

const gracefulExit = async () => {
  await stopRuntimeServices();
  process.exit(0);
};

process.on('SIGINT', () => void gracefulExit());
process.on('SIGTERM', () => void gracefulExit());
