/**
 * 模块职责：运行日志 Tab 页，提供按级别筛选、脱敏日志列表展示、左键长按单条删除与全部清空确认弹窗。
 * 核心导出：LogsTab
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { RuntimeLogEntry } from '../../shared/types';
import { formatTime } from '../utils/formatters';

export interface LogsTabProps {
  logs: RuntimeLogEntry[];
  setLogs: React.Dispatch<React.SetStateAction<RuntimeLogEntry[]>>;
  showToast: (msg: string) => void;
}

export function LogsTab({ logs, setLogs, showToast }: LogsTabProps) {
  const [logLevelFilter, setLogLevelFilter] = useState<string>('ALL');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [pendingDeleteLog, setPendingDeleteLog] = useState<RuntimeLogEntry | null>(null);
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
      setPendingDeleteLog(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const filteredLogs = useMemo(() => {
    if (logLevelFilter === 'ALL') return logs;
    return logs.filter((l) => l.level === logLevelFilter);
  }, [logs, logLevelFilter]);

  const cancelLongPress = () => {
    if (longPressRef.current.timer) {
      clearTimeout(longPressRef.current.timer);
      longPressRef.current.timer = null;
    }
    setPressingId(null);
  };

  const startLongPress = (e: React.PointerEvent<HTMLElement>, entry: RuntimeLogEntry) => {
    if (e.button !== 0) return;
    cancelLongPress();
    longPressRef.current.startX = e.clientX;
    longPressRef.current.startY = e.clientY;
    setPressingId(entry.id);
    longPressRef.current.timer = setTimeout(() => {
      longPressRef.current.timer = null;
      setPressingId(null);
      window.getSelection()?.removeAllRanges();
      setPendingDeleteLog(entry);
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
          <h1 className="page-title">运行日志</h1>
          <p className="page-desc">已自动脱敏 Cookie 与 API Key · 左键长按单条日志可单独删除</p>
        </div>
        <div className="row-actions">
          <select
            className="select"
            style={{ width: 130 }}
            value={logLevelFilter}
            onChange={(e) => setLogLevelFilter(e.target.value)}
          >
            <option value="ALL">全部级别</option>
            <option value="INFO">INFO</option>
            <option value="WARN">WARN</option>
            <option value="ERROR">ERROR</option>
            <option value="DEBUG">DEBUG</option>
          </select>
          <button
            className="btn btn-danger-ghost"
            disabled={logs.length === 0}
            onClick={() => setConfirmClearOpen(true)}
          >
            <Trash2 size={14} /> 清空
          </button>
        </div>
      </div>

      <div className="card">
        <div className="log-list">
          {filteredLogs.length === 0 ? (
            <div className="empty-state">暂无日志</div>
          ) : (
            filteredLogs.map((entry) => (
              <div
                key={entry.id}
                className={`log-line log-${entry.level} ${pressingId === entry.id ? 'is-pressing' : ''}`}
                onPointerDown={(e) => startLongPress(e, entry)}
                onPointerMove={moveLongPress}
                onPointerUp={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onPointerCancel={cancelLongPress}
                title="左键长按可删除此条日志"
              >
                <span>[{formatTime(entry.timestamp)}]</span>{' '}
                <strong>[{entry.level}]</strong>{' '}
                <span>[{entry.tag}]</span>{' '}
                <span>{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </div>

      {confirmClearOpen && (
        <div className="modal-backdrop" onClick={() => setConfirmClearOpen(false)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <AlertTriangle size={19} style={{ color: 'var(--danger)' }} />
              确认清空全部运行日志？
            </h3>
            <p className="page-desc" style={{ marginBottom: 18, lineHeight: 1.6 }}>
              当前共有 <strong>{logs.length}</strong> 条运行日志，是否确认全部清空？
            </p>
            <div className="row-actions" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setConfirmClearOpen(false)}>取消</button>
              <button
                className="btn btn-danger"
                onClick={async () => {
                  await window.gatewayApi.clearLogs();
                  setLogs([]);
                  setConfirmClearOpen(false);
                  showToast('已清空运行日志');
                }}
              >
                <Trash2 size={14} /> 确认清空
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingDeleteLog && (
        <div className="modal-backdrop" onClick={() => setPendingDeleteLog(null)}>
          <div className="modal" style={{ width: 460 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Trash2 size={18} style={{ color: 'var(--danger)' }} />
              是否删除这条运行日志？
            </h3>
            <div
              className="confirm-record-summary"
              style={{ fontSize: 12, fontFamily: 'Cascadia Code, Consolas, monospace', wordBreak: 'break-all' }}
            >
              [{formatTime(pendingDeleteLog.timestamp)}] [{pendingDeleteLog.level}] [{pendingDeleteLog.tag}]{' '}
              {pendingDeleteLog.message.slice(0, 180)}
              {pendingDeleteLog.message.length > 180 ? '...' : ''}
            </div>
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn" onClick={() => setPendingDeleteLog(null)}>取消</button>
              <button
                className="btn btn-danger"
                onClick={async () => {
                  const id = pendingDeleteLog.id;
                  await window.gatewayApi.deleteLog(id);
                  setLogs((prev) => prev.filter((l) => l.id !== id));
                  setPendingDeleteLog(null);
                  showToast('已删除该条日志');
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
