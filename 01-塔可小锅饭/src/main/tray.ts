import { app, clipboard, Menu, nativeImage, Tray } from 'electron';
import { GatewayPhase } from '../shared/types';
import { resolveResourcePath } from './storage';

export interface TrayCallbacks {
  onShowWindow: () => void;
  onToggleGateway: () => void;
  onQuit: () => void;
  getPhase: () => GatewayPhase;
  getBaseUrl: () => string;
  getApiKey: () => string;
}

export class GatewayTray {
  private tray: Tray | null = null;

  constructor(private readonly callbacks: TrayCallbacks) {}

  init(): void {
    if (this.tray) return;
    const iconPath = resolveResourcePath('AppIcon.png');
    const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
    this.tray = new Tray(icon);
    this.tray.setToolTip('GG Gateway');
    this.tray.on('click', () => this.callbacks.onShowWindow());
    this.tray.on('double-click', () => this.callbacks.onShowWindow());
    this.refreshMenu();
  }

  refreshMenu(): void {
    if (!this.tray) return;
    const phase = this.callbacks.getPhase();
    const statusText =
      phase === 'RUNNING' ? '状态：运行中' : phase === 'STARTING' ? '状态：启动中...' : '状态：已停止';
    const toggleLabel = phase === 'STOPPED' ? '启动本地服务' : '停止本地服务';

    this.tray.setToolTip(`GG Gateway (${statusText})`);
    const menu = Menu.buildFromTemplate([
      { label: statusText, enabled: false },
      { type: 'separator' },
      { label: '打开主界面', click: () => this.callbacks.onShowWindow() },
      { label: toggleLabel, click: () => this.callbacks.onToggleGateway() },
      { type: 'separator' },
      {
        label: '复制 OpenAI Base URL',
        click: () => clipboard.writeText(`${this.callbacks.getBaseUrl()}/v1`),
      },
      {
        label: '复制 API Key',
        click: () => clipboard.writeText(this.callbacks.getApiKey()),
      },
      { type: 'separator' },
      {
        label: '退出 GG Gateway',
        click: () => {
          this.callbacks.onQuit();
          app.quit();
        },
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    this.tray?.destroy();
    this.tray = null;
  }
}
