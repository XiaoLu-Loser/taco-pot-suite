import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './styles.css';

if (!window.gatewayApi) {
  const LONG_ACTIONS = new Set([
    'start',
    'refreshAccount',
    'importCookies',
    'openLoginWindow',
    'setCustomBackground',
    'startTunnel',
    'downloadCloudflared',
    'importSiblingAccounts',
    'startWorkBuddy',
    'workBuddyStartLogin',
    'workBuddyRunCheckin',
  ]);
  const post = async (action: string, payload: Record<string, unknown> = {}) => {
    const timeoutMs =
      action === 'downloadCloudflared'
        ? 180_000
        : LONG_ACTIONS.has(action)
          ? 60_000
          : 15_000;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(`/api/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      const data = await resp.json();
      if (resp.status === 401 && data?.authRequired) {
        window.location.reload();
        throw new Error('登录已过期，正在跳转到登录页…');
      }
      if (!resp.ok) throw new Error(data?.error || `HTTP ${resp.status}`);
      return data;
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        throw new Error('后端服务响应超时，请稍后重试或重启软件');
      }
      if (err instanceof TypeError) {
        throw new Error('无法连接到后台服务，请等待自动重连或重启软件');
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  };

  let es: EventSource | null = null;
  let shuttingDown = false;
  let backendConnected = true;
  let disconnectTimer: number | null = null;
  const listeners: Record<string, Set<(data: any) => void>> = {
    snapshot: new Set(),
    log: new Set(),
    invocation: new Set(),
  };
  const connectionListeners = new Set<(connected: boolean) => void>();

  const emitConnection = (next: boolean) => {
    if (backendConnected === next) return;
    backendConnected = next;
    connectionListeners.forEach((cb) => cb(next));
  };

  const ensureEvents = () => {
    if (es) return;
    es = new EventSource('/api/events');
    es.addEventListener('open', () => {
      if (disconnectTimer !== null) {
        window.clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      emitConnection(true);
    });
    es.addEventListener('error', () => {
      if (shuttingDown) return;
      if (disconnectTimer !== null) return;
      disconnectTimer = window.setTimeout(() => {
        disconnectTimer = null;
        if (!shuttingDown && es && es.readyState !== EventSource.OPEN) {
          emitConnection(false);
        }
      }, 1500);
    });
    for (const evt of ['snapshot', 'log', 'invocation']) {
      es.addEventListener(evt, (e: MessageEvent) => {
        try {
          const parsed = JSON.parse(e.data);
          listeners[evt].forEach((cb) => cb(parsed));
        } catch {
          // ignore
        }
      });
    }
    es.addEventListener('shutdown', () => {
      shuttingDown = true;
      if (disconnectTimer !== null) {
        window.clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      try { es?.close(); } catch {}
      try { window.close(); } catch {}
    });
  };

  const subscribe = (evt: 'snapshot' | 'log' | 'invocation', cb: (data: any) => void) => {
    ensureEvents();
    listeners[evt].add(cb);
    return () => {
      listeners[evt].delete(cb);
    };
  };

  const subscribeConnection = (cb: (connected: boolean) => void) => {
    ensureEvents();
    connectionListeners.add(cb);
    return () => {
      connectionListeners.delete(cb);
    };
  };

  window.gatewayApi = {
    getSnapshot: () => post('getSnapshot'),
    start: () => post('start'),
    stop: () => post('stop'),
    clearRegionPause: () => post('clearRegionPause'),
    updateConfig: (patch) => post('updateConfig', { patch }),
    regenerateApiKey: () => post('regenerateApiKey'),
    setCustomBackground: (dataUrl, palette) => post('setCustomBackground', { dataUrl, palette }),
    clearCustomBackground: () => post('clearCustomBackground'),
    getCustomBackgroundUrl: async (version) => (version > 0 ? `/api/custom-bg?v=${version}` : null),

    addAccount: (label) => post('addAccount', { label }),
    renameAccount: (id, label) => post('renameAccount', { id, label }),
    toggleAccount: (id, enabled) => post('toggleAccount', { id, enabled }),
    deleteAccount: (id) => post('deleteAccount', { id }),
    reorderAccount: (id, destination) => post('reorderAccount', { id, destination }),
    clearCooldowns: (id) => post('clearCooldowns', { id }),
    openLoginWindow: (id) => post('openLoginWindow', { id }),
    openInspectWindow: (id) => post('openInspectWindow', { id }),
    importCookies: (id, raw) => post('importCookies', { id, raw }),
    refreshAccount: (id) => post('refreshAccount', { id }),

    getLogs: () => post('getLogs'),
    deleteLog: (id) => post('deleteLog', { id }),
    clearLogs: () => post('clearLogs'),

    getInvocations: () => post('getInvocations'),
    deleteInvocation: (id) => post('deleteInvocation', { id }),
    clearInvocations: () => post('clearInvocations'),
    getCapture: (id) => post('getCapture', { id }),

    setQuotaCap: (tier, upstreamModel, cap) => post('setQuotaCap', { tier, upstreamModel, cap }),
    getQuotaSummaries: (period) => post('getQuotaSummaries', { period }),
    exportQuotaJson: () => post('exportQuotaJson'),
    importQuotaJson: (raw) => post('importQuotaJson', { raw }),
    resetQuotaCaps: () => post('resetQuotaCaps'),

    updatePublicAccess: (patch) => post('updatePublicAccess', { patch }),
    detectSystemProxy: () => post('detectSystemProxy'),
    downloadCloudflared: (proxyUrl) => post('downloadCloudflared', { proxyUrl }),
    startTunnel: () => post('startTunnel'),
    stopTunnel: () => post('stopTunnel'),
    createShareKey: (input) => post('createShareKey', { input }),
    batchCreateShareKeys: (count, namePrefix, input) => post('batchCreateShareKeys', { count, namePrefix, input }),
    fetchLotteryPrizes: (adminUrl, adminToken) => post('fetchLotteryPrizes', { adminUrl, adminToken }),
    pushKeysToLottery: (payload) => post('pushKeysToLottery', payload),
    pushKeysToLiveLottery: (payload) => post('pushKeysToLiveLottery', payload),
    updateShareKey: (id, patch) => post('updateShareKey', { id, patch }),
    deleteShareKey: (id) => post('deleteShareKey', { id }),
    regenerateShareKey: (id) => post('regenerateShareKey', { id }),
    resetShareKeyUsage: (id, scope) => post('resetShareKeyUsage', { id, scope }),
    adjustShareKeyQuota: (id, delta) => post('adjustShareKeyQuota', { id, delta }),
    purgeExpiredShareKeys: () => post('purgeExpiredShareKeys'),
    getShareKeyLogs: (id) => post('getShareKeyLogs', { id }),
    importSiblingAccounts: () => post('importSiblingAccounts'),

    updateWorkBuddyConfig: (patch) => post('updateWorkBuddyConfig', { patch }),
    startWorkBuddy: () => post('startWorkBuddy'),
    stopWorkBuddy: () => post('stopWorkBuddy'),
    refreshWorkBuddy: () => post('refreshWorkBuddy'),
    workBuddyStartLogin: (realm) => post('workBuddyStartLogin', { realm }),
    workBuddyPollLogin: (sessionId) => post('workBuddyPollLogin', { sessionId }),
    workBuddyImportAuth: (raw) => post('workBuddyImportAuth', { raw }),
    workBuddyAccountAction: (uid, action) => post('workBuddyAccountAction', { uid, action }),
    workBuddyRunCheckin: () => post('workBuddyRunCheckin'),

    copyText: async (text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        return true;
      }
    },

    onSnapshotUpdate: (cb) => subscribe('snapshot', cb),
    onLogEntry: (cb) => subscribe('log', cb),
    onInvocationUpdate: (cb) => subscribe('invocation', cb),
    onConnectionChange: (cb) => subscribeConnection(cb),
  };
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
