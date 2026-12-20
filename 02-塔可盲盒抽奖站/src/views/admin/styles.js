/**
 * 模块职责：管理后台页面的完整内联 CSS 样式表（深色控制台主题、KPI 网格、表格与弹窗样式）。
 * 依赖关系：无外部或内部依赖。
 * 核心导出：ADMIN_STYLES
 */
'use strict';

const ADMIN_STYLES = `
  :root {
    --bg: #090d18;
    --panel: rgba(17, 24, 42, 0.88);
    --panel-2: rgba(24, 33, 56, 0.9);
    --border: rgba(255, 255, 255, 0.09);
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #f59e0b;
    --accent-2: #fb7185;
    --ok: #34d399;
    --info: #38bdf8;
    --danger: #f87171;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    color: var(--text);
    background:
      radial-gradient(ellipse 800px 420px at 12% 0%, rgba(245, 158, 11, 0.13), transparent 65%),
      radial-gradient(ellipse 700px 420px at 90% 8%, rgba(56, 189, 248, 0.11), transparent 65%),
      var(--bg);
    font-size: 13.5px; line-height: 1.5;
  }
  .login-wrap { min-height: 100vh; display: grid; place-items: center; padding: 20px; }
  .login-card {
    width: 100%; max-width: 400px; padding: 28px 24px; border-radius: 20px;
    background: var(--panel); border: 1px solid rgba(245, 158, 11, 0.3);
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.55);
  }
  .login-card h1 { font-size: 20px; margin-bottom: 6px; }
  .login-card p { font-size: 12.5px; color: var(--muted); margin-bottom: 18px; }

  .app { display: none; max-width: 1220px; margin: 0 auto; padding: 20px 18px 60px; }
  .app.show { display: block; }
  .header {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 14px 18px; border-radius: 16px; background: var(--panel); border: 1px solid var(--border);
    margin-bottom: 14px;
  }
  .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  .tab {
    padding: 8px 15px; border-radius: 11px; border: 1px solid var(--border);
    background: rgba(255,255,255,0.04); color: var(--muted); cursor: pointer; font-weight: 600; font-size: 13px;
  }
  .tab.active {
    background: linear-gradient(135deg, rgba(245, 158, 11, 0.25), rgba(251, 113, 133, 0.2));
    border-color: rgba(245, 158, 11, 0.5); color: #fde68a;
  }
  .pane { display: none; }
  .pane.active { display: block; }

  .card {
    background: var(--panel); border: 1px solid var(--border); border-radius: 16px;
    padding: 18px; margin-bottom: 14px;
  }
  .card-title {
    font-size: 15px; font-weight: 800; margin-bottom: 12px;
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  }
  .grid-6 { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 12px; margin-bottom: 14px; }
  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; }
  .grid-3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; }
  .kpi {
    padding: 15px; border-radius: 14px; background: var(--panel); border: 1px solid var(--border);
  }
  .kpi-label { font-size: 12px; color: var(--muted); }
  .kpi-val { font-size: 26px; font-weight: 900; margin-top: 4px; font-variant-numeric: tabular-nums; }

  .field { margin-bottom: 10px; }
  .field label { display: block; font-size: 12px; color: var(--muted); margin-bottom: 4px; }
  .input, .select, .textarea {
    width: 100%; padding: 9px 11px; border-radius: 10px;
    background: rgba(4, 7, 16, 0.72); border: 1px solid rgba(255, 255, 255, 0.13);
    color: var(--text); font-size: 13px; outline: none; font-family: inherit;
  }
  .textarea { min-height: 110px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12.5px; }
  .input:focus, .select:focus, .textarea:focus { border-color: var(--accent); }

  .btn {
    border: 1px solid var(--border); background: rgba(255,255,255,0.06); color: var(--text);
    padding: 8px 13px; border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px; text-decoration: none;
  }
  .btn:hover:not(:disabled) { background: rgba(255,255,255,0.12); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-primary { background: linear-gradient(135deg, #f59e0b, #fb7185); border-color: transparent; color: #1a0f02; font-weight: 800; }
  .btn-ok { background: rgba(52, 211, 153, 0.18); border-color: rgba(52, 211, 153, 0.4); color: #6ee7b7; }
  .btn-danger { background: rgba(248, 113, 113, 0.16); border-color: rgba(248, 113, 113, 0.4); color: #fca5a5; }
  .btn-sm { padding: 5px 9px; font-size: 12px; border-radius: 8px; }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }

  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { padding: 9px 10px; text-align: left; border-bottom: 1px solid rgba(255,255,255,0.06); vertical-align: middle; }
  th { color: var(--muted); font-weight: 600; white-space: nowrap; }
  .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; }
  .badge {
    display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700;
  }
  .b-ok { background: rgba(52, 211, 153, 0.16); color: #6ee7b7; }
  .b-warn { background: rgba(245, 158, 11, 0.18); color: #fde68a; }
  .b-info { background: rgba(56, 189, 248, 0.16); color: #7dd3fc; }
  .b-danger { background: rgba(248, 113, 113, 0.16); color: #fca5a5; }
  .b-muted { background: rgba(148, 163, 184, 0.15); color: #cbd5e1; }

  .code-box {
    padding: 10px 12px; border-radius: 10px; background: rgba(0, 0, 0, 0.42);
    border: 1px solid rgba(255,255,255,0.1); font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12.5px; word-break: break-all; display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  .pre {
    padding: 12px; border-radius: 10px; background: rgba(0, 0, 0, 0.45);
    border: 1px solid rgba(255,255,255,0.1); font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px; white-space: pre-wrap; overflow-x: auto; color: #cbd5e1;
  }
  .check-inline { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; font-size: 13px; }

  .modal-mask {
    position: fixed; inset: 0; background: rgba(3, 6, 14, 0.78); backdrop-filter: blur(6px);
    display: none; align-items: center; justify-content: center; z-index: 90; padding: 16px;
  }
  .modal-mask.show { display: flex; }
  .modal {
    width: 100%; max-width: 600px; max-height: 90vh; overflow-y: auto;
    padding: 22px; border-radius: 18px; background: var(--panel-2);
    border: 1px solid rgba(245, 158, 11, 0.4);
  }
  .toast {
    position: fixed; bottom: 24px; left: 50%; transform: translateX(-50%) translateY(16px);
    background: #0f172a; border: 1px solid rgba(245, 158, 11, 0.5); color: #fff;
    padding: 9px 16px; border-radius: 11px; font-size: 13px; opacity: 0; pointer-events: none;
    transition: all 0.2s; z-index: 120;
  }
  .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
`;

module.exports = { ADMIN_STYLES };
