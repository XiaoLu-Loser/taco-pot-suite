/**
 * 模块职责：已发饭票用量总表与单张 Key 行卡片管理组件，提供状态与人员分类（常驻/临时抽奖）筛选、
 *          一键清理过期 Key、响应式横向滚动与右侧吸附操作列、单模型额度条展示、复制文案/余量链接、
 *          停用启用、单 Key 请求日志弹窗及删除确认弹窗。
 * 核心导出：ShareKeyCard
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, FileText, RefreshCw, Trash2 } from 'lucide-react';
import {
  DashboardSnapshot,
  GuestRequestLogItem,
  ModelGateRule,
  ShareKeyMemberType,
  ShareKeySummary,
  WorkBuddyModelInfo,
} from '../../shared/types';
import { ModelMiniCell } from './ModelMiniCell';
import {
  ALL_MODELS,
  buildShareCopyText,
  EXTRA_MODELS,
  fmtBjtDateHour,
  fmtBjtShort,
  fmtDur,
  fmtKeyShort,
  fmtRemainingTime,
  fmtTokens,
  HERO_MODELS,
} from './shareHelpers';

export interface ShareKeyCardProps {
  shareKeys: ShareKeySummary[];
  counts: { total: number; active: number; expired: number; disabled: number };
  modelGates?: Record<string, ModelGateRule>;
  modelAliases?: Record<string, string>;
  activePublicUrl: string | null;
  baseUrl: string;
  accountLabelById: Record<string, string>;
  wbModels: WorkBuddyModelInfo[];
  setSnapshot: (s: DashboardSnapshot) => void;
  onEditKey: (k: ShareKeySummary) => void;
  onPurgeExpired: () => Promise<void>;
  copy: (text: string, label: string) => Promise<void>;
  showToast: (msg: string) => void;
}

export function ShareKeyCard({
  shareKeys,
  counts,
  modelGates = {},
  modelAliases,
  activePublicUrl,
  baseUrl,
  accountLabelById,
  wbModels,
  setSnapshot,
  onEditKey,
  onPurgeExpired,
  copy,
  showToast,
}: ShareKeyCardProps) {
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'EXPIRED' | 'DISABLED'>('ALL');
  const [memberTypeFilter, setMemberTypeFilter] = useState<'ALL' | 'REGULAR' | 'LOTTERY'>('ALL');
  const [logsModal, setLogsModal] = useState<{
    key: ShareKeySummary;
    logs: GuestRequestLogItem[];
    loading: boolean;
  } | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<ShareKeySummary | null>(null);
  const keyTableWrapRef = useRef<HTMLDivElement | null>(null);

  const memberCounts = useMemo(() => {
    let regular = 0;
    let lottery = 0;
    for (const k of shareKeys) {
      if (k.memberType === 'LOTTERY') lottery++;
      else regular++;
    }
    return { regular, lottery };
  }, [shareKeys]);

  const filteredKeys = useMemo(() => {
    return shareKeys.filter((k) => {
      if (memberTypeFilter === 'REGULAR' && k.memberType !== 'REGULAR') return false;
      if (memberTypeFilter === 'LOTTERY' && k.memberType !== 'LOTTERY') return false;
      if (statusFilter === 'ACTIVE') return k.enabled && !k.expired;
      if (statusFilter === 'EXPIRED') return k.expired;
      if (statusFilter === 'DISABLED') return !k.enabled && !k.expired;
      return true;
    });
  }, [shareKeys, statusFilter, memberTypeFilter]);

  useEffect(() => {
    const el = keyTableWrapRef.current;
    if (!el) return;
    const syncScrollClasses = () => {
      el.classList.toggle('is-scrolled-y', el.scrollTop > 2);
      el.classList.toggle('has-overflow-right', el.scrollWidth - el.clientWidth - el.scrollLeft > 2);
    };
    syncScrollClasses();
    el.addEventListener('scroll', syncScrollClasses, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(syncScrollClasses);
      ro.observe(el);
      const table = el.querySelector('table');
      if (table) ro.observe(table);
    } else {
      window.addEventListener('resize', syncScrollClasses);
    }
    return () => {
      el.removeEventListener('scroll', syncScrollClasses);
      if (ro) ro.disconnect();
      else window.removeEventListener('resize', syncScrollClasses);
    };
  }, [filteredKeys.length]);

  const knownGeminiSet = useMemo(
    () => new Set<string>(ALL_MODELS.filter((x) => x.upstream !== 'wb:*').map((x) => x.upstream)),
    [],
  );

  const openGuestPortalForKey = (k: ShareKeySummary) => {
    const base = (activePublicUrl || baseUrl).replace(/\/+$/, '');
    window.open(`${base}/q?k=${encodeURIComponent(k.key)}`, '_blank');
  };

  const copyGuestPortalLink = (k: ShareKeySummary) => {
    const base = (activePublicUrl || baseUrl).replace(/\/+$/, '');
    const link = `${base}/q?k=${encodeURIComponent(k.key)}`;
    if (!activePublicUrl) {
      void copy(link, `「${k.name}」本地余量链接（开启公网后即可异地访问）`);
    } else {
      void copy(link, `「${k.name}」专属实时余额链接`);
    }
  };

  const handleOpenLogsModal = async (k: ShareKeySummary) => {
    if (!window.gatewayApi.getShareKeyLogs) return;
    setLogsModal({ key: k, logs: [], loading: true });
    try {
      const items = await window.gatewayApi.getShareKeyLogs(k.id);
      setLogsModal({ key: k, logs: items, loading: false });
    } catch {
      setLogsModal({ key: k, logs: [], loading: false });
    }
  };

  return (
    <>
      <div className="card">
        <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
          <div className="row-actions" style={{ gap: 8 }}>
            <strong style={{ fontSize: 15, marginRight: 4 }}>已发饭票用量总表</strong>
            {([
              ['ALL', `全部 (${counts.total})`],
              ['ACTIVE', `生效中 (${counts.active})`],
              ['EXPIRED', `已过期 (${counts.expired})`],
              ['DISABLED', `已停用 (${counts.disabled})`],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`taco-filter-pill ${statusFilter === val ? 'active' : ''}`}
                onClick={() => setStatusFilter(val)}
              >
                {label}
              </button>
            ))}
            <span style={{ width: 1, height: 18, background: 'var(--border-subtle)', margin: '0 2px' }} />
            {([
              ['ALL', '全部人员'],
              ['REGULAR', `常驻 (${memberCounts.regular})`],
              ['LOTTERY', `临时抽奖 (${memberCounts.lottery})`],
            ] as const).map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={`taco-filter-pill ${memberTypeFilter === val ? 'active' : ''}`}
                onClick={() => setMemberTypeFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            className="btn btn-sm btn-danger-ghost"
            disabled={counts.expired === 0}
            onClick={onPurgeExpired}
          >
            <Trash2 size={12} /> 一键清理全部已过期 Key
          </button>
        </div>

        {filteredKeys.length === 0 ? (
          <div className="empty-state" style={{ padding: '26px 12px' }}>
            {shareKeys.length === 0
              ? '还没有发过饭票 Key，在上方填个昵称并勾选模型即可一键生成。'
              : '当前筛选条件下没有饭票 Key。'}
          </div>
        ) : (
          <div className="table-wrap taco-key-table-wrap" ref={keyTableWrapRef}>
            <table className="table taco-key-table">
              <thead>
                <tr>
                  <th>备注 / 状态</th>
                  <th>饭票 Key</th>
                  <th>4C (Carbon)</th>
                  <th>4N (Neon)</th>
                  <th>4He / 4H</th>
                  <th>WorkBuddy</th>
                  <th>到期 / 并发</th>
                  <th className="taco-sticky-actions-col" style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredKeys.map((k) => {
                  const boundLabel = k.boundAccountId ? accountLabelById[k.boundAccountId] : null;
                  const wbAllowedCount =
                    k.allowedModels.length === 0 || k.allowedModels.includes('wb:*')
                      ? Math.max(1, wbModels.length)
                      : k.allowedModels.filter((m) => !knownGeminiSet.has(m)).length;
                  const extraAllowedCount =
                    k.allowedModels.length === 0
                      ? EXTRA_MODELS.length
                      : k.allowedModels.filter((m) => knownGeminiSet.has(m) && !HERO_MODELS.some((h) => h.upstream === m)).length;
                  const allow4He =
                    (k.allowedModels.length === 0 || k.allowedModels.includes('gemini-helium')) &&
                    !(k.modelLimits?.['gemini-helium']?.dailyRequests === 0 || k.modelLimits?.['gemini-helium']?.totalRequests === 0);
                  const allow4H =
                    (k.allowedModels.length === 0 || k.allowedModels.includes('gemini-4-hydrogen')) &&
                    !(k.modelLimits?.['gemini-4-hydrogen']?.dailyRequests === 0 || k.modelLimits?.['gemini-4-hydrogen']?.totalRequests === 0);

                  return (
                    <tr key={k.id} className={!k.enabled || k.expired ? 'taco-row-dim' : ''}>
                      <td>
                        <div className="taco-key-name-col">
                          <div className="taco-key-title" title={k.name}>
                            {k.name}
                          </div>
                          {k.note && (
                            <div className="taco-key-note" title={k.note}>
                              {k.note}
                            </div>
                          )}
                          <div className="row-actions" style={{ marginTop: 4, gap: 4 }}>
                            <button
                              type="button"
                              className={`badge taco-member-badge-btn ${k.memberType === 'LOTTERY' ? 'badge-warn' : 'badge-info'}`}
                              title="点击切换 长期常驻 / 临时抽奖"
                              onClick={async () => {
                                if (!window.gatewayApi.updateShareKey) return;
                                const nextType: ShareKeyMemberType = k.memberType === 'REGULAR' ? 'LOTTERY' : 'REGULAR';
                                try {
                                  setSnapshot(await window.gatewayApi.updateShareKey(k.id, { memberType: nextType }));
                                  showToast(`已将「${k.name}」切换为${nextType === 'REGULAR' ? '长期常驻' : '临时抽奖'}`);
                                } catch (err: any) {
                                  showToast(`切换失败：${err?.message || String(err)}`);
                                }
                              }}
                            >
                              {k.memberType === 'LOTTERY' ? '抽奖' : '常驻'}
                            </button>
                            {k.parentKeyId && <span className="badge badge-warn">分享孙Key</span>}
                            {!k.enabled ? (
                              <span className="badge badge-muted">已停用</span>
                            ) : k.expired ? (
                              <span className="badge badge-danger">已过期</span>
                            ) : (
                              <span className="badge badge-success">生效中</span>
                            )}
                            {k.allowSubShare && <span className="badge badge-muted">可分孙Key</span>}
                            {wbAllowedCount > 0 && <span className="badge badge-info" title={`含 ${wbAllowedCount} 个 WorkBuddy 模型`}>WB</span>}
                            {boundLabel && <span className="badge badge-muted" title="绑定指定账号">{boundLabel}</span>}
                          </div>
                        </div>
                      </td>

                      <td>
                        <div
                          className="taco-key-code"
                          onClick={() => copy(k.key, `「${k.name}」的 Key`)}
                          title="点击复制完整 Key"
                        >
                          {fmtKeyShort(k.key)}
                        </div>
                        <div className="row-actions" style={{ gap: 8, marginTop: 3 }}>
                          <button
                            type="button"
                            className="taco-link-btn"
                            style={{ marginTop: 0 }}
                            onClick={() => copyGuestPortalLink(k)}
                            title="一键复制此成员专属的实时余额网页链接，发给对方打开即可实时查看余量"
                          >
                            复制余量链接
                          </button>
                          <button
                            type="button"
                            className="taco-link-btn"
                            style={{ marginTop: 0, opacity: 0.85 }}
                            onClick={() => openGuestPortalForKey(k)}
                          >
                            打开 ↗
                          </button>
                        </div>
                      </td>

                      <td>
                        <ModelMiniCell k={k} upstream="gemini-4-carbon" gateRule={modelGates['gemini-4-carbon']} />
                      </td>
                      <td>
                        <ModelMiniCell k={k} upstream="gemini-4-neon" gateRule={modelGates['gemini-4-neon']} />
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {allow4He && (
                            <ModelMiniCell
                              k={k}
                              upstream="gemini-helium"
                              label="4He"
                              gateRule={modelGates['gemini-helium']}
                            />
                          )}
                          {allow4H && (
                            <ModelMiniCell
                              k={k}
                              upstream="gemini-4-hydrogen"
                              label="4H"
                              gateRule={modelGates['gemini-4-hydrogen']}
                            />
                          )}
                          {!allow4He && !allow4H && (
                            <span style={{ color: 'var(--text-secondary)', opacity: 0.55 }}>—</span>
                          )}
                        </div>
                        {extraAllowedCount > 0 && (
                          <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                            {k.allowedModels.length === 0 ? '+全部模型' : `+${extraAllowedCount} 其他`}
                          </div>
                        )}
                      </td>
                      <td>
                        <ModelMiniCell k={k} upstream="wb:*" gateRule={modelGates['wb:*']} />
                        {k.allowedModels.length > 0 && !k.allowedModels.includes('wb:*') && wbAllowedCount > 0 && (
                          <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 2 }}>
                            限定 {wbAllowedCount} 个 WB 模型
                          </div>
                        )}
                      </td>

                      <td>
                        <div style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
                          {k.expiresAt ? fmtBjtDateHour(k.expiresAt) : '长期 · 16:00 刷新'}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                          {k.expiresAt ? `${fmtRemainingTime(k.expiresAt)} · ` : ''}
                          并发 {k.inFlight}/{k.maxConcurrency > 0 ? k.maxConcurrency : '∞'}
                          {k.dailyTokens >= 0 ? ` · ${fmtTokens(k.todayTokens)}/${fmtTokens(k.dailyTokens)}` : ''}
                        </div>
                      </td>

                      <td className="taco-sticky-actions-col" style={{ textAlign: 'right' }}>
                        <div className="row-actions taco-key-actions" style={{ justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                          <button
                            className="btn btn-sm btn-primary"
                            onClick={() =>
                              copy(buildShareCopyText(k, activePublicUrl, baseUrl, modelAliases), `「${k.name}」接入文案`)
                            }
                          >
                            复制文案
                          </button>
                          <button className="btn btn-sm" onClick={() => handleOpenLogsModal(k)}>
                            日志({k.logCount ?? 0})
                          </button>
                          <button className="btn btn-sm" onClick={() => onEditKey(k)}>
                            编辑
                          </button>
                          <button
                            className="btn btn-sm"
                            onClick={async () => {
                              if (!window.gatewayApi.updateShareKey) return;
                              setSnapshot(await window.gatewayApi.updateShareKey(k.id, { enabled: !k.enabled }));
                            }}
                          >
                            {k.enabled ? '停用' : '启用'}
                          </button>
                          <button
                            className="btn btn-sm btn-danger-ghost"
                            onClick={() => setConfirmDeleteKey(k)}
                          >
                            删
                          </button>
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

      {logsModal && (
        <div className="modal-backdrop" onClick={() => setLogsModal(null)}>
          <div className="modal taco-edit-modal" onClick={(e) => e.stopPropagation()}>
            <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
              <div>
                <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <FileText size={17} style={{ color: 'var(--accent)' }} />
                  {logsModal.key.name} · 最近请求日志
                </h3>
                <div className="page-desc" style={{ marginTop: 2 }}>
                  并发 {logsModal.key.inFlight}/{logsModal.key.maxConcurrency > 0 ? logsModal.key.maxConcurrency : '不限'} · 共 {logsModal.logs.length} 条记录
                </div>
              </div>
              <div className="row-actions">
                <button className="btn btn-sm" onClick={() => openGuestPortalForKey(logsModal.key)}>
                  <ExternalLink size={12} /> 访客视角
                </button>
                <button className="btn btn-sm" onClick={() => handleOpenLogsModal(logsModal.key)}>
                  <RefreshCw size={12} /> 刷新
                </button>
              </div>
            </div>

            {logsModal.loading ? (
              <div className="empty-state">加载中…</div>
            ) : logsModal.logs.length === 0 ? (
              <div className="empty-state">该饭票暂无调用记录</div>
            ) : (
              <div className="table-wrap" style={{ maxHeight: 420 }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>时间 (BJT)</th>
                      <th>模型</th>
                      <th>状态</th>
                      <th>Token (入/出)</th>
                      <th>耗时</th>
                      <th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsModal.logs.map((item) => (
                      <tr key={item.id}>
                        <td style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>{fmtBjtShort(item.startedAt)}</td>
                        <td style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>{item.model}</td>
                        <td>
                          <span
                            className={`badge ${
                              item.status === 'SUCCESS'
                                ? 'badge-success'
                                : item.status === 'ACTIVE'
                                  ? 'badge-info'
                                  : 'badge-danger'
                            }`}
                          >
                            {item.status === 'ACTIVE' ? '进行中' : item.httpStatus}
                          </span>
                        </td>
                        <td style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>
                          {item.inputTokens != null || item.outputTokens != null
                            ? `${fmtTokens(item.inputTokens || 0)} / ${fmtTokens(item.outputTokens || 0)}`
                            : fmtTokens(item.totalTokens)}
                        </td>
                        <td style={{ fontFamily: 'Consolas, monospace', fontSize: 12 }}>{fmtDur(item.durationMs)}</td>
                        <td
                          title={item.note}
                          style={{
                            maxWidth: 200,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            color: item.status === 'SUCCESS' ? 'var(--text-secondary)' : 'var(--danger)',
                            fontSize: 12,
                          }}
                        >
                          {item.note}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn btn-primary" onClick={() => setLogsModal(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {confirmDeleteKey && (
        <div className="modal-backdrop" onClick={() => setConfirmDeleteKey(null)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>删除饭票 Key？</h3>
            <p className="page-desc" style={{ marginBottom: 16 }}>
              确定删除 <strong>{confirmDeleteKey.name}</strong> 吗？删除后对方将立即无法再通过此 Key 调用接口。
            </p>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setConfirmDeleteKey(null)}>取消</button>
              <button
                className="btn btn-danger"
                onClick={async () => {
                  if (!window.gatewayApi.deleteShareKey) return;
                  setSnapshot(await window.gatewayApi.deleteShareKey(confirmDeleteKey.id));
                  setConfirmDeleteKey(null);
                  showToast(`已删除「${confirmDeleteKey.name}」`);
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
