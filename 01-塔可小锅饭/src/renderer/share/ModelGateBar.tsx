/**
 * 模块职责：单模型发放总闸与成员白名单放行控制条，支持一键关停/恢复指定模型
 *          （如 4C/4N/4He/4H/WB 等）而不影响其他模型，并可按成员勾选关停期间的放行白名单与自定义提示。
 * 核心导出：ModelGateBar
 */

import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Power,
  Search,
  ShieldCheck,
  ShieldOff,
  Users,
  X,
} from 'lucide-react';
import {
  DashboardSnapshot,
  ModelGateRule,
  ShareKeySummary,
} from '../../shared/types';

export interface GateModelMeta {
  upstream: string;
  short: string;
  title: string;
  isCore?: boolean;
}

const CORE_GATE_MODELS: GateModelMeta[] = [
  { upstream: 'gemini-4-carbon', short: '4C', title: '4C · Carbon', isCore: true },
  { upstream: 'gemini-4-neon', short: '4N', title: '4N · Neon', isCore: true },
  { upstream: 'gemini-helium', short: '4He', title: '4He · Helium', isCore: true },
  { upstream: 'gemini-4-hydrogen', short: '4H', title: '4H · Hydrogen', isCore: true },
  { upstream: 'wb:*', short: 'WB', title: 'WB · WorkBuddy', isCore: true },
];

const EXTRA_GATE_MODELS: GateModelMeta[] = [
  { upstream: 'gemini-3.8-flash', short: '3.8F', title: '3.8F · Flash' },
  { upstream: 'gemini-3.6-flash', short: '3.6F', title: '3.6F · Flash' },
  { upstream: 'gemini-3.1-pro-preview', short: '3.1P', title: '3.1P · Pro' },
  { upstream: 'gemini-3.5-flash-lite', short: '3.5FL', title: '3.5FL · Lite' },
  { upstream: 'gemini-3-flash-preview', short: '3F', title: '3F · Flash' },
  { upstream: 'gemini-3.1-flash-lite', short: '3.1FL', title: '3.1FL · Lite' },
];

function keyHasModelAccess(k: ShareKeySummary, upstream: string): boolean {
  if (k.allowedModels.length === 0) return true;
  if (upstream === 'wb:*') {
    return (
      k.allowedModels.includes('wb:*') ||
      k.allowedModels.some((m) => !m.startsWith('gemini-') && !m.startsWith('pg-'))
    );
  }
  const rule = k.modelLimits?.[upstream];
  if (rule && (rule.dailyRequests === 0 || rule.totalRequests === 0)) return false;
  return k.allowedModels.includes(upstream);
}

interface WhitelistModalState {
  upstream: string;
  short: string;
  title: string;
  paused: boolean;
  notice: string;
  selectedIds: Set<string>;
}

export interface ModelGateBarProps {
  snapshot: DashboardSnapshot;
  modelGates: Record<string, ModelGateRule>;
  shareKeys: ShareKeySummary[];
  onUpdateGates: (nextGates: Record<string, ModelGateRule>) => Promise<void>;
  showToast: (msg: string) => void;
}

export function ModelGateBar({
  snapshot,
  modelGates,
  shareKeys,
  onUpdateGates,
  showToast,
}: ModelGateBarProps) {
  const [showExtraModels, setShowExtraModels] = useState(false);
  const [busyModel, setBusyModel] = useState<string | null>(null);
  const [modal, setModal] = useState<WhitelistModalState | null>(null);
  const [search, setSearch] = useState('');
  const [memberFilter, setMemberFilter] = useState<'ALL' | 'ACTIVE' | 'WHITELISTED'>('ALL');
  const [savingModal, setSavingModal] = useState(false);

  const existingKeyIds = useMemo(() => new Set(shareKeys.map((k) => k.id)), [shareKeys]);
  const quotaByUpstream = useMemo(
    () => new Map(snapshot.quotaSummaries.map((q) => [q.upstreamModel, q])),
    [snapshot.quotaSummaries],
  );

  const pausedModels = useMemo(
    () => Object.entries(modelGates).filter(([, r]) => r?.paused).map(([m]) => m),
    [modelGates],
  );

  const visibleModels = useMemo(() => {
    const list: GateModelMeta[] = [...CORE_GATE_MODELS];
    const seen = new Set(list.map((m) => m.upstream));
    for (const extra of EXTRA_GATE_MODELS) {
      if (showExtraModels || modelGates[extra.upstream]?.paused) {
        list.push(extra);
        seen.add(extra.upstream);
      }
    }
    for (const [m, rule] of Object.entries(modelGates)) {
      if (!seen.has(m) && (rule.paused || rule.whitelistKeyIds.length > 0)) {
        list.push({ upstream: m, short: m.slice(0, 6), title: m });
        seen.add(m);
      }
    }
    return list;
  }, [showExtraModels, modelGates]);

  const handleTogglePause = async (meta: GateModelMeta) => {
    const cur = modelGates[meta.upstream];
    const nextPaused = !(cur?.paused ?? false);
    const whitelistKeyIds = (cur?.whitelistKeyIds ?? []).filter((id) => existingKeyIds.has(id));
    const notice = cur?.notice?.trim() || '';
    const nextGates: Record<string, ModelGateRule> = { ...modelGates };
    if (!nextPaused && whitelistKeyIds.length === 0 && !notice) {
      delete nextGates[meta.upstream];
    } else {
      nextGates[meta.upstream] = notice
        ? { paused: nextPaused, whitelistKeyIds, notice }
        : { paused: nextPaused, whitelistKeyIds };
    }
    setBusyModel(meta.upstream);
    try {
      await onUpdateGates(nextGates);
      showToast(
        nextPaused
          ? `已关停「${meta.title}」发放${whitelistKeyIds.length > 0 ? `（保留 ${whitelistKeyIds.length} 人白名单正常使用）` : '（当前全员停发，可点白名单放行指定成员）'}`
          : `已恢复「${meta.title}」正常发放`,
      );
    } finally {
      setBusyModel(null);
    }
  };

  const openWhitelistModal = (meta: GateModelMeta) => {
    const cur = modelGates[meta.upstream];
    const validIds = (cur?.whitelistKeyIds ?? []).filter((id) => existingKeyIds.has(id));
    setSearch('');
    setMemberFilter('ALL');
    setModal({
      upstream: meta.upstream,
      short: meta.short,
      title: meta.title,
      paused: Boolean(cur?.paused),
      notice: cur?.notice ?? '',
      selectedIds: new Set(validIds),
    });
  };

  const handleSaveModal = async () => {
    if (!modal) return;
    const whitelistKeyIds = [...modal.selectedIds].filter((id) => existingKeyIds.has(id));
    const notice = modal.notice.trim();
    const nextGates: Record<string, ModelGateRule> = { ...modelGates };
    if (!modal.paused && whitelistKeyIds.length === 0 && !notice) {
      delete nextGates[modal.upstream];
    } else {
      nextGates[modal.upstream] = notice
        ? { paused: modal.paused, whitelistKeyIds, notice }
        : { paused: modal.paused, whitelistKeyIds };
    }
    setSavingModal(true);
    try {
      await onUpdateGates(nextGates);
      showToast(
        `已保存「${modal.title}」发放策略：${modal.paused ? '已关停' : '正常发放'} · 白名单 ${whitelistKeyIds.length} 人`,
      );
      setModal(null);
    } finally {
      setSavingModal(false);
    }
  };

  const modalFilteredMembers = useMemo(() => {
    if (!modal) return [];
    const kw = search.trim().toLowerCase();
    return shareKeys.filter((k) => {
      if (memberFilter === 'ACTIVE' && (!k.enabled || k.expired)) return false;
      if (memberFilter === 'WHITELISTED' && !modal.selectedIds.has(k.id)) return false;
      if (kw) {
        const hay = `${k.name} ${k.note} ${k.key}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [modal, shareKeys, search, memberFilter]);

  const toggleMember = (keyId: string) => {
    setModal((prev) => {
      if (!prev) return null;
      const next = new Set(prev.selectedIds);
      if (next.has(keyId)) next.delete(keyId);
      else next.add(keyId);
      return { ...prev, selectedIds: next };
    });
  };

  const selectAllFiltered = () => {
    setModal((prev) => {
      if (!prev) return null;
      const next = new Set(prev.selectedIds);
      for (const k of modalFilteredMembers) {
        if (k.enabled && !k.expired) next.add(k.id);
      }
      return { ...prev, selectedIds: next };
    });
  };

  const clearWhitelist = () => {
    setModal((prev) => (prev ? { ...prev, selectedIds: new Set() } : null));
  };

  const wbStatus = snapshot.workbuddyStatus;

  return (
    <>
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="card-title" style={{ marginBottom: 6 }}>
          <span style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {pausedModels.length > 0 ? (
              <ShieldOff size={15} style={{ color: 'var(--danger)' }} />
            ) : (
              <ShieldCheck size={15} style={{ color: 'var(--success)' }} />
            )}
            模型发放总闸（单模型一键关停 + 白名单放行）
            {pausedModels.length > 0 ? (
              <span className="badge badge-danger">已关停 {pausedModels.length} 个模型</span>
            ) : (
              <span className="badge badge-success">全部正常发放</span>
            )}
          </span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowExtraModels((v) => !v)}
          >
            {showExtraModels ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {showExtraModels ? '收起其余模型' : '展开其余模型 (3.8F/3.6F/3.1P…)'}
          </button>
        </div>

        <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
          只关停指定模型不影响其他模型；被关停模型仅<strong>白名单成员</strong>和<strong>管理员主 Key</strong>可继续调用，其余成员返回 403 且不扣次数。已取消「错退」，上游报错与请求中断同样计入调用次数。
        </div>

        <div className="taco-gate-grid">
          {visibleModels.map((meta) => {
            const rule = modelGates[meta.upstream];
            const paused = Boolean(rule?.paused);
            const validWhitelist = (rule?.whitelistKeyIds ?? []).filter((id) => existingKeyIds.has(id));
            const isWb = meta.upstream === 'wb:*';
            const q = !isWb ? quotaByUpstream.get(meta.upstream) : undefined;

            let quotaLabel = '';
            let quotaTone: 'ok' | 'warn' | 'danger' | 'muted' = 'muted';
            if (isWb) {
              if (!wbStatus?.enabled) {
                quotaLabel = 'WorkBuddy 未启用';
                quotaTone = 'muted';
              } else {
                quotaLabel = `健康号 ${wbStatus.healthyAccounts}/${wbStatus.totalAccounts} · ${wbStatus.models.length} 模型`;
                quotaTone = wbStatus.healthyAccounts > 0 ? 'ok' : 'danger';
              }
            } else if (!q || q.eligibleAccounts === 0) {
              quotaLabel = '无可用账号 (0/0)';
              quotaTone = 'danger';
            } else if (q.totalRemainingRequests === 0) {
              quotaLabel =
                q.restrictedAccounts >= q.eligibleAccounts
                  ? `池内已耗尽 · 0/${q.totalCapRequests >= 0 ? q.totalCapRequests : '∞'}（全受限）`
                  : `池内真实剩余 0/${q.totalCapRequests}`;
              quotaTone = 'danger';
            } else if (q.totalCapRequests >= 0) {
              const rem = q.totalRemainingRequests;
              const cap = q.totalCapRequests;
              const usedRatio = cap > 0 ? (cap - rem) / cap : 1;
              quotaTone = usedRatio >= 0.85 ? 'warn' : 'ok';
              quotaLabel = `池内真实剩余 ${rem}/${cap}${
                q.restrictedAccounts > 0 ? `（${q.restrictedAccounts}/${q.eligibleAccounts}号受限）` : ''
              }`;
            } else {
              quotaLabel = `已调用 ${q.totalCalls} 次 · 上限未知`;
              quotaTone = q.restrictedAccounts > 0 ? 'warn' : 'ok';
            }

            return (
              <div
                key={meta.upstream}
                className={`taco-gate-card ${paused ? 'is-paused' : ''}`}
              >
                <div className="taco-gate-top">
                  <div style={{ minWidth: 0 }}>
                    <div className="taco-gate-title">{meta.title}</div>
                    {snapshot.config.publicAccess?.modelAliases?.[meta.upstream] && (
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--accent)',
                          fontFamily: '"Cascadia Code", Consolas, monospace',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={`自定义对外模型名：${snapshot.config.publicAccess.modelAliases[meta.upstream]}`}
                      >
                        别名：{snapshot.config.publicAccess.modelAliases[meta.upstream]}
                      </div>
                    )}
                  </div>
                  <span className={`badge ${paused ? 'badge-danger' : 'badge-success'}`}>
                    {paused ? '已关停' : '发放中'}
                  </span>
                </div>

                <div className={`taco-gate-quota tone-${quotaTone}`} title={quotaLabel}>
                  {quotaLabel}
                </div>

                <div className="taco-gate-sub">
                  {paused
                    ? validWhitelist.length > 0
                      ? `白名单放行 ${validWhitelist.length} 位成员`
                      : '当前全员关停（未设白名单）'
                    : validWhitelist.length > 0
                      ? `已预设白名单 ${validWhitelist.length} 人`
                      : '面向所有有权限饭票开放'}
                </div>

                <div className="taco-gate-actions">
                  <button
                    type="button"
                    className={`btn btn-sm ${paused ? 'btn-primary' : 'btn-danger-ghost'}`}
                    style={{ flex: 1, justifyContent: 'center' }}
                    disabled={busyModel === meta.upstream}
                    onClick={() => handleTogglePause(meta)}
                  >
                    <Power size={12} />
                    {paused ? '恢复发放' : '一键关停'}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${validWhitelist.length > 0 ? 'taco-wl-has' : ''}`}
                    onClick={() => openWhitelistModal(meta)}
                    title="勾选允许在关停时继续使用此模型的白名单成员"
                  >
                    <Users size={12} /> 白名单({validWhitelist.length})
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {modal && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal taco-edit-modal" onClick={(e) => e.stopPropagation()}>
            <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <div>
                <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Users size={17} style={{ color: 'var(--accent)' }} />
                  {modal.title} · 发放开关与白名单
                </h3>
                <div className="page-desc" style={{ marginTop: 3 }}>
                  勾选的饭票成员即使在该模型关停发放时仍可正常使用；管理员主 Key 始终不受限制。
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setModal(null)}>
                <X size={13} />
              </button>
            </div>

            <div className="taco-section-box" style={{ marginBottom: 12 }}>
              <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                <div className="row-actions" style={{ gap: 8 }}>
                  <strong style={{ fontSize: 13 }}>当前发放状态：</strong>
                  <span className={`badge ${modal.paused ? 'badge-danger' : 'badge-success'}`}>
                    {modal.paused ? '已关停（仅白名单可用）' : '正常发放中'}
                  </span>
                </div>
                <button
                  type="button"
                  className={`btn btn-sm ${modal.paused ? 'btn-primary' : 'btn-danger-ghost'}`}
                  onClick={() => setModal((prev) => (prev ? { ...prev, paused: !prev.paused } : null))}
                >
                  <Power size={12} /> {modal.paused ? '切换为恢复发放' : '切换为关停发放'}
                </button>
              </div>
              <div>
                <div className="stat-label" style={{ marginBottom: 4 }}>关停提示语（选填，返回给非白名单成员）</div>
                <input
                  type="text"
                  className="input"
                  maxLength={160}
                  placeholder={`留空使用默认提示：模型 ${modal.short} 当前已由管理员临时关停发放，请改用其他模型或等待恢复。`}
                  value={modal.notice}
                  onChange={(e) => setModal((prev) => (prev ? { ...prev, notice: e.target.value } : null))}
                />
              </div>
            </div>

            <div className="row-actions" style={{ gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', flex: 1, minWidth: 180 }}>
                <Search
                  size={13}
                  style={{
                    position: 'absolute',
                    left: 10,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--text-secondary)',
                    pointerEvents: 'none',
                  }}
                />
                <input
                  type="text"
                  className="input"
                  style={{ paddingLeft: 30 }}
                  placeholder="搜索成员昵称 / 备注 / Key…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              {([
                ['ALL', `全部 (${shareKeys.length})`],
                ['ACTIVE', '仅生效中'],
                ['WHITELISTED', `已放行 (${modal.selectedIds.size})`],
              ] as const).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  className={`taco-filter-pill ${memberFilter === val ? 'active' : ''}`}
                  onClick={() => setMemberFilter(val)}
                >
                  {label}
                </button>
              ))}
              <button type="button" className="btn btn-sm" onClick={selectAllFiltered}>
                全选当前生效
              </button>
              <button
                type="button"
                className="btn btn-sm btn-danger-ghost"
                disabled={modal.selectedIds.size === 0}
                onClick={clearWhitelist}
              >
                清空名单
              </button>
            </div>

            <div className="taco-wl-list">
              {modalFilteredMembers.length === 0 ? (
                <div className="empty-state" style={{ padding: '22px 10px' }}>
                  {shareKeys.length === 0 ? '暂无已发饭票 Key' : '当前筛选下没有匹配的成员'}
                </div>
              ) : (
                modalFilteredMembers.map((k) => {
                  const checked = modal.selectedIds.has(k.id);
                  const hasModel = keyHasModelAccess(k, modal.upstream);
                  return (
                    <label
                      key={k.id}
                      className={`taco-wl-item ${checked ? 'is-checked' : ''} ${!k.enabled || k.expired ? 'is-dim' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleMember(k.id)}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>
                          {k.name}
                          {k.note && (
                            <span style={{ fontWeight: 400, color: 'var(--text-secondary)', fontSize: 12 }}>
                              {' '}({k.note})
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontFamily: 'Consolas, monospace' }}>
                          {k.key.length > 16 ? `${k.key.slice(0, 10)}…${k.key.slice(-6)}` : k.key}
                        </div>
                      </div>
                      <div className="row-actions" style={{ gap: 5 }}>
                        {!k.enabled ? (
                          <span className="badge badge-muted">已停用</span>
                        ) : k.expired ? (
                          <span className="badge badge-danger">已过期</span>
                        ) : (
                          <span className="badge badge-success">生效中</span>
                        )}
                        <span className={`badge ${hasModel ? 'badge-info' : 'badge-muted'}`}>
                          {hasModel ? `含${modal.short}` : `无${modal.short}权限`}
                        </span>
                      </div>
                    </label>
                  );
                })
              )}
            </div>

            <div className="row-actions" style={{ justifyContent: 'space-between', marginTop: 14 }}>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                已选白名单：<strong>{modal.selectedIds.size}</strong> 人
              </span>
              <div className="row-actions">
                <button type="button" className="btn" onClick={() => setModal(null)}>
                  取消
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={savingModal}
                  onClick={handleSaveModal}
                >
                  {savingModal ? '保存中…' : '保存并立即生效'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
