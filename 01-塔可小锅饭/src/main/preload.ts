import { contextBridge, ipcRenderer } from 'electron';
import { AccountTier, CustomThemePalette, GatewayConfig, ModelQuotaCap, PublicAccessConfig } from '../shared/types';

export const gatewayApi = {
  getSnapshot: () => ipcRenderer.invoke('gateway:getSnapshot'),
  start: () => ipcRenderer.invoke('gateway:start'),
  stop: () => ipcRenderer.invoke('gateway:stop'),
  clearRegionPause: () => ipcRenderer.invoke('gateway:clearRegionPause'),
  updateConfig: (patch: Partial<GatewayConfig>) => ipcRenderer.invoke('gateway:updateConfig', patch),
  updatePublicAccess: (patch: Partial<PublicAccessConfig>) => ipcRenderer.invoke('gateway:updatePublicAccess', patch),
  regenerateApiKey: () => ipcRenderer.invoke('gateway:regenerateApiKey'),
  setCustomBackground: (dataUrl: string, palette: CustomThemePalette) =>
    ipcRenderer.invoke('gateway:setCustomBackground', dataUrl, palette),
  clearCustomBackground: () => ipcRenderer.invoke('gateway:clearCustomBackground'),
  getCustomBackgroundUrl: () => ipcRenderer.invoke('gateway:getCustomBackground'),

  addAccount: (label?: string) => ipcRenderer.invoke('account:add', label),
  renameAccount: (id: string, label: string) => ipcRenderer.invoke('account:rename', id, label),
  toggleAccount: (id: string, enabled: boolean) => ipcRenderer.invoke('account:toggle', id, enabled),
  deleteAccount: (id: string) => ipcRenderer.invoke('account:delete', id),
  reorderAccount: (id: string, destination: number) => ipcRenderer.invoke('account:reorder', id, destination),
  clearCooldowns: (id: string) => ipcRenderer.invoke('account:clearCooldowns', id),
  openLoginWindow: (id: string) => ipcRenderer.invoke('account:login', id),
  openInspectWindow: (id: string) => ipcRenderer.invoke('account:inspect', id),
  importCookies: (id: string, raw: string) => ipcRenderer.invoke('account:importCookies', id, raw),
  refreshAccount: (id: string) => ipcRenderer.invoke('account:refresh', id),

  getLogs: () => ipcRenderer.invoke('logs:list'),
  deleteLog: (id: string) => ipcRenderer.invoke('logs:delete', id),
  clearLogs: () => ipcRenderer.invoke('logs:clear'),

  getInvocations: () => ipcRenderer.invoke('invocations:list'),
  deleteInvocation: (id: string) => ipcRenderer.invoke('invocations:delete', id),
  clearInvocations: () => ipcRenderer.invoke('invocations:clear'),
  getCapture: (id: string) => ipcRenderer.invoke('captures:get', id),

  setQuotaCap: (tier: AccountTier, upstreamModel: string, cap: ModelQuotaCap) =>
    ipcRenderer.invoke('quota:setCap', tier, upstreamModel, cap),
  getQuotaSummaries: (period: 'CURRENT' | 'PREVIOUS') => ipcRenderer.invoke('quota:summaries', period),
  exportQuotaJson: () => ipcRenderer.invoke('quota:exportJson'),
  importQuotaJson: (raw: string) => ipcRenderer.invoke('quota:importJson', raw),
  resetQuotaCaps: () => ipcRenderer.invoke('quota:resetCaps'),

  copyText: (text: string) => ipcRenderer.invoke('util:copyText', text),

  onSnapshotUpdate: (cb: (snapshot: any) => void) => {
    const listener = (_e: any, data: any) => cb(data);
    ipcRenderer.on('gateway:snapshot', listener);
    return () => ipcRenderer.removeListener('gateway:snapshot', listener);
  },
  onLogEntry: (cb: (entry: any) => void) => {
    const listener = (_e: any, data: any) => cb(data);
    ipcRenderer.on('logs:entry', listener);
    return () => ipcRenderer.removeListener('logs:entry', listener);
  },
  onInvocationUpdate: (cb: (record: any) => void) => {
    const listener = (_e: any, data: any) => cb(data);
    ipcRenderer.on('invocations:update', listener);
    return () => ipcRenderer.removeListener('invocations:update', listener);
  },
};

contextBridge.exposeInMainWorld('gatewayApi', gatewayApi);
