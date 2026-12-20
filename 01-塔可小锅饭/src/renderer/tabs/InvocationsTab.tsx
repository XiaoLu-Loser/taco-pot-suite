/**
 * 模块职责：调用记录 Tab 页，按自然日折叠归档展示历史请求、支持抓包原始报文查看、
 *          单条长按删除确认及全量清空确认弹窗。
 * 核心导出：InvocationsTab
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Calendar, ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { CapturedTraffic, InvocationRecord } from '../../shared/types';
import {
  compactTokens,
  formatDayHeading,
  formatDuration,
  formatTime,
  localDayKey,
} from '../utils/formatters';

export interface InvocationsTabProps {
  invocations: InvocationRecord[];
  setInvocations: React.Dispatch<React.SetStateAction<InvocationRecord[]>>;
  showToast: (msg: string) => void;
}

export function InvocationsTab({ invocations, setInvocations, showToast }: InvocationsTabProps) {
  const [captureView, setCaptureView] = useState<CapturedTraffic | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [pendingDeleteRecord, setPendingDeleteRecord] = useState<InvocationRecord | null>(null);
  const [collapsedDays, setCollapsedDays] = useState<Record<string, boolean>>({});
  const [pressingId, setPressingId] = useState<string | null>(null);
  const longPressRef = useRef<{
    timer: ReturnType<typeof setTimeout> | null;
    startX: number;
    startY: number;
  }>({ timer: null, startX: 0, startY: 0 });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setConfirmClearOpen(false);
      setPendingDeleteRecord(null);
      setCaptureView(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const invocationsByDay = useMemo(() => {
    const map = new Map<
      string,
      {
        dayKey: string;
        records: InvocationRecord[];
        total: number;
        success: number;
        failed: number;
        tokens: number;
      }
    >();
    for (const rec of invocations) {
      const key = localDayKey(rec.startedAt);
      let group = map.get(key);
      if (!group) {
        group = { dayKey: key, records: [], total: 0, success: 0, failed: 0, tokens: 0 };
        map.set(key, group);
      }
      group.records.push(rec);
      group.total += 1;
      if (rec.status === 'SUCCESS') group.success += 1;
      else if (rec.status === 'ERROR' || rec.status === 'CANCELLED') group.failed += 1;
      if (rec.totalTokens != null && rec.totalTokens > 0) group.tokens += rec.totalTokens;
    }
    return [...map.values()].sort((a, b) => b.dayKey.localeCompare(a.dayKey));
  }, [invocations]);

  const cancelLongPress = () => {
    if (longPressRef.current.timer) {
      clearTimeout(longPressRef.current.timer);
      longPressRef.current.timer = null;
    }
    setPressingId(null);
  };

  const startLongPress = (e: React.PointerEvent<HTMLElement>, rec: InvocationRecord) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement)?.closest('button, a, input, select')) return;
    cancelLongPress();
    longPressRef.current.startX = e.clientX;
    longPressRef.current.startY = e.clientY;
    setPressingId(rec.id);
    longPressRef.current.timer = setTimeout(() => {
      longPressRef.current.timer = null;
      setPressingId(null);
      setPendingDeleteRecord(rec);
    }, 450);
  };

  const moveLongPress = (e: React.PointerEvent<HTMLElement>) => {
    if (!longPressRef.current.timer) return;
    const dx = Math.abs(e.clientX - longPressRef.current.startX);
    const dy = Math.abs(e.clientY - longPressRef.current.startY);
    if (dx > 8 || dy > 8) cancelLongPress();
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">调用记录</h1>
          <p className="page-desc">
            按日期自动归档并本地持久保存（重启不丢失） · <strong>左键长按</strong>任意一行记录可单独删除
          </p>
        </div>
        <button
          className="btn btn-danger-ghost"
          disabled={invocations.length === 0}
          onClick={() => setConfirmClearOpen(true)}
        >
          <Trash2 size={14} /> 清空全部
        </button>
      </div>

      {invocationsByDay.length === 0 ? (
        <div className="card">
          <div className="empty-state">暂无历史调用记录</div>
        </div>
      ) : (
        invocationsByDay.map((group) => {
          const heading = formatDayHeading(group.dayKey);
          const collapsed = Boolean(collapsedDays[group.dayKey]);
          return (
            <div className="card day-group-card" key={group.dayKey}>
              <div
                className="day-group-header"
                onClick={() =>
                  setCollapsedDays((prev) => ({ ...prev, [group.dayKey]: !prev[group.dayKey] }))
                }
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setCollapsedDays((prev) => ({ ...prev, [group.dayKey]: !prev[group.dayKey] }));
                  }
                }}
              >
                <div className="day-group-title">
                  <span className="day-chevron">
                    {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                  </span>
                  <Calendar size={15} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  {heading.badge && <span className="badge badge-info">{heading.badge}</span>}
                  <strong>{heading.title}</strong>
                </div>
                <div className="row-actions">
                  <span className="badge badge-muted">共 {group.total} 次</span>
                  {group.success > 0 && <span className="badge badge-success">成功 {group.success}</span>}
                  {group.failed > 0 && <span className="badge badge-danger">失败 {group.failed}</span>}
                  {group.tokens > 0 && (
                    <span className="badge badge-muted">Tokens {compactTokens(group.tokens)}</span>
                  )}
                </div>
              </div>

              {!collapsed && (
                <div className="table-wrap" style={{ marginTop: 10 }}>
                  <table className="table inv-table">
                    <thead>
                      <tr>
                        <th>时间</th>
                        <th>模型 / 协议</th>
                        <th>账号</th>
                        <th>状态</th>
                        <th>耗时 / 签名</th>
                        <th>Tokens</th>
                        <th>抓包</th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.records.map((rec) => (
                        <tr
                          key={rec.id}
                          className={`invocation-row ${pressingId === rec.id ? 'is-pressing' : ''}`}
                          onPointerDown={(e) => startLongPress(e, rec)}
                          onPointerMove={moveLongPress}
                          onPointerUp={cancelLongPress}
                          onPointerLeave={cancelLongPress}
                          onPointerCancel={cancelLongPress}
                          title="左键长按可删除此条记录"
                        >
                          <td style={{ fontVariantNumeric: 'tabular-nums' }}>{formatTime(rec.startedAt)}</td>
                          <td className="inv-model">
                            <code title={rec.model || ''}>{rec.model || '-'}</code>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                              {rec.protocol} · {rec.delivery}
                            </div>
                          </td>
                          <td className="inv-account" title={rec.accountLabel || ''}>
                            <div>{rec.accountLabel || '-'}</div>
                            {rec.callerName && (
                              <div style={{ fontSize: 11, color: rec.callerKeyId ? 'var(--accent)' : 'var(--text-secondary)' }}>
                                {rec.callerKeyId ? `🌮 ${rec.callerName}` : rec.callerName}
                              </div>
                            )}
                          </td>
                          <td>
                            <span
                              className={`badge ${
                                rec.status === 'SUCCESS'
                                  ? 'badge-success'
                                  : rec.status === 'ACTIVE'
                                    ? 'badge-info'
                                    : 'badge-danger'
                              }`}
                            >
                              {rec.status === 'ACTIVE' ? '进行中' : `HTTP ${rec.httpStatus}`}
                            </span>
                            {rec.error && (
                              <div
                                title={rec.error}
                                style={{
                                  fontSize: 11,
                                  color: 'var(--danger)',
                                  maxWidth: 170,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {rec.error}
                              </div>
                            )}
                          </td>
                          <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                            {formatDuration(rec.durationMs)}
                            {rec.signMs != null && (
                              <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>签名 {rec.signMs}ms</div>
                            )}
                          </td>
                          <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                            {rec.totalTokens != null ? rec.totalTokens.toLocaleString() : '-'}
                          </td>
                          <td>
                            {rec.captureId ? (
                              <button
                                className="btn btn-sm"
                                onClick={async () => {
                                  const cap = await window.gatewayApi.getCapture(rec.captureId!);
                                  if (cap) setCaptureView(cap);
                                  else showToast('抓包数据已被清理');
                                }}
                              >
                                查看
                              </button>
                            ) : (
                              <span style={{ color: 'var(--text-secondary)' }}>—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })
      )}

      {captureView && (
        <div className="modal-backdrop" onClick={() => setCaptureView(null)}>
          <div className="modal" style={{ width: 760 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>原始报文 — {captureView.model} (HTTP {captureView.httpStatus})</h3>
            <div style={{ marginBottom: 10 }}>
              <div className="stat-label">客户端请求体</div>
              <pre className="pre-box">{captureView.clientRequestBody || '(空)'}</pre>
            </div>
            <div style={{ marginBottom: 10 }}>
              <div className="stat-label">上游 Wire 请求体</div>
              <pre className="pre-box">{captureView.upstreamWireBody || '(空)'}</pre>
            </div>
            <div style={{ marginBottom: 10 }}>
              <div className="stat-label">客户端响应</div>
              <pre className="pre-box">{captureView.clientRawResponse || '(空)'}</pre>
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button className="btn btn-primary" onClick={() => setCaptureView(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}

      {confirmClearOpen && (
        <div className="modal-backdrop" onClick={() => setConfirmClearOpen(false)}>
          <div className="modal" style={{ width: 430 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={19} style={{ color: 'var(--danger)' }} />
              确认清空全部调用记录？
            </h3>
            <p className="page-desc" style={{ marginBottom: 18, lineHeight: 1.6 }}>
              当前共保存了 <strong>{invocations.length}</strong> 条调用记录（跨 <strong>{invocationsByDay.length}</strong> 天）。清空后本地历史记录将永久移除，不可恢复。
            </p>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setConfirmClearOpen(false)}>取消</button>
              <button
                className="btn btn-danger"
                onClick={async () => {
                  await window.gatewayApi.clearInvocations();
                  setInvocations([]);
                  setConfirmClearOpen(false);
                  showToast('已清空全部调用记录');
                }}
              >
                <Trash2 size={14} /> 确认清空
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeleteRecord && (
        <div className="modal-backdrop" onClick={() => setPendingDeleteRecord(null)}>
          <div className="modal" style={{ width: 440 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Trash2 size={18} style={{ color: 'var(--danger)' }} />
              是否删除这条调用记录？
            </h3>
            <div className="confirm-record-summary">
              <div>
                <strong>{pendingDeleteRecord.model || '-'}</strong>{' '}
                <span className="badge badge-muted">{pendingDeleteRecord.protocol}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                {localDayKey(pendingDeleteRecord.startedAt)} {formatTime(pendingDeleteRecord.startedAt)}
                {' · '}
                {pendingDeleteRecord.accountLabel || '未分配账号'}
                {' · '}
                {pendingDeleteRecord.status === 'ACTIVE' ? '进行中' : `HTTP ${pendingDeleteRecord.httpStatus}`}
              </div>
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn" onClick={() => setPendingDeleteRecord(null)}>取消</button>
              <button
                className="btn btn-danger"
                onClick={async () => {
                  const id = pendingDeleteRecord.id;
                  await window.gatewayApi.deleteInvocation(id);
                  setInvocations((prev) => prev.filter((r) => r.id !== id));
                  setPendingDeleteRecord(null);
                  showToast('已删除该条调用记录');
                }}
              >
                <Trash2 size={14} /> 确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
