/**
 * 模块职责：模型目录与每日额度 Tab 页，支持实时太平洋时间重置倒计时、本周期/上一周期与全池/单账号切换、
 *          各模型请求次数与 Token 额度展示、配额上限 JSON 导入导出、恢复默认及自定义上限编辑弹窗。
 * 核心导出：ModelsTab
 */

import React, { useEffect, useState } from 'react';
import { Copy, Download, RotateCcw, SlidersHorizontal, Upload } from 'lucide-react';
import { AccountTier, DashboardSnapshot, ModelQuotaSummary } from '../../shared/types';
import {
  compactTokens,
  compareUiModelOrder,
  DASHBOARD_PREVIEW_MODELS,
  formatLivePacificCycle,
  getErrorMessage,
  PRESET_MIN_TIER_BY_UPSTREAM,
  SHORT_TAG_BY_UPSTREAM,
} from '../utils/formatters';

export interface ModelsTabProps {
  snapshot: DashboardSnapshot;
  setSnapshot: (next: DashboardSnapshot) => void;
  copy: (text: string, label: string) => Promise<void>;
  showToast: (msg: string) => void;
}

interface EditCapModalState {
  upstreamModel: string;
  displayId: string;
  tier: AccountTier;
  maxRequests: string;
  maxTokens: string;
}

export function ModelsTab({ snapshot, setSnapshot, copy, showToast }: ModelsTabProps) {
  const [quotaPeriod, setQuotaPeriod] = useState<'CURRENT' | 'PREVIOUS'>('CURRENT');
  const [quotaScope, setQuotaScope] = useState<string>('ALL');
  const [previousQuotas, setPreviousQuotas] = useState<ModelQuotaSummary[]>([]);
  const [livePacific, setLivePacific] = useState(() => formatLivePacificCycle(new Date()));
  const [quotaImportOpen, setQuotaImportOpen] = useState(false);
  const [quotaImportText, setQuotaImportText] = useState('');
  const [editCapModal, setEditCapModal] = useState<EditCapModalState | null>(null);

  useEffect(() => {
    if (quotaPeriod === 'PREVIOUS') {
      void window.gatewayApi.getQuotaSummaries('PREVIOUS').then(setPreviousQuotas);
    }
  }, [quotaPeriod, snapshot]);

  useEffect(() => {
    let lastDayKey = formatLivePacificCycle(new Date()).key;
    const timer = setInterval(() => {
      const next = formatLivePacificCycle(new Date());
      setLivePacific(next);
      if (next.key !== lastDayKey) {
        lastDayKey = next.key;
        void window.gatewayApi.getSnapshot().then(setSnapshot).catch(() => {});
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [setSnapshot]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setQuotaImportOpen(false);
      setEditCapModal(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const activeQuotas = quotaPeriod === 'PREVIOUS' ? previousQuotas : snapshot.quotaSummaries;
  const signedInAccounts = snapshot.accounts.filter((a) => a.signedIn);
  const catalogByUpstream = new Map(snapshot.catalogModels.map((m) => [m.model.name, m]));

  for (const preset of DASHBOARD_PREVIEW_MODELS) {
    if (!catalogByUpstream.has(preset.upstream)) {
      catalogByUpstream.set(preset.upstream, {
        id: snapshot.config.publicAccess?.modelAliases?.[preset.upstream]?.trim() || preset.id,
        accountIds: [],
        requiresTier: preset.minimumTier,
        effectiveThinkingLevels: preset.thinkingLevels,
        model: {
          name: preset.upstream,
          displayName: preset.upstream,
          outputLimit: null,
          continuationLimit: null,
          minimumTier: preset.minimumTier,
          thinkingLevels: preset.thinkingLevels,
        },
      });
    }
  }

  const orderedCatalogModels = [...catalogByUpstream.values()].sort((a, b) =>
    compareUiModelOrder(a.model.name, b.model.name),
  );

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">模型目录与每日额度</h1>
          <p className="page-desc" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {quotaPeriod === 'PREVIOUS' ? '上一周期（太平洋时间昨日 · 已结束）' : livePacific.text}
          </p>
        </div>
        <div className="row-actions">
          <button
            className="btn btn-sm"
            onClick={async () => {
              const json = await window.gatewayApi.exportQuotaJson();
              await copy(json, '配额上限 JSON');
            }}
          >
            <Download size={13} /> 导出 JSON
          </button>
          <button
            className="btn btn-sm"
            onClick={() => {
              setQuotaImportText('');
              setQuotaImportOpen(true);
            }}
          >
            <Upload size={13} /> 导入 JSON
          </button>
          <button
            className="btn btn-sm"
            onClick={async () => {
              const next = await window.gatewayApi.resetQuotaCaps();
              setSnapshot(next);
              showToast('已恢复全部内置默认配额上限');
            }}
          >
            <RotateCcw size={13} /> 恢复默认
          </button>
        </div>
      </div>

      <div className="card" style={{ padding: '14px 18px' }}>
        <div className="row-actions" style={{ justifyContent: 'space-between' }}>
          <div className="row-actions">
            <button
              className={`btn btn-sm ${quotaPeriod === 'CURRENT' ? 'btn-primary' : ''}`}
              onClick={() => setQuotaPeriod('CURRENT')}
            >
              本周期
            </button>
            <button
              className={`btn btn-sm ${quotaPeriod === 'PREVIOUS' ? 'btn-primary' : ''}`}
              onClick={() => setQuotaPeriod('PREVIOUS')}
            >
              上一周期
            </button>
          </div>

          <div className="row-actions">
            <span className="stat-label">统计视角：</span>
            <select
              className="select"
              style={{ width: 190, padding: '5px 10px' }}
              value={quotaScope}
              onChange={(e) => setQuotaScope(e.target.value)}
            >
              <option value="ALL">全池汇总 ({signedInAccounts.length} 账号)</option>
              {signedInAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.label} ({acc.tier === 'UNKNOWN' ? 'Free' : acc.tier})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div className="quota-grid">
        {orderedCatalogModels.map((item) => {
          const q = activeQuotas.find((s) => s.upstreamModel === item.model.name);
          const scopedAcc = quotaScope !== 'ALL' ? q?.byAccount.find((a) => a.accountId === quotaScope) : null;
          const shortTag = SHORT_TAG_BY_UPSTREAM[item.model.name] ?? null;
          const effectiveMinTier = item.model.minimumTier ?? PRESET_MIN_TIER_BY_UPSTREAM[item.model.name] ?? null;

          const calls = scopedAcc ? scopedAcc.calls : (q?.totalCalls ?? 0);
          const capReq = scopedAcc ? scopedAcc.capRequests : (q?.totalCapRequests ?? -1);
          const isRestricted = scopedAcc
            ? scopedAcc.restricted
            : Boolean(q && q.restrictedAccounts > 0 && q.restrictedAccounts >= Math.max(1, q.eligibleAccounts));
          const remReq = scopedAcc
            ? scopedAcc.restricted
              ? 0
              : capReq < 0
                ? -1
                : Math.max(0, capReq - calls)
            : (q?.totalRemainingRequests ?? -1);
          const reqRatio =
            capReq > 0
              ? remReq >= 0
                ? Math.min(1, Math.max(0, (capReq - remReq) / capReq))
                : Math.min(1, calls / capReq)
              : 0;
          const reqTone =
            capReq === 0
              ? 'muted'
              : isRestricted || (capReq > 0 && remReq === 0)
                ? 'danger'
                : reqRatio >= 0.8
                  ? 'warn'
                  : 'ok';

          const tokens = scopedAcc ? scopedAcc.tokens : (q?.totalTokens ?? 0);
          const capTok = scopedAcc ? scopedAcc.capTokens : (q?.totalCapTokens ?? -1);
          const remTok = scopedAcc
            ? scopedAcc.restricted
              ? 0
              : capTok < 0
                ? -1
                : Math.max(0, capTok - tokens)
            : (q?.totalRemainingTokens ?? -1);
          const tokRatio =
            capTok > 0
              ? remTok >= 0
                ? Math.min(1, Math.max(0, (capTok - remTok) / capTok))
                : Math.min(1, tokens / capTok)
              : 0;
          const tokTone =
            isRestricted || tokRatio >= 0.95 ? 'danger' : tokRatio >= 0.8 ? 'warn' : 'ok';
          const partialRestricted =
            !scopedAcc && Boolean(q && q.restrictedAccounts > 0 && q.restrictedAccounts < q.eligibleAccounts);
          const isRetired = item.model.name === 'gemini-4-argon' && capReq === 0 && capTok === 0;

          return (
            <div className="quota-card" key={item.id}>
              <div className="quota-card-top">
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
                    {shortTag && <span className="quota-short-tag">{shortTag}</span>}
                    <div className="quota-model-name" title={item.id}>{item.id}</div>
                  </div>
                  <div className="row-actions" style={{ marginTop: 6 }}>
                    {isRetired ? (
                      <span className="badge badge-danger">不可用</span>
                    ) : (
                      <>
                        {effectiveMinTier ? (
                          <span className="badge badge-info">{effectiveMinTier}</span>
                        ) : (
                          <span className="badge badge-muted">全部等级</span>
                        )}
                        {isRestricted && <span className="badge badge-danger">已受限</span>}
                        {partialRestricted && q && (
                          <span className="badge badge-warn">
                            {q.restrictedAccounts}/{q.eligibleAccounts} 号受限
                          </span>
                        )}
                        {!isRestricted && item.requiresTier && (
                          <span className="badge badge-warn">需 {item.requiresTier}</span>
                        )}
                      </>
                    )}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div
                    className={`quota-big-ratio ${reqTone === 'muted' ? '' : reqTone}`}
                    style={reqTone === 'muted' ? { color: 'var(--text-secondary)' } : undefined}
                  >
                    {capReq >= 0 ? `${remReq}/${capReq}` : `${calls}/未知`}
                  </div>
                  <div className="stat-label" style={{ marginTop: 2 }}>剩余 / 总额</div>
                </div>
              </div>

              <div>
                <div className="quota-metric-row" style={{ marginBottom: 5 }}>
                  <span>请求次数</span>
                  <span>已用 {calls} 次{capReq >= 0 ? ` · 剩余 ${remReq} 次` : ''}</span>
                </div>
                <div className="quota-bar-track">
                  <div
                    className={`quota-bar-fill ${reqTone === 'muted' ? 'ok' : reqTone}`}
                    style={{ width: capReq > 0 ? `${Math.max(0, Math.min(100, (remReq / capReq) * 100))}%` : '0%' }}
                  />
                </div>
              </div>

              <div>
                <div className="quota-metric-row" style={{ marginBottom: 5 }}>
                  <span>Token 额度</span>
                  <span>
                    {capTok >= 0
                      ? `${compactTokens(remTok)} / ${compactTokens(capTok)}`
                      : `已用 ${compactTokens(tokens)}`}
                  </span>
                </div>
                <div className="quota-bar-track thin">
                  <div
                    className={`quota-bar-fill ${tokTone}`}
                    style={{ width: capTok > 0 ? `${Math.max(0, Math.min(100, (remTok / capTok) * 100))}%` : '0%' }}
                  />
                </div>
              </div>

              {quotaScope === 'ALL' && q && q.byAccount.length > 0 && (
                <div className="row-actions">
                  {q.byAccount.map((accStat) => {
                    const accRem = accStat.capRequests < 0 ? -1 : Math.max(0, accStat.capRequests - accStat.calls);
                    return (
                      <span
                        key={accStat.accountId}
                        className={`badge ${accStat.restricted ? 'badge-danger' : 'badge-muted'}`}
                      >
                        {accStat.accountLabel}: {accStat.capRequests >= 0 ? `${accRem}/${accStat.capRequests}` : `${accStat.calls}次`}
                      </span>
                    );
                  })}
                </div>
              )}

              <div className="row-actions" style={{ justifyContent: 'space-between', marginTop: 'auto', paddingTop: 4 }}>
                <span style={{ fontSize: 11, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '52%' }}>
                  {item.effectiveThinkingLevels.length > 0
                    ? item.effectiveThinkingLevels.map((l) => `-${l.toLowerCase()}`).join(' ')
                    : '标准模式'}
                </span>
                <div className="row-actions">
                  <button className="btn btn-sm" onClick={() => copy(item.id, '模型 ID')}>
                    <Copy size={12} /> 复制
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      const defaultTier: AccountTier =
                        scopedAcc && (scopedAcc.tier === 'PRO' || scopedAcc.tier === 'ULTRA')
                          ? scopedAcc.tier
                          : effectiveMinTier ?? 'FREE';
                      setEditCapModal({
                        upstreamModel: item.model.name,
                        displayId: item.id,
                        tier: defaultTier,
                        maxRequests: capReq >= 0 ? String(capReq) : '',
                        maxTokens: capTok >= 0 ? String(capTok) : '',
                      });
                    }}
                  >
                    <SlidersHorizontal size={12} /> 改上限
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {quotaImportOpen && (
        <div className="modal-backdrop" onClick={() => setQuotaImportOpen(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>导入配额上限 JSON</h3>
            <p className="page-desc" style={{ marginBottom: 12 }}>
              粘贴按账号等级（FREE / PRO / ULTRA）分组的配额 JSON（可先点击「导出 JSON」查看标准格式）。
            </p>
            <textarea
              className="textarea"
              placeholder='{"PRO": {"gemini-4-neon": {"maxRequests": 50, "maxTokens": 15000000}}}'
              value={quotaImportText}
              onChange={(e) => setQuotaImportText(e.target.value)}
            />
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn" onClick={() => setQuotaImportOpen(false)}>取消</button>
              <button
                className="btn btn-primary"
                disabled={!quotaImportText.trim()}
                onClick={async () => {
                  try {
                    const res = await window.gatewayApi.importQuotaJson(quotaImportText);
                    setSnapshot(res.snapshot);
                    setQuotaImportOpen(false);
                    showToast(`已导入 ${res.count} 条配额上限`);
                  } catch (err) {
                    showToast(`导入失败：${getErrorMessage(err)}`);
                  }
                }}
              >
                确认导入
              </button>
            </div>
          </div>
        </div>
      )}

      {editCapModal && (
        <div className="modal-backdrop" onClick={() => setEditCapModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>自定义每日配额上限 — {editCapModal.displayId}</h3>
            <div className="setting-row">
              <div>
                <strong>账号等级</strong>
                <div className="page-desc">按账号等级分别设置单账号每日上限</div>
              </div>
              <select
                className="select"
                style={{ width: 140 }}
                value={editCapModal.tier}
                onChange={(e) => setEditCapModal({ ...editCapModal, tier: e.target.value as AccountTier })}
              >
                <option value="FREE">Free</option>
                <option value="PRO">Pro</option>
                <option value="ULTRA">Ultra</option>
              </select>
            </div>
            <div className="setting-row">
              <div>
                <strong>每日最大请求次数</strong>
                <div className="page-desc">留空或填 -1 表示未知，0 表示不可用</div>
              </div>
              <input
                type="number"
                className="input"
                style={{ width: 140 }}
                value={editCapModal.maxRequests}
                onChange={(e) => setEditCapModal({ ...editCapModal, maxRequests: e.target.value })}
              />
            </div>
            <div className="setting-row">
              <div>
                <strong>每日最大 Token 上限</strong>
                <div className="page-desc">例如 15000000 表示 15M，留空或填 -1 表示未知</div>
              </div>
              <input
                type="number"
                className="input"
                style={{ width: 160 }}
                value={editCapModal.maxTokens}
                onChange={(e) => setEditCapModal({ ...editCapModal, maxTokens: e.target.value })}
              />
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn" onClick={() => setEditCapModal(null)}>取消</button>
              <button
                className="btn btn-primary"
                onClick={async () => {
                  const mr = editCapModal.maxRequests.trim() === '' ? -1 : Number(editCapModal.maxRequests);
                  const mt = editCapModal.maxTokens.trim() === '' ? -1 : Number(editCapModal.maxTokens);
                  const next = await window.gatewayApi.setQuotaCap(editCapModal.tier, editCapModal.upstreamModel, {
                    maxRequests: Number.isFinite(mr) ? mr : -1,
                    maxTokens: Number.isFinite(mt) ? mt : -1,
                  });
                  setSnapshot(next);
                  setEditCapModal(null);
                  showToast('已保存自定义配额上限');
                }}
              >
                保存上限
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
