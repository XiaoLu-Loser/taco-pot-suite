import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CalendarCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Globe,
  Play,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react';
import {
  DashboardSnapshot,
  WorkBuddyAccountStatus,
  WorkBuddyConfig,
  WorkBuddyLoginStart,
  WorkBuddyMode,
} from '../shared/types';

function defaultWbConfig(): WorkBuddyConfig {
  return {
    enabled: false,
    mode: 'MANAGED',
    autoStart: true,
    localPort: 18095,
    internalApiKey: '',
    externalUrl: '',
    externalApiKey: '',
    proxyUrl: '',
    globalEnabled: true,
    checkinEnabled: true,
    keepaliveEnabled: true,
    modelPrefix: '',
  };
}

function fmtCooldown(sec: number): string {
  if (sec <= 0) return '';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${sec % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

export default function WorkBuddyTab({
  snapshot,
  setSnapshot,
  copy,
  showToast,
}: {
  snapshot: DashboardSnapshot;
  setSnapshot: (s: DashboardSnapshot) => void;
  copy: (text: string, label: string) => Promise<void>;
  showToast: (msg: string) => void;
}) {
  const wbCfg: WorkBuddyConfig = {
    ...defaultWbConfig(),
    ...(snapshot.config.workbuddy ?? {}),
  };
  const wbStatus = snapshot.workbuddyStatus;
  const phase = wbStatus?.phase ?? 'STOPPED';
  const isRunning = phase === 'RUNNING';
  const isStarting = phase === 'STARTING';

  const [busyEngine, setBusyEngine] = useState(false);
  const [busyActionUid, setBusyActionUid] = useState<string | null>(null);
  const [busyCheckin, setBusyCheckin] = useState(false);
  const [showLogs, setShowLogs] = useState(false);

  // Draft fields for smooth typing before commit
  const [portDraft, setPortDraft] = useState(String(wbCfg.localPort));
  const [extUrlDraft, setExtUrlDraft] = useState(wbCfg.externalUrl);
  const [extKeyDraft, setExtKeyDraft] = useState(wbCfg.externalApiKey);
  const [proxyDraft, setProxyDraft] = useState(wbCfg.proxyUrl);
  const [prefixDraft, setPrefixDraft] = useState(wbCfg.modelPrefix);

  useEffect(() => {
    setPortDraft(String(wbCfg.localPort));
  }, [wbCfg.localPort]);
  useEffect(() => {
    setExtUrlDraft(wbCfg.externalUrl);
  }, [wbCfg.externalUrl]);
  useEffect(() => {
    setExtKeyDraft(wbCfg.externalApiKey);
  }, [wbCfg.externalApiKey]);
  useEffect(() => {
    setProxyDraft(wbCfg.proxyUrl);
  }, [wbCfg.proxyUrl]);
  useEffect(() => {
    setPrefixDraft(wbCfg.modelPrefix);
  }, [wbCfg.modelPrefix]);

  // Login modal state
  const [loginModal, setLoginModal] = useState<WorkBuddyLoginStart | null>(null);
  const [loginStateText, setLoginStateText] = useState<string>('');
  const [startingLogin, setStartingLogin] = useState<'cn' | 'global' | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Import JSON modal
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importing, setImporting] = useState(false);

  // Check-in result modal
  const [checkinModal, setCheckinModal] = useState<{ ok: boolean; output: string } | null>(null);

  // Delete account confirm
  const [confirmDeleteAcc, setConfirmDeleteAcc] = useState<WorkBuddyAccountStatus | null>(null);

  // Model filter
  const [modelSearch, setModelSearch] = useState('');
  const [realmFilter, setRealmFilter] = useState<'ALL' | 'cn' | 'global'>('ALL');

  const stopLoginPolling = () => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopLoginPolling();
  }, []);

  const updateWb = async (patch: Partial<WorkBuddyConfig>, silent = false) => {
    if (!window.gatewayApi.updateWorkBuddyConfig) return;
    try {
      const next = await window.gatewayApi.updateWorkBuddyConfig(patch);
      setSnapshot(next);
      if (!silent) showToast('已保存 WorkBuddy 配置');
    } catch (err: any) {
      showToast(`保存配置失败：${err?.message || String(err)}`);
    }
  };

  const handleToggleEngine = async () => {
    if (!window.gatewayApi.startWorkBuddy || !window.gatewayApi.stopWorkBuddy) return;
    setBusyEngine(true);
    try {
      if (isRunning || isStarting) {
        const next = await window.gatewayApi.stopWorkBuddy();
        setSnapshot(next);
        showToast('已停止 WorkBuddy 反代引擎');
      } else {
        // Flush any edited drafts first
        const parsedPort = Number(portDraft);
        await updateWb(
          {
            localPort: Number.isInteger(parsedPort) && parsedPort >= 1025 && parsedPort <= 65535 ? parsedPort : wbCfg.localPort,
            externalUrl: extUrlDraft.trim(),
            externalApiKey: extKeyDraft.trim(),
            proxyUrl: proxyDraft.trim(),
            modelPrefix: prefixDraft.trim(),
          },
          true,
        );
        const next = await window.gatewayApi.startWorkBuddy();
        setSnapshot(next);
        showToast('WorkBuddy 反代引擎已就绪');
      }
    } catch (err: any) {
      showToast(err?.message || String(err));
    } finally {
      setBusyEngine(false);
    }
  };

  const handleRefresh = async () => {
    if (!window.gatewayApi.refreshWorkBuddy) return;
    try {
      setSnapshot(await window.gatewayApi.refreshWorkBuddy());
      showToast('已刷新 WorkBuddy 状态与模型目录');
    } catch (err: any) {
      showToast(`刷新失败：${err?.message || String(err)}`);
    }
  };

  const handleDetectProxy = async () => {
    if (!window.gatewayApi.detectSystemProxy) return;
    const res = await window.gatewayApi.detectSystemProxy();
    if (res.proxyUrl) {
      setProxyDraft(res.proxyUrl);
      await updateWb({ proxyUrl: res.proxyUrl }, true);
      showToast(`已填入系统代理：${res.proxyUrl}`);
    } else {
      showToast('未检测到 Windows 系统代理，可手动填入或留空直连');
    }
  };

  const handleStartLogin = async (realm: 'cn' | 'global') => {
    if (!window.gatewayApi.workBuddyStartLogin || !window.gatewayApi.workBuddyPollLogin) return;
    setStartingLogin(realm);
    stopLoginPolling();
    try {
      const started = await window.gatewayApi.workBuddyStartLogin(realm);
      setLoginModal(started);
      setLoginStateText('浏览器已打开登录页，请完成扫码/授权登录，系统将自动保存凭证…');

      pollTimerRef.current = setInterval(async () => {
        try {
          const poll = await window.gatewayApi.workBuddyPollLogin!(started.sessionId);
          if (poll.status === 'SUCCESS') {
            stopLoginPolling();
            setLoginModal(null);
            const snap = await window.gatewayApi.getSnapshot();
            setSnapshot(snap);
            showToast(`WorkBuddy 账号登录成功：${poll.nickname || poll.uid}`);
          } else if (poll.status === 'EXPIRED' || poll.status === 'ERROR') {
            stopLoginPolling();
            setLoginStateText(poll.error || '登录超时或失败，请重试');
          }
        } catch {
          // transient poll failure, keep polling until expiresAt
        }
      }, 2200);
    } catch (err: any) {
      showToast(`发起登录失败：${err?.message || String(err)}`);
    } finally {
      setStartingLogin(null);
    }
  };

  const handleImportAuth = async () => {
    if (!window.gatewayApi.workBuddyImportAuth || !importText.trim()) return;
    setImporting(true);
    try {
      const res = await window.gatewayApi.workBuddyImportAuth(importText);
      setSnapshot(res.snapshot);
      setImportOpen(false);
      setImportText('');
      showToast(`已成功导入 ${res.imported} 个 WorkBuddy 账号`);
    } catch (err: any) {
      showToast(`导入失败：${err?.message || String(err)}`);
    } finally {
      setImporting(false);
    }
  };

  const handleAccountAction = async (uid: string, action: 'disable' | 'enable' | 'revive' | 'delete') => {
    if (!window.gatewayApi.workBuddyAccountAction) return;
    setBusyActionUid(uid);
    try {
      const next = await window.gatewayApi.workBuddyAccountAction(uid, action);
      setSnapshot(next);
      const label = action === 'disable' ? '已停用' : action === 'enable' ? '已启用' : action === 'revive' ? '已复活' : '已删除';
      showToast(`账号 ${label}`);
    } catch (err: any) {
      showToast(`操作失败：${err?.message || String(err)}`);
    } finally {
      setBusyActionUid(null);
    }
  };

  const handleRunCheckin = async () => {
    if (!window.gatewayApi.workBuddyRunCheckin) return;
    setBusyCheckin(true);
    try {
      const res = await window.gatewayApi.workBuddyRunCheckin();
      setSnapshot(res.snapshot);
      setCheckinModal({ ok: res.ok, output: res.output });
    } catch (err: any) {
      showToast(`签到失败：${err?.message || String(err)}`);
    } finally {
      setBusyCheckin(false);
    }
  };

  const models = wbStatus?.models ?? [];
  const accounts = wbStatus?.accounts ?? [];
  const prefix = wbCfg.modelPrefix || '';

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    return models.filter((m) => {
      if (realmFilter === 'cn' && !m.id.toLowerCase().startsWith('cn:')) return false;
      if (realmFilter === 'global' && !m.id.toLowerCase().startsWith('global:')) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        (m.name || '').toLowerCase().includes(q) ||
        (m.vendor || '').toLowerCase().includes(q) ||
        (m.description || '').toLowerCase().includes(q)
      );
    });
  }, [models, modelSearch, realmFilter]);

  const phaseBadge =
    phase === 'RUNNING'
      ? { cls: 'badge-success', text: '运行中' }
      : phase === 'STARTING'
        ? { cls: 'badge-warn', text: '启动中…' }
        : phase === 'ERROR'
          ? { cls: 'badge-danger', text: '异常' }
          : { cls: 'badge-muted', text: '已停止' };

  const modeOptions: Array<{ value: WorkBuddyMode; label: string; desc: string }> = [
    { value: 'MANAGED', label: '内置托管引擎（推荐）', desc: '自带 workbuddy2api.exe，支持一键扫码、热加载与自动签到' },
    { value: 'EXTERNAL', label: '连接外部 WorkBuddy2API', desc: '接入您已部署在本地或服务器的 WorkBuddy2API 实例' },
  ];

  return (
    <>
      <div className="page-header" style={{ marginBottom: 14 }}>
        <div>
          <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <Bot size={22} style={{ color: 'var(--accent)' }} />
            WorkBuddy 反代引擎
            <span className={`badge ${phaseBadge.cls}`}>{phaseBadge.text}</span>
          </h1>
          <p className="page-desc">
            无缝接入小锅饭统一网关（端口 :{snapshot.boundPort ?? snapshot.config.port}）与公网穿透，共享饭票 Key 额度与调用日志
          </p>
        </div>
        <div className="row-actions">
          <button className="btn btn-sm" onClick={handleRefresh}>
            <RefreshCw size={13} /> 刷新
          </button>
          <button
            className={`btn ${isRunning || isStarting ? 'btn-danger' : 'btn-primary'}`}
            disabled={busyEngine}
            onClick={handleToggleEngine}
          >
            {isRunning || isStarting ? (
              <>
                <Square size={14} /> 停止 WorkBuddy
              </>
            ) : (
              <>
                <Play size={14} /> {busyEngine ? '启动中…' : '启动 WorkBuddy'}
              </>
            )}
          </button>
        </div>
      </div>

      {/* 4 KPI Summary Cards */}
      <div className="grid-4" style={{ marginBottom: 14 }}>
        <div className="card taco-kpi-card">
          <div className="stat-label">引擎状态</div>
          <div className="taco-kpi-main">
            <strong style={{ fontSize: 20 }}>
              <span className={`status-dot ${phase === 'RUNNING' ? 'running' : phase === 'STARTING' ? 'starting' : 'stopped'}`} />
              {phaseBadge.text}
            </strong>
          </div>
          <div className="taco-kpi-sub">
            {wbStatus?.baseUrl || (wbCfg.mode === 'MANAGED' ? `内置 127.0.0.1:${wbCfg.localPort}` : '未配置外部地址')}
          </div>
        </div>

        <div className="card taco-kpi-card">
          <div className="stat-label">WorkBuddy 账号池</div>
          <div className="taco-kpi-main">
            <strong>{wbStatus?.healthyAccounts ?? 0}</strong>
            <span>健康 / 共 {wbStatus?.totalAccounts ?? 0}</span>
          </div>
          <div className="taco-kpi-sub">
            冷却 {wbStatus?.coolingAccounts ?? 0} · 停用 {wbStatus?.disabledAccounts ?? 0}
          </div>
        </div>

        <div className="card taco-kpi-card">
          <div className="stat-label">已发现模型</div>
          <div className="taco-kpi-main">
            <strong>{models.length}</strong>
            <span>个可用模型</span>
          </div>
          <div className="taco-kpi-sub">
            CN: {wbStatus?.realmServable?.cn ? '可用' : '待登录'} · Global: {wbStatus?.realmServable?.global ? '可用' : '待登录'}
          </div>
        </div>

        <div className="card taco-kpi-card">
          <div className="stat-label">主网关合流路由</div>
          <div className="taco-kpi-main">
            <strong style={{ fontSize: 18, color: wbCfg.enabled && isRunning ? 'var(--success)' : 'var(--text-secondary)' }}>
              {wbCfg.enabled && isRunning ? '已合流对外提供' : wbCfg.enabled ? '等待引擎启动' : '路由未开启'}
            </strong>
          </div>
          <div className="taco-kpi-sub">
            {snapshot.phase === 'RUNNING' ? '共用同一 /v1 与公网地址' : '请确保主服务处于运行中'}
          </div>
        </div>
      </div>

      {/* Engine Configuration Card */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-title">
          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Globe size={15} style={{ color: 'var(--accent)' }} />
            反代运行模式与配置
          </span>
          <label className="taco-check-inline" style={{ color: 'var(--text)', fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={wbCfg.enabled}
              onChange={(e) => updateWb({ enabled: e.target.checked })}
            />
            合流到小锅饭主网关（开启后 /v1/models 与分饭 Key 可直接调用 WorkBuddy 模型）
          </label>
        </div>

        <div className="wb-mode-grid">
          {modeOptions.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`taco-mode-pill ${wbCfg.mode === opt.value ? 'active' : ''}`}
              onClick={() => updateWb({ mode: opt.value }, true)}
            >
              <strong>{opt.label}</strong>
              <span>{opt.desc}</span>
            </button>
          ))}
        </div>

        {wbStatus?.error && (
          <div className="banner banner-danger" style={{ marginTop: 12, marginBottom: 0 }}>
            <div style={{ fontSize: 12.5 }}>{wbStatus.error}</div>
          </div>
        )}

        {wbCfg.mode === 'MANAGED' ? (
          <div style={{ marginTop: 12 }}>
            <div className="grid-3-taco">
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>内置引擎本地端口（仅本机监听）</div>
                <input
                  type="number"
                  min={1025}
                  max={65535}
                  className="input"
                  value={portDraft}
                  onChange={(e) => setPortDraft(e.target.value)}
                  onBlur={() => {
                    const n = Number(portDraft);
                    if (Number.isInteger(n) && n >= 1025 && n <= 65535 && n !== wbCfg.localPort) {
                      void updateWb({ localPort: n });
                    }
                  }}
                />
              </div>
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>出口代理（可选，国际版推荐填）</div>
                <div className="row-actions">
                  <input
                    type="text"
                    className="input"
                    style={{ flex: 1 }}
                    placeholder="留空直连，如 http://127.0.0.1:7897"
                    value={proxyDraft}
                    onChange={(e) => setProxyDraft(e.target.value)}
                    onBlur={() => {
                      if (proxyDraft.trim() !== wbCfg.proxyUrl) void updateWb({ proxyUrl: proxyDraft.trim() });
                    }}
                  />
                  <button className="btn btn-sm" onClick={handleDetectProxy} title="自动检测 Windows 系统代理">
                    <Wifi size={12} /> 检测
                  </button>
                </div>
              </div>
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>模型 ID 前缀（可选，留空用原生 ID）</div>
                <input
                  type="text"
                  className="input"
                  placeholder="留空（如 cn:claude-sonnet-4-6）"
                  value={prefixDraft}
                  onChange={(e) => setPrefixDraft(e.target.value)}
                  onBlur={() => {
                    if (prefixDraft.trim() !== wbCfg.modelPrefix) void updateWb({ modelPrefix: prefixDraft.trim() });
                  }}
                />
              </div>
            </div>

            <div className="taco-tunnel-footer">
              <label className="taco-check-inline">
                <input
                  type="checkbox"
                  checked={wbCfg.autoStart}
                  onChange={(e) => updateWb({ autoStart: e.target.checked })}
                />
                随主服务自动启动
              </label>
              <label className="taco-check-inline">
                <input
                  type="checkbox"
                  checked={wbCfg.globalEnabled}
                  onChange={(e) => updateWb({ globalEnabled: e.target.checked })}
                />
                启用国际版 (Global) 路由
              </label>
              <label className="taco-check-inline">
                <input
                  type="checkbox"
                  checked={wbCfg.checkinEnabled}
                  onChange={(e) => updateWb({ checkinEnabled: e.target.checked })}
                />
                每日定时自动签到
              </label>
              <label className="taco-check-inline">
                <input
                  type="checkbox"
                  checked={wbCfg.keepaliveEnabled}
                  onChange={(e) => updateWb({ keepaliveEnabled: e.target.checked })}
                />
                Token 自动保活刷新
              </label>
              <span className={`badge ${wbStatus?.binaryInstalled ? 'badge-success' : 'badge-danger'}`} style={{ marginLeft: 'auto' }}>
                {wbStatus?.binaryInstalled ? (
                  <>
                    <Check size={11} /> 核心已内置
                  </>
                ) : (
                  '缺少 workbuddy2api.exe'
                )}
              </span>
              {wbStatus && wbStatus.logs.length > 0 && (
                <button className="btn btn-sm" onClick={() => setShowLogs((v) => !v)}>
                  {showLogs ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  引擎日志 ({wbStatus.logs.length})
                </button>
              )}
            </div>
          </div>
        ) : (
          <div style={{ marginTop: 12 }}>
            <div className="grid-3-taco">
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>外部 WorkBuddy2API 地址 *</div>
                <input
                  type="text"
                  className="input"
                  placeholder="http://127.0.0.1:7863 或 https://wb.yourdomain.com"
                  value={extUrlDraft}
                  onChange={(e) => setExtUrlDraft(e.target.value)}
                  onBlur={() => {
                    if (extUrlDraft.trim() !== wbCfg.externalUrl) void updateWb({ externalUrl: extUrlDraft.trim() });
                  }}
                />
              </div>
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>外部 API Key（Bearer 密钥）</div>
                <input
                  type="password"
                  className="input"
                  placeholder="若外部实例设置了 api_key 请填入"
                  value={extKeyDraft}
                  onChange={(e) => setExtKeyDraft(e.target.value)}
                  onBlur={() => {
                    if (extKeyDraft.trim() !== wbCfg.externalApiKey) void updateWb({ externalApiKey: extKeyDraft.trim() });
                  }}
                />
              </div>
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>模型 ID 前缀（可选）</div>
                <input
                  type="text"
                  className="input"
                  placeholder="留空直接使用外部原 ID"
                  value={prefixDraft}
                  onChange={(e) => setPrefixDraft(e.target.value)}
                  onBlur={() => {
                    if (prefixDraft.trim() !== wbCfg.modelPrefix) void updateWb({ modelPrefix: prefixDraft.trim() });
                  }}
                />
              </div>
            </div>
            <div className="taco-tunnel-footer">
              <label className="taco-check-inline">
                <input
                  type="checkbox"
                  checked={wbCfg.autoStart}
                  onChange={(e) => updateWb({ autoStart: e.target.checked })}
                />
                启动主服务时自动连接外部实例
              </label>
            </div>
          </div>
        )}

        {showLogs && wbStatus && wbStatus.logs.length > 0 && (
          <pre className="pre-box" style={{ marginTop: 10, maxHeight: 170, fontSize: 11.5 }}>
            {wbStatus.logs.join('\n')}
          </pre>
        )}
      </div>

      {/* WorkBuddy Accounts Card */}
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-title" style={{ flexWrap: 'wrap', gap: 10 }}>
          <span>WorkBuddy 账号池 ({accounts.length})</span>
          <div className="row-actions">
            {wbCfg.mode === 'MANAGED' && (
              <>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={startingLogin !== null}
                  onClick={() => handleStartLogin('cn')}
                >
                  <QrCode size={13} /> {startingLogin === 'cn' ? '获取链接中…' : '扫码登录 (国内 CN)'}
                </button>
                <button
                  className="btn btn-sm"
                  disabled={startingLogin !== null}
                  onClick={() => handleStartLogin('global')}
                >
                  <Globe size={13} /> {startingLogin === 'global' ? '获取链接中…' : '扫码登录 (国际 Global)'}
                </button>
                <button className="btn btn-sm" onClick={() => setImportOpen(true)}>
                  <Upload size={13} /> 导入 JSON
                </button>
                {wbStatus?.signinBinaryInstalled && (
                  <button
                    className="btn btn-sm"
                    disabled={busyCheckin || accounts.length === 0}
                    onClick={handleRunCheckin}
                    title="调用内置 workbuddy-signin.exe 为所有账号批量签到领积分"
                  >
                    <CalendarCheck size={13} /> {busyCheckin ? '签到中…' : '一键全部签到'}
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {accounts.length === 0 ? (
          <div className="empty-state" style={{ padding: '24px 12px' }}>
            {wbCfg.mode === 'MANAGED' ? (
              <>
                还没有 WorkBuddy 账号。点击上方 <strong>「扫码登录 (国内 CN / 国际 Global)」</strong> 或 <strong>「导入 JSON」</strong> 添加凭证，启动引擎后会自动热加载并拉取全部可用模型。
                <div style={{ fontSize: 11.5, marginTop: 6, opacity: 0.75 }}>
                  本地凭证目录：<code>{wbStatus?.authDir || 'data/workbuddy/auths'}</code>
                </div>
              </>
            ) : (
              '外部模式连接成功后将自动同步远程账号池与模型列表。'
            )}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>账号昵称 / UID</th>
                  <th>区域</th>
                  <th>剩余积分</th>
                  <th>运行状态</th>
                  <th>成功 / 异常</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => {
                  const statusBadge = !isRunning
                    ? { cls: 'badge-muted', text: '引擎未启动' }
                    : acc.reason === '正在热加载到引擎…'
                      ? { cls: 'badge-info', text: '热加载中…' }
                      : acc.manualDisabled
                        ? { cls: 'badge-muted', text: '手动停用' }
                        : acc.disabled
                          ? { cls: 'badge-danger', text: acc.disabledReason || '已失效' }
                          : acc.cooling
                            ? { cls: 'badge-warn', text: `冷却 ${fmtCooldown(acc.coolRemainingSec)}` }
                            : { cls: 'badge-success', text: '健康可用' };
                  const isBusy = busyActionUid === acc.uid;

                  return (
                    <tr key={acc.uid} className={acc.disabled || acc.manualDisabled ? 'taco-row-dim' : ''}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{acc.nickname || acc.uid}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontFamily: 'Consolas, monospace' }}>
                          {acc.uid}
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${acc.realm === 'global' ? 'badge-info' : 'badge-muted'}`}>
                          {acc.realm === 'global' ? 'Global 国际' : 'CN 国内'}
                        </span>
                      </td>
                      <td style={{ fontFamily: 'Consolas, monospace', fontWeight: 600 }}>
                        {isRunning ? acc.credits.toLocaleString() : '—'}
                      </td>
                      <td>
                        <span className={`badge ${statusBadge.cls}`} title={acc.reason || acc.disabledReason || ''}>
                          {statusBadge.text}
                        </span>
                        {acc.inFlight > 0 && (
                          <span className="badge badge-info" style={{ marginLeft: 5 }}>
                            并发 {acc.inFlight}
                          </span>
                        )}
                      </td>
                      <td style={{ fontFamily: 'Consolas, monospace', fontSize: 12.5 }}>
                        <span style={{ color: 'var(--success)' }}>{acc.successCount}</span>
                        {' / '}
                        <span style={{ color: acc.errTotal > 0 ? 'var(--danger)' : 'var(--text-secondary)' }}>
                          {acc.errTotal}
                        </span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
                          {isRunning && (
                            <>
                              {acc.manualDisabled ? (
                                <button
                                  className="btn btn-sm"
                                  disabled={isBusy}
                                  onClick={() => handleAccountAction(acc.uid, 'enable')}
                                >
                                  启用
                                </button>
                              ) : (
                                <button
                                  className="btn btn-sm"
                                  disabled={isBusy}
                                  onClick={() => handleAccountAction(acc.uid, 'disable')}
                                >
                                  停用
                                </button>
                              )}
                              {(acc.disabled || acc.cooling) && (
                                <button
                                  className="btn btn-sm"
                                  disabled={isBusy}
                                  onClick={() => handleAccountAction(acc.uid, 'revive')}
                                  title="强制清除冷却/失效状态并恢复轮换"
                                >
                                  <RotateCcw size={12} /> 复活
                                </button>
                              )}
                            </>
                          )}
                          {wbCfg.mode === 'MANAGED' && (
                            <button
                              className="btn btn-sm btn-danger-ghost"
                              disabled={isBusy}
                              onClick={() => setConfirmDeleteAcc(acc)}
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Discovered WorkBuddy Models Card */}
      <div className="card">
        <div className="card-title" style={{ flexWrap: 'wrap', gap: 10 }}>
          <span>WorkBuddy 可用模型目录 ({filteredModels.length} / {models.length})</span>
          <div className="row-actions">
            {(['ALL', 'cn', 'global'] as const).map((r) => (
              <button
                key={r}
                type="button"
                className={`taco-filter-pill ${realmFilter === r ? 'active' : ''}`}
                onClick={() => setRealmFilter(r)}
              >
                {r === 'ALL' ? '全部' : r === 'cn' ? '国内 CN' : '国际 Global'}
              </button>
            ))}
            <div style={{ position: 'relative' }}>
              <Search
                size={13}
                style={{
                  position: 'absolute',
                  left: 9,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--text-secondary)',
                }}
              />
              <input
                type="text"
                className="input"
                style={{ paddingLeft: 28, width: 185, paddingTop: 5, paddingBottom: 5, fontSize: 12 }}
                placeholder="筛选模型 ID / 厂商…"
                value={modelSearch}
                onChange={(e) => setModelSearch(e.target.value)}
              />
            </div>
          </div>
        </div>

        {models.length === 0 ? (
          <div className="empty-state" style={{ padding: '22px 12px' }}>
            {isRunning
              ? '当前尚未拉取到 WorkBuddy 模型（请先登录至少一个健康账号后点右上角「刷新」）。'
              : '启动 WorkBuddy 引擎并登录账号后，会自动动态拉取官方模型列表并合入小锅饭 /v1/models。'}
          </div>
        ) : (
          <div className="wb-model-grid">
            {filteredModels.map((m) => {
              const displayId = prefix ? `${prefix}${m.id}` : m.id;
              return (
                <div className="wb-model-card" key={m.id}>
                  <div className="row-actions" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="wb-model-id" title={displayId}>
                        {displayId}
                      </div>
                      {m.name && m.name !== m.id && (
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2 }}>{m.name}</div>
                      )}
                    </div>
                    <button
                      className="btn btn-sm"
                      style={{ padding: '3px 8px', flexShrink: 0 }}
                      onClick={() => copy(displayId, `模型 ID ${displayId}`)}
                      title="复制模型 ID"
                    >
                      <Copy size={11} />
                    </button>
                  </div>

                  <div className="row-actions" style={{ marginTop: 7, gap: 4 }}>
                    {m.credits && <span className="badge badge-warn">{m.credits}</span>}
                    {m.vendor && <span className="badge badge-muted">{m.vendor}</span>}
                    {m.supportsImages && <span className="badge badge-info">识图</span>}
                    {m.supportsReasoning && <span className="badge badge-info">推理</span>}
                    {m.supportsToolCall && <span className="badge badge-muted">工具</span>}
                  </div>
                  {m.description && (
                    <div className="wb-model-desc" title={m.description}>
                      {m.description}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* OAuth / QR Login Modal */}
      {loginModal && (
        <div
          className="modal-backdrop"
          onClick={() => {
            stopLoginPolling();
            setLoginModal(null);
          }}
        >
          <div className="modal" style={{ width: 520 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <QrCode size={18} style={{ color: 'var(--accent)' }} />
              WorkBuddy 扫码 / 浏览器授权登录（{loginModal.realm === 'global' ? '国际版 Global' : '国内版 CN'}）
            </h3>
            <p className="page-desc" style={{ marginBottom: 12 }}>
              {loginStateText}
            </p>
            <div className="mono-box" style={{ marginBottom: 14 }}>
              <span title={loginModal.authUrl} style={{ fontSize: 11.5 }}>
                {loginModal.authUrl}
              </span>
              <div className="row-actions">
                <button className="btn btn-sm" onClick={() => copy(loginModal.authUrl, '登录链接')}>
                  <Copy size={12} /> 复制
                </button>
                <button className="btn btn-sm btn-primary" onClick={() => window.open(loginModal.authUrl, '_blank')}>
                  <ExternalLink size={12} /> 重新打开
                </button>
              </div>
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn"
                onClick={() => {
                  stopLoginPolling();
                  setLoginModal(null);
                }}
              >
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import Auth JSON Modal */}
      {importOpen && (
        <div className="modal-backdrop" onClick={() => !importing && setImportOpen(false)}>
          <div className="modal" style={{ width: 560 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Upload size={17} style={{ color: 'var(--accent)' }} />
              导入 WorkBuddy 凭证 JSON
            </h3>
            <p className="page-desc" style={{ marginBottom: 10 }}>
              粘贴单个 <code>workbuddy-*.json</code> 内容，或由多个凭证对象组成的 JSON 数组。导入后将自动写入{' '}
              <code>data/workbuddy/auths</code> 并热加载生效。
            </p>
            <textarea
              className="textarea"
              rows={9}
              placeholder='{"access_token":"...","refresh_token":"...","uid":"...","realm":"cn","nickname":"..."}'
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
            />
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn" disabled={importing} onClick={() => setImportOpen(false)}>
                取消
              </button>
              <button className="btn btn-primary" disabled={importing || !importText.trim()} onClick={handleImportAuth}>
                {importing ? '导入中…' : '确认导入'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Check-in Output Modal */}
      {checkinModal && (
        <div className="modal-backdrop" onClick={() => setCheckinModal(null)}>
          <div className="modal" style={{ width: 620 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <CalendarCheck size={18} style={{ color: checkinModal.ok ? 'var(--success)' : 'var(--warn)' }} />
              WorkBuddy 批量签到结果
            </h3>
            <pre className="pre-box" style={{ maxHeight: 340, fontSize: 12 }}>
              {checkinModal.output}
            </pre>
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn btn-primary" onClick={() => setCheckinModal(null)}>
                完成
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirm Modal */}
      {confirmDeleteAcc && (
        <div className="modal-backdrop" onClick={() => setConfirmDeleteAcc(null)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>删除 WorkBuddy 账号凭证？</h3>
            <p className="page-desc" style={{ marginBottom: 16 }}>
              确定删除 <strong>{confirmDeleteAcc.nickname || confirmDeleteAcc.uid}</strong> 的本地凭证文件吗？删除后需重新扫码登录才能恢复。
            </p>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setConfirmDeleteAcc(null)}>
                取消
              </button>
              <button
                className="btn btn-danger"
                onClick={async () => {
                  const target = confirmDeleteAcc;
                  setConfirmDeleteAcc(null);
                  await handleAccountAction(target.uid, 'delete');
                }}
              >
                <Trash2 size={13} /> 确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
