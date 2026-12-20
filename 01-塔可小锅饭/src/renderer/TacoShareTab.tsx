/**
 * 模块职责：塔可小锅饭分饭与公网分享编排页，组合顶部操作栏、公网隧道卡片、周期 KPI 卡片、
 *          单模型总闸、自定义模型名称与抗截断/假流式面板、分账号消耗面板、快速发饭票表单、
 *          已发饭票用量总表以及编辑/批量推送弹窗。
 * 核心导出：default (TacoShareTab)
 */

import React, { useMemo, useRef, useState } from 'react';
import { Gift, Globe, Play, Plus, RefreshCw, Square, Users } from 'lucide-react';
import {
  DashboardSnapshot,
  ModelLimitRule,
  PublicAccessConfig,
  ShareKeyInput,
} from '../shared/types';
import { BatchPushModal } from './share/BatchPushModal';
import { EditKeyModal } from './share/EditKeyModal';
import { ModelAliasPanel } from './share/ModelAliasPanel';
import { ModelGateBar } from './share/ModelGateBar';
import { QuickGenModal } from './share/QuickGenModal';
import { ShareKeyCard } from './share/ShareKeyCard';
import { TunnelCard } from './share/TunnelCard';
import {
  computeExpiryAndReset,
  DEFAULT_PUBLIC_ACCESS,
  defaultQuickGen,
  EditModalState,
  makeEditModal,
  parseIntLimit,
  parseWanToTokens,
  QuickGenState,
} from './share/shareHelpers';
import { getErrorMessage } from './utils/formatters';

export interface TacoShareTabProps {
  snapshot: DashboardSnapshot;
  setSnapshot: (s: DashboardSnapshot) => void;
  copy: (text: string, label: string) => Promise<void>;
  showToast: (msg: string) => void;
}

export default function TacoShareTab({ snapshot, setSnapshot, copy, showToast }: TacoShareTabProps) {
  const [quick, setQuick] = useState<QuickGenState>(defaultQuickGen);
  const [creating, setCreating] = useState(false);
  const [showTunnelPanel, setShowTunnelPanel] = useState(!snapshot.publicUrl);
  const [showAccountsPanel, setShowAccountsPanel] = useState(false);
  const [busyTunnel, setBusyTunnel] = useState(false);
  const [editModal, setEditModal] = useState<EditModalState | null>(null);
  const [batchModalOpen, setBatchModalOpen] = useState(false);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const pub: PublicAccessConfig = snapshot.config.publicAccess ?? DEFAULT_PUBLIC_ACCESS;
  const tunnelStatus = snapshot.tunnelStatus;
  const shareKeys = snapshot.shareKeys ?? [];
  const stats = snapshot.tacoStats;
  const wbModels = snapshot.workbuddyStatus?.models ?? [];
  const wbModelIds = useMemo(() => wbModels.map((m) => m.id), [wbModels]);
  const activePublicUrl = snapshot.publicUrl || tunnelStatus?.publicUrl || null;
  const accountLabelById = useMemo(
    () => Object.fromEntries(snapshot.accounts.map((a) => [a.id, a.label])),
    [snapshot.accounts],
  );

  const counts = useMemo(() => {
    let active = 0;
    let expired = 0;
    let disabled = 0;
    for (const k of shareKeys) {
      if (k.expired) expired++;
      else if (!k.enabled) disabled++;
      else active++;
    }
    return { total: shareKeys.length, active, expired, disabled };
  }, [shareKeys]);

  const updatePublic = async (patch: Partial<PublicAccessConfig>) => {
    if (!window.gatewayApi.updatePublicAccess) return;
    try {
      setSnapshot(await window.gatewayApi.updatePublicAccess(patch));
    } catch (err) {
      showToast(`更新公网配置失败：${getErrorMessage(err)}`);
    }
  };

  const handleToggleTunnel = async () => {
    if (!window.gatewayApi.startTunnel || !window.gatewayApi.stopTunnel) return;
    setBusyTunnel(true);
    try {
      if (tunnelStatus && (tunnelStatus.phase === 'CONNECTED' || tunnelStatus.phase === 'STARTING')) {
        setSnapshot(await window.gatewayApi.stopTunnel());
        showToast('已关闭公网穿透');
      } else {
        const next = await window.gatewayApi.startTunnel();
        setSnapshot(next);
        if (next.publicUrl) setShowTunnelPanel(false);
        showToast(next.publicUrl ? `公网地址已就绪：${next.publicUrl}` : '公网穿透已开启');
      }
    } catch (err) {
      showToast(getErrorMessage(err));
    } finally {
      setBusyTunnel(false);
    }
  };

  const handleDownloadCf = async () => {
    if (!window.gatewayApi.downloadCloudflared) return;
    setBusyTunnel(true);
    try {
      setSnapshot(await window.gatewayApi.downloadCloudflared(pub.proxyUrl));
      showToast('Cloudflare 穿透组件已就绪');
    } catch (err) {
      showToast(getErrorMessage(err));
    } finally {
      setBusyTunnel(false);
    }
  };

  const handleDetectProxy = async () => {
    if (!window.gatewayApi.detectSystemProxy) return;
    const res = await window.gatewayApi.detectSystemProxy();
    if (res.proxyUrl) {
      await updatePublic({ proxyUrl: res.proxyUrl });
      showToast(`已填入系统代理：${res.proxyUrl}`);
    } else {
      showToast('未检测到 Windows 系统代理，可手动填如 http://127.0.0.1:7897 或留空直连');
    }
  };

  const handleRefresh = async () => {
    try {
      setSnapshot(await window.gatewayApi.getSnapshot());
      showToast('已刷新数据');
    } catch (err) {
      showToast(`刷新失败：${getErrorMessage(err)}`);
    }
  };

  const handleQuickGenerate = async () => {
    if (!window.gatewayApi.createShareKey) return;
    const name = quick.name.trim();
    if (!name) {
      showToast('请先填写备注 / 使用人');
      nameInputRef.current?.focus();
      return;
    }

    const chosenModels = quick.allowAllModels
      ? []
      : Object.entries(quick.selectedModels)
          .filter(([, checked]) => checked)
          .map(([m]) => m);

    if (!quick.allowAllModels && chosenModels.length === 0) {
      showToast('请至少勾选一个允许使用的模型，或开启「开放全部可用模型」');
      return;
    }

    const modelLimits: Record<string, Partial<ModelLimitRule>> = {};
    if (!quick.allowAllModels) {
      for (const m of chosenModels) {
        const qty = parseIntLimit(quick.modelQuotas[m] || '');
        if (qty >= 0) {
          modelLimits[m] = {
            dailyRequests: qty,
            totalRequests: quick.expiryMode === 'ONE_CYCLE' ? qty : -1,
            dailyTokens: -1,
            totalTokens: -1,
          };
        }
      }
    }

    const { cycleReset, expiresAt } = computeExpiryAndReset(quick.expiryMode, stats?.cycleEndAt);
    const input: ShareKeyInput = {
      name,
      enabled: true,
      memberType: quick.memberType,
      cycleReset,
      expiresAt,
      maxConcurrency: parseIntLimit(quick.maxConcurrency),
      boundAccountId: quick.boundAccountId || null,
      dailyRequests: parseIntLimit(quick.dailyRequestsGlobal),
      dailyTokens: parseWanToTokens(quick.dailyTokensWan),
      rpmLimit: parseIntLimit(quick.rpmLimit),
      refundOnUpstreamError: false,
      allowSubShare: quick.allowSubShare,
      allowedModels: chosenModels,
      modelLimits,
    };

    setCreating(true);
    try {
      const res = await window.gatewayApi.createShareKey(input);
      setSnapshot(res.snapshot);
      setQuick((prev) => ({ ...prev, name: '' }));
      showToast(`已生成「${name}」的饭票 Key`);
    } catch (err) {
      showToast(`生成失败：${getErrorMessage(err)}`);
    } finally {
      setCreating(false);
    }
  };

  const handlePullKeyFromAccount = (accountId: string, accountLabel: string, tier: string) => {
    setQuick((prev) => ({
      ...prev,
      boundAccountId: accountId,
      name: prev.name || `${accountLabel}-share`,
      selectedModels: {
        ...prev.selectedModels,
        'gemini-4-carbon': tier === 'ULTRA',
        'gemini-4-neon': tier === 'ULTRA' || tier === 'PRO',
        'gemini-helium': tier !== 'ULTRA' && tier !== 'PRO',
        'gemini-4-hydrogen': tier !== 'ULTRA' && tier !== 'PRO',
      },
      allowAllModels: false,
      showMoreOptions: true,
    }));
    showToast(`已预设从账号「${accountLabel}」拉取新饭票`);
    setTimeout(() => nameInputRef.current?.focus(), 60);
  };

  const handlePurgeExpired = async () => {
    if (!window.gatewayApi.purgeExpiredShareKeys) return;
    const res = await window.gatewayApi.purgeExpiredShareKeys();
    setSnapshot(res.snapshot);
    showToast(res.removed > 0 ? `已清理 ${res.removed} 把已过期饭票` : '暂无已过期饭票');
  };

  const pool4C = stats?.poolModels?.['gemini-4-carbon'] ?? { success: 0, total: 0 };
  const pool4N = stats?.poolModels?.['gemini-4-neon'] ?? { success: 0, total: 0 };
  const pool4He = stats?.poolModels?.['gemini-helium'] ?? { success: 0, total: 0 };
  const pool4H = stats?.poolModels?.['gemini-4-hydrogen'] ?? { success: 0, total: 0 };
  const poolErrPairs = Object.entries(stats?.poolErrors ?? {}).sort((a, b) => Number(a[0]) - Number(b[0]));
  const totalConcCap = shareKeys
    .filter((k) => k.enabled && !k.expired && k.maxConcurrency > 0)
    .reduce((s, k) => s + k.maxConcurrency, 0);

  const tunnelPhase = tunnelStatus?.phase ?? 'STOPPED';
  const tunnelBadge =
    tunnelPhase === 'CONNECTED'
      ? { cls: 'badge-success', text: '公网已连通' }
      : tunnelPhase === 'STARTING'
        ? { cls: 'badge-warn', text: '正在打通公网…' }
        : tunnelPhase === 'DOWNLOADING'
          ? { cls: 'badge-info', text: `下载组件 ${tunnelStatus?.downloadProgress ?? 0}%` }
          : tunnelPhase === 'ERROR'
            ? { cls: 'badge-danger', text: '穿透异常' }
            : { cls: 'badge-muted', text: '公网未开启' };

  return (
    <>
      <div className="page-header" style={{ marginBottom: 14 }}>
        <div>
          <h1 className="page-title">🌮 塔可小锅饭 · 饭票与用量控制台</h1>
          <p className="page-desc" style={{ fontVariantNumeric: 'tabular-nums' }}>
            当前周期：{stats?.cycleRangeBjt ?? snapshot.quotaCycleText}
          </p>
        </div>
        <div className="row-actions">
          <button
            className="btn btn-sm btn-primary"
            onClick={() => setBatchModalOpen(true)}
            title="按模型与额度一键批量生成饭票 Key，并直接导出或上传到抽奖站后台"
          >
            <Gift size={13} /> 批量生成 / 推抽奖站
          </button>
          <button
            className="btn btn-sm"
            onClick={() => setShowAccountsPanel((v) => !v)}
            title="展开各账号本周期消耗并一键从指定号拉 Key"
          >
            <Users size={13} /> 账号分摊 ({snapshot.accounts.length})
          </button>
          <button
            className={`btn btn-sm ${showTunnelPanel ? 'btn-primary' : ''}`}
            onClick={() => setShowTunnelPanel((v) => !v)}
          >
            <Globe size={13} /> 公网入口
            <span className={`badge ${tunnelBadge.cls}`} style={{ padding: '1px 7px', fontSize: 10.5 }}>
              {tunnelBadge.text}
            </span>
          </button>
          {pub.mode !== 'OFF' && pub.mode !== 'CUSTOM_URL' && (
            <button
              className={`btn btn-sm ${tunnelPhase === 'CONNECTED' || tunnelPhase === 'STARTING' ? 'btn-danger' : 'btn-primary'}`}
              disabled={busyTunnel || tunnelPhase === 'DOWNLOADING'}
              onClick={handleToggleTunnel}
            >
              {tunnelPhase === 'CONNECTED' || tunnelPhase === 'STARTING' ? (
                <><Square size={12} /> 停止穿透</>
              ) : (
                <><Play size={12} /> 一键开公网</>
              )}
            </button>
          )}
          <button className="btn btn-sm" onClick={handleRefresh}>
            <RefreshCw size={13} /> 刷新
          </button>
        </div>
      </div>

      <TunnelCard
        pub={pub}
        tunnelStatus={tunnelStatus}
        activePublicUrl={activePublicUrl}
        boundPort={snapshot.boundPort ?? snapshot.config.port}
        showPanel={showTunnelPanel}
        setShowPanel={setShowTunnelPanel}
        busyTunnel={busyTunnel}
        onUpdatePublic={updatePublic}
        onDownloadCf={handleDownloadCf}
        onDetectProxy={handleDetectProxy}
        copy={copy}
      />

      <div className="grid-4" style={{ marginBottom: 14 }}>
        <div className="card taco-kpi-card">
          <div className="stat-label">已发饭票 Key</div>
          <div className="taco-kpi-main">
            <strong>{counts.active}</strong>
            <span>生效中 / 共 {counts.total}</span>
          </div>
          <div className="taco-kpi-sub">已过期 {counts.expired} · 已停用 {counts.disabled}</div>
        </div>

        <div className="card taco-kpi-card">
          <div className="stat-label">整池本周期 4C (Carbon)</div>
          <div className="taco-kpi-main">
            <strong>{pool4C.success}</strong>
            <span>成功 / {pool4C.total} 发起</span>
          </div>
          <div className="taco-kpi-sub">含主 Key 与全部饭票总计</div>
        </div>

        <div className="card taco-kpi-card">
          <div className="stat-label">整池本周期 4N / 4He / 4H</div>
          <div className="taco-kpi-dual">
            <div><span className="taco-tag-mini">4N</span> <strong>{pool4N.success}</strong> 成功 / {pool4N.total} 发起</div>
            <div><span className="taco-tag-mini">4He</span> <strong>{pool4He.success}</strong> 成功 / {pool4He.total} 发起</div>
            <div><span className="taco-tag-mini">4H</span> <strong>{pool4H.success}</strong> 成功 / {pool4H.total} 发起</div>
          </div>
        </div>

        <div className="card taco-kpi-card">
          <div className="stat-label">实时并发与异常</div>
          <div className="taco-kpi-main">
            <strong>{stats?.activeInFlight ?? 0}</strong>
            <span>进行中{totalConcCap > 0 ? ` / ${totalConcCap} 饭票上限` : ''}</span>
          </div>
          <div className="taco-kpi-sub" style={poolErrPairs.length > 0 ? { color: 'var(--danger)' } : undefined}>
            {poolErrPairs.length === 0
              ? '本周期异常：无报错'
              : `异常：${poolErrPairs.map(([code, n]) => `${code}:${n}`).join(' · ')}`}
          </div>
        </div>
      </div>

      <ModelGateBar
        snapshot={snapshot}
        modelGates={pub.modelGates ?? {}}
        shareKeys={shareKeys}
        onUpdateGates={async (nextGates) => {
          await updatePublic({ modelGates: nextGates });
        }}
        showToast={showToast}
      />

      <ModelAliasPanel
        snapshot={snapshot}
        modelAliases={pub.modelAliases ?? {}}
        antiTruncationEnabled={pub.antiTruncationEnabled !== false}
        antiTruncationMaxRounds={pub.antiTruncationMaxRounds ?? 4}
        pseudoStreamEnabled={pub.pseudoStreamEnabled !== false}
        onSaveAliases={async (nextAliases) => {
          await updatePublic({ modelAliases: nextAliases });
        }}
        onUpdateAntiTruncation={async (patch) => {
          await updatePublic(patch);
        }}
        showToast={showToast}
      />

      {showAccountsPanel && stats && stats.byAccount.length > 0 && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="card-title">
            <span>各账号本周期消耗（点击「从此号拉 Key」可把新饭票绑定到该账号）</span>
            <button className="btn btn-sm" onClick={() => setShowAccountsPanel(false)}>收起</button>
          </div>
          <div className="taco-acc-grid">
            {stats.byAccount.map((acc) => {
              const a4c = acc.models['gemini-4-carbon'] ?? { success: 0, total: 0 };
              const a4n = acc.models['gemini-4-neon'] ?? { success: 0, total: 0 };
              const a4he = acc.models['gemini-helium'] ?? { success: 0, total: 0 };
              const a4h = acc.models['gemini-4-hydrogen'] ?? { success: 0, total: 0 };
              const errs = Object.entries(acc.errors).sort((a, b) => Number(a[0]) - Number(b[0]));
              return (
                <div className="taco-acc-card" key={acc.accountId}>
                  <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                    <div className="row-actions" style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: 13.5 }}>{acc.accountLabel}</strong>
                      <span
                        className={`badge ${
                          acc.tier === 'ULTRA' ? 'badge-info' : acc.tier === 'PRO' ? 'badge-success' : 'badge-muted'
                        }`}
                      >
                        {acc.tier === 'UNKNOWN' ? 'FREE' : acc.tier}
                      </span>
                    </div>
                    {!acc.enabled && <span className="badge badge-muted">已停用</span>}
                  </div>
                  <div className="taco-acc-rows">
                    <div className="taco-acc-row"><span>4C</span><span><strong>{a4c.success}</strong> 成功 / {a4c.total} 发起</span></div>
                    <div className="taco-acc-row"><span>4N</span><span><strong>{a4n.success}</strong> 成功 / {a4n.total} 发起</span></div>
                    <div className="taco-acc-row"><span>4He</span><span><strong>{a4he.success}</strong> 成功 / {a4he.total} 发起</span></div>
                    <div className="taco-acc-row"><span>4H</span><span><strong>{a4h.success}</strong> 成功 / {a4h.total} 发起</span></div>
                  </div>
                  <div className="row-actions" style={{ justifyContent: 'space-between', marginTop: 9 }}>
                    <span style={{ fontSize: 11, color: errs.length > 0 ? 'var(--danger)' : 'var(--text-secondary)' }}>
                      {errs.length > 0 ? `异常: ${errs.map(([c, n]) => `${c}:${n}`).join(' · ')}` : '无报错'}
                    </span>
                    <button
                      className="btn btn-sm"
                      onClick={() => handlePullKeyFromAccount(acc.accountId, acc.accountLabel, acc.tier)}
                    >
                      <Plus size={11} /> 从此号拉 Key
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <QuickGenModal
        quick={quick}
        setQuick={setQuick}
        creating={creating}
        accounts={snapshot.accounts}
        accountLabelById={accountLabelById}
        wbModels={wbModels}
        nameInputRef={nameInputRef}
        onGenerate={handleQuickGenerate}
      />

      <ShareKeyCard
        shareKeys={shareKeys}
        counts={counts}
        modelGates={pub.modelGates ?? {}}
        modelAliases={pub.modelAliases}
        activePublicUrl={activePublicUrl}
        baseUrl={snapshot.baseUrl}
        accountLabelById={accountLabelById}
        wbModels={wbModels}
        setSnapshot={setSnapshot}
        onEditKey={(k) => setEditModal(makeEditModal(k, wbModelIds))}
        onPurgeExpired={handlePurgeExpired}
        copy={copy}
        showToast={showToast}
      />

      <EditKeyModal
        editModal={editModal}
        setEditModal={setEditModal}
        accounts={snapshot.accounts}
        wbModelIds={wbModelIds}
        setSnapshot={setSnapshot}
        showToast={showToast}
      />

      <BatchPushModal
        open={batchModalOpen}
        onClose={() => setBatchModalOpen(false)}
        accounts={snapshot.accounts}
        wbModels={wbModels}
        modelAliases={pub.modelAliases}
        activePublicUrl={activePublicUrl}
        baseUrl={snapshot.baseUrl}
        cycleEndAt={stats?.cycleEndAt}
        setSnapshot={setSnapshot}
        copy={copy}
        showToast={showToast}
      />
    </>
  );
}
