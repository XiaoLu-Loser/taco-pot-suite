/**
 * 模块职责：系统设置 Tab 页，涵盖本地端口与网络监听、签名模式与多账号调度策略、
 *          关闭窗口托盘行为、抓包开关、界面外观及自定义背景图取色配置。
 * 核心导出：SettingsTab
 */

import React, { useEffect, useState } from 'react';
import { Image as ImageIcon, Trash2 } from 'lucide-react';
import { DashboardSnapshot, GatewayConfig } from '../../shared/types';
import { ToggleSwitch } from '../components/ToggleSwitch';

export interface SettingsTabProps {
  snapshot: DashboardSnapshot;
  customBgUrl: string | null;
  uploadingBg: boolean;
  updateConfig: (patch: Partial<GatewayConfig>) => Promise<void>;
  triggerCustomBgPicker: () => void;
  handleClearCustomBg: () => Promise<void>;
  showToast: (msg: string) => void;
}

export function SettingsTab({
  snapshot,
  customBgUrl,
  uploadingBg,
  updateConfig,
  triggerCustomBgPicker,
  handleClearCustomBg,
  showToast,
}: SettingsTabProps) {
  const [portDraft, setPortDraft] = useState<string>(String(snapshot.config.port));
  const [webViewsDraft, setWebViewsDraft] = useState<string>(String(snapshot.config.activeWebViews));

  useEffect(() => {
    setPortDraft(String(snapshot.config.port));
  }, [snapshot.config.port]);

  useEffect(() => {
    setWebViewsDraft(String(snapshot.config.activeWebViews));
  }, [snapshot.config.activeWebViews]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-desc">端口或监听范围修改后需重启本地服务生效</p>
        </div>
      </div>

      <div className="card">
        <div className="card-title">服务与网络</div>
        <div className="setting-row">
          <div>
            <strong>监听端口</strong>
            <div className="page-desc">默认 18080（范围 1025–65535）</div>
          </div>
          <input
            type="number"
            min={1025}
            max={65535}
            className="input"
            style={{ width: 120 }}
            value={portDraft}
            onChange={(e) => setPortDraft(e.target.value)}
            onBlur={() => {
              const n = Number(portDraft);
              if (Number.isInteger(n) && n >= 1025 && n <= 65535) {
                if (n !== snapshot.config.port) void updateConfig({ port: n });
              } else {
                setPortDraft(String(snapshot.config.port));
                showToast('端口需为 1025–65535 之间的整数');
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </div>
        <div className="setting-row">
          <div>
            <strong>允许局域网访问</strong>
            <div className="page-desc">监听 0.0.0.0，允许同一局域网内的手机或电脑调用</div>
          </div>
          <ToggleSwitch
            ariaLabel="允许局域网访问"
            checked={snapshot.config.allowLan}
            onChange={(checked) => updateConfig({ allowLan: checked })}
          />
        </div>
        <div className="setting-row">
          <div>
            <strong>启用 IPv6 回环监听 (::1)</strong>
            <div className="page-desc">兼容默认优先解析 localhost 为 ::1 的客户端</div>
          </div>
          <ToggleSwitch
            ariaLabel="启用 IPv6 回环监听"
            checked={snapshot.config.ipv6Loopback}
            onChange={(checked) => updateConfig({ ipv6Loopback: checked })}
          />
        </div>
      </div>

      <div className="card">
        <div className="card-title">签名与多账号调度</div>
        <div className="setting-row">
          <div>
            <strong>签名模式</strong>
            <div className="page-desc">轻量 WAA 桥接内存更低；若遇异常可切换完整网页兼容模式</div>
          </div>
          <select
            className="select"
            style={{ width: 200 }}
            value={snapshot.config.signerMode}
            onChange={(e) => updateConfig({ signerMode: e.target.value as GatewayConfig['signerMode'] })}
          >
            <option value="WAA_BRIDGE">轻量 WAA 桥接（推荐）</option>
            <option value="FULL_PAGE">完整网页兼容</option>
          </select>
        </div>
        <div className="setting-row">
          <div>
            <strong>账号调度策略</strong>
            <div className="page-desc">粘性优先使用首个可用账号；轮询在多个可用账号间均匀分发</div>
          </div>
          <select
            className="select"
            style={{ width: 200 }}
            value={snapshot.config.routing}
            onChange={(e) => updateConfig({ routing: e.target.value as GatewayConfig['routing'] })}
          >
            <option value="STICKY">粘性调度</option>
            <option value="ROUND_ROBIN">轮询调度</option>
          </select>
        </div>
        <div className="setting-row">
          <div>
            <strong>高负载 / 临时限流自动重试</strong>
            <div className="page-desc">遇到 429 RPM 或 404 波动时自动等待并重试；触发 503 时跳过同号重试，直接冷却该号对应模型 10 分钟并切换其他账号</div>
          </div>
          <ToggleSwitch
            ariaLabel="高负载或临时限流自动重试"
            checked={snapshot.config.autoRetry}
            onChange={(checked) => updateConfig({ autoRetry: checked })}
          />
        </div>
        <div className="setting-row">
          <div>
            <strong>同时保活的签名页面数</strong>
            <div className="page-desc">范围 1–99，多账号并发时可适当调大（每个页面对应一个常驻签名槽）</div>
          </div>
          <input
            type="number"
            min={1}
            max={99}
            className="input"
            style={{ width: 100 }}
            value={webViewsDraft}
            onChange={(e) => {
              const val = e.target.value;
              setWebViewsDraft(val);
              const n = Number(val);
              if (val !== '' && Number.isInteger(n) && n >= 1 && n <= 99 && n !== snapshot.config.activeWebViews) {
                void updateConfig({ activeWebViews: n });
              }
            }}
            onBlur={() => {
              const n = Number(webViewsDraft);
              if (webViewsDraft !== '' && Number.isInteger(n) && n >= 1 && n <= 99) {
                if (n !== snapshot.config.activeWebViews) void updateConfig({ activeWebViews: n });
              } else {
                setWebViewsDraft(String(snapshot.config.activeWebViews));
                showToast('保活签名页面数需为 1–99 之间的整数');
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </div>
      </div>

      <div className="card">
        <div className="card-title">桌面体验与调试</div>
        <div className="setting-row">
          <div>
            <strong>关闭窗口时的行为</strong>
            <div className="page-desc">
              {snapshot.config.minimizeToTray
                ? '点击关闭按钮时缩小到右下角系统托盘，保持本地反代服务在后台运行'
                : '点击关闭按钮时直接关闭软件，自动停止本地服务并退出后台进程'}
            </div>
          </div>
          <select
            className="select"
            style={{ width: 200 }}
            aria-label="关闭窗口时的行为"
            value={snapshot.config.minimizeToTray ? 'TRAY' : 'EXIT'}
            onChange={(e) => {
              const minimizeToTray = e.target.value === 'TRAY';
              void updateConfig({ minimizeToTray });
              showToast(
                minimizeToTray ? '已设为：关闭窗口时最小化到系统托盘' : '已设为：关闭窗口时直接关闭并退出',
              );
            }}
          >
            <option value="TRAY">最小化到系统托盘</option>
            <option value="EXIT">直接关闭并退出程序</option>
          </select>
        </div>
        <div className="setting-row">
          <div>
            <strong>打开软件时自动启动服务</strong>
            <div className="page-desc">启动桌面客户端后立即监听本地端口</div>
          </div>
          <ToggleSwitch
            ariaLabel="打开软件时自动启动服务"
            checked={snapshot.config.autoStartGateway}
            onChange={(checked) => updateConfig({ autoStartGateway: checked })}
          />
        </div>
        <div className="setting-row">
          <div>
            <strong>保存原始请求与响应报文（排障用）</strong>
            <div className="page-desc">默认关闭；开启后可在「调用记录」查看原始上下游报文</div>
          </div>
          <ToggleSwitch
            ariaLabel="保存原始请求与响应报文"
            checked={snapshot.config.saveCaptures}
            onChange={(checked) => updateConfig({ saveCaptures: checked })}
          />
        </div>
        <div className="setting-row">
          <div>
            <strong>界面外观</strong>
            <div className="page-desc">内置浅色、深色、定制主题，以及支持自动取色的自定义背景图</div>
          </div>
          <select
            className="select"
            style={{ width: 220 }}
            value={snapshot.config.appearance}
            onChange={(e) => {
              const next = e.target.value as GatewayConfig['appearance'];
              if (next === 'CUSTOM' && !(snapshot.config.customBgVersion ?? 0)) {
                triggerCustomBgPicker();
                return;
              }
              void updateConfig({ appearance: next });
            }}
          >
            <option value="SYSTEM">随系统显示</option>
            <option value="LIGHT">白天模式</option>
            <option value="DARK">黑夜模式</option>
            <option value="MIKU">二次元 Miku 风格</option>
            <option value="WATERCOLOR">抽象水彩风格</option>
            <option value="PHANTOM_BLADE">影之刃游戏风格</option>
            <option value="CUSTOM">自定义背景图（自动取色）</option>
          </select>
        </div>
        <div className="setting-row">
          <div>
            <strong>自定义背景图与自适应按钮配色</strong>
            <div className="page-desc">
              选择本地图片后自动分析主色调与明暗，全站按钮、开关与高亮色将随背景图实时变化
            </div>
            {snapshot.config.customBgPalette && (
              <div className="custom-bg-palette-meta">
                <span
                  className="palette-swatch"
                  style={{ background: snapshot.config.customBgPalette.accent }}
                  title={`主色 ${snapshot.config.customBgPalette.accent}`}
                />
                <span
                  className="palette-swatch"
                  style={{ background: snapshot.config.customBgPalette.accent2 }}
                  title={`辅色 ${snapshot.config.customBgPalette.accent2}`}
                />
                <span>
                  已提取配色 {snapshot.config.customBgPalette.accent.toUpperCase()} ·{' '}
                  {snapshot.config.customBgPalette.isDark ? '深色底适配' : '浅色底适配'}
                </span>
              </div>
            )}
          </div>
          <div className="row-actions">
            {customBgUrl && (
              <img
                className="custom-bg-thumb"
                src={customBgUrl}
                alt="自定义背景预览"
                onClick={triggerCustomBgPicker}
                title="点击更换背景图"
              />
            )}
            <button
              className={`btn ${(snapshot.config.customBgVersion ?? 0) > 0 ? '' : 'btn-primary'}`}
              disabled={uploadingBg}
              onClick={triggerCustomBgPicker}
            >
              <ImageIcon size={14} />
              {uploadingBg
                ? '处理中...'
                : (snapshot.config.customBgVersion ?? 0) > 0
                  ? '更换背景图'
                  : '选择背景图'}
            </button>
            {(snapshot.config.customBgVersion ?? 0) > 0 && (
              <button
                className="btn btn-danger-ghost"
                disabled={uploadingBg}
                onClick={handleClearCustomBg}
              >
                <Trash2 size={14} /> 移除
              </button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
