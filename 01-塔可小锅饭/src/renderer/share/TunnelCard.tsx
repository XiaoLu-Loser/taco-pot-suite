/**
 * 模块职责：Cloudflare Quick / Named 隧道与自定义域名/FRP 公网入口配置卡片，
 *          包含折叠态实时公网地址条、穿透模式切换、代理自动检测、组件下载与实时穿透日志折叠区。
 * 核心导出：TunnelCard
 */

import React, { useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Wifi,
} from 'lucide-react';
import { PublicAccessConfig, TunnelStatus } from '../../shared/types';
import { buildFrpcTemplate, TUNNEL_MODE_OPTIONS } from './shareHelpers';

export interface TunnelCardProps {
  pub: PublicAccessConfig;
  tunnelStatus?: TunnelStatus;
  activePublicUrl: string | null;
  boundPort: number;
  showPanel: boolean;
  setShowPanel: (open: boolean) => void;
  busyTunnel: boolean;
  onUpdatePublic: (patch: Partial<PublicAccessConfig>) => Promise<void>;
  onDownloadCf: () => Promise<void>;
  onDetectProxy: () => Promise<void>;
  copy: (text: string, label: string) => Promise<void>;
}

export function TunnelCard({
  pub,
  tunnelStatus,
  activePublicUrl,
  boundPort,
  showPanel,
  setShowPanel,
  busyTunnel,
  onUpdatePublic,
  onDownloadCf,
  onDetectProxy,
  copy,
}: TunnelCardProps) {
  const [showTunnelLogs, setShowTunnelLogs] = useState(false);
  const tunnelPhase = tunnelStatus?.phase ?? 'STOPPED';

  const copyFrpcTemplate = () => {
    void copy(buildFrpcTemplate(boundPort, pub.customBaseUrl), 'frpc.toml 穿透模板');
  };

  return (
    <>
      {activePublicUrl && !showPanel && (
        <div className="taco-live-strip" style={{ marginBottom: 14 }}>
          <div className="row-actions" style={{ minWidth: 0, flex: 1 }}>
            <span className="badge badge-success">公网 HTTPS</span>
            <code className="taco-live-url" title={activePublicUrl}>{activePublicUrl}/v1</code>
          </div>
          <div className="row-actions">
            <button className="btn btn-sm btn-primary" onClick={() => copy(`${activePublicUrl}/v1`, '公网 OpenAI 地址')}>
              <Copy size={12} /> 复制地址
            </button>
            <button className="btn btn-sm" onClick={() => window.open(activePublicUrl, '_blank')}>
              <ExternalLink size={12} /> 查余量页
            </button>
            <button className="btn btn-sm" onClick={() => setShowPanel(true)}>
              设置
            </button>
          </div>
        </div>
      )}

      {showPanel && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="card-title">
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Globe size={15} style={{ color: 'var(--accent)' }} />
              公网穿透入口（管理后台仅限本机 127.0.0.1，对外仅暴露 API 与访客查余量页）
            </span>
            <button className="btn btn-sm" onClick={() => setShowPanel(false)}>收起</button>
          </div>

          <div className="taco-mode-grid">
            {TUNNEL_MODE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`taco-mode-pill ${pub.mode === opt.value ? 'active' : ''}`}
                onClick={() => onUpdatePublic({ mode: opt.value })}
              >
                <strong>{opt.label}</strong>
                <span>{opt.desc}</span>
              </button>
            ))}
          </div>

          {activePublicUrl && (
            <div className="taco-live-banner">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="mono-box" style={{ background: 'rgba(0,0,0,0.22)' }}>
                  <span title={activePublicUrl}>{activePublicUrl}/v1</span>
                  <div className="row-actions">
                    <button className="btn btn-sm btn-primary" onClick={() => copy(`${activePublicUrl}/v1`, '公网 OpenAI 地址')}>
                      <Copy size={12} /> 复制 OpenAI
                    </button>
                    <button className="btn btn-sm" onClick={() => copy(activePublicUrl, '公网根地址 / Gemini')}>
                      <Copy size={12} /> 复制根地址
                    </button>
                    <button className="btn btn-sm" onClick={() => window.open(activePublicUrl, '_blank')}>
                      <ExternalLink size={12} /> 打开查余量页
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tunnelStatus?.error && (
            <div className="banner banner-danger" style={{ marginTop: 10, marginBottom: 0 }}>
              <div style={{ fontSize: 12.5 }}>{tunnelStatus.error}</div>
            </div>
          )}

          {(pub.mode === 'CLOUDFLARE_QUICK' || pub.mode === 'CLOUDFLARE_NAMED') && (
            <div style={{ marginTop: 12 }}>
              {pub.mode === 'CLOUDFLARE_NAMED' && (
                <div className="grid-2" style={{ marginBottom: 10 }}>
                  <div>
                    <div className="stat-label" style={{ marginBottom: 5 }}>Cloudflare Tunnel Token</div>
                    <input
                      type="password"
                      className="input"
                      placeholder="粘贴 Zero Trust Tunnel Token..."
                      value={pub.cfToken}
                      onChange={(e) => onUpdatePublic({ cfToken: e.target.value })}
                    />
                  </div>
                  <div>
                    <div className="stat-label" style={{ marginBottom: 5 }}>绑定公网域名</div>
                    <input
                      type="text"
                      className="input"
                      placeholder="如 https://api.example.com"
                      value={pub.cfHostname}
                      onChange={(e) => onUpdatePublic({ cfHostname: e.target.value })}
                    />
                  </div>
                </div>
              )}

              <div className="grid-2">
                <div>
                  <div className="stat-label" style={{ marginBottom: 5 }}>穿透代理（可选，如 http://127.0.0.1:7897）</div>
                  <div className="row-actions">
                    <input
                      type="text"
                      className="input"
                      style={{ flex: 1 }}
                      placeholder="留空直连，或填入本机代理"
                      value={pub.proxyUrl}
                      onChange={(e) => onUpdatePublic({ proxyUrl: e.target.value })}
                    />
                    <button className="btn btn-sm" onClick={onDetectProxy}>
                      <Wifi size={12} /> 检测代理
                    </button>
                  </div>
                </div>
                <div>
                  <div className="stat-label" style={{ marginBottom: 5 }}>传输协议与穿透组件</div>
                  <div className="row-actions">
                    <select
                      className="select"
                      style={{ width: 150 }}
                      value={pub.cfProtocol}
                      onChange={(e) => onUpdatePublic({ cfProtocol: e.target.value as 'http2' | 'quic' | 'auto' })}
                    >
                      <option value="http2">HTTP/2（推荐）</option>
                      <option value="auto">自动选择</option>
                      <option value="quic">QUIC (UDP)</option>
                    </select>
                    {tunnelStatus?.cloudflaredInstalled ? (
                      <span className="badge badge-success">
                        <Check size={11} /> 组件已就绪
                      </span>
                    ) : (
                      <button
                        className="btn btn-sm"
                        disabled={busyTunnel || tunnelPhase === 'DOWNLOADING'}
                        onClick={onDownloadCf}
                      >
                        <Download size={12} /> 下载组件
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {pub.mode === 'CUSTOM_URL' && (
            <div className="grid-2" style={{ marginTop: 12 }}>
              <div>
                <div className="stat-label" style={{ marginBottom: 5 }}>自定义公网访问地址</div>
                <input
                  type="text"
                  className="input"
                  placeholder="https://api.example.com 或 http://your-host:18090"
                  value={pub.customBaseUrl}
                  onChange={(e) => onUpdatePublic({ customBaseUrl: e.target.value })}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
                <button className="btn btn-sm" onClick={copyFrpcTemplate}>
                  <Copy size={12} /> 复制 frpc.toml
                </button>
                <label className="taco-check-inline">
                  <input
                    type="checkbox"
                    checked={pub.allowAnyPublicHost}
                    onChange={(e) => onUpdatePublic({ allowAnyPublicHost: e.target.checked })}
                  />
                  放行任意公网 Host
                </label>
              </div>
            </div>
          )}

          <div className="taco-tunnel-footer">
            <label className="taco-check-inline">
              <input
                type="checkbox"
                checked={pub.guestPortalEnabled}
                onChange={(e) => onUpdatePublic({ guestPortalEnabled: e.target.checked })}
              />
              开放访客查余量页
            </label>
            <label className="taco-check-inline">
              <input
                type="checkbox"
                checked={pub.autoStartTunnel}
                onChange={(e) => onUpdatePublic({ autoStartTunnel: e.target.checked })}
              />
              启动服务时自动开公网
            </label>
            {tunnelStatus && tunnelStatus.logs.length > 0 && (
              <button
                className="btn btn-sm"
                style={{ marginLeft: 'auto' }}
                onClick={() => setShowTunnelLogs((v) => !v)}
              >
                {showTunnelLogs ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                穿透日志 ({tunnelStatus.logs.length})
              </button>
            )}
          </div>
          {showTunnelLogs && tunnelStatus && tunnelStatus.logs.length > 0 && (
            <pre className="pre-box" style={{ marginTop: 10, maxHeight: 150, fontSize: 11.5 }}>
              {tunnelStatus.logs.join('\n')}
            </pre>
          )}
        </div>
      )}
    </>
  );
}
