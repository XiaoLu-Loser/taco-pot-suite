/**
 * 模块职责：多账号池管理 Tab 页，支持账号新增、同级一键导入、备注修改、网页登录、Cookie 导入弹窗、
 *          刷新探测、启停、清冷却、优先级排序与删除。
 * 核心导出：AccountsTab
 */

import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Cookie,
  Download,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { Account, DashboardSnapshot } from '../../shared/types';
import { activeCooldownCount, getErrorMessage, maskEmail } from '../utils/formatters';

export interface AccountsTabProps {
  snapshot: DashboardSnapshot;
  setSnapshot: (next: DashboardSnapshot) => void;
  busy: boolean;
  onAddAccount: () => Promise<void>;
  onImportSiblingAccounts: () => Promise<void>;
  showToast: (msg: string) => void;
}

export function AccountsTab({
  snapshot,
  setSnapshot,
  busy,
  onAddAccount,
  onImportSiblingAccounts,
  showToast,
}: AccountsTabProps) {
  const [cookieModalAcc, setCookieModalAcc] = useState<Account | null>(null);
  const [cookieInput, setCookieInput] = useState('');
  const [importingCookies, setImportingCookies] = useState(false);
  const [renameModalAcc, setRenameModalAcc] = useState<{ acc: Account; value: string } | null>(null);
  const [revealedEmails, setRevealedEmails] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setRenameModalAcc(null);
      setCookieModalAcc(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const toggleEmailReveal = (accountId: string) => {
    setRevealedEmails((prev) => ({ ...prev, [accountId]: !prev[accountId] }));
  };

  const handleImportCookies = async () => {
    if (!cookieModalAcc || !cookieInput.trim()) return;
    setImportingCookies(true);
    try {
      const res = await window.gatewayApi.importCookies(cookieModalAcc.id, cookieInput);
      setSnapshot(res.snapshot);
      setCookieModalAcc(null);
      setCookieInput('');
      if (res.warning) {
        showToast(`已导入 ${res.count} 条 Cookie，但注意：${res.warning}`);
      } else {
        showToast(`成功导入 ${res.count} 条 Cookie${res.email ? ` (${res.email})` : ''}`);
      }
    } catch (err) {
      showToast(`导入失败：${getErrorMessage(err)}`);
    } finally {
      setImportingCookies(false);
    }
  };

  const handleConfirmRename = async () => {
    if (!renameModalAcc || !renameModalAcc.value.trim()) return;
    const next = await window.gatewayApi.renameAccount(renameModalAcc.acc.id, renameModalAcc.value.trim());
    setSnapshot(next);
    setRenameModalAcc(null);
    showToast('已更新账号备注');
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">多账号池</h1>
          <p className="page-desc">
            每个账号使用完全独立的 Chromium 隔离环境，支持网页登录、Cookie 导入与优先级调度
          </p>
        </div>
        <div className="row-actions">
          {snapshot.siblingImportSource && (
            <button className="btn" disabled={busy} onClick={onImportSiblingAccounts}>
              <Download size={14} /> 导入直接打开版账号 ({snapshot.siblingImportSource.accountCount})
            </button>
          )}
          <button className="btn btn-primary" onClick={onAddAccount}>
            <Plus size={15} /> 添加账号
          </button>
        </div>
      </div>

      {snapshot.accounts.length === 0 ? (
        <div className="card empty-state">
          <p>尚未添加 Google 账号。</p>
          <div className="row-actions" style={{ justifyContent: 'center' }}>
            {snapshot.siblingImportSource && (
              <button className="btn btn-primary" disabled={busy} onClick={onImportSiblingAccounts}>
                <Download size={15} /> 一键导入直接打开版 {snapshot.siblingImportSource.accountCount} 个账号
              </button>
            )}
            <button className={snapshot.siblingImportSource ? 'btn' : 'btn btn-primary'} onClick={onAddAccount}>
              <Plus size={15} /> 添加第一个账号
            </button>
          </div>
        </div>
      ) : (
        snapshot.accounts.map((acc, index) => {
          const cdCount = activeCooldownCount(acc);
          const pageStatus = snapshot.pageStatuses[acc.id];
          return (
            <div className="card" key={acc.id}>
              <div className="account-card-row">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: 16 }}>{acc.label}</strong>
                    <button
                      type="button"
                      className="btn-icon"
                      onClick={() => setRenameModalAcc({ acc, value: acc.label })}
                      title="修改账号备注名"
                    >
                      <Edit3 size={13} />
                    </button>
                    <span className={`badge ${acc.tier === 'ULTRA' ? 'badge-info' : acc.tier === 'PRO' ? 'badge-success' : 'badge-muted'}`}>
                      {acc.tier === 'UNKNOWN' ? '未知等级' : acc.tier}
                    </span>
                    {!acc.enabled && <span className="badge badge-muted">已停用</span>}
                    {acc.signedIn && !acc.loginRequired && !acc.verification && (
                      <span className="badge badge-success"><Check size={11} /> 已登录</span>
                    )}
                    {!acc.signedIn && <span className="badge badge-warn">未登录</span>}
                    {acc.loginRequired && <span className="badge badge-danger">登录失效</span>}
                    {acc.verification && <span className="badge badge-danger">需要验证</span>}
                    {cdCount > 0 && <span className="badge badge-warn">{cdCount} 个模型冷却中</span>}
                    {pageStatus && <span className="badge badge-info">{pageStatus}</span>}
                  </div>
                  <div className="account-meta-row">
                    {acc.email ? (
                      <span className="email-pill">
                        <span>{revealedEmails[acc.id] ? acc.email : maskEmail(acc.email)}</span>
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => toggleEmailReveal(acc.id)}
                          title={revealedEmails[acc.id] ? '隐藏邮箱' : '显示邮箱'}
                        >
                          {revealedEmails[acc.id] ? <EyeOff size={13} /> : <Eye size={13} />}
                        </button>
                      </span>
                    ) : (
                      <span>未读取邮箱</span>
                    )}
                    <span>· 模型数: {acc.models?.length ?? '默认'} · 成功 {acc.successes} / 失败 {acc.failures}</span>
                  </div>
                </div>

                <div className="row-actions">
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => window.gatewayApi.openLoginWindow(acc.id)}
                  >
                    <Globe size={13} /> 网页登录
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      setCookieModalAcc(acc);
                      setCookieInput('');
                    }}
                  >
                    <Cookie size={13} /> 导入 Cookie
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={async () => {
                      setSnapshot(await window.gatewayApi.refreshAccount(acc.id));
                      showToast(`已刷新 ${acc.label}`);
                    }}
                  >
                    <RefreshCw size={13} /> 刷新
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={() => window.gatewayApi.openInspectWindow(acc.id)}
                    title="打开该账号的 AI Studio 页面"
                  >
                    <ExternalLink size={13} /> 网页
                  </button>
                  <button
                    className="btn btn-sm"
                    onClick={async () => {
                      setSnapshot(await window.gatewayApi.toggleAccount(acc.id, !acc.enabled));
                    }}
                  >
                    {acc.enabled ? '停用' : '启用'}
                  </button>
                  {cdCount > 0 || acc.verification ? (
                    <button
                      className="btn btn-sm"
                      onClick={async () => {
                        setSnapshot(await window.gatewayApi.clearCooldowns(acc.id));
                        showToast('已清除冷却');
                      }}
                    >
                      清冷却
                    </button>
                  ) : null}
                  <button
                    className="btn btn-sm"
                    disabled={index === 0}
                    onClick={async () => setSnapshot(await window.gatewayApi.reorderAccount(acc.id, index - 1))}
                    title="上移优先级"
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={index === snapshot.accounts.length - 1}
                    onClick={async () => setSnapshot(await window.gatewayApi.reorderAccount(acc.id, index + 1))}
                    title="下移优先级"
                  >
                    <ArrowDown size={13} />
                  </button>
                  <button
                    className="btn btn-sm btn-danger-ghost"
                    onClick={async () => {
                      setSnapshot(await window.gatewayApi.deleteAccount(acc.id));
                      showToast(`已删除 ${acc.label}`);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            </div>
          );
        })
      )}

      {cookieModalAcc && (
        <div className="modal-backdrop" onClick={() => setCookieModalAcc(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>导入 Cookie — {cookieModalAcc.label}</h3>
            <p className="page-desc" style={{ marginBottom: 12 }}>
              支持 Cookie-Editor 等扩展导出的 JSON 数组、键值对 JSON、完整 HTTP Cookie 请求头、Netscape cookies.txt 或 DevTools 表格。
              请确保包含 HttpOnly 会话 Cookie（如 <code>__Secure-1PSID</code> / <code>HSID</code> / <code>SAPISID</code>），切勿仅复制 <code>document.cookie</code>。
              已内置后台定时保活轮换；为避免被日常浏览器顶掉会话，建议优先使用「网页登录」，或用无痕窗口登录导出后直接关闭窗口（勿点退出登录）。
            </p>
            <textarea
              className="textarea"
              placeholder="在此粘贴 Cookie 内容..."
              value={cookieInput}
              onChange={(e) => setCookieInput(e.target.value)}
            />
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
              <button className="btn" onClick={() => setCookieModalAcc(null)}>取消</button>
              <button
                className="btn btn-primary"
                disabled={busy || importingCookies || !cookieInput.trim()}
                onClick={handleImportCookies}
              >
                确认导入
              </button>
            </div>
          </div>
        </div>
      )}

      {renameModalAcc && (
        <div className="modal-backdrop" onClick={() => setRenameModalAcc(null)}>
          <div className="modal" style={{ width: 420 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>修改账号备注 — {renameModalAcc.acc.label}</h3>
            <input
              type="text"
              className="input"
              autoFocus
              maxLength={40}
              placeholder="输入账号名称..."
              value={renameModalAcc.value}
              onChange={(e) => setRenameModalAcc({ ...renameModalAcc, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && renameModalAcc.value.trim()) {
                  void handleConfirmRename();
                }
              }}
            />
            <div className="row-actions" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn" onClick={() => setRenameModalAcc(null)}>取消</button>
              <button
                className="btn btn-primary"
                disabled={!renameModalAcc.value.trim()}
                onClick={handleConfirmRename}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
