/**
 * 模块职责：分饭 Key 用量总表中的单模型额度迷你进度条单元组件。
 * 核心导出：ModelMiniCell
 */

import React from 'react';
import { ModelGateRule, ShareKeySummary } from '../../shared/types';

export interface ModelMiniCellProps {
  k: ShareKeySummary;
  upstream: string;
  label?: string;
  gateRule?: ModelGateRule;
}

export function ModelMiniCell({ k, upstream, label, gateRule }: ModelMiniCellProps) {
  const isWbGroup = upstream === 'wb:*';
  const hasSpecificWb =
    isWbGroup &&
    k.allowedModels.some(
      (m) => m !== 'wb:*' && !m.startsWith('gemini-') && !m.startsWith('pg-'),
    );
  const allowed =
    k.allowedModels.length === 0 ||
    k.allowedModels.includes(upstream) ||
    hasSpecificWb;
  const rule = k.modelLimits?.[upstream];
  if (!allowed || (rule && (rule.dailyRequests === 0 || rule.totalRequests === 0))) {
    return label ? null : <span style={{ color: 'var(--text-secondary)', opacity: 0.55 }}>—</span>;
  }
  const gatePaused = Boolean(gateRule?.paused);
  const gateWhitelisted = gatePaused && Boolean(gateRule?.whitelistKeyIds.includes(k.id));
  const gateTag = gatePaused ? (
    <span
      className={`badge ${gateWhitelisted ? 'badge-success' : 'badge-danger'}`}
      style={{ padding: '0 5px', fontSize: 10, marginLeft: 4 }}
      title={gateWhitelisted ? '该模型当前关停中，但此成员在放行白名单内' : '该模型当前已关停发放'}
    >
      {gateWhitelisted ? '白名单' : '已关停'}
    </span>
  ) : null;
  const used = (k.todayByModel?.[upstream]?.requests ?? 0) + (k.allocatedTodayByModel?.[upstream] ?? 0);
  const cap =
    rule && rule.dailyRequests >= 0
      ? rule.dailyRequests
      : rule && rule.totalRequests >= 0
        ? rule.totalRequests
        : -1;

  if (cap < 0) {
    return (
      <div className="taco-cell-meter">
        <span className="taco-cell-num">
          {label ? <span style={{ opacity: 0.75, marginRight: 4 }}>{label}</span> : null}
          {used} / 不限{gateTag}
        </span>
        <div className="taco-mini-bar">
          <div className={`taco-mini-fill ${gatePaused && !gateWhitelisted ? 'danger' : 'ok'}`} style={{ width: used > 0 ? '35%' : '0%' }} />
        </div>
      </div>
    );
  }

  const pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 100;
  const cls = (gatePaused && !gateWhitelisted) || pct >= 100 ? 'danger' : pct >= 75 ? 'warn' : 'ok';
  return (
    <div className="taco-cell-meter">
      <span className="taco-cell-num">
        {label ? <span style={{ opacity: 0.75, marginRight: 4 }}>{label}</span> : null}
        {used} / {cap}{gateTag}
      </span>
      <div className="taco-mini-bar">
        <div className={`taco-mini-fill ${cls}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
