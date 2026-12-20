/**
 * 模块职责：服务概览 Tab 页，展示服务启停状态、关键 KPI、本地/局域网/公网接入地址与主 API Key、
 *          WorkBuddy 状态入口、今日剩余额度速览及 OpenAI / Gemini 接口速查表。
 * 核心导出：DashboardTab
 */

import React from 'react';
import { Bot, Copy, Download, Globe, Play, RefreshCw, Share2, Square } from 'lucide-react';
import { DashboardSnapshot } from '../../shared/types';
import { DASHBOARD_PREVIEW_MODELS, TabKey } from '../utils/formatters';

export interface DashboardTabProps {
  snapshot: DashboardSnapshot;
  setSnapshot: (next: DashboardSnapshot) => void;
  busy: boolean;
  isTacoPot: boolean;
  signedInCount: number;
  phaseLabel: string;
  wbRunning: boolean;
  wbAccountCount: number;
  wbModelCount: number;
  toggleService: () => Promise<void>;
  handleImportSiblingAccounts: () => Promise<void>;
  onNavigate: (tab: TabKey) => void;
  copy: (text: string, label: string) => Promise<void>;
  showToast: (msg: string) => void;
}

export function DashboardTab({
  snapshot,
  setSnapshot,
  busy,
  isTacoPot,
  signedInCount,
  phaseLabel,
  wbRunning,
  wbAccountCount,
  wbModelCount,
  toggleService,
  handleImportSiblingAccounts,
  onNavigate,
  copy,
  showToast,
}: DashboardTabProps) {
  const wbStatus = snapshot.workbuddyStatus;

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">服务概览</h1>
          <p className="page-desc">
            将本机 Google AI Studio 登录态转换为标准本地 OpenAI / Gemini API 接口
          </p>
        </div>
        <button
          className={`btn ${snapshot.phase === 'STOPPED' ? 'btn-primary' : 'btn-danger'}`}
          disabled={busy}
          onClick={toggleService}
        >
          {snapshot.phase === 'STOPPED' ? <Play size={15} /> : <Square size={15} />}
          {snapshot.phase === 'STOPPED' ? '启动服务' : snapshot.phase === 'STARTING' ? '停止启动' : '停止服务'}
        </button>
      </div>

      <div className="grid-4" style={{ marginBottom: 16 }}>
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="stat-label">服务状态</div>
          <div className="stat-value" style={{ fontSize: 20 }}>
            <span className={`status-dot ${snapshot.phase.toLowerCase()}`} />
            {phaseLabel}
          </div>
        </div>
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="stat-label">可用账号</div>
          <div className="stat-value">
            {signedInCount} / {snapshot.accounts.length}
          </div>
        </div>
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="stat-label">可调度模型</div>
          <div className="stat-value">
            {snapshot.catalogModels.filter((m) => m.requiresTier === null).length + wbModelCount}
          </div>
        </div>
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="stat-label">签名模式</div>
          <div className="stat-value" style={{ fontSize: 16, marginTop: 10 }}>
            {snapshot.config.signerMode === 'WAA_BRIDGE' ? '轻量 WAA 桥接' : '完整网页兼容'}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>本地接入地址与密钥</span>
          <span className="badge badge-info">
            {snapshot.config.routing === 'STICKY' ? '粘性调度' : '轮询调度'}
          </span>
        </div>

        <div className="grid-2" style={{ marginBottom: 12 }}>
          <div>
            <div className="stat-label" style={{ marginBottom: 6 }}>OpenAI 兼容 Base URL</div>
            <div className="mono-box">
              <span>{snapshot.baseUrl}/v1</span>
              <button className="btn btn-sm" onClick={() => copy(`${snapshot.baseUrl}/v1`, 'OpenAI Base URL')}>
                <Copy size={13} /> 复制
              </button>
            </div>
          </div>
          <div>
            <div className="stat-label" style={{ marginBottom: 6 }}>Gemini 原生 Base URL</div>
            <div className="mono-box">
              <span>{snapshot.baseUrl}</span>
              <button className="btn btn-sm" onClick={() => copy(snapshot.baseUrl, 'Gemini Base URL')}>
                <Copy size={13} /> 复制
              </button>
            </div>
          </div>
        </div>

        {snapshot.lanUrl && (
          <div style={{ marginBottom: 12 }}>
            <div className="stat-label" style={{ marginBottom: 6 }}>局域网地址（已开启局域网访问）</div>
            <div className="mono-box">
              <span>{snapshot.lanUrl}/v1</span>
              <button className="btn btn-sm" onClick={() => copy(`${snapshot.lanUrl}/v1`, '局域网地址')}>
                <Copy size={13} /> 复制
              </button>
            </div>
          </div>
        )}

        {isTacoPot && (
          <div style={{ marginBottom: 12 }}>
            <div className="stat-label" style={{ marginBottom: 6 }}>
              公网共享地址（发给异地朋友使用）
            </div>
            {snapshot.publicUrl ? (
              <div className="mono-box">
                <span>{snapshot.publicUrl}/v1</span>
                <div className="row-actions">
                  <button className="btn btn-sm btn-primary" onClick={() => copy(`${snapshot.publicUrl}/v1`, '公网 OpenAI 地址')}>
                    <Copy size={13} /> 复制公网 URL
                  </button>
                  <button className="btn btn-sm" onClick={() => onNavigate('share')}>
                    <Share2 size={13} /> 分饭管理
                  </button>
                </div>
              </div>
            ) : (
              <div className="mono-box">
                <span style={{ color: 'var(--text-secondary)' }}>尚未开启公网穿透（点击右侧一键生成免费公网 HTTPS 地址）</span>
                <button className="btn btn-sm btn-primary" onClick={() => onNavigate('share')}>
                  <Globe size={13} /> 前往开启公网
                </button>
              </div>
            )}
          </div>
        )}

        {isTacoPot && (
          <div style={{ marginBottom: 12 }}>
            <div className="stat-label" style={{ marginBottom: 6 }}>
              WorkBuddy 反代引擎（与小锅饭共享同一地址与饭票配额）
            </div>
            <div className="mono-box">
              <span style={{ color: wbRunning ? 'var(--text)' : 'var(--text-secondary)' }}>
                {wbRunning
                  ? `运行中 · ${wbStatus?.healthyAccounts ?? 0}/${wbAccountCount} 账号健康 · ${wbStatus?.models.length ?? 0} 个模型${snapshot.config.workbuddy?.enabled ? '（已合流）' : '（未合流）'}`
                  : '未启动（内置 WorkBuddy2API 引擎，支持 CN/Global 扫码登录与自动签到）'}
              </span>
              <button className="btn btn-sm" onClick={() => onNavigate('workbuddy')}>
                <Bot size={13} /> 管理 WorkBuddy
              </button>
            </div>
          </div>
        )}

        {isTacoPot && snapshot.accounts.length === 0 && snapshot.siblingImportSource && (
          <div className="banner banner-info" style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 13 }}>
              检测到同级「直接打开版」目录已有 <strong>{snapshot.siblingImportSource.accountCount}</strong> 个已登录账号，可一键安全导入（不会改动原版数据）。
            </div>
            <button className="btn btn-sm btn-primary" disabled={busy} onClick={handleImportSiblingAccounts}>
              <Download size={13} /> 一键导入现有账号池
            </button>
          </div>
        )}

        <div>
          <div className="stat-label" style={{ marginBottom: 6 }}>
            {isTacoPot ? '管理员主 API Key（自用无限制，切勿直接发给他人）' : 'API Key'}
          </div>
          <div className="mono-box">
            <span>{snapshot.config.apiKey}</span>
            <div className="row-actions">
              <button className="btn btn-sm" onClick={() => copy(snapshot.config.apiKey, 'API Key')}>
                <Copy size={13} /> 复制
              </button>
              <button
                className="btn btn-sm"
                onClick={async () => {
                  setSnapshot(await window.gatewayApi.regenerateApiKey());
                  showToast('已重置 API Key');
                }}
              >
                <RefreshCw size={13} /> 重置
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-title">
          <span>今日剩余额度速览</span>
          <button className="btn btn-sm" onClick={() => onNavigate('models')}>
            查看全部额度
          </button>
        </div>
        <div className="quota-mini-grid">
          {DASHBOARD_PREVIEW_MODELS.map((preset) => {
            const q = snapshot.quotaSummaries.find((s) => s.upstreamModel === preset.upstream);
            const capReq = q?.totalCapRequests ?? -1;
            const capTok = q?.totalCapTokens ?? -1;
            const remReq = q?.totalRemainingRequests ?? -1;
            const calls = q?.totalCalls ?? 0;
            const isRetired = preset.upstream === 'gemini-4-argon' && capReq === 0 && capTok === 0;
            const ratio =
              capReq > 0
                ? remReq >= 0
                  ? Math.min(1, Math.max(0, (capReq - remReq) / capReq))
                  : Math.min(1, calls / capReq)
                : 0;
            const allRestricted = Boolean(
              q && q.restrictedAccounts > 0 && q.restrictedAccounts >= Math.max(1, q.eligibleAccounts),
            );
            const tone =
              capReq === 0
                ? 'muted'
                : allRestricted || (capReq > 0 && remReq === 0)
                  ? 'danger'
                  : ratio >= 0.8
                    ? 'warn'
                    : 'ok';
            const exposedId = snapshot.config.publicAccess?.modelAliases?.[preset.upstream]?.trim() || preset.id;
            return (
              <div
                className="quota-mini-item"
                key={preset.id}
                onClick={() => copy(exposedId, `模型 ${exposedId}`)}
                title={`点击复制 ${exposedId}`}
                style={{ cursor: 'pointer' }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, minWidth: 0 }}>
                    <span className="quota-short-tag">{preset.short}</span>
                    <span className="quota-model-sub">{exposedId}</span>
                  </div>
                  <span
                    className={`quota-big-ratio ${tone === 'muted' ? '' : tone}`}
                    style={{
                      fontSize: isRetired ? 13 : 16,
                      color: isRetired ? 'var(--danger)' : tone === 'muted' ? 'var(--text-secondary)' : undefined,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {isRetired ? '不可用' : capReq >= 0 ? `${remReq}/${capReq}` : `${calls}/未知`}
                  </span>
                </div>
                <div className="quota-bar-track thin">
                  <div
                    className={`quota-bar-fill ${tone === 'muted' ? 'ok' : tone}`}
                    style={{
                      width: capReq > 0 ? `${Math.max(0, Math.min(100, (remReq / capReq) * 100))}%` : '0%',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="card">
        <div className="card-title">接口速查</div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>协议</th>
                <th>模型列表</th>
                <th>对话 / 生成接口</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>OpenAI</strong></td>
                <td><code>GET /v1/models</code></td>
                <td><code>POST /v1/chat/completions</code></td>
              </tr>
              <tr>
                <td><strong>Gemini 原生</strong></td>
                <td><code>GET /v1beta/models</code></td>
                <td>
                  <code>POST /v1beta/models/&#123;model&#125;:generateContent</code><br />
                  <code>POST /v1beta/models/&#123;model&#125;:streamGenerateContent</code>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
