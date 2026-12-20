'use strict';

/**
 * 模块职责：主播控场台 (/host) 完整 CSS 样式表（含登录页、多房间切换栏、统计卡片、
 *          开奖发起区、成员与聊天管理、黑名单、台账及 Discord/密码配置表单样式）。
 * 依赖关系：无外部或内部模块依赖。
 * 核心导出：{ HOST_STYLES }
 */

const HOST_STYLES = `
    :root {
      --bg: #07090f;
      --card: rgba(15, 19, 31, 0.92);
      --border: rgba(255, 255, 255, 0.1);
      --text: #eef2ff;
      --muted: #94a3b8;
      --accent: #f59e0b;
      --red: #ef4444;
      --green: #22c55e;
      --cyan: #38bdf8;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      min-height: 100vh;
      background:
        radial-gradient(800px 440px at 10% -5%, rgba(245, 158, 11, 0.14), transparent 60%),
        radial-gradient(640px 400px at 95% 0%, rgba(239, 68, 68, 0.12), transparent 60%),
        var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    a { color: inherit; text-decoration: none; }
    button { font-family: inherit; cursor: pointer; }

    .login-wrap {
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 20px;
    }
    .login-card {
      width: 100%;
      max-width: 400px;
      padding: 28px;
      border-radius: 18px;
      background: var(--card);
      border: 1px solid rgba(245, 158, 11, 0.35);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.6);
    }

    .topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      backdrop-filter: blur(12px);
      background: rgba(7, 9, 15, 0.88);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .container {
      max-width: 1380px;
      margin: 0 auto;
      padding: 18px 20px 36px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .stats-row {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
    }
    @media (max-width: 860px) {
      .stats-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid-2 { grid-template-columns: 1fr !important; }
    }
    .stat-card {
      padding: 14px 16px;
      border-radius: 14px;
      background: var(--card);
      border: 1px solid var(--border);
    }
    .stat-label { font-size: 12px; color: var(--muted); }
    .stat-val { font-size: 26px; font-weight: 900; margin-top: 4px; }

    .grid-2 {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      align-items: start;
    }
    .card {
      padding: 18px;
      border-radius: 16px;
      background: var(--card);
      border: 1px solid var(--border);
    }
    .card.hero {
      border-color: rgba(245, 158, 11, 0.42);
      box-shadow: 0 10px 34px rgba(245, 158, 11, 0.08);
    }
    .card-title {
      font-size: 16px;
      font-weight: 800;
      margin: 0 0 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }

    .field { margin-bottom: 12px; }
    .field label {
      display: block;
      font-size: 12.5px;
      color: #cbd5e1;
      font-weight: 600;
      margin-bottom: 5px;
    }
    .input, .select, .textarea {
      width: 100%;
      padding: 9px 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: rgba(5, 8, 15, 0.9);
      color: var(--text);
      font-size: 13.5px;
      outline: none;
      font-family: inherit;
    }
    .input:focus, .select:focus, .textarea:focus { border-color: rgba(245, 158, 11, 0.6); }
    .input:disabled { opacity: 0.6; cursor: not-allowed; }
    .textarea { resize: vertical; min-height: 82px; line-height: 1.5; }

    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .row > .grow { flex: 1; min-width: 150px; }

    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 8px 14px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.06);
      color: var(--text);
      font-size: 13px;
      font-weight: 700;
      transition: all 0.15s ease;
    }
    .btn:hover { background: rgba(255, 255, 255, 0.12); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-primary {
      background: linear-gradient(135deg, #f59e0b, #ef4444);
      border: none;
      color: #fff;
      box-shadow: 0 6px 20px rgba(245, 158, 11, 0.3);
    }
    .btn-green {
      background: rgba(34, 197, 94, 0.16);
      border-color: rgba(34, 197, 94, 0.45);
      color: #86efac;
    }
    .btn-red {
      background: rgba(239, 68, 68, 0.15);
      border-color: rgba(239, 68, 68, 0.45);
      color: #fca5a5;
    }
    .btn-amber {
      background: rgba(245, 158, 11, 0.18);
      border-color: rgba(245, 158, 11, 0.5);
      color: #fde68a;
    }
    .btn-sm { padding: 4px 9px; font-size: 12px; border-radius: 8px; }
    .btn.active-tab {
      background: rgba(245, 158, 11, 0.22);
      border-color: rgba(245, 158, 11, 0.6);
      color: #fde68a;
    }

    .mode-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 9px;
    }
    @media (max-width: 640px) {
      .mode-grid { grid-template-columns: 1fr; }
    }
    .mode-opt {
      padding: 11px 12px;
      border-radius: 12px;
      border: 1.5px solid var(--border);
      background: rgba(255, 255, 255, 0.03);
      text-align: left;
      color: var(--text);
    }
    .mode-opt.active {
      border-color: #f59e0b;
      background: rgba(245, 158, 11, 0.14);
      box-shadow: 0 0 18px rgba(245, 158, 11, 0.18);
    }
    .mode-opt-title { font-size: 13.5px; font-weight: 800; }
    .mode-opt-desc { font-size: 11.5px; color: var(--muted); margin-top: 3px; }

    .list-box {
      max-height: 310px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .list-item {
      padding: 9px 11px;
      border-radius: 11px;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.07);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .user-cell {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
      flex: 1;
    }
    .user-cell img {
      width: 30px;
      height: 30px;
      border-radius: 50%;
      flex-shrink: 0;
    }
    .truncate { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      background: rgba(255, 255, 255, 0.08);
      color: #cbd5e1;
    }
    .pill-win { background: rgba(250, 204, 21, 0.18); color: #fde047; }
    .pill-mute { background: rgba(239, 68, 68, 0.2); color: #fca5a5; }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      word-break: break-all;
    }
    .warn-box {
      padding: 10px 12px;
      border-radius: 10px;
      background: rgba(239, 68, 68, 0.14);
      border: 1px solid rgba(239, 68, 68, 0.45);
      color: #fecaca;
      font-size: 12.5px;
      margin-bottom: 12px;
    }
    .hint { font-size: 12px; color: var(--muted); line-height: 1.5; }
    .check-row {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 13px;
      cursor: pointer;
      user-select: none;
    }
    .toast {
      position: fixed;
      bottom: 22px;
      left: 50%;
      transform: translateX(-50%) translateY(20px);
      z-index: 90;
      padding: 10px 18px;
      border-radius: 12px;
      background: rgba(15, 23, 42, 0.96);
      border: 1px solid rgba(245, 158, 11, 0.5);
      color: #fff;
      font-size: 13.5px;
      font-weight: 600;
      opacity: 0;
      pointer-events: none;
      transition: all 0.2s ease;
    }
    .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

    .host-rooms-card {
      padding: 14px 16px;
      border-radius: 16px;
      background: radial-gradient(500px 180px at 0% 0%, rgba(245, 158, 11, 0.12), transparent 65%), var(--card);
      border: 1px solid rgba(245, 158, 11, 0.3);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .host-rooms-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
    .host-rooms-bar { display: flex; align-items: center; gap: 8px; overflow-x: auto; padding-bottom: 2px; }
    .host-room-tab {
      display: inline-flex; align-items: center; gap: 7px; padding: 7px 12px; border-radius: 11px;
      border: 1.5px solid rgba(255, 255, 255, 0.1); background: rgba(255, 255, 255, 0.04);
      color: #cbd5e1; font-size: 13px; font-weight: 700; white-space: nowrap; flex-shrink: 0;
      transition: all 0.15s ease;
    }
    .host-room-tab:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
    .host-room-tab.active {
      background: color-mix(in srgb, var(--rc, #f59e0b) 22%, rgba(15, 23, 42, 0.92));
      border-color: var(--rc, #f59e0b); color: #fff;
      box-shadow: 0 0 18px color-mix(in srgb, var(--rc, #f59e0b) 28%, transparent);
    }
    .host-room-tab.disabled-room { opacity: 0.55; border-style: dashed; }
    .host-room-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
    .host-room-dot.open { background: #22c55e; }
    .host-room-dot.locked { background: #f59e0b; }
    .host-room-dot.drawing { background: #ef4444; box-shadow: 0 0 8px #ef4444; }
    .room-badge-pill {
      display: inline-flex; align-items: center; gap: 5px; padding: 2px 9px; border-radius: 999px;
      font-size: 11.5px; font-weight: 800;
      background: color-mix(in srgb, var(--rc, #f59e0b) 22%, rgba(255, 255, 255, 0.05));
      border: 1px solid color-mix(in srgb, var(--rc, #f59e0b) 55%, transparent); color: #fff;
    }
    .modal-backdrop {
      position: fixed; inset: 0; z-index: 98; background: rgba(2, 5, 12, 0.78); backdrop-filter: blur(8px);
      display: none; align-items: center; justify-content: center; padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal-card {
      width: 100%; max-width: 560px; max-height: 90vh; overflow-y: auto; padding: 22px; border-radius: 18px;
      background: #0d1220; border: 1px solid rgba(245, 158, 11, 0.42); box-shadow: 0 24px 64px rgba(0, 0, 0, 0.68);
    }
    .color-swatch-row { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 5px; }
    .color-swatch { width: 24px; height: 24px; border-radius: 50%; border: 2px solid rgba(255, 255, 255, 0.25); padding: 0; }
`;

module.exports = { HOST_STYLES };
