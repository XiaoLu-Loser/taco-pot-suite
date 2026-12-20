import crypto from 'crypto';
import { app, BrowserWindow, clipboard, ipcMain, nativeImage, nativeTheme } from 'electron';
import path from 'path';
import { Account, AccountTier, CustomThemePalette, DashboardSnapshot, GatewayConfig, ModelQuotaCap, PublicAccessConfig } from '../shared/types';
import { displayModelWithAlias, effectiveThinkingLevels, entryRequiresTier } from '../gateway/catalog';
import { LocalGateway, preferredLanIPv4 } from '../gateway/localGateway';
import { PlaygroundClient } from '../gateway/playgroundClient';
import {
  GatewayState,
  InvocationStore,
  LocalApiKey,
  ModelQuotaStore,
  normalizeCustomPalette,
  normalizePublicAccessConfig,
  QuotaDay,
  RawTrafficStore,
  RuntimeLogStore,
} from '../gateway/stores';
import { ElectronSignerPool } from './electronSignerPool';
import {
  clearCustomBackgroundFile,
  loadCustomBackgroundDataUrl,
  loadInvocations,
  loadPreferences,
  loadQuotas,
  resolveResourcePath,
  saveCustomBackgroundFile,
  saveInvocations,
  savePreferences,
  saveQuotas,
} from './storage';
import { GatewayTray } from './tray';

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let state!: GatewayState;
let logs!: RuntimeLogStore;
let invocations!: InvocationStore;
let captures!: RawTrafficStore;
let quotas!: ModelQuotaStore;
let signer!: ElectronSignerPool;
let upstream!: PlaygroundClient;
let gateway!: LocalGateway;
let tray!: GatewayTray;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });
}

function buildSnapshot(): DashboardSnapshot {
  const prefs = state.snapshot;
  const catalog = upstream.catalog();
  const port = gateway.boundPort ?? prefs.config.port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const lanIp = prefs.config.allowLan ? preferredLanIPv4() : null;
  const lanUrl = lanIp ? `http://${lanIp}:${port}` : null;

  return {
    phase: gateway.phase,
    runningSince: gateway.runningSince,
    boundPort: gateway.boundPort,
    baseUrl,
    lanUrl,
    config: prefs.config,
    accounts: prefs.accounts,
    regionPause: prefs.regionPause ?? null,
    catalogModels: catalog.entries.map((entry) => ({
      model: entry.model,
      id: displayModelWithAlias(entry.model.name, prefs.config.publicAccess?.modelAliases),
      accountIds: [...entry.accountIds],
      requiresTier: entryRequiresTier(entry),
      effectiveThinkingLevels: effectiveThinkingLevels(entry.model),
    })),
    usesDefaultCatalog: catalog.usesDefaults,
    pageStatuses: signer.pageStatuses,
    quotaCycleText: QuotaDay.cycleRangeText(),
    quotaSummaries: quotas.summaries(prefs.accounts, catalog),
  };
}

function broadcastSnapshot(): void {
  tray?.refreshMenu();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('gateway:snapshot', buildSnapshot());
  }
}

function applyAppearance(appearance: GatewayConfig['appearance']): void {
  const customDark = state?.snapshot.config.customBgPalette?.isDark ?? true;
  nativeTheme.themeSource =
    appearance === 'DARK' || appearance === 'PHANTOM_BLADE' || (appearance === 'CUSTOM' && customDark)
      ? 'dark'
      : appearance === 'LIGHT' || appearance === 'MIKU' || appearance === 'WATERCOLOR' || (appearance === 'CUSTOM' && !customDark)
        ? 'light'
        : 'system';
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow(): void {
  const iconPath = resolveResourcePath('AppIcon.png');
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 920,
    minHeight: 620,
    title: 'GG Gateway',
    icon: nativeImage.createFromPath(iconPath),
    autoHideMenuBar: true,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error(`[Renderer] did-fail-load: ${code} ${desc}`);
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.on('close', (event) => {
    if (!isQuitting && state.snapshot.config.minimizeToTray) {
      event.preventDefault();
      mainWindow?.hide();
      return;
    }
    if (!isQuitting && !state.snapshot.config.minimizeToTray) {
      isQuitting = true;
      app.quit();
    }
  });
}

function registerIpc(): void {
  ipcMain.handle('gateway:getSnapshot', () => buildSnapshot());

  ipcMain.handle('gateway:start', async () => {
    await gateway.start();
    return buildSnapshot();
  });

  ipcMain.handle('gateway:stop', async () => {
    await gateway.stop();
    return buildSnapshot();
  });

  ipcMain.handle('gateway:clearRegionPause', async () => {
    await state.update((prev) => ({ ...prev, regionPause: null }));
    logs.log('Gateway', '已手动解除地区暂停状态');
    return buildSnapshot();
  });

  ipcMain.handle('gateway:updateConfig', async (_e, patch: Partial<GatewayConfig>) => {
    const prevMode = state.snapshot.config.signerMode;
    await state.update((prev) => ({
      ...prev,
      config: { ...prev.config, ...patch },
    }));
    applyAppearance(state.snapshot.config.appearance);
    if (patch.signerMode && patch.signerMode !== prevMode) {
      signer.detachAll();
      logs.log('Session', `签名模式已切换为：${patch.signerMode === 'WAA_BRIDGE' ? '轻量 WAA 桥接' : '完整网页兼容'}`);
    }
    return buildSnapshot();
  });

  ipcMain.handle('gateway:updatePublicAccess', async (_e, patch: Partial<PublicAccessConfig>) => {
    await state.update((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        publicAccess: normalizePublicAccessConfig({
          ...normalizePublicAccessConfig(prev.config.publicAccess),
          ...(patch || {}),
        }),
      },
    }));
    return buildSnapshot();
  });

  ipcMain.handle('gateway:regenerateApiKey', async () => {
    await state.update((prev) => ({
      ...prev,
      config: { ...prev.config, apiKey: LocalApiKey.generate() },
    }));
    logs.log('Gateway', '已重新生成本地 API Key');
    return buildSnapshot();
  });

  ipcMain.handle('gateway:setCustomBackground', async (_e, dataUrl: string, palette: CustomThemePalette | null) => {
    saveCustomBackgroundFile(String(dataUrl || ''));
    const normalized = normalizeCustomPalette(palette);
    await state.update((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        appearance: 'CUSTOM',
        customBgVersion: Date.now(),
        customBgPalette: normalized,
      },
    }));
    applyAppearance('CUSTOM');
    return buildSnapshot();
  });

  ipcMain.handle('gateway:clearCustomBackground', async () => {
    clearCustomBackgroundFile();
    await state.update((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        appearance: prev.config.appearance === 'CUSTOM' ? 'SYSTEM' : prev.config.appearance,
        customBgVersion: 0,
        customBgPalette: null,
      },
    }));
    applyAppearance(state.snapshot.config.appearance);
    return buildSnapshot();
  });

  ipcMain.handle('gateway:getCustomBackground', () => loadCustomBackgroundDataUrl());

  ipcMain.handle('account:add', async (_e, label?: string) => {
    const idx = state.snapshot.accounts.length + 1;
    const id = crypto.randomUUID();
    const acc: Account = {
      id,
      label: label?.trim() || `账号 ${idx}`,
      profileId: id,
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
    await state.update((prev) => ({
      ...prev,
      accounts: [...prev.accounts, acc],
    }));
    logs.log('Account', `已创建新账号：${acc.label}`);
    return { account: acc, snapshot: buildSnapshot() };
  });

  ipcMain.handle('account:rename', async (_e, id: string, label: string) => {
    const trimmed = label.trim();
    if (!trimmed) throw new Error('账号名称不能为空');
    await state.updateAccount(id, null, (a) => ({ ...a, label: trimmed }));
    return buildSnapshot();
  });

  ipcMain.handle('account:toggle', async (_e, id: string, enabled: boolean) => {
    if (!enabled) upstream.cancelAccount(id);
    await state.updateAccount(id, null, (a) => ({ ...a, enabled }));
    return buildSnapshot();
  });

  ipcMain.handle('account:delete', async (_e, id: string) => {
    const acc = state.account(id);
    upstream.cancelAccount(id);
    if (acc) {
      await signer.clearAccountSession(acc);
    }
    await state.update((prev) => ({
      ...prev,
      accounts: prev.accounts.filter((a) => a.id !== id),
    }));
    if (acc) logs.log('Account', `已删除账号：${acc.label}`);
    return buildSnapshot();
  });

  ipcMain.handle('account:reorder', async (_e, id: string, destination: number) => {
    await state.reorderAccount(id, destination);
    return buildSnapshot();
  });

  ipcMain.handle('account:clearCooldowns', async (_e, id: string) => {
    await state.updateAccount(id, null, (a) => ({
      ...a,
      cooldowns: {},
      verification: null,
      cooldownClearedAt: Date.now(),
    }));
    logs.log('Account', '已清除账号冷却与限制状态');
    return buildSnapshot();
  });

  ipcMain.handle('account:login', async (_e, id: string) => {
    await signer.openLoginWindow(id);
    return buildSnapshot();
  });

  ipcMain.handle('account:inspect', async (_e, id: string) => {
    await signer.openInspectWindow(id);
    return true;
  });

  ipcMain.handle('account:importCookies', async (_e, id: string, raw: string) => {
    const result = await signer.importCookiesForAccount(id, raw);
    return { ...result, snapshot: buildSnapshot() };
  });

  ipcMain.handle('account:refresh', async (_e, id: string) => {
    if (gateway.phase === 'RUNNING') {
      await upstream.refresh(id, true);
    } else {
      await upstream.probeTier(id);
    }
    return buildSnapshot();
  });

  ipcMain.handle('logs:list', () => logs.list());
  ipcMain.handle('logs:delete', (_e, id: string) => logs.delete(String(id || '')));
  ipcMain.handle('logs:clear', () => {
    logs.clear();
    return true;
  });

  ipcMain.handle('invocations:list', () => invocations.list());
  ipcMain.handle('invocations:delete', (_e, id: string) => {
    const ok = invocations.delete(String(id || ''));
    captures.delete(String(id || ''));
    return ok;
  });
  ipcMain.handle('invocations:clear', () => {
    invocations.clear();
    captures.clear();
    return true;
  });
  ipcMain.handle('captures:get', (_e, id: string) => captures.get(id) ?? null);

  ipcMain.handle('quota:setCap', (_e, tier: AccountTier, upstreamModel: string, cap: ModelQuotaCap) => {
    quotas.setCap(tier, upstreamModel, cap);
    return buildSnapshot();
  });

  ipcMain.handle('quota:summaries', (_e, period: 'CURRENT' | 'PREVIOUS') => {
    return quotas.summaries(state.snapshot.accounts, upstream.catalog(), period);
  });

  ipcMain.handle('quota:exportJson', () => {
    const models = upstream.catalog().entries.map((e) => e.model.name);
    return quotas.exportCapsJson(models);
  });

  ipcMain.handle('quota:importJson', (_e, raw: string) => {
    const count = quotas.importCapsJson(raw);
    return { count, snapshot: buildSnapshot() };
  });

  ipcMain.handle('quota:resetCaps', () => {
    quotas.resetCaps();
    return buildSnapshot();
  });

  ipcMain.handle('util:copyText', (_e, text: string) => {
    clipboard.writeText(text);
    return true;
  });
}

app.whenReady().then(async () => {
  const initialPrefs = loadPreferences();
  const initialQuotas = loadQuotas();
  const initialInvocations = loadInvocations();

  state = new GatewayState(initialPrefs, (prefs) => savePreferences(prefs));
  logs = new RuntimeLogStore();
  invocations = new InvocationStore(initialInvocations, (list) => saveInvocations(list));
  captures = new RawTrafficStore();
  quotas = new ModelQuotaStore(initialQuotas.usageByDay, initialQuotas.caps, (data) => saveQuotas(data));

  signer = new ElectronSignerPool(
    state,
    logs,
    (accountId) => {
      if (gateway.phase === 'RUNNING') {
        void upstream.refresh(accountId);
      } else {
        void upstream.probeTier(accountId);
      }
    },
    (msg) => {
      void state.update((prev) => ({ ...prev, regionPause: msg }));
      upstream.cancelAllForRegion();
    },
  );

  upstream = new PlaygroundClient(state, signer, logs, captures, quotas, undefined, (msg) => {
    logs.log('Gateway', msg, 'ERROR');
  });

  gateway = new LocalGateway(state, upstream, invocations, logs, captures);

  state.on('change', () => broadcastSnapshot());
  gateway.on('phase', () => broadcastSnapshot());
  signer.on('status', () => broadcastSnapshot());
  quotas.on('change', () => broadcastSnapshot());

  logs.on('log', (entry) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('logs:entry', entry);
    }
  });

  invocations.on('change', (record) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('invocations:update', record);
    }
  });

  applyAppearance(state.snapshot.config.appearance);
  registerIpc();
  createMainWindow();

  tray = new GatewayTray({
    onShowWindow: () => showMainWindow(),
    onToggleGateway: () => {
      if (gateway.phase === 'STOPPED') {
        void gateway.start().catch((e) => logs.log('HTTP', `启动失败：${e?.message || String(e)}`, 'ERROR'));
      } else {
        void gateway.stop();
      }
    },
    onQuit: () => {
      isQuitting = true;
    },
    getPhase: () => gateway.phase,
    getBaseUrl: () => `http://127.0.0.1:${gateway.boundPort ?? state.snapshot.config.port}`,
    getApiKey: () => state.snapshot.config.apiKey,
  });
  tray.init();

  // Periodically prune expired cooldowns
  setInterval(() => {
    void state.pruneExpiredCooldowns();
  }, 30_000);

  signer.startKeepAlive();

  if (state.snapshot.config.autoStartGateway) {
    void gateway.start().catch((e) => logs.log('HTTP', `自动启动失败：${e?.message || String(e)}`, 'ERROR'));
  }
});

process.on('uncaughtException', (err) => {
  console.error('[Main] uncaughtException:', err);
  logs?.log('System', `捕获未处理异常（已拦截防止退出）：${err?.message || String(err)}`, 'ERROR');
});

process.on('unhandledRejection', (reason: any) => {
  console.error('[Main] unhandledRejection:', reason);
  logs?.log('System', `捕获未处理 Promise 拒绝：${reason?.message || String(reason)}`, 'ERROR');
});

app.on('before-quit', () => {
  isQuitting = true;
  signer?.stopKeepAlive();
  invocations?.flush();
  void gateway?.stop();
  signer?.detachAll();
  tray?.destroy();
});

app.on('window-all-closed', () => {
  if (!state?.snapshot.config.minimizeToTray) {
    app.quit();
  }
});
