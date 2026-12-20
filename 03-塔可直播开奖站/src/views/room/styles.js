'use strict';

/**
 * 模块职责：观众直播开奖大厅完整 CSS 样式表（含顶栏、开奖舞台、弹幕层、老虎机/矩阵/聚光灯/炸金花样式、
 *          成员墙、开奖记录、右侧实时聊天室及中奖弹窗样式）。
 * 依赖关系：无外部或内部模块依赖。
 * 核心导出：{ ROOM_STYLES }
 */

const ROOM_STYLES = `
    :root {
      --bg: #07090f;
      --bg-card: rgba(15, 19, 31, 0.88);
      --bg-panel: rgba(11, 14, 24, 0.92);
      --border: rgba(255, 255, 255, 0.09);
      --border-strong: rgba(255, 179, 71, 0.35);
      --text: #eef2ff;
      --muted: #94a3b8;
      --accent: #f59e0b;
      --accent-2: #ef4444;
      --cyan: #38bdf8;
      --green: #22c55e;
      --discord: #5865f2;
      --discord-hover: #4752c4;
      --radius: 16px;
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100vh;
      background:
        radial-gradient(900px 500px at 15% -10%, rgba(245, 158, 11, 0.14), transparent 60%),
        radial-gradient(700px 460px at 90% 5%, rgba(239, 68, 68, 0.12), transparent 60%),
        radial-gradient(600px 480px at 50% 100%, rgba(56, 189, 248, 0.09), transparent 65%),
        var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    a { color: inherit; text-decoration: none; }
    button { font-family: inherit; cursor: pointer; }
    ::-webkit-scrollbar { width: 6px; height: 6px; }
    ::-webkit-scrollbar-thumb { background: rgba(148, 163, 184, 0.28); border-radius: 99px; }

    /* Top Header */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      backdrop-filter: blur(14px);
      background: rgba(7, 9, 15, 0.84);
      border-bottom: 1px solid var(--border);
      padding: 12px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .brand-icon {
      width: 40px;
      height: 40px;
      border-radius: 12px;
      background: linear-gradient(135deg, #f59e0b, #ef4444);
      display: grid;
      place-items: center;
      font-size: 20px;
      box-shadow: 0 0 24px rgba(245, 158, 11, 0.35);
      flex-shrink: 0;
    }
    .brand-title {
      font-size: 17px;
      font-weight: 800;
      letter-spacing: 0.3px;
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .brand-sub {
      font-size: 12px;
      color: var(--muted);
      margin-top: 2px;
    }
    .live-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(34, 197, 94, 0.14);
      border: 1px solid rgba(34, 197, 94, 0.4);
      color: #4ade80;
    }
    .live-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #22c55e;
      box-shadow: 0 0 8px #22c55e;
      animation: pulse 1.6s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; transform: scale(1); }
      50% { opacity: 0.45; transform: scale(0.8); }
    }

    .top-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .stat-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 11px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid var(--border);
      font-size: 12px;
      color: #cbd5e1;
      font-weight: 600;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 7px 13px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: rgba(255, 255, 255, 0.06);
      color: var(--text);
      font-size: 13px;
      font-weight: 600;
      transition: all 0.15s ease;
    }
    .btn:hover { background: rgba(255, 255, 255, 0.12); transform: translateY(-1px); }
    .btn:disabled { opacity: 0.5; cursor: not-allowed; transform: none; }
    .btn-discord {
      background: var(--discord);
      border-color: rgba(255, 255, 255, 0.15);
      color: #fff;
    }
    .btn-discord:hover { background: var(--discord-hover); }
    .btn-primary {
      background: linear-gradient(135deg, #f59e0b, #ef4444);
      border: none;
      color: #fff;
      box-shadow: 0 6px 24px rgba(245, 158, 11, 0.3);
    }
    .btn-primary:hover { filter: brightness(1.08); }
    .btn-green {
      background: rgba(34, 197, 94, 0.16);
      border-color: rgba(34, 197, 94, 0.4);
      color: #86efac;
    }
    .btn-ghost {
      background: transparent;
      border-color: var(--border);
      color: var(--muted);
    }
    .btn-active {
      background: rgba(245, 158, 11, 0.18);
      border-color: rgba(245, 158, 11, 0.5);
      color: #fcd34d;
    }

    .user-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px 4px 5px;
      border-radius: 999px;
      background: rgba(88, 101, 242, 0.16);
      border: 1px solid rgba(88, 101, 242, 0.4);
      font-size: 13px;
      font-weight: 600;
    }
    .user-pill img {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      object-fit: cover;
    }

    /* Main Workspace Layout */
    .layout {
      max-width: 1560px;
      margin: 0 auto;
      padding: 16px 20px 28px;
      display: grid;
      grid-template-columns: minmax(0, 1.85fr) 360px;
      gap: 18px;
      align-items: start;
    }
    @media (max-width: 1080px) {
      .layout { grid-template-columns: 1fr; }
      .chat-card { height: 520px !important; position: static !important; }
    }

    .card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      backdrop-filter: blur(12px);
    }

    /* Announcement Banner */
    .announce-bar {
      padding: 11px 16px;
      margin-bottom: 16px;
      border-radius: 12px;
      background: linear-gradient(90deg, rgba(245, 158, 11, 0.14), rgba(239, 68, 68, 0.08));
      border: 1px solid rgba(245, 158, 11, 0.28);
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 13.5px;
      color: #fde68a;
    }

    /* Draw Theater */
    .theater {
      position: relative;
      overflow: hidden;
      min-height: 500px;
      padding: 20px 22px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      background:
        radial-gradient(640px 280px at 50% 0%, rgba(245, 158, 11, 0.14), transparent 70%),
        linear-gradient(180deg, rgba(16, 21, 36, 0.95), rgba(9, 12, 21, 0.98));
      border: 1px solid rgba(245, 158, 11, 0.22);
      box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
    }
    .theater.drawing {
      border-color: rgba(245, 158, 11, 0.65);
      box-shadow: 0 0 42px rgba(245, 158, 11, 0.22), inset 0 0 40px rgba(239, 68, 68, 0.12);
    }
    .theater.zjh-felt {
      background:
        radial-gradient(680px 340px at 50% 45%, rgba(16, 185, 129, 0.22), rgba(6, 78, 59, 0.16) 55%, rgba(7, 10, 18, 0.98) 100%);
      border-color: rgba(250, 204, 21, 0.55);
      box-shadow: 0 0 44px rgba(16, 185, 129, 0.2), inset 0 0 48px rgba(6, 78, 59, 0.28);
    }
    .theater-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
      position: relative;
      z-index: 3;
    }
    .stage-status {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 5px 12px;
      border-radius: 999px;
      font-size: 12.5px;
      font-weight: 700;
      background: rgba(56, 189, 248, 0.12);
      border: 1px solid rgba(56, 189, 248, 0.35);
      color: #7dd3fc;
    }
    .stage-status.locked {
      background: rgba(245, 158, 11, 0.15);
      border-color: rgba(245, 158, 11, 0.45);
      color: #fcd34d;
    }
    .stage-status.rolling {
      background: rgba(239, 68, 68, 0.2);
      border-color: rgba(239, 68, 68, 0.6);
      color: #fca5a5;
    }
    .theater-body {
      position: relative;
      z-index: 3;
      flex: 1;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 14px 0;
      min-height: 390px;
    }

    /* Danmaku Layer */
    .danmaku-layer {
      position: absolute;
      inset: 0;
      pointer-events: none;
      overflow: hidden;
      z-index: 6;
    }
    .danmaku-item {
      position: absolute;
      left: 100%;
      white-space: nowrap;
      font-size: 14px;
      font-weight: 700;
      padding: 4px 12px;
      border-radius: 999px;
      background: rgba(7, 10, 18, 0.68);
      border: 1px solid rgba(255, 255, 255, 0.14);
      color: #f8fafc;
      text-shadow: 0 1px 4px rgba(0, 0, 0, 0.9);
      animation: danmakuMove linear forwards;
    }
    .danmaku-item.host {
      background: rgba(245, 158, 11, 0.25);
      border-color: rgba(245, 158, 11, 0.7);
      color: #fde68a;
    }
    @keyframes danmakuMove {
      from { transform: translateX(0); }
      to { transform: translateX(-1400px); }
    }

    /* Confetti Canvas */
    #confettiCanvas {
      position: fixed;
      inset: 0;
      width: 100vw;
      height: 100vh;
      pointer-events: none;
      z-index: 60;
    }

    /* Idle Hero */
    .idle-box {
      text-align: center;
      max-width: 560px;
    }
    .idle-badge {
      display: inline-block;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 1.5px;
      color: #fbbf24;
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.35);
      padding: 4px 12px;
      border-radius: 999px;
      margin-bottom: 12px;
    }
    .idle-title {
      font-size: 28px;
      font-weight: 900;
      margin: 0 0 10px;
      background: linear-gradient(90deg, #fff, #fde68a, #fb923c);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .idle-desc {
      color: var(--muted);
      font-size: 14px;
      line-height: 1.65;
      margin: 0 0 22px;
    }
    .cta-row {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .btn-lg {
      padding: 12px 26px;
      font-size: 15px;
      border-radius: 13px;
      font-weight: 800;
    }

    /* Countdown */
    .countdown-wrap {
      text-align: center;
    }
    .prize-banner {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 16px;
      border-radius: 999px;
      background: rgba(245, 158, 11, 0.18);
      border: 1px solid rgba(245, 158, 11, 0.5);
      color: #fde68a;
      font-size: 14px;
      font-weight: 800;
      margin-bottom: 14px;
    }
    .countdown-num {
      font-size: 104px;
      font-weight: 900;
      line-height: 1;
      background: linear-gradient(180deg, #fff, #fbbf24, #ef4444);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
      filter: drop-shadow(0 0 28px rgba(245, 158, 11, 0.65));
      animation: cdPop 0.55s ease;
    }
    @keyframes cdPop {
      0% { transform: scale(1.65); opacity: 0; }
      60% { transform: scale(0.95); opacity: 1; }
      100% { transform: scale(1); opacity: 1; }
    }

    /* SLOT Mode */
    .slot-stage {
      width: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
    }
    .slot-lane {
      position: relative;
      width: 100%;
      max-width: 880px;
      height: 112px;
      border-radius: 16px;
      background: rgba(6, 9, 16, 0.92);
      border: 2px solid rgba(245, 158, 11, 0.42);
      overflow: hidden;
      box-shadow: inset 0 0 32px rgba(0, 0, 0, 0.85), 0 0 26px rgba(245, 158, 11, 0.15);
    }
    .slot-lane::before,
    .slot-lane::after {
      content: "";
      position: absolute;
      top: 0;
      bottom: 0;
      width: 70px;
      z-index: 4;
      pointer-events: none;
    }
    .slot-lane::before {
      left: 0;
      background: linear-gradient(90deg, #060910, transparent);
    }
    .slot-lane::after {
      right: 0;
      background: linear-gradient(270deg, #060910, transparent);
    }
    .slot-pointer {
      position: absolute;
      top: 0;
      bottom: 0;
      left: 50%;
      width: 146px;
      transform: translateX(-50%);
      border-left: 2px solid #fbbf24;
      border-right: 2px solid #fbbf24;
      background: linear-gradient(180deg, rgba(245, 158, 11, 0.18), rgba(245, 158, 11, 0.04), rgba(245, 158, 11, 0.18));
      z-index: 5;
      pointer-events: none;
      box-shadow: 0 0 24px rgba(245, 158, 11, 0.35);
    }
    .slot-pointer::before {
      content: "▼";
      position: absolute;
      top: -2px;
      left: 50%;
      transform: translateX(-50%);
      color: #fbbf24;
      font-size: 13px;
    }
    .slot-pointer::after {
      content: "▲";
      position: absolute;
      bottom: -2px;
      left: 50%;
      transform: translateX(-50%);
      color: #fbbf24;
      font-size: 13px;
    }
    .slot-track {
      position: absolute;
      top: 12px;
      left: 0;
      display: flex;
      gap: 10px;
      will-change: transform;
    }
    .slot-item {
      width: 136px;
      height: 92px;
      flex-shrink: 0;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.1);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 6px;
    }
    .slot-item img {
      width: 44px;
      height: 44px;
      border-radius: 50%;
      object-fit: cover;
      border: 2px solid rgba(255, 255, 255, 0.2);
    }
    .slot-item .name {
      font-size: 12px;
      font-weight: 700;
      max-width: 120px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: #e2e8f0;
    }

    /* Multi-Reel Live Matrix */
    .slot-matrix {
      width: 100%;
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
    }
    .slot-matrix.cols-5 {
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 720px) {
      .slot-matrix, .slot-matrix.cols-5 {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .vslot-card {
      position: relative;
      height: 164px;
      border-radius: 14px;
      background: rgba(6, 9, 16, 0.94);
      border: 1.5px solid rgba(245, 158, 11, 0.36);
      overflow: hidden;
      box-shadow: inset 0 0 24px rgba(0, 0, 0, 0.85), 0 0 18px rgba(245, 158, 11, 0.12);
      transition: border-color 0.2s ease, box-shadow 0.2s ease, transform 0.2s ease;
    }
    .slot-matrix.compact .vslot-card {
      height: 128px;
    }
    .vslot-card.locked {
      border-color: #fde047;
      box-shadow: 0 0 28px rgba(250, 204, 21, 0.55), inset 0 0 20px rgba(245, 158, 11, 0.22);
      transform: scale(1.02);
    }
    .vslot-card::before,
    .vslot-card::after {
      content: "";
      position: absolute;
      left: 0;
      right: 0;
      height: 28px;
      z-index: 4;
      pointer-events: none;
    }
    .vslot-card::before {
      top: 0;
      background: linear-gradient(180deg, #060910, transparent);
    }
    .vslot-card::after {
      bottom: 0;
      background: linear-gradient(0deg, #060910, transparent);
    }
    .vslot-seat {
      position: absolute;
      top: 6px;
      left: 7px;
      z-index: 6;
      font-size: 10.5px;
      font-weight: 800;
      padding: 1px 6px;
      border-radius: 999px;
      background: rgba(245, 158, 11, 0.22);
      border: 1px solid rgba(245, 158, 11, 0.45);
      color: #fde68a;
    }
    .vslot-card.locked .vslot-seat {
      background: #f59e0b;
      color: #0b0f19;
      border-color: #fde047;
    }
    .vslot-pointer {
      position: absolute;
      left: 6px;
      right: 6px;
      top: 50%;
      height: 86px;
      transform: translateY(-50%);
      border-top: 1.5px solid rgba(251, 191, 36, 0.75);
      border-bottom: 1.5px solid rgba(251, 191, 36, 0.75);
      border-radius: 10px;
      background: linear-gradient(90deg, rgba(245, 158, 11, 0.12), rgba(245, 158, 11, 0.04), rgba(245, 158, 11, 0.12));
      z-index: 5;
      pointer-events: none;
    }
    .slot-matrix.compact .vslot-pointer {
      height: 76px;
    }
    .vslot-track {
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
      will-change: transform;
    }
    .vslot-item {
      width: calc(100% - 16px);
      height: 80px;
      flex-shrink: 0;
      border-radius: 10px;
      background: rgba(255, 255, 255, 0.045);
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 5px;
      padding: 4px 6px;
    }
    .slot-matrix.compact .vslot-item {
      height: 70px;
      gap: 4px;
    }
    .vslot-item img {
      width: 40px;
      height: 40px;
      border-radius: 50%;
      object-fit: cover;
      border: 2px solid rgba(255, 255, 255, 0.22);
    }
    .slot-matrix.compact .vslot-item img {
      width: 34px;
      height: 34px;
    }
    .vslot-item .name {
      font-size: 11.5px;
      font-weight: 700;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: #f1f5f9;
    }

    /* SPOTLIGHT Mode */
    .spotlight-stage {
      width: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
    }
    .spotlight-grid {
      width: 100%;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
      gap: 9px;
      max-height: 390px;
      overflow-y: auto;
      padding: 6px;
    }
    .spot-card {
      border-radius: 12px;
      padding: 10px 6px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.09);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
      transition: transform 0.08s ease, border-color 0.08s ease, box-shadow 0.08s ease;
    }
    .spot-card img {
      width: 42px;
      height: 42px;
      border-radius: 50%;
      object-fit: cover;
    }
    .spot-card .name {
      font-size: 11.5px;
      font-weight: 600;
      max-width: 92px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: #cbd5e1;
    }
    .spot-card.lit {
      transform: scale(1.09);
      background: rgba(245, 158, 11, 0.24);
      border-color: #fbbf24;
      box-shadow: 0 0 26px rgba(245, 158, 11, 0.75);
      z-index: 2;
    }
    .spot-card.locked-win {
      transform: scale(1.07);
      background: linear-gradient(135deg, rgba(245, 158, 11, 0.32), rgba(239, 68, 68, 0.28));
      border-color: #fde047;
      box-shadow: 0 0 30px rgba(250, 204, 21, 0.85);
    }

    /* ZHAJINHUA Mode */
    .zjh-stage {
      width: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 11px;
    }
    .zjh-phase-pill {
      font-size: 12.5px;
      font-weight: 800;
      padding: 4px 13px;
      border-radius: 999px;
      background: rgba(16, 185, 129, 0.18);
      border: 1px solid rgba(52, 211, 153, 0.5);
      color: #a7f3d0;
    }
    .zjh-grid {
      width: 100%;
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 780px) {
      .zjh-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    .zjh-seat {
      border-radius: 13px;
      padding: 9px 9px 10px;
      background: rgba(6, 14, 18, 0.82);
      border: 1.5px solid rgba(52, 211, 153, 0.26);
      display: flex;
      flex-direction: column;
      gap: 8px;
      transition: transform 0.22s ease, opacity 0.28s ease, border-color 0.22s ease, box-shadow 0.22s ease;
    }
    .zjh-seat.peeking {
      border-color: #38bdf8;
      box-shadow: 0 0 20px rgba(56, 189, 248, 0.38);
    }
    .zjh-seat.win {
      transform: scale(1.035);
      background: linear-gradient(145deg, rgba(245, 158, 11, 0.26), rgba(239, 68, 68, 0.18));
      border-color: #fde047;
      box-shadow: 0 0 28px rgba(250, 204, 21, 0.65);
      z-index: 2;
    }
    .zjh-seat.lose {
      opacity: 0.42;
      filter: grayscale(0.45);
      transform: scale(0.97);
    }
    .zjh-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      min-width: 0;
    }
    .zjh-player {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      flex: 1;
    }
    .zjh-player img {
      width: 24px;
      height: 24px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
      border: 1.5px solid rgba(255, 255, 255, 0.25);
    }
    .zjh-name {
      font-size: 11.5px;
      font-weight: 700;
      color: #f1f5f9;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .zjh-badge {
      font-size: 10.5px;
      font-weight: 800;
      padding: 2px 6px;
      border-radius: 999px;
      flex-shrink: 0;
      background: rgba(255, 255, 255, 0.08);
      color: #94a3b8;
    }
    .zjh-badge.tier-good { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; }
    .zjh-badge.tier-rare { background: rgba(168, 85, 247, 0.25); color: #d8b4fe; }
    .zjh-badge.tier-epic { background: rgba(245, 158, 11, 0.28); color: #fde68a; }
    .zjh-badge.tier-legend { background: linear-gradient(135deg, #f59e0b, #ef4444); color: #fff; box-shadow: 0 0 12px rgba(239, 68, 68, 0.55); }
    .zjh-cards {
      display: flex;
      justify-content: center;
      gap: 6px;
      perspective: 520px;
    }
    .poker-card {
      width: 48px;
      height: 66px;
      position: relative;
      transform-style: preserve-3d;
      transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease;
      opacity: 0;
      transform: translateY(-10px) scale(0.82);
    }
    .poker-card.dealt {
      opacity: 1;
      transform: translateY(0) scale(1) rotateY(0deg);
    }
    .poker-card.flipped {
      opacity: 1;
      transform: translateY(0) scale(1) rotateY(180deg);
    }
    .poker-face {
      position: absolute;
      inset: 0;
      border-radius: 7px;
      backface-visibility: hidden;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .poker-back {
      background:
        repeating-linear-gradient(45deg, rgba(245, 158, 11, 0.16) 0 4px, transparent 4px 8px),
        linear-gradient(135deg, #172554, #0f172a);
      border: 1.5px solid rgba(251, 191, 36, 0.55);
      color: #fbbf24;
      font-size: 16px;
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.5);
    }
    .poker-front {
      transform: rotateY(180deg);
      background: linear-gradient(180deg, #ffffff, #f1f5f9);
      border: 1.5px solid #cbd5e1;
      box-shadow: 0 3px 10px rgba(0, 0, 0, 0.45);
      color: #0f172a;
      line-height: 1.05;
    }
    .poker-front.red { color: #dc2626; }
    .poker-rank { font-size: 16px; font-weight: 900; letter-spacing: -0.5px; }
    .poker-suit { font-size: 17px; margin-top: 2px; }
    .winner-hand-pill {
      font-size: 11px;
      font-weight: 800;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(16, 185, 129, 0.18);
      border: 1px solid rgba(52, 211, 153, 0.45);
      color: #a7f3d0;
    }

    /* Winner Reveal */
    .reveal-wrap {
      width: 100%;
      text-align: center;
      animation: cdPop 0.45s ease;
    }
    .reveal-title {
      font-size: 26px;
      font-weight: 900;
      margin: 4px 0 6px;
      color: #fde047;
      text-shadow: 0 0 22px rgba(250, 204, 21, 0.45);
    }
    .reveal-sub {
      font-size: 13.5px;
      color: #cbd5e1;
      margin-bottom: 18px;
    }
    .winner-grid {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      gap: 14px;
      margin-bottom: 16px;
    }
    .winner-grid.dense {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px;
      width: 100%;
    }
    @media (max-width: 720px) {
      .winner-grid.dense {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .winner-card {
      min-width: 170px;
      padding: 16px 18px;
      border-radius: 16px;
      background: linear-gradient(145deg, rgba(245, 158, 11, 0.22), rgba(239, 68, 68, 0.16));
      border: 1.5px solid rgba(250, 204, 21, 0.65);
      box-shadow: 0 10px 30px rgba(245, 158, 11, 0.22);
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
    .winner-grid.dense .winner-card {
      min-width: 0;
      padding: 12px 10px;
      border-radius: 13px;
      gap: 6px;
    }
    .winner-card.is-me {
      border-color: #4ade80;
      box-shadow: 0 0 34px rgba(34, 197, 94, 0.45);
    }
    .winner-card img {
      width: 64px;
      height: 64px;
      border-radius: 50%;
      border: 3px solid #fde047;
      object-fit: cover;
    }
    .winner-grid.dense .winner-card img {
      width: 48px;
      height: 48px;
      border-width: 2px;
    }
    .winner-name {
      font-size: 16px;
      font-weight: 800;
      color: #fff;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .winner-grid.dense .winner-name { font-size: 13.5px; }
    .winner-tag {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      background: rgba(250, 204, 21, 0.2);
      color: #fef08a;
      font-weight: 700;
    }

    /* Progress Bar */
    .progress-wrap {
      width: 100%;
      max-width: 520px;
      height: 6px;
      border-radius: 99px;
      background: rgba(255, 255, 255, 0.1);
      overflow: hidden;
      margin-top: 8px;
    }
    .progress-bar {
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, #f59e0b, #ef4444, #38bdf8);
      transition: width 0.08s linear;
    }

    /* Participant Wall & History */
    .section-card {
      margin-top: 16px;
      padding: 16px 18px;
    }
    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 12px;
    }
    .section-title {
      font-size: 15px;
      font-weight: 800;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .pool-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(126px, 1fr));
      gap: 10px;
      max-height: 270px;
      overflow-y: auto;
      padding-right: 4px;
    }
    .pool-chip {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.04);
      border: 1px solid rgba(255, 255, 255, 0.08);
      min-width: 0;
    }
    .pool-chip.me {
      border-color: rgba(56, 189, 248, 0.55);
      background: rgba(56, 189, 248, 0.12);
    }
    .pool-chip.won {
      border-color: rgba(250, 204, 21, 0.4);
      background: rgba(250, 204, 21, 0.08);
    }
    .pool-chip img {
      width: 30px;
      height: 30px;
      border-radius: 50%;
      flex-shrink: 0;
      object-fit: cover;
    }
    .pool-chip-meta { min-width: 0; flex: 1; }
    .pool-chip-name {
      font-size: 12.5px;
      font-weight: 700;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pool-chip-sub { font-size: 10.5px; color: var(--muted); }

    .round-list {
      display: flex;
      flex-direction: column;
      gap: 10px;
      max-height: 260px;
      overflow-y: auto;
    }
    .round-item {
      padding: 10px 12px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.035);
      border: 1px solid rgba(255, 255, 255, 0.07);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .round-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 13px;
      font-weight: 700;
    }
    .round-winners {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .mini-winner {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 8px 3px 4px;
      border-radius: 999px;
      background: rgba(245, 158, 11, 0.14);
      border: 1px solid rgba(245, 158, 11, 0.35);
      font-size: 12px;
      color: #fde68a;
    }
    .mini-winner img { width: 18px; height: 18px; border-radius: 50%; }

    /* Right Panel: Chatroom */
    .chat-card {
      position: sticky;
      top: 78px;
      height: calc(100vh - 102px);
      min-height: 540px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .chat-head {
      padding: 14px 16px;
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: rgba(255, 255, 255, 0.02);
    }
    .chat-feed {
      flex: 1;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .msg-sys {
      align-self: center;
      text-align: center;
      font-size: 12px;
      line-height: 1.5;
      padding: 6px 12px;
      border-radius: 12px;
      background: rgba(245, 158, 11, 0.13);
      border: 1px solid rgba(245, 158, 11, 0.3);
      color: #fde68a;
      max-width: 94%;
    }
    .msg-row {
      display: flex;
      align-items: flex-start;
      gap: 9px;
    }
    .msg-avatar {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      object-fit: cover;
      flex-shrink: 0;
      background: rgba(255, 255, 255, 0.08);
      display: grid;
      place-items: center;
      font-size: 15px;
    }
    .msg-body { min-width: 0; flex: 1; }
    .msg-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-bottom: 3px;
      font-size: 12px;
    }
    .msg-name { font-weight: 700; color: #e2e8f0; }
    .msg-host-tag {
      font-size: 10px;
      font-weight: 800;
      padding: 1px 6px;
      border-radius: 6px;
      background: linear-gradient(135deg, #f59e0b, #ef4444);
      color: #fff;
    }
    .msg-time { font-size: 11px; color: #64748b; }
    .msg-bubble {
      display: inline-block;
      max-width: 100%;
      padding: 7px 11px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.07);
      font-size: 13.5px;
      line-height: 1.48;
      word-break: break-word;
      color: #f1f5f9;
    }
    .msg-row.host .msg-bubble {
      background: rgba(245, 158, 11, 0.14);
      border-color: rgba(245, 158, 11, 0.4);
      color: #fef3c7;
    }

    .quick-bar {
      padding: 8px 12px 4px;
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      border-top: 1px solid var(--border);
    }
    .quick-chip {
      font-size: 11.5px;
      padding: 4px 9px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid var(--border);
      color: #cbd5e1;
    }
    .quick-chip:hover { background: rgba(245, 158, 11, 0.18); border-color: rgba(245, 158, 11, 0.4); color: #fde68a; }

    .chat-form {
      padding: 10px 12px 12px;
      display: flex;
      gap: 8px;
    }
    .chat-input {
      flex: 1;
      min-width: 0;
      padding: 10px 12px;
      border-radius: 11px;
      border: 1px solid var(--border);
      background: rgba(5, 8, 15, 0.85);
      color: var(--text);
      font-size: 13.5px;
      outline: none;
    }
    .chat-input:focus { border-color: rgba(245, 158, 11, 0.55); }

    /* Modal */
    .modal-backdrop {
      position: fixed;
      inset: 0;
      z-index: 50;
      background: rgba(2, 5, 12, 0.78);
      backdrop-filter: blur(8px);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      width: 100%;
      max-width: 520px;
      max-height: 85vh;
      overflow-y: auto;
      padding: 22px;
      border-radius: 18px;
      background: #0d1220;
      border: 1px solid rgba(245, 158, 11, 0.4);
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    }
    .reward-code {
      margin-top: 8px;
      padding: 10px 12px;
      border-radius: 10px;
      background: rgba(0, 0, 0, 0.45);
      border: 1px dashed rgba(245, 158, 11, 0.55);
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12.5px;
      line-height: 1.55;
      white-space: pre-wrap;
      word-break: break-all;
      color: #fde68a;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    /* Toast */
    .toast {
      position: fixed;
      bottom: 22px;
      left: 50%;
      transform: translateX(-50%) translateY(20px);
      z-index: 80;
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
    .empty-tip { text-align: center; color: var(--muted); font-size: 13px; padding: 20px 0; }

    /* Multi-Room Lobby */
    .lobby-wrap { max-width: 1280px; margin: 0 auto; padding: 26px 20px 44px; }
    .lobby-hero {
      padding: 24px 26px;
      border-radius: 20px;
      background:
        radial-gradient(600px 240px at 15% 0%, rgba(245, 158, 11, 0.16), transparent 65%),
        radial-gradient(500px 240px at 90% 100%, rgba(56, 189, 248, 0.12), transparent 65%),
        var(--bg-card);
      border: 1px solid rgba(245, 158, 11, 0.25);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 18px;
      flex-wrap: wrap;
      margin-bottom: 22px;
      box-shadow: 0 18px 46px rgba(0, 0, 0, 0.38);
    }
    .lobby-hero h1 {
      margin: 0 0 8px;
      font-size: 26px;
      font-weight: 900;
      background: linear-gradient(90deg, #fff, #fde68a, #fb923c);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .lobby-hero p { margin: 0; color: var(--muted); font-size: 13.5px; line-height: 1.6; max-width: 680px; }
    .lobby-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 16px; }
    .room-card {
      position: relative;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 14px;
      padding: 20px;
      border-radius: 18px;
      background:
        radial-gradient(360px 160px at 100% 0%, color-mix(in srgb, var(--rc, #f59e0b) 16%, transparent), transparent 72%),
        var(--bg-card);
      border: 1.5px solid color-mix(in srgb, var(--rc, #f59e0b) 28%, rgba(255, 255, 255, 0.08));
      cursor: pointer;
      transition: transform 0.18s ease, border-color 0.18s ease, box-shadow 0.18s ease;
      text-align: left;
      color: var(--text);
    }
    .room-card:hover {
      transform: translateY(-4px);
      border-color: var(--rc, #f59e0b);
      box-shadow: 0 16px 38px rgba(0, 0, 0, 0.45), 0 0 28px color-mix(in srgb, var(--rc, #f59e0b) 26%, transparent);
    }
    .room-card.is-drawing { border-color: rgba(239, 68, 68, 0.72); box-shadow: 0 0 32px rgba(239, 68, 68, 0.25); }
    .room-card-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .room-badge-icon {
      width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center; font-size: 24px;
      background: color-mix(in srgb, var(--rc, #f59e0b) 20%, rgba(15, 23, 42, 0.8));
      border: 1px solid color-mix(in srgb, var(--rc, #f59e0b) 50%, transparent);
      flex-shrink: 0;
    }
    .room-tag {
      display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px;
      font-size: 11px; font-weight: 800; letter-spacing: 0.4px;
      background: color-mix(in srgb, var(--rc, #f59e0b) 18%, rgba(255, 255, 255, 0.04));
      border: 1px solid color-mix(in srgb, var(--rc, #f59e0b) 48%, transparent);
      color: #f8fafc;
    }
    .room-card-title { font-size: 18px; font-weight: 800; margin: 2px 0 4px; }
    .room-card-desc { font-size: 12.5px; color: var(--muted); line-height: 1.55; min-height: 38px; }
    .room-card-stats { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px; color: #cbd5e1; }
    .room-mini-stat {
      padding: 4px 9px; border-radius: 9px;
      background: rgba(255, 255, 255, 0.05);
      border: 1px solid rgba(255, 255, 255, 0.07);
      font-weight: 600;
    }
    .room-card-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding-top: 10px; border-top: 1px solid rgba(255, 255, 255, 0.07);
    }
    .room-status-pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 3px 9px; border-radius: 999px; font-size: 11.5px; font-weight: 700;
    }
    .room-status-pill.open { background: rgba(34, 197, 94, 0.16); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.4); }
    .room-status-pill.locked { background: rgba(245, 158, 11, 0.16); color: #fde68a; border: 1px solid rgba(245, 158, 11, 0.4); }
    .room-status-pill.drawing { background: rgba(239, 68, 68, 0.22); color: #fecaca; border: 1px solid rgba(239, 68, 68, 0.55); animation: pulse 1.3s infinite; }
    .room-user-flag {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700;
    }
    .room-user-flag.joined { background: rgba(56, 189, 248, 0.16); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.42); }
    .room-user-flag.won { background: rgba(250, 204, 21, 0.18); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.48); }
    .room-user-flag.role-ok { background: rgba(34, 197, 94, 0.14); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.36); }
    .room-user-flag.role-locked { background: rgba(239, 68, 68, 0.14); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.38); }
    .room-role-req {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      margin-top: 8px;
      padding: 4px 10px;
      border-radius: 9px;
      font-size: 11.5px;
      font-weight: 700;
      background: rgba(168, 85, 247, 0.14);
      border: 1px solid rgba(168, 85, 247, 0.36);
      color: #e9d5ff;
      line-height: 1.4;
    }

    /* Compact Room Switcher Strip inside a Room */
    .room-switcher-wrap { max-width: 1560px; margin: 0 auto; padding: 12px 20px 0; }
    .room-switcher {
      display: flex; align-items: center; gap: 8px; overflow-x: auto; padding: 8px 10px;
      border-radius: 14px; background: rgba(11, 15, 26, 0.84); border: 1px solid var(--border);
    }
    .room-tab {
      display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px; border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.08); background: rgba(255, 255, 255, 0.04);
      color: #cbd5e1; font-size: 12.5px; font-weight: 700; white-space: nowrap; flex-shrink: 0;
      transition: all 0.15s ease;
    }
    .room-tab:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
    .room-tab.active {
      background: color-mix(in srgb, var(--rc, #f59e0b) 22%, rgba(15, 23, 42, 0.9));
      border-color: var(--rc, #f59e0b); color: #fff;
      box-shadow: 0 0 18px color-mix(in srgb, var(--rc, #f59e0b) 28%, transparent);
    }
    .room-tab-count { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: rgba(0, 0, 0, 0.35); color: #e2e8f0; }
    .room-tab-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }
    .room-tab-dot.drawing { background: #ef4444; box-shadow: 0 0 8px #ef4444; animation: pulse 1.2s infinite; }
    .room-tab-dot.joined { background: #22c55e; }
    .room-pill-tag {
      display: inline-flex; align-items: center; gap: 5px; padding: 3px 10px; border-radius: 999px;
      font-size: 12px; font-weight: 800;
      background: color-mix(in srgb, var(--rc, #f59e0b) 20%, rgba(255, 255, 255, 0.05));
      border: 1px solid color-mix(in srgb, var(--rc, #f59e0b) 52%, transparent);
      color: #fff;
    }
`;

module.exports = { ROOM_STYLES };
