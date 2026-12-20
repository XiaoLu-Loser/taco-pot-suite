/**
 * 模块职责：快速发饭票（生成子 Key）表单面板，支持主力模型快捷预设、附加模型与 WorkBuddy 模型授权、
 *          指定上游账号绑定、并发/Token/RPM 限额及错误退次/孙 Key 分发开关。
 * 核心导出：QuickGenModal
 */

import React from 'react';
import { ChevronDown, ChevronRight, Plus, Sparkles } from 'lucide-react';
import { Account, ShareKeyMemberType, WorkBuddyModelInfo } from '../../shared/types';
import { EXTRA_MODELS, HERO_MODELS, QuickGenState } from './shareHelpers';

export interface QuickGenModalProps {
  quick: QuickGenState;
  setQuick: React.Dispatch<React.SetStateAction<QuickGenState>>;
  creating: boolean;
  accounts: Account[];
  accountLabelById: Record<string, string>;
  wbModels: WorkBuddyModelInfo[];
  nameInputRef: React.RefObject<HTMLInputElement | null>;
  onGenerate: () => Promise<void>;
}

export function QuickGenModal({
  quick,
  setQuick,
  creating,
  accounts,
  accountLabelById,
  wbModels,
  nameInputRef,
  onGenerate,
}: QuickGenModalProps) {
  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="card-title" style={{ marginBottom: 12 }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <Sparkles size={15} style={{ color: 'var(--accent)' }} />
          快速发饭票（生成子 Key）
        </span>
        <span style={{ fontSize: 12, color: 'var(--text-secondary)', fontWeight: 400 }}>
          热加载即刻生效 · 并发隔离 · 自动生成专属查余量链接
        </span>
      </div>

      <div className="taco-gen-top">
        <div>
          <div className="stat-label" style={{ marginBottom: 5 }}>备注 / 使用人（必填）</div>
          <input
            ref={nameInputRef}
            type="text"
            className="input"
            placeholder="例如：小明 / 临时4c-30"
            value={quick.name}
            onChange={(e) => setQuick({ ...quick, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void onGenerate();
            }}
          />
        </div>
        <div>
          <div className="stat-label" style={{ marginBottom: 5 }}>有效期 / 刷新方式</div>
          <select
            className="select"
            value={quick.expiryMode}
            onChange={(e) => {
              const nextMode = e.target.value as QuickGenState['expiryMode'];
              setQuick({
                ...quick,
                expiryMode: nextMode,
                memberType: nextMode === 'DAILY_1600' ? 'REGULAR' : 'LOTTERY',
              });
            }}
          >
            <option value="DAILY_1600">长期有效（每日 16:00 自动刷新额度）</option>
            <option value="ONE_CYCLE">仅本周期有效（16:00 到期不刷新）</option>
            <option value="1D">24 小时临时有效</option>
            <option value="7D">7 天有效（每日 16:00 刷新）</option>
            <option value="30D">30 天有效（每日 16:00 刷新）</option>
          </select>
        </div>
        <div>
          <div className="stat-label" style={{ marginBottom: 5 }}>人员分类</div>
          <select
            className="select"
            value={quick.memberType}
            onChange={(e) => setQuick({ ...quick, memberType: e.target.value as ShareKeyMemberType })}
          >
            <option value="REGULAR">长期常驻</option>
            <option value="LOTTERY">临时抽奖</option>
          </select>
        </div>
        <div>
          <div className="stat-label" style={{ marginBottom: 5 }}>单 Key 并发上限</div>
          <input
            type="number"
            min={1}
            className="input"
            placeholder="留空不限"
            value={quick.maxConcurrency}
            onChange={(e) => setQuick({ ...quick, maxConcurrency: e.target.value })}
          />
        </div>
      </div>

      <div className="row-actions" style={{ justifyContent: 'space-between', marginTop: 12, marginBottom: 8 }}>
        <div className="stat-label">勾选允许的主力模型与对应额度（次/周期）：</div>
        <label className="taco-check-inline">
          <input
            type="checkbox"
            checked={quick.allowAllModels}
            onChange={(e) => setQuick({ ...quick, allowAllModels: e.target.checked })}
          />
          开放全部可用模型（不限制具体模型）
        </label>
      </div>

      {!quick.allowAllModels && (
        <div className="taco-hero-model-grid">
          {HERO_MODELS.map((m) => {
            const checked = Boolean(quick.selectedModels[m.upstream]);
            const val = quick.modelQuotas[m.upstream] ?? String(m.defaultQty);
            return (
              <div
                key={m.upstream}
                className={`taco-hero-model-card ${checked ? 'is-selected' : ''}`}
              >
                <label className="taco-hero-model-head">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) =>
                      setQuick({
                        ...quick,
                        selectedModels: { ...quick.selectedModels, [m.upstream]: e.target.checked },
                      })
                    }
                  />
                  <strong>{m.title}</strong>
                  {m.upstream === 'wb:*' && (
                    <span
                      className={`badge ${wbModels.length > 0 ? 'badge-success' : 'badge-muted'}`}
                      style={{ marginLeft: 'auto', padding: '1px 6px', fontSize: 10 }}
                      title="勾选后开放全部 WorkBuddy 模型，共用此处设置的每日次数额度"
                    >
                      {wbModels.length > 0 ? `${wbModels.length}模型` : '全部WB'}
                    </span>
                  )}
                </label>
                <input
                  type="number"
                  min={0}
                  className="input"
                  style={{ marginTop: 8, padding: '7px 10px' }}
                  placeholder="留空不限"
                  value={val}
                  onFocus={() => {
                    if (!checked) {
                      setQuick({
                        ...quick,
                        selectedModels: { ...quick.selectedModels, [m.upstream]: true },
                      });
                    }
                  }}
                  onChange={(e) =>
                    setQuick({
                      ...quick,
                      selectedModels: { ...quick.selectedModels, [m.upstream]: true },
                      modelQuotas: { ...quick.modelQuotas, [m.upstream]: e.target.value },
                    })
                  }
                />
                <div className="taco-quick-pills">
                  {m.presets.map((p) => (
                    <button
                      type="button"
                      key={p}
                      className={`taco-qpill ${checked && val === String(p) ? 'active' : ''}`}
                      onClick={() =>
                        setQuick({
                          ...quick,
                          selectedModels: { ...quick.selectedModels, [m.upstream]: true },
                          modelQuotas: { ...quick.modelQuotas, [m.upstream]: String(p) },
                        })
                      }
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div style={{ marginTop: 10 }}>
        <button
          type="button"
          className="taco-collapse-btn"
          style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}
          onClick={() => setQuick({ ...quick, showMoreOptions: !quick.showMoreOptions })}
        >
          {quick.showMoreOptions ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span>
            更多模型（Flash / 3.1P{wbModels.length > 0 ? ` / WorkBuddy ${wbModels.length} 个` : ''}）· Token 上限 · 绑定指定账号
            {quick.boundAccountId && accountLabelById[quick.boundAccountId]
              ? ` · 已绑定：${accountLabelById[quick.boundAccountId]}`
              : ''}
          </span>
        </button>

        {quick.showMoreOptions && (
          <div className="taco-section-box" style={{ marginTop: 8 }}>
            {!quick.allowAllModels && (
              <div style={{ marginBottom: 10 }}>
                <div className="stat-label" style={{ marginBottom: 6 }}>附加模型勾选与每日次数（勾选后可填次数）</div>
                <div className="taco-extra-model-grid">
                  {EXTRA_MODELS.map((m) => {
                    const checked = Boolean(quick.selectedModels[m.upstream]);
                    return (
                      <div className={`taco-extra-item ${checked ? 'is-selected' : ''}`} key={m.upstream}>
                        <label className="taco-check-inline" style={{ color: 'var(--text)' }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setQuick({
                                ...quick,
                                selectedModels: { ...quick.selectedModels, [m.upstream]: e.target.checked },
                              })
                            }
                          />
                          <span>{m.short}</span>
                        </label>
                        <input
                          type="number"
                          min={0}
                          className="input taco-ml-input"
                          style={{ width: 64 }}
                          placeholder="次数"
                          value={quick.modelQuotas[m.upstream] ?? ''}
                          onChange={(e) =>
                            setQuick({
                              ...quick,
                              selectedModels: { ...quick.selectedModels, [m.upstream]: true },
                              modelQuotas: { ...quick.modelQuotas, [m.upstream]: e.target.value },
                            })
                          }
                        />
                      </div>
                    );
                  })}
                </div>

                {wbModels.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <div className="row-actions" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                      <div className="stat-label">WorkBuddy 模型授权与每日次数（{wbModels.length} 个已发现）</div>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: '2px 8px', fontSize: 11 }}
                        onClick={() => {
                          const allOn = wbModels.every((m) => quick.selectedModels[m.id]);
                          const nextSel = { ...quick.selectedModels };
                          for (const m of wbModels) nextSel[m.id] = !allOn;
                          setQuick({ ...quick, selectedModels: nextSel });
                        }}
                      >
                        {wbModels.every((m) => quick.selectedModels[m.id]) ? '取消全选 WB' : '全选 WorkBuddy'}
                      </button>
                    </div>
                    <div className="taco-extra-model-grid">
                      {wbModels.map((wm) => {
                        const checked = Boolean(quick.selectedModels[wm.id]);
                        return (
                          <div className={`taco-extra-item ${checked ? 'is-selected' : ''}`} key={wm.id}>
                            <label className="taco-check-inline" style={{ color: 'var(--text)', minWidth: 0, overflow: 'hidden' }} title={wm.id}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  setQuick({
                                    ...quick,
                                    selectedModels: { ...quick.selectedModels, [wm.id]: e.target.checked },
                                  })
                                }
                              />
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120 }}>
                                {wm.id}
                              </span>
                            </label>
                            <input
                              type="number"
                              min={0}
                              className="input taco-ml-input"
                              style={{ width: 60 }}
                              placeholder="不限"
                              value={quick.modelQuotas[wm.id] ?? ''}
                              onChange={(e) =>
                                setQuick({
                                  ...quick,
                                  selectedModels: { ...quick.selectedModels, [wm.id]: true },
                                  modelQuotas: { ...quick.modelQuotas, [wm.id]: e.target.value },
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
            )}

            <div className="grid-4" style={{ gap: 10 }}>
              <div>
                <div className="stat-label" style={{ marginBottom: 4 }}>指定上游账号</div>
                <select
                  className="select"
                  value={quick.boundAccountId}
                  onChange={(e) => setQuick({ ...quick, boundAccountId: e.target.value })}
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
                <div className="stat-label" style={{ marginBottom: 4 }}>全局每日总次数</div>
                <input
                  type="number"
                  min={0}
                  className="input"
                  placeholder="留空按单模型"
                  value={quick.dailyRequestsGlobal}
                  onChange={(e) => setQuick({ ...quick, dailyRequestsGlobal: e.target.value })}
                />
              </div>
              <div>
                <div className="stat-label" style={{ marginBottom: 4 }}>每日 Token (万)</div>
                <input
                  type="number"
                  min={0}
                  className="input"
                  placeholder="如 800 = 8M"
                  value={quick.dailyTokensWan}
                  onChange={(e) => setQuick({ ...quick, dailyTokensWan: e.target.value })}
                />
              </div>
              <div>
                <div className="stat-label" style={{ marginBottom: 4 }}>每分钟限速 RPM</div>
                <input
                  type="number"
                  min={1}
                  className="input"
                  placeholder="留空不限"
                  value={quick.rpmLimit}
                  onChange={(e) => setQuick({ ...quick, rpmLimit: e.target.value })}
                />
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="taco-gen-footer">
        <div className="row-actions" style={{ gap: 14 }}>
          <span className="badge badge-warn" title="所有进入上游转发的请求（含上游报错或客户端中断）均计入调用额度">
            报错计次（已取消错退）
          </span>
          <label className="taco-check-inline">
            <input
              type="checkbox"
              checked={quick.allowSubShare}
              onChange={(e) => setQuick({ ...quick, allowSubShare: e.target.checked })}
            />
            允许该 Key 在查余量页分临时孙 Key 给朋友
          </label>
        </div>
        <button
          className="btn btn-primary"
          disabled={creating}
          onClick={onGenerate}
        >
          <Plus size={15} /> {creating ? '生成中…' : '生成饭票 Key'}
        </button>
      </div>
    </div>
  );
}
