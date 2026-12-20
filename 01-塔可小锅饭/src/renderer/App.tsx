/**
 * 模块职责：桌面/网页控制台顶层应用壳组件，负责侧边栏导航、主题与自定义背景 CSS 变量同步、
 *          IPC/SSE 实时状态订阅与断线重连提示、全局 Toast 及各业务 Tab 页分发。
 * 核心导出：default (App)
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  FileText,
  Image as ImageIcon,
  Layers,
  Monitor,
  Moon,
  Palette,
  ScrollText,
  Settings,
  Share2,
  Sparkles,
  Sun,
  Swords,
  Users,
} from 'lucide-react';
import {
  DashboardSnapshot,
  GatewayConfig,
  InvocationRecord,
  RuntimeLogEntry,
} from '../shared/types';
import { processCustomBackgroundFile } from './themeColor';
import TacoShareTab from './TacoShareTab';
import WorkBuddyTab from './WorkBuddyTab';
import { AccountsTab } from './tabs/AccountsTab';
import { DashboardTab } from './tabs/DashboardTab';
import { InvocationsTab } from './tabs/InvocationsTab';
import { LogsTab } from './tabs/LogsTab';
import { ModelsTab } from './tabs/ModelsTab';
import { SettingsTab } from './tabs/SettingsTab';
import { copyWithToast, getErrorMessage, TabKey } from './utils/formatters';

const DYNAMIC_THEME_PROPS = [
  '--accent',
  '--accent-hover',
  '--accent-soft',
  '--primary-grad',
  '--primary-hover-grad',
  '--primary-shadow',
  '--primary-text',
  '--brand-grad',
  '--brand-shadow',
  '--bar-ok-grad',
  '--border',
  '--shadow-hover',
  '--orb-1',
  '--orb-2',
  '--orb-3',
  '--custom-btn-bg',
  '--custom-btn-hover-bg',
  '--custom-btn-border',
] as const;

export default function App() {
  const [tab, setTab] = useState<TabKey>('dashboard');
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [logs, setLogs] = useState<RuntimeLogEntry[]>([]);
  const [invocations, setInvocations] = useState<InvocationRecord[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [backendDisconnected, setBackendDisconnected] = useState(false);
  const [customBgUrl, setCustomBgUrl] = useState<string | null>(null);
  const [uploadingBg, setUploadingBg] = useState(false);
  const customBgInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2600);
  }, []);

  const copy = useCallback(
    (text: string, label: string) => copyWithToast(text, label, showToast),
    [showToast],
  );

  useEffect(() => {
    if (!snapshot) return;
    document.title =
      snapshot.edition === 'TACO_POT'
        ? '塔可小锅饭 — 公网共享 API 网关'
        : 'GG Gateway — Windows 桌面版';
  }, [snapshot?.edition]);

  useEffect(() => {
    let mounted = true;
    const syncAll = async () => {
      try {
        const [snap, logList, invList] = await Promise.all([
          window.gatewayApi.getSnapshot(),
          window.gatewayApi.getLogs(),
          window.gatewayApi.getInvocations(),
        ]);
        if (!mounted) return;
        setSnapshot(snap);
        setLogs(logList);
        setInvocations(invList);
        setBackendDisconnected(false);
      } catch {
        if (mounted) setBackendDisconnected(true);
      }
    };
    void syncAll();

    const offSnap = window.gatewayApi.onSnapshotUpdate((next) => setSnapshot(next));
    const offLog = window.gatewayApi.onLogEntry((entry) => {
      setLogs((prev) => [entry, ...prev].slice(0, 1000));
    });
    const offInv = window.gatewayApi.onInvocationUpdate((rec) => {
      setInvocations((prev) => {
        const idx = prev.findIndex((r) => r.id === rec.id);
        if (idx >= 0) {
          const copyList = [...prev];
          copyList[idx] = rec;
          return copyList;
        }
        return [rec, ...prev].slice(0, 2000);
      });
    });
    const offConn = window.gatewayApi.onConnectionChange?.((connected) => {
      if (!mounted) return;
      setBackendDisconnected(!connected);
      if (connected) void syncAll();
    });

    return () => {
      mounted = false;
      offSnap();
      offLog();
      offInv();
      offConn?.();
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const appearance = snapshot?.config.appearance;
    const palette = snapshot?.config.customBgPalette;
    if (appearance) {
      root.setAttribute('data-theme', appearance);
    }

    if (appearance === 'CUSTOM' && palette) {
      root.setAttribute('data-custom-tone', palette.isDark ? 'dark' : 'light');
      root.style.setProperty('--accent', palette.accent);
      root.style.setProperty('--accent-hover', palette.accentHover);
      root.style.setProperty('--accent-soft', palette.accentSoft);
      root.style.setProperty('--primary-grad', `linear-gradient(135deg, ${palette.accent} 0%, ${palette.accent2} 100%)`);
      root.style.setProperty('--primary-hover-grad', `linear-gradient(135deg, ${palette.accentHover} 0%, ${palette.accent} 100%)`);
      root.style.setProperty('--primary-shadow', `0 6px 20px rgba(${palette.accentRgb}, 0.42)`);
      root.style.setProperty('--primary-text', palette.onAccent);
      root.style.setProperty('--brand-grad', `linear-gradient(135deg, ${palette.accent} 0%, ${palette.accent2} 100%)`);
      root.style.setProperty('--brand-shadow', `0 8px 22px rgba(${palette.accentRgb}, 0.44)`);
      root.style.setProperty('--bar-ok-grad', `linear-gradient(90deg, ${palette.accent}, ${palette.accent2})`);
      root.style.setProperty('--border', `rgba(${palette.accentRgb}, ${palette.isDark ? '0.34' : '0.38'})`);
      root.style.setProperty(
        '--shadow-hover',
        palette.isDark
          ? `0 18px 46px rgba(0, 0, 0, 0.65), 0 0 20px rgba(${palette.accentRgb}, 0.24)`
          : `0 18px 40px rgba(${palette.accentRgb}, 0.22), inset 0 1px 1px rgba(255, 255, 255, 0.94)`,
      );
      root.style.setProperty('--orb-1', `rgba(${palette.accentRgb}, 0.14)`);
      root.style.setProperty('--orb-2', `rgba(${palette.accentRgb}, 0.09)`);
      root.style.setProperty('--orb-3', `rgba(${palette.accentRgb}, 0.08)`);
      root.style.setProperty('--custom-btn-bg', `rgba(${palette.accentRgb}, ${palette.isDark ? '0.18' : '0.14'})`);
      root.style.setProperty('--custom-btn-hover-bg', `rgba(${palette.accentRgb}, ${palette.isDark ? '0.30' : '0.24'})`);
      root.style.setProperty('--custom-btn-border', `rgba(${palette.accentRgb}, ${palette.isDark ? '0.44' : '0.42'})`);
    } else {
      root.removeAttribute('data-custom-tone');
      for (const prop of DYNAMIC_THEME_PROPS) {
        root.style.removeProperty(prop);
      }
    }
  }, [snapshot?.config.appearance, snapshot?.config.customBgPalette]);

  useEffect(() => {
    let active = true;
    const ver = snapshot?.config.customBgVersion ?? 0;
    if (ver > 0) {
      void window.gatewayApi
        .getCustomBackgroundUrl(ver)
        .then((url) => { if (active) setCustomBgUrl(url); })
        .catch(() => { if (active) setCustomBgUrl(null); });
    } else {
      setCustomBgUrl(null);
    }
    return () => { active = false; };
  }, [snapshot?.config.customBgVersion]);

  const toggleService = async () => {
    if (!snapshot || busy) return;
    setBusy(true);
    try {
      if (snapshot.phase === 'STOPPED') {
        setSnapshot(await window.gatewayApi.start());
        showToast('本地服务已启动');
      } else {
        setSnapshot(await window.gatewayApi.stop());
        showToast('本地服务已停止');
      }
    } catch (err) {
      showToast(`操作失败：${getErrorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleAddAccount = async () => {
    try {
      const res = await window.gatewayApi.addAccount();
      setSnapshot(res.snapshot);
      showToast(`已添加 ${res.account.label}，请点击网页登录或导入 Cookie`);
    } catch (err) {
      showToast(getErrorMessage(err) || '添加失败');
    }
  };

  const updateConfig = async (patch: Partial<GatewayConfig>) => {
    try {
      setSnapshot(await window.gatewayApi.updateConfig(patch));
    } catch (err) {
      showToast(`保存失败：${getErrorMessage(err)}`);
    }
  };

  const triggerCustomBgPicker = () => {
    if (uploadingBg || !customBgInputRef.current) return;
    customBgInputRef.current.value = '';
    customBgInputRef.current.click();
  };

  const handleCustomBgFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingBg(true);
    try {
      const { dataUrl, palette } = await processCustomBackgroundFile(file);
      setSnapshot(await window.gatewayApi.setCustomBackground(dataUrl, palette));
      showToast(`已应用自定义背景，按钮配色已自动适配 ${palette.accent.toUpperCase()}`);
    } catch (err) {
      showToast(`设置背景图失败：${getErrorMessage(err)}`);
    } finally {
      setUploadingBg(false);
    }
  };

  const handleClearCustomBg = async () => {
    if (uploadingBg) return;
    setUploadingBg(true);
    try {
      setSnapshot(await window.gatewayApi.clearCustomBackground());
      setCustomBgUrl(null);
      showToast('已移除自定义背景图');
    } catch (err) {
      showToast(`移除失败：${getErrorMessage(err)}`);
    } finally {
      setUploadingBg(false);
    }
  };

  if (!snapshot) {
    return (
      <div className="empty-state" style={{ paddingTop: 120 }}>
        正在加载控制台...
      </div>
    );
  }

  const isTacoPot = snapshot.edition === 'TACO_POT';
  const brandTitle = snapshot.brandName || (isTacoPot ? '塔可小锅饭' : 'GG Gateway');
  const shareKeyCount = snapshot.shareKeys?.length ?? 0;
  const tunnelConnected = snapshot.tunnelStatus?.phase === 'CONNECTED';
  const wbStatus = snapshot.workbuddyStatus;
  const wbRunning = wbStatus?.phase === 'RUNNING';
  const wbAccountCount = wbStatus?.totalAccounts ?? 0;
  const wbModelCount = wbRunning && snapshot.config.workbuddy?.enabled ? (wbStatus?.models.length ?? 0) : 0;

  const handleImportSiblingAccounts = async () => {
    if (!window.gatewayApi.importSiblingAccounts) return;
    setBusy(true);
    try {
      const res = await window.gatewayApi.importSiblingAccounts();
      setSnapshot(res.snapshot);
      showToast(res.imported > 0 ? `已一键导入 ${res.imported} 个账号到${brandTitle}` : '没有可新增导入的账号（均已存在）');
    } catch (err) {
      showToast(`导入失败：${getErrorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const signedInCount = snapshot.accounts.filter((a) => a.enabled && a.signedIn && !a.loginRequired).length;
  const phaseLabel = backendDisconnected
    ? '后台已断开'
    : snapshot.phase === 'RUNNING'
      ? '运行中'
      : snapshot.phase === 'STARTING'
        ? '启动中...'
        : '已停止';

  return (
    <>
      <div className="ambient-bg" aria-hidden="true">
        <div className="ambient-orb ambient-orb-1" />
        <div className="ambient-orb ambient-orb-2" />
        <div className="ambient-orb ambient-orb-3" />
        {snapshot.config.appearance === 'MIKU' && (
          <img className="ambient-theme-img ambient-theme-img-miku" src="./themes/miku-bg.jpg" alt="" />
        )}
        {snapshot.config.appearance === 'WATERCOLOR' && (
          <img className="ambient-theme-img ambient-theme-img-watercolor" src="./themes/watercolor-bg.jpg" alt="" />
        )}
        {snapshot.config.appearance === 'PHANTOM_BLADE' && (
          <img className="ambient-theme-img ambient-theme-img-phantom" src="./themes/phantom-blade-bg.jpg?v=2" alt="" />
        )}
        {snapshot.config.appearance === 'CUSTOM' && customBgUrl && (
          <img className="ambient-theme-img ambient-theme-img-custom" src={customBgUrl} alt="" />
        )}
        <div className="ambient-theme-veil" />
        <div className="ambient-theme-decor" />
      </div>
      <input
        ref={customBgInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        style={{ display: 'none' }}
        onChange={handleCustomBgFileChange}
      />

      <div className="layout">
        <aside className="sidebar">
          <div className="brand">
            <img
              className="brand-logo-img"
              src={isTacoPot ? './taco-icon-192.png?v=1' : './app-icon-192.png?v=3'}
              alt={brandTitle}
            />
            <div>
              <div className="brand-title">{brandTitle}</div>
              <div className="brand-sub">{isTacoPot ? '小锅饭公网分饭版 · v2.0' : 'Windows 桌面版 · v2.0'}</div>
            </div>
          </div>

          <nav className="nav-list">
            <button className={`nav-item ${tab === 'dashboard' ? 'active' : ''}`} onClick={() => setTab('dashboard')}>
              <Activity size={17} /> 概览
            </button>
            {isTacoPot && (
              <>
                <button className={`nav-item ${tab === 'share' ? 'active' : ''}`} onClick={() => setTab('share')}>
                  <Share2 size={17} /> 小锅饭分饭{shareKeyCount > 0 ? ` (${shareKeyCount})` : ''}
                  {tunnelConnected && <span className="nav-live-dot" title="公网已连通" />}
                </button>
                <button className={`nav-item ${tab === 'workbuddy' ? 'active' : ''}`} onClick={() => setTab('workbuddy')}>
                  <Bot size={17} /> WorkBuddy 反代{wbAccountCount > 0 ? ` (${wbAccountCount})` : ''}
                  {wbRunning && <span className="nav-live-dot" title="WorkBuddy 反代引擎运行中" />}
                </button>
              </>
            )}
            <button className={`nav-item ${tab === 'accounts' ? 'active' : ''}`} onClick={() => setTab('accounts')}>
              <Users size={17} /> 账号池 ({snapshot.accounts.length})
            </button>
            <button className={`nav-item ${tab === 'models' ? 'active' : ''}`} onClick={() => setTab('models')}>
              <Layers size={17} /> 每日额度
            </button>
            <button className={`nav-item ${tab === 'invocations' ? 'active' : ''}`} onClick={() => setTab('invocations')}>
              <FileText size={17} /> 调用记录{invocations.length > 0 ? ` (${invocations.length})` : ''}
            </button>
            <button className={`nav-item ${tab === 'logs' ? 'active' : ''}`} onClick={() => setTab('logs')}>
              <ScrollText size={17} /> 运行日志
            </button>
            <button className={`nav-item ${tab === 'settings' ? 'active' : ''}`} onClick={() => setTab('settings')}>
              <Settings size={17} /> 设置
            </button>
          </nav>

          <div className="theme-switcher" role="group" aria-label="外观模式切换">
            <button className={`theme-btn ${snapshot.config.appearance === 'LIGHT' ? 'active' : ''}`} onClick={() => updateConfig({ appearance: 'LIGHT' })} title="白天模式">
              <Sun size={12} /> 白天
            </button>
            <button className={`theme-btn ${snapshot.config.appearance === 'DARK' ? 'active' : ''}`} onClick={() => updateConfig({ appearance: 'DARK' })} title="黑夜模式">
              <Moon size={12} /> 黑夜
            </button>
            <button className={`theme-btn ${snapshot.config.appearance === 'SYSTEM' ? 'active' : ''}`} onClick={() => updateConfig({ appearance: 'SYSTEM' })} title="随系统显示">
              <Monitor size={12} /> 随系统
            </button>
            <button className={`theme-btn ${snapshot.config.appearance === 'MIKU' ? 'active' : ''}`} onClick={() => updateConfig({ appearance: 'MIKU' })} title="二次元 Miku 风格">
              <Sparkles size={12} /> Miku
            </button>
            <button className={`theme-btn ${snapshot.config.appearance === 'WATERCOLOR' ? 'active' : ''}`} onClick={() => updateConfig({ appearance: 'WATERCOLOR' })} title="抽象水彩风格">
              <Palette size={12} /> 水彩
            </button>
            <button className={`theme-btn ${snapshot.config.appearance === 'PHANTOM_BLADE' ? 'active' : ''}`} onClick={() => updateConfig({ appearance: 'PHANTOM_BLADE' })} title="影之刃游戏风格">
              <Swords size={12} /> 影之刃
            </button>
            <button
              className={`theme-btn theme-btn-custom ${snapshot.config.appearance === 'CUSTOM' ? 'active' : ''}`}
              onClick={() => {
                if ((snapshot.config.customBgVersion ?? 0) > 0 && snapshot.config.appearance !== 'CUSTOM') {
                  void updateConfig({ appearance: 'CUSTOM' });
                } else {
                  triggerCustomBgPicker();
                }
              }}
              title={
                (snapshot.config.customBgVersion ?? 0) > 0
                  ? snapshot.config.appearance === 'CUSTOM'
                    ? '点击更换自定义背景图'
                    : '切换到自定义背景图'
                  : '上传自定义背景图并自动适配按钮配色'
              }
            >
              <ImageIcon size={12} />
              {uploadingBg ? '提取配色中...' : snapshot.config.appearance === 'CUSTOM' ? '更换自定义背景' : '自定义背景'}
              {snapshot.config.customBgPalette && (
                <span className="theme-color-dot" style={{ background: snapshot.config.customBgPalette.accent }} />
              )}
            </button>
          </div>

          <div className="sidebar-footer">
            <span>
              <span className={`status-dot ${backendDisconnected ? 'stopped' : snapshot.phase.toLowerCase()}`} />
              {phaseLabel}
            </span>
            <span>:{snapshot.boundPort ?? snapshot.config.port}</span>
          </div>
        </aside>

        <main className="main">
          {backendDisconnected && (
            <div className="banner-danger">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <AlertTriangle size={18} />
                <span>与本地后台服务连接已断开，正在尝试自动重连…（若长时间未恢复，请从右下角托盘退出后重新打开软件）</span>
              </div>
              <button
                className="btn btn-sm"
                onClick={async () => {
                  try {
                    const [snap, logList, invList] = await Promise.all([
                      window.gatewayApi.getSnapshot(),
                      window.gatewayApi.getLogs(),
                      window.gatewayApi.getInvocations(),
                    ]);
                    setSnapshot(snap);
                    setLogs(logList);
                    setInvocations(invList);
                    setBackendDisconnected(false);
                    showToast('已重新连接到后台服务');
                  } catch (err) {
                    showToast(getErrorMessage(err) || '仍无法连接到后台服务');
                  }
                }}
              >
                立即重试
              </button>
            </div>
          )}

          {snapshot.regionPause && (
            <div className="banner-danger">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <AlertTriangle size={18} />
                <span>{snapshot.regionPause}</span>
              </div>
              <button
                className="btn btn-sm"
                onClick={async () => {
                  setSnapshot(await window.gatewayApi.clearRegionPause());
                  showToast('已恢复上游调用');
                }}
              >
                恢复调用
              </button>
            </div>
          )}

          {tab === 'dashboard' && (
            <DashboardTab
              snapshot={snapshot}
              setSnapshot={setSnapshot}
              busy={busy}
              isTacoPot={isTacoPot}
              signedInCount={signedInCount}
              phaseLabel={phaseLabel}
              wbRunning={wbRunning}
              wbAccountCount={wbAccountCount}
              wbModelCount={wbModelCount}
              toggleService={toggleService}
              handleImportSiblingAccounts={handleImportSiblingAccounts}
              onNavigate={setTab}
              copy={copy}
              showToast={showToast}
            />
          )}

          {tab === 'share' && isTacoPot && (
            <TacoShareTab snapshot={snapshot} setSnapshot={setSnapshot} copy={copy} showToast={showToast} />
          )}

          {tab === 'workbuddy' && isTacoPot && (
            <WorkBuddyTab snapshot={snapshot} setSnapshot={setSnapshot} copy={copy} showToast={showToast} />
          )}

          {tab === 'accounts' && (
            <AccountsTab
              snapshot={snapshot}
              setSnapshot={setSnapshot}
              busy={busy}
              onAddAccount={handleAddAccount}
              onImportSiblingAccounts={handleImportSiblingAccounts}
              showToast={showToast}
            />
          )}

          {tab === 'models' && (
            <ModelsTab snapshot={snapshot} setSnapshot={setSnapshot} copy={copy} showToast={showToast} />
          )}

          {tab === 'invocations' && (
            <InvocationsTab invocations={invocations} setInvocations={setInvocations} showToast={showToast} />
          )}

          {tab === 'logs' && (
            <LogsTab logs={logs} setLogs={setLogs} showToast={showToast} />
          )}

          {tab === 'settings' && (
            <SettingsTab
              snapshot={snapshot}
              customBgUrl={customBgUrl}
              uploadingBg={uploadingBg}
              updateConfig={updateConfig}
              triggerCustomBgPicker={triggerCustomBgPicker}
              handleClearCustomBg={handleClearCustomBg}
              showToast={showToast}
            />
          )}
        </main>

        {toast && <div className="toast">{toast}</div>}
      </div>
    </>
  );
}
