/**
 * 模块职责：编辑单张分饭 Key 的完整配置弹窗，支持修改备注、周期与到期时间、并发/RPM/Token 上限、
 *          绑定上游账号、逐模型授权与日次数限额，以及快捷清零今日用量与重生成 Key。
 * 核心导出：EditKeyModal
 */

import React, { useState } from 'react';
import { RefreshCw, RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  Account,
  DashboardSnapshot,
  ModelLimitRule,
  ShareKeyMemberType,
  ShareKeyResetMode,
} from '../../shared/types';
import { getErrorMessage } from '../utils/formatters';
import {
  ALL_MODELS,
  EditModalState,
  parseIntLimit,
  parseWanToTokens,
} from './shareHelpers';

export interface EditKeyModalProps {
  editModal: EditModalState | null;
  setEditModal: React.Dispatch<React.SetStateAction<EditModalState | null>>;
  accounts: Account[];
  wbModelIds: string[];
  setSnapshot: (s: DashboardSnapshot) => void;
  showToast: (msg: string) => void;
}

export function EditKeyModal({
  editModal,
  setEditModal,
  accounts,
  wbModelIds,
  setSnapshot,
  showToast,
}: EditKeyModalProps) {
  const [savingEdit, setSavingEdit] = useState(false);

  if (!editModal) return null;

  const handleSaveEdit = async () => {
    if (!window.gatewayApi.updateShareKey) return;
    const modelLimits: Record<string, Partial<ModelLimitRule>> = {};
    for (const [m, raw] of Object.entries(editModal.modelQuotas)) {
      const qty = parseIntLimit(raw);
      if (qty >= 0) {
        modelLimits[m] = { dailyRequests: qty, totalRequests: -1, dailyTokens: -1, totalTokens: -1 };
      }
    }
    const expiresAt = editModal.expiresAtStr ? Date.parse(editModal.expiresAtStr) : null;
    setSavingEdit(true);
    try {
      const next = await window.gatewayApi.updateShareKey(editModal.id, {
        name: editModal.name.trim(),
        note: editModal.note.trim(),
        enabled: editModal.enabled,
        memberType: editModal.memberType,
        cycleReset: editModal.cycleReset,
        expiresAt: expiresAt && Number.isFinite(expiresAt) ? expiresAt : null,
        maxConcurrency: parseIntLimit(editModal.maxConcurrency),
        boundAccountId: editModal.boundAccountId || null,
        dailyRequests: parseIntLimit(editModal.dailyRequests),
        totalRequests: parseIntLimit(editModal.totalRequests),
        dailyTokens: parseWanToTokens(editModal.dailyTokensWan),
        totalTokens: parseWanToTokens(editModal.totalTokensWan),
        rpmLimit: parseIntLimit(editModal.rpmLimit),
        refundOnUpstreamError: false,
        allowSubShare: editModal.allowSubShare,
        allowedModels: editModal.allowAllModels ? [] : editModal.allowedModels,
        modelLimits,
      });
      setSnapshot(next);
      setEditModal(null);
      showToast('已保存饭票配置');
    } catch (err) {
      showToast(`保存失败：${getErrorMessage(err)}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const geminiSet = new Set<string>(ALL_MODELS.map((x) => x.upstream));
  const extraWbIds = [
    ...new Set([
      ...wbModelIds,
      ...editModal.allowedModels.filter((x) => !geminiSet.has(x)),
      ...Object.keys(editModal.modelQuotas).filter((x) => !geminiSet.has(x)),
    ]),
  ];

  return (
    <div className="modal-backdrop" onClick={() => !savingEdit && setEditModal(null)}>
      <div className="modal taco-edit-modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
          <SlidersHorizontal size={17} style={{ color: 'var(--accent)' }} />
          编辑饭票 — {editModal.name}
        </h3>

        <div className="grid-2" style={{ marginBottom: 10 }}>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>备注 / 使用人 *</div>
            <input
              type="text"
              className="input"
              value={editModal.name}
              onChange={(e) => setEditModal({ ...editModal, name: e.target.value })}
            />
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>附加说明</div>
            <input
              type="text"
              className="input"
              value={editModal.note}
              onChange={(e) => setEditModal({ ...editModal, note: e.target.value })}
            />
          </div>
        </div>

        <div className="grid-3-taco" style={{ marginBottom: 10 }}>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>刷新规则</div>
            <select
              className="select"
              value={editModal.cycleReset}
              onChange={(e) => setEditModal({ ...editModal, cycleReset: e.target.value as ShareKeyResetMode })}
            >
              <option value="DAILY_1600">每日 16:00 刷新</option>
              <option value="ONE_CYCLE">单周期有效</option>
              <option value="NEVER">按累计上限</option>
            </select>
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>到期时间（留空永不过期）</div>
            <input
              type="datetime-local"
              className="input"
              value={editModal.expiresAtStr}
              onChange={(e) => setEditModal({ ...editModal, expiresAtStr: e.target.value })}
            />
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>单 Key 并发上限</div>
            <input
              type="number"
              min={1}
              className="input"
              placeholder="留空不限"
              value={editModal.maxConcurrency}
              onChange={(e) => setEditModal({ ...editModal, maxConcurrency: e.target.value })}
            />
          </div>
        </div>

        <div className="grid-3-taco" style={{ marginBottom: 10 }}>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>人员分类</div>
            <select
              className="select"
              value={editModal.memberType}
              onChange={(e) => setEditModal({ ...editModal, memberType: e.target.value as ShareKeyMemberType })}
            >
              <option value="REGULAR">长期常驻</option>
              <option value="LOTTERY">临时抽奖</option>
            </select>
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>绑定上游账号</div>
            <select
              className="select"
              value={editModal.boundAccountId}
              onChange={(e) => setEditModal({ ...editModal, boundAccountId: e.target.value })}
            >
              <option value="">全账号池自动调度</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label} ({a.tier === 'UNKNOWN' ? 'FREE' : a.tier})
                </option>
              ))}
            </select>
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>每分钟限速 RPM（留空不限）</div>
            <input
              type="number"
              min={1}
              className="input"
              value={editModal.rpmLimit}
              onChange={(e) => setEditModal({ ...editModal, rpmLimit: e.target.value })}
            />
          </div>
        </div>

        <div className="grid-4" style={{ gap: 8, marginBottom: 12 }}>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>全局日次</div>
            <input
              type="number"
              min={0}
              className="input"
              placeholder="不限"
              value={editModal.dailyRequests}
              onChange={(e) => setEditModal({ ...editModal, dailyRequests: e.target.value })}
            />
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>全局总次</div>
            <input
              type="number"
              min={0}
              className="input"
              placeholder="不限"
              value={editModal.totalRequests}
              onChange={(e) => setEditModal({ ...editModal, totalRequests: e.target.value })}
            />
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>日万Token</div>
            <input
              type="number"
              min={0}
              className="input"
              placeholder="不限"
              value={editModal.dailyTokensWan}
              onChange={(e) => setEditModal({ ...editModal, dailyTokensWan: e.target.value })}
            />
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 4 }}>总万Token</div>
            <input
              type="number"
              min={0}
              className="input"
              placeholder="不限"
              value={editModal.totalTokensWan}
              onChange={(e) => setEditModal({ ...editModal, totalTokensWan: e.target.value })}
            />
          </div>
        </div>

        <div className="taco-section-box" style={{ marginBottom: 12 }}>
          <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
            <strong style={{ fontSize: 13 }}>模型授权与单模型日次数上限</strong>
            <label className="taco-check-inline">
              <input
                type="checkbox"
                checked={editModal.allowAllModels}
                onChange={(e) => setEditModal({ ...editModal, allowAllModels: e.target.checked })}
              />
              允许全部可用模型
            </label>
          </div>
          <div className="taco-extra-model-grid">
            {ALL_MODELS.map((m) => {
              const selected = editModal.allowAllModels || editModal.allowedModels.includes(m.upstream);
              return (
                <div className={`taco-extra-item ${selected ? 'is-selected' : ''}`} key={m.upstream}>
                  <label className="taco-check-inline" style={{ color: 'var(--text)' }}>
                    <input
                      type="checkbox"
                      disabled={editModal.allowAllModels}
                      checked={selected}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...new Set([...editModal.allowedModels, m.upstream])]
                          : editModal.allowedModels.filter((x) => x !== m.upstream);
                        setEditModal({ ...editModal, allowedModels: next });
                      }}
                    />
                    <span>{m.short}</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    className="input taco-ml-input"
                    style={{ width: 64 }}
                    placeholder="日次"
                    value={editModal.modelQuotas[m.upstream] ?? ''}
                    onChange={(e) =>
                      setEditModal({
                        ...editModal,
                        modelQuotas: { ...editModal.modelQuotas, [m.upstream]: e.target.value },
                      })
                    }
                  />
                </div>
              );
            })}
          </div>

          {extraWbIds.length > 0 && (
            <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
              <div className="stat-label" style={{ marginBottom: 6 }}>WorkBuddy 模型授权与单模型日次数</div>
              <div className="taco-extra-model-grid">
                {extraWbIds.map((wid) => {
                  const selected = editModal.allowAllModels || editModal.allowedModels.includes(wid);
                  return (
                    <div className={`taco-extra-item ${selected ? 'is-selected' : ''}`} key={wid}>
                      <label className="taco-check-inline" style={{ color: 'var(--text)', minWidth: 0, overflow: 'hidden' }} title={wid}>
                        <input
                          type="checkbox"
                          disabled={editModal.allowAllModels}
                          checked={selected}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...new Set([...editModal.allowedModels, wid])]
                              : editModal.allowedModels.filter((x) => x !== wid);
                            setEditModal({ ...editModal, allowedModels: next });
                          }}
                        />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120 }}>
                          {wid}
                        </span>
                      </label>
                      <input
                        type="number"
                        min={0}
                        className="input taco-ml-input"
                        style={{ width: 60 }}
                        placeholder="日次"
                        value={editModal.modelQuotas[wid] ?? ''}
                        onChange={(e) =>
                          setEditModal({
                            ...editModal,
                            modelQuotas: { ...editModal.modelQuotas, [wid]: e.target.value },
                          })
                        }
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="row-actions" style={{ gap: 14, marginBottom: 14 }}>
          <span className="badge badge-warn">报错计次（已取消错退）</span>
          <label className="taco-check-inline">
            <input
              type="checkbox"
              checked={editModal.allowSubShare}
              onChange={(e) => setEditModal({ ...editModal, allowSubShare: e.target.checked })}
            />
            允许查余量页分临时孙 Key
          </label>
        </div>

        <div className="row-actions" style={{ justifyContent: 'space-between' }}>
          <div className="row-actions">
            <button
              className="btn btn-sm"
              onClick={async () => {
                if (!window.gatewayApi.resetShareKeyUsage) return;
                setSnapshot(await window.gatewayApi.resetShareKeyUsage(editModal.id, 'TODAY'));
                showToast('已清零该饭票今日用量');
              }}
            >
              <RotateCcw size={12} /> 清零今日
            </button>
            <button
              className="btn btn-sm"
              onClick={async () => {
                if (!window.gatewayApi.regenerateShareKey) return;
                setSnapshot(await window.gatewayApi.regenerateShareKey(editModal.id));
                showToast('已重新生成 Key，旧 Key 已失效');
              }}
            >
              <RefreshCw size={12} /> 换 Key
            </button>
          </div>
          <div className="row-actions">
            <button className="btn" disabled={savingEdit} onClick={() => setEditModal(null)}>
              取消
            </button>
            <button className="btn btn-primary" disabled={savingEdit} onClick={handleSaveEdit}>
              {savingEdit ? '保存中…' : '保存修改'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
