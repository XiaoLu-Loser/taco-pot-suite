/**
 * 模块职责：自定义对外模型名称映射（modelAliases）以及全模型流式抗截断（-抗截断）与假流式（-假流式）
 *          总开关/最大续写轮数配置面板，保存后即时生效于 /v1/models、/v1beta/models、查余量页与接入文案。
 * 核心导出：ModelAliasPanel, default (ModelAliasPanel)
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, Radio, RotateCcw, Save, ShieldCheck, Tag, X } from 'lucide-react';
import { DashboardSnapshot } from '../../shared/types';

interface AliasRowMeta {
  upstream: string;
  short: string;
  title: string;
  defaultId: string;
  group: 'CORE' | 'EXTRA' | 'WB' | 'CUSTOM';
}

const CORE_ALIAS_MODELS: AliasRowMeta[] = [
  { upstream: 'gemini-4-carbon', short: '4C', title: '4C · Carbon', defaultId: 'pg-gemini-4-carbon', group: 'CORE' },
  { upstream: 'gemini-4-neon', short: '4N', title: '4N · Neon', defaultId: 'pg-gemini-4-neon', group: 'CORE' },
  { upstream: 'gemini-helium', short: '4He', title: '4He · Helium', defaultId: 'pg-gemini-helium', group: 'CORE' },
  { upstream: 'gemini-4-hydrogen', short: '4H', title: '4H · Hydrogen', defaultId: 'pg-gemini-4-hydrogen', group: 'CORE' },
];

const EXTRA_ALIAS_MODELS: AliasRowMeta[] = [
  { upstream: 'gemini-3.8-flash', short: '3.8F', title: '3.8F · Flash', defaultId: 'pg-gemini-3.8-flash', group: 'EXTRA' },
  { upstream: 'gemini-3.6-flash', short: '3.6F', title: '3.6F · Flash', defaultId: 'pg-gemini-3.6-flash', group: 'EXTRA' },
  { upstream: 'gemini-3.1-pro-preview', short: '3.1P', title: '3.1P · Pro', defaultId: 'pg-gemini-3.1-pro-preview', group: 'EXTRA' },
  { upstream: 'gemini-3.5-flash-lite', short: '3.5FL', title: '3.5FL · Lite', defaultId: 'pg-gemini-3.5-flash-lite', group: 'EXTRA' },
  { upstream: 'gemini-3-flash-preview', short: '3F', title: '3F · Flash', defaultId: 'pg-gemini-3-flash-preview', group: 'EXTRA' },
  { upstream: 'gemini-3.1-flash-lite', short: '3.1FL', title: '3.1FL · Lite', defaultId: 'pg-gemini-3.1-flash-lite', group: 'EXTRA' },
];

function sanitizeAliasInput(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f\s/:]+/g, '').trim().slice(0, 80);
}

function defaultExposedId(upstream: string): string {
  const s = upstream.trim();
  const lower = s.toLowerCase();
  if (lower.startsWith('gemini-')) return `pg-${s}`;
  return s;
}

export interface ModelAliasPanelProps {
  snapshot: DashboardSnapshot;
  modelAliases: Record<string, string>;
  antiTruncationEnabled?: boolean;
  antiTruncationMaxRounds?: number;
  pseudoStreamEnabled?: boolean;
  onSaveAliases: (nextAliases: Record<string, string>) => Promise<void>;
  onUpdateAntiTruncation?: (patch: {
    antiTruncationEnabled?: boolean;
    antiTruncationMaxRounds?: number;
    pseudoStreamEnabled?: boolean;
  }) => Promise<void>;
  showToast: (msg: string) => void;
}

export function ModelAliasPanel({
  snapshot,
  modelAliases,
  antiTruncationEnabled = true,
  antiTruncationMaxRounds = 4,
  pseudoStreamEnabled = true,
  onSaveAliases,
  onUpdateAntiTruncation,
  showToast,
}: ModelAliasPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [showMoreModels, setShowMoreModels] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>(() => ({ ...modelAliases }));
  const [saving, setSaving] = useState(false);
  const [customUpstream, setCustomUpstream] = useState('');
  const [customAlias, setCustomAlias] = useState('');

  const aliasesKey = useMemo(
    () =>
      JSON.stringify(
        Object.entries(modelAliases || {}).sort(([a], [b]) => a.localeCompare(b)),
      ),
    [modelAliases],
  );

  useEffect(() => {
    setDraft({ ...modelAliases });
  }, [aliasesKey]);

  const activeEntries = useMemo(
    () => Object.entries(modelAliases || {}).filter(([, v]) => Boolean(v && v.trim())),
    [modelAliases],
  );

  const allRows = useMemo(() => {
    const list: AliasRowMeta[] = [...CORE_ALIAS_MODELS];
    const seen = new Set(list.map((m) => m.upstream));

    for (const m of EXTRA_ALIAS_MODELS) {
      if (!seen.has(m.upstream)) {
        list.push(m);
        seen.add(m.upstream);
      }
    }
    for (const cm of snapshot.catalogModels || []) {
      const up = cm.model?.name?.trim();
      if (!up || seen.has(up)) continue;
      list.push({
        upstream: up,
        short: up.replace(/^gemini-/, ''),
        title: up,
        defaultId: defaultExposedId(up),
        group: 'EXTRA',
      });
      seen.add(up);
    }
    for (const wm of snapshot.workbuddyStatus?.models || []) {
      const up = wm.id?.trim();
      if (!up || seen.has(up)) continue;
      list.push({
        upstream: up,
        short: 'WB',
        title: wm.name ? `${wm.id} (${wm.name})` : wm.id,
        defaultId: up,
        group: 'WB',
      });
      seen.add(up);
    }
    for (const up of Object.keys(draft)) {
      if (!up || seen.has(up)) continue;
      list.push({
        upstream: up,
        short: '自定义',
        title: up,
        defaultId: defaultExposedId(up),
        group: 'CUSTOM',
      });
      seen.add(up);
    }
    return list;
  }, [snapshot.catalogModels, snapshot.workbuddyStatus?.models, draft]);

  const visibleRows = useMemo(() => {
    return allRows.filter((row) => {
      if (row.group === 'CORE' || row.group === 'CUSTOM') return true;
      if (showMoreModels) return true;
      return Boolean(draft[row.upstream]?.trim() || modelAliases[row.upstream]?.trim());
    });
  }, [allRows, showMoreModels, draft, modelAliases]);

  const extraCount = useMemo(
    () => allRows.filter((r) => r.group === 'EXTRA' || r.group === 'WB').length,
    [allRows],
  );

  const isDirty = useMemo(() => {
    const cleanDraft: Record<string, string> = {};
    for (const [k, v] of Object.entries(draft)) {
      const sv = sanitizeAliasInput(v || '');
      if (sv && sv !== defaultExposedId(k)) cleanDraft[k] = sv;
    }
    const cleanSaved: Record<string, string> = {};
    for (const [k, v] of Object.entries(modelAliases || {})) {
      const sv = sanitizeAliasInput(v || '');
      if (sv && sv !== defaultExposedId(k)) cleanSaved[k] = sv;
    }
    const keysA = Object.keys(cleanDraft).sort();
    const keysB = Object.keys(cleanSaved).sort();
    if (keysA.length !== keysB.length) return true;
    return keysA.some((k, i) => k !== keysB[i] || cleanDraft[k] !== cleanSaved[k]);
  }, [draft, modelAliases]);

  const handleSave = async () => {
    const next: Record<string, string> = {};
    const seenLower = new Map<string, string>();
    for (const [upstream, rawVal] of Object.entries(draft)) {
      const trimmed = String(rawVal || '').trim();
      if (!trimmed) continue;
      if (/[\s/:]/.test(trimmed)) {
        showToast(`模型「${upstream}」的自定义名称不能包含空格、斜杠 / 或冒号 :`);
        return;
      }
      const cleaned = sanitizeAliasInput(trimmed);
      if (!cleaned) continue;
      if (cleaned === defaultExposedId(upstream)) continue;
      const lower = cleaned.toLowerCase();
      const dup = seenLower.get(lower);
      if (dup && dup !== upstream) {
        showToast(`自定义名称「${cleaned}」重复，已分配给 ${dup} 与 ${upstream}`);
        return;
      }
      seenLower.set(lower, upstream);
      next[upstream] = cleaned;
    }

    setSaving(true);
    try {
      await onSaveAliases(next);
      const cnt = Object.keys(next).length;
      showToast(cnt > 0 ? `已保存 ${cnt} 个自定义模型名称，接口与查余量页已即时生效` : '已全部恢复默认模型名称');
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll = async () => {
    setDraft({});
    setSaving(true);
    try {
      await onSaveAliases({});
      showToast('已恢复全部模型的默认名称');
    } finally {
      setSaving(false);
    }
  };

  const handleAddCustomRow = () => {
    const upRaw = customUpstream.trim().replace(/^models\//i, '').replace(/^pg-/i, '');
    const aliasRaw = customAlias.trim();
    if (!upRaw) {
      showToast('请填写上游模型 ID（如 gemini-4-carbon 或 WorkBuddy 模型名）');
      return;
    }
    if (!aliasRaw || /[\s/:]/.test(aliasRaw)) {
      showToast('请填写合法的自定义模型名（不可含空格、/ 或 :）');
      return;
    }
    const up = upRaw.toLowerCase() === 'gemini-4-helium' ? 'gemini-helium' : upRaw;
    setDraft((prev) => ({ ...prev, [up]: aliasRaw }));
    setCustomUpstream('');
    setCustomAlias('');
    showToast(`已添加到草稿：${up} → ${aliasRaw}（记得点击「保存模型名称」）`);
  };

  return (
    <div className="card" style={{ marginBottom: 14 }}>
      <div className="card-title" style={{ marginBottom: expanded ? 8 : 0 }}>
        <button
          type="button"
          className="taco-collapse-btn"
          onClick={() => setExpanded((v) => !v)}
          style={{ gap: 8 }}
        >
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <Tag size={14} style={{ color: 'var(--accent)' }} />
          <span>自定义模型名称（对外模型 ID 映射）</span>
          {activeEntries.length > 0 ? (
            <span className="badge badge-info">已自定义 {activeEntries.length} 个</span>
          ) : (
            <span className="badge badge-muted">默认名称</span>
          )}
          <span
            className={`badge ${antiTruncationEnabled ? 'badge-success' : 'badge-muted'}`}
            title="全模型流式抗截断（-抗截断 变体，共用正常模型额度）"
          >
            <ShieldCheck size={11} />
            {antiTruncationEnabled ? `抗截断已开 (${antiTruncationMaxRounds}轮)` : '抗截断已关'}
          </span>
          <span
            className={`badge ${pseudoStreamEnabled ? 'badge-info' : 'badge-muted'}`}
            title="全模型假流式（-假流式 变体，完整生成后再推 SSE 流防超时，共用正常模型额度）"
          >
            <Radio size={11} />
            {pseudoStreamEnabled ? '假流式已开' : '假流式已关'}
          </span>
        </button>

        <div className="row-actions" style={{ gap: 6 }}>
          {!expanded && activeEntries.length > 0 && (
            <div className="row-actions" style={{ gap: 5 }}>
              {activeEntries.slice(0, 4).map(([up, alias]) => {
                const meta = allRows.find((r) => r.upstream === up);
                return (
                  <span key={up} className="badge badge-muted" style={{ fontFamily: 'Consolas, monospace', fontSize: 11 }}>
                    {meta ? meta.short : up} → {alias}
                  </span>
                );
              })}
              {activeEntries.length > 4 && (
                <span className="badge badge-muted">+{activeEntries.length - 4}</span>
              )}
            </div>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起' : '管理模型名称'}
          </button>
        </div>
      </div>

      {expanded && (
        <div>
          {onUpdateAntiTruncation && (
            <div
              className="taco-section-box"
              style={{
                marginBottom: 12,
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <label className="taco-check-inline" style={{ color: 'var(--text)', fontWeight: 500 }}>
                  <input
                    type="checkbox"
                    checked={antiTruncationEnabled}
                    onChange={async (e) => {
                      const enabled = e.target.checked;
                      await onUpdateAntiTruncation({ antiTruncationEnabled: enabled });
                      showToast(enabled ? '已开启全模型流式抗截断（自动生成 -抗截断 变体）' : '已关闭全模型流式抗截断');
                    }}
                  />
                  <span>流式抗截断总开关（全模型自动暴露 <code>-抗截断</code> 变体，断流/中途截断自动无感续写，共用正常额度）</span>
                </label>

                <div className="row-actions" style={{ gap: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>最大续写轮数</span>
                  <select
                    className="select"
                    style={{ width: 88, padding: '4px 8px', fontSize: 12 }}
                    disabled={!antiTruncationEnabled}
                    value={antiTruncationMaxRounds}
                    onChange={async (e) => {
                      const nextRounds = Math.max(1, Math.min(8, Number(e.target.value) || 4));
                      await onUpdateAntiTruncation({ antiTruncationMaxRounds: nextRounds });
                      showToast(`已将抗截断最大续写轮数设为 ${nextRounds} 轮`);
                    }}
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                      <option key={n} value={n}>
                        {n} 轮{n === 4 ? ' (默认)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div
                style={{
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-subtle)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                }}
              >
                <label className="taco-check-inline" style={{ color: 'var(--text)', fontWeight: 500 }}>
                  <input
                    type="checkbox"
                    checked={pseudoStreamEnabled}
                    onChange={async (e) => {
                      const enabled = e.target.checked;
                      await onUpdateAntiTruncation({ pseudoStreamEnabled: enabled });
                      showToast(enabled ? '已开启全模型假流式（自动生成 -假流式 变体）' : '已关闭全模型假流式');
                    }}
                  />
                  <span>假流式总开关（全模型自动暴露 <code>-假流式</code> 变体，上游完整生成后再推 SSE 流防超时断流，共用正常额度）</span>
                </label>
              </div>
            </div>
          )}

          <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 12 }}>
            管理者可为任意模型指定对外展示与调用的模型 ID（如把 <code>pg-gemini-4-carbon</code> 改为 <code>taco-4c</code>）。
            保存后 <strong>/v1/models</strong>、<strong>/v1beta/models</strong>、<strong>查余量页</strong> 与 <strong>接入文案</strong> 即刻生效，支持自动匹配 <code>-low/-medium/-high/-xhigh</code> 思考后缀，同时保留原名兼容不断连。
          </div>

          <div className="taco-alias-grid">
            {visibleRows.map((row) => {
              const val = draft[row.upstream] ?? '';
              const isCustomized = Boolean(val.trim() && val.trim() !== row.defaultId);
              return (
                <div
                  key={row.upstream}
                  className={`taco-alias-row ${isCustomized ? 'is-customized' : ''}`}
                >
                  <div className="taco-alias-meta" title={`${row.title} (${row.defaultId})`}>
                    <div className="taco-alias-title">
                      <span className="badge badge-muted" style={{ padding: '0 6px', fontSize: 10.5 }}>
                        {row.short}
                      </span>
                      <strong>{row.title}</strong>
                    </div>
                    <div className="taco-alias-default">默认：{row.defaultId}</div>
                  </div>

                  <div className="taco-alias-input-wrap">
                    <input
                      type="text"
                      className="input"
                      style={{ padding: '6px 10px', fontSize: 12.5, fontFamily: '"Cascadia Code", Consolas, monospace' }}
                      placeholder={`留空默认：${row.defaultId}`}
                      value={val}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          [row.upstream]: e.target.value,
                        }))
                      }
                    />
                    {val.trim() && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: '5px 8px', flexShrink: 0 }}
                        title="恢复默认名称"
                        onClick={() =>
                          setDraft((prev) => {
                            const next = { ...prev };
                            delete next[row.upstream];
                            return next;
                          })
                        }
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="taco-alias-custom-add">
            <input
              type="text"
              className="input"
              style={{ flex: 1, minWidth: 160, padding: '6px 10px', fontSize: 12 }}
              placeholder="其他上游模型 ID（如 claude-opus-4-6）"
              value={customUpstream}
              onChange={(e) => setCustomUpstream(e.target.value)}
            />
            <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>→</span>
            <input
              type="text"
              className="input"
              style={{ flex: 1, minWidth: 160, padding: '6px 10px', fontSize: 12 }}
              placeholder="自定义对外模型名（如 taco-opus）"
              value={customAlias}
              onChange={(e) => setCustomAlias(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddCustomRow();
                }
              }}
            />
            <button type="button" className="btn btn-sm" onClick={handleAddCustomRow}>
              <Plus size={12} /> 添加映射
            </button>
          </div>

          <div className="row-actions" style={{ justifyContent: 'space-between', marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
            <div className="row-actions" style={{ gap: 8 }}>
              {extraCount > 0 && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setShowMoreModels((v) => !v)}
                >
                  {showMoreModels ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  {showMoreModels ? '收起其余模型' : `展开其余模型 (${extraCount})`}
                </button>
              )}
              {activeEntries.length > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger-ghost"
                  disabled={saving}
                  onClick={handleResetAll}
                >
                  <RotateCcw size={12} /> 全部恢复默认
                </button>
              )}
            </div>

            <button
              type="button"
              className={`btn btn-sm ${isDirty ? 'btn-primary' : ''}`}
              disabled={saving || !isDirty}
              onClick={handleSave}
            >
              <Save size={12} /> {saving ? '保存中…' : isDirty ? '保存模型名称' : '已是最新'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default ModelAliasPanel;
