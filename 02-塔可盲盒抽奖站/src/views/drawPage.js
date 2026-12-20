/**
 * 模块职责：站点 A（盲盒抽奖页）服务端 HTML 渲染，内嵌样式与抽奖动画交互逻辑。
 * 依赖关系：依赖 ../core/httpUtils（escapeHtml）。
 * 核心导出：renderDrawPage
 */
'use strict';

const { escapeHtml } = require('../core/httpUtils');

function renderDrawPage({ title = '🌮 塔可模型盲盒抽奖站' } = {}) {
  const safeTitle = escapeHtml(title);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>${safeTitle}</title>
<style>
  :root {
    --bg: #080b14;
    --bg-card: rgba(17, 23, 40, 0.78);
    --bg-card-strong: rgba(20, 27, 48, 0.92);
    --border: rgba(255, 255, 255, 0.09);
    --border-bright: rgba(245, 158, 11, 0.42);
    --text: #f3f6ff;
    --muted: #98a4c2;
    --accent: #f59e0b;
    --accent-2: #fb7185;
    --discord: #5865f2;
    --discord-hover: #4752c4;
    --ok: #34d399;
    --danger: #f87171;
    --ssr: linear-gradient(135deg, #fde68a, #f59e0b 50%, #fb7185);
    --sr: linear-gradient(135deg, #c084fc, #818cf8);
    --r: linear-gradient(135deg, #38bdf8, #34d399);
    --n: linear-gradient(135deg, #94a3b8, #cbd5e1);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    color: var(--text);
    background:
      radial-gradient(ellipse 900px 520px at 15% -5%, rgba(245, 158, 11, 0.18), transparent 65%),
      radial-gradient(ellipse 760px 500px at 88% 8%, rgba(251, 113, 133, 0.16), transparent 62%),
      radial-gradient(ellipse 680px 500px at 50% 100%, rgba(88, 101, 242, 0.14), transparent 70%),
      var(--bg);
    line-height: 1.55;
    overflow-x: hidden;
  }
  .wrap { max-width: 1080px; margin: 0 auto; padding: 24px 18px 64px; position: relative; z-index: 2; }
  .topbar {
    display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;
    padding: 14px 18px; border-radius: 18px;
    background: var(--bg-card); border: 1px solid var(--border);
    backdrop-filter: blur(18px); -webkit-backdrop-filter: blur(18px);
    margin-bottom: 18px;
  }
  .brand { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .brand-logo {
    width: 44px; height: 44px; border-radius: 13px; flex-shrink: 0;
    background: linear-gradient(135deg, #f59e0b, #ea4359);
    display: grid; place-items: center; font-size: 22px;
    box-shadow: 0 8px 24px rgba(245, 158, 11, 0.35);
  }
  .brand h1 { font-size: 18px; font-weight: 800; letter-spacing: 0.2px; }
  .brand p { font-size: 12.5px; color: var(--muted); }
  .top-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .btn {
    border: 1px solid var(--border); background: rgba(255,255,255,0.06); color: var(--text);
    padding: 9px 15px; border-radius: 11px; font-size: 13.5px; font-weight: 600;
    cursor: pointer; display: inline-flex; align-items: center; gap: 7px; text-decoration: none;
    transition: all 0.18s ease;
  }
  .btn:hover:not(:disabled) { transform: translateY(-1px); background: rgba(255,255,255,0.12); border-color: rgba(255,255,255,0.2); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-discord { background: var(--discord); border-color: transparent; color: #fff; box-shadow: 0 6px 20px rgba(88, 101, 242, 0.36); }
  .btn-discord:hover:not(:disabled) { background: var(--discord-hover); }
  .btn-primary {
    background: linear-gradient(135deg, #f59e0b, #fb7185); border-color: transparent; color: #150e05; font-weight: 800;
    box-shadow: 0 10px 30px rgba(245, 158, 11, 0.35);
  }
  .btn-primary:hover:not(:disabled) { filter: brightness(1.07); }
  .btn-sm { padding: 6px 11px; font-size: 12.5px; border-radius: 9px; }

  .user-pill {
    display: inline-flex; align-items: center; gap: 9px;
    padding: 5px 12px 5px 6px; border-radius: 999px;
    background: rgba(88, 101, 242, 0.15); border: 1px solid rgba(88, 101, 242, 0.38);
  }
  .user-pill img { width: 28px; height: 28px; border-radius: 50%; object-fit: cover; }
  .user-pill strong { font-size: 13px; }
  .user-pill span { font-size: 11.5px; color: var(--muted); }

  .notice {
    padding: 11px 16px; border-radius: 13px; margin-bottom: 16px; font-size: 13px;
    background: rgba(245, 158, 11, 0.10); border: 1px solid rgba(245, 158, 11, 0.25); color: #fde68a;
    display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
  }
  .notice.error { background: rgba(248, 113, 113, 0.12); border-color: rgba(248, 113, 113, 0.35); color: #fecaca; }

  .hero-stage {
    position: relative; border-radius: 24px; padding: 30px 24px;
    background: linear-gradient(160deg, rgba(24, 31, 56, 0.9), rgba(12, 16, 30, 0.94));
    border: 1px solid rgba(245, 158, 11, 0.28);
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.08);
    margin-bottom: 20px; text-align: center; overflow: hidden;
  }
  .hero-stats {
    display: flex; justify-content: center; gap: 12px; flex-wrap: wrap; margin-bottom: 20px;
  }
  .stat-chip {
    padding: 7px 14px; border-radius: 999px; font-size: 12.5px;
    background: rgba(255, 255, 255, 0.05); border: 1px solid var(--border); color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .stat-chip b { color: var(--text); margin: 0 2px; }

  .capsule-window {
    max-width: 580px; margin: 0 auto 22px; min-height: 126px;
    border-radius: 18px; padding: 20px 18px;
    background: rgba(6, 9, 18, 0.72); border: 1px solid rgba(255, 255, 255, 0.1);
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
    position: relative; transition: border-color 0.25s, box-shadow 0.25s;
  }
  .capsule-window.spinning {
    border-color: rgba(245, 158, 11, 0.85);
    box-shadow: 0 0 36px rgba(245, 158, 11, 0.28);
  }
  .capsule-rarity {
    font-size: 11px; font-weight: 800; padding: 2px 9px; border-radius: 999px;
    letter-spacing: 0.8px; color: #090d16; background: var(--ssr);
  }
  .capsule-title { font-size: 21px; font-weight: 800; }
  .capsule-sub { font-size: 13px; color: var(--muted); }

  .draw-cta {
    padding: 15px 38px; font-size: 16px; border-radius: 15px;
    min-width: 260px; justify-content: center;
  }
  .cta-hint { margin-top: 10px; font-size: 12.5px; color: var(--muted); }

  .ticker {
    display: flex; gap: 10px; overflow-x: auto; padding: 6px 2px 14px; margin-bottom: 10px;
    scrollbar-width: thin;
  }
  .ticker-item {
    flex-shrink: 0; font-size: 12px; padding: 6px 12px; border-radius: 999px;
    background: rgba(255, 255, 255, 0.045); border: 1px solid var(--border); color: var(--muted);
    white-space: nowrap;
  }
  .ticker-item b { color: #fde68a; }

  .section-head {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    margin: 22px 0 12px;
  }
  .section-head h2 { font-size: 16px; font-weight: 800; display: flex; align-items: center; gap: 8px; }
  .section-head span { font-size: 12.5px; color: var(--muted); }

  .prize-grid {
    display: grid; grid-template-columns: repeat(auto-fill, minmax(235px, 1fr)); gap: 13px;
  }
  .prize-card {
    padding: 16px; border-radius: 16px; background: var(--bg-card); border: 1px solid var(--border);
    backdrop-filter: blur(12px); display: flex; flex-direction: column; gap: 8px; position: relative;
    transition: transform 0.18s ease, border-color 0.18s ease;
  }
  .prize-card:hover { transform: translateY(-2px); border-color: rgba(255,255,255,0.2); }
  .prize-card.sold-out { opacity: 0.48; filter: grayscale(0.5); }
  .prize-card.rarity-SSR { border-color: rgba(245, 158, 11, 0.45); box-shadow: inset 0 0 28px rgba(245, 158, 11, 0.08); }
  .prize-card.rarity-SR { border-color: rgba(168, 85, 247, 0.4); }
  .prize-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .badge {
    display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px;
    font-size: 11px; font-weight: 800; letter-spacing: 0.4px;
  }
  .badge-SSR { background: var(--ssr); color: #190e02; }
  .badge-SR { background: var(--sr); color: #0e0720; }
  .badge-R { background: var(--r); color: #041b1e; }
  .badge-N { background: var(--n); color: #111827; }
  .badge-ok { background: rgba(52, 211, 153, 0.16); color: #6ee7b7; border: 1px solid rgba(52, 211, 153, 0.35); }
  .badge-warn { background: rgba(245, 158, 11, 0.16); color: #fde68a; border: 1px solid rgba(245, 158, 11, 0.35); }
  .badge-muted { background: rgba(148, 163, 184, 0.14); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.24); }
  .prize-name { font-size: 15px; font-weight: 700; }
  .prize-model {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px; color: #93c5fd; background: rgba(59, 130, 246, 0.12);
    padding: 3px 8px; border-radius: 7px; align-self: flex-start;
  }
  .prize-desc { font-size: 12.5px; color: var(--muted); flex: 1; }
  .prize-foot {
    display: flex; align-items: center; justify-content: space-between; font-size: 12px;
    padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.06); color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .prize-foot strong { color: var(--text); }

  .card {
    border-radius: 18px; padding: 18px; background: var(--bg-card); border: 1px solid var(--border);
    backdrop-filter: blur(14px);
  }
  .invite-list { display: flex; flex-direction: column; gap: 10px; }
  .invite-row {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 12px 14px; border-radius: 13px; background: rgba(255,255,255,0.035); border: 1px solid var(--border);
  }
  .code-mono {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 15px; font-weight: 800; letter-spacing: 1px; color: #fde68a;
  }

  .modal-mask {
    position: fixed; inset: 0; background: rgba(4, 6, 14, 0.78); backdrop-filter: blur(8px);
    display: none; align-items: center; justify-content: center; z-index: 90; padding: 18px;
  }
  .modal-mask.show { display: flex; }
  .modal {
    width: 100%; max-width: 470px; border-radius: 22px; padding: 26px 22px;
    background: var(--bg-card-strong); border: 1px solid var(--border-bright);
    box-shadow: 0 30px 90px rgba(0, 0, 0, 0.65); text-align: center; position: relative;
  }
  .modal h3 { font-size: 22px; margin: 10px 0 6px; }
  .big-code-box {
    margin: 16px 0; padding: 16px; border-radius: 14px;
    background: rgba(0, 0, 0, 0.42); border: 1px dashed rgba(245, 158, 11, 0.55);
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 24px; font-weight: 900; letter-spacing: 2px; color: #fde68a;
    word-break: break-all;
  }
  .modal-actions { display: flex; gap: 10px; justify-content: center; flex-wrap: wrap; margin-top: 16px; }

  .toast {
    position: fixed; bottom: 26px; left: 50%; transform: translateX(-50%) translateY(20px);
    background: rgba(15, 23, 42, 0.96); color: #fff; border: 1px solid rgba(245, 158, 11, 0.45);
    padding: 10px 18px; border-radius: 12px; font-size: 13.5px; opacity: 0; pointer-events: none;
    transition: all 0.22s ease; z-index: 120; box-shadow: 0 12px 32px rgba(0,0,0,0.5);
  }
  .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

  #confettiCanvas { position: fixed; inset: 0; pointer-events: none; z-index: 100; }
  @media (max-width: 640px) {
    .hero-stage { padding: 22px 14px; }
    .capsule-title { font-size: 18px; }
    .big-code-box { font-size: 19px; }
  }
</style>
</head>
<body>
<canvas id="confettiCanvas"></canvas>
<div class="wrap">
  <header class="topbar">
    <div class="brand">
      <div class="brand-logo">🌮</div>
      <div>
        <h1 id="siteTitle">${safeTitle}</h1>
        <p id="siteSubtitle">Discord 登录后抽取专属邀请码 · 凭邀请码前往兑换站领取模型 API Key</p>
      </div>
    </div>
    <div class="top-actions" id="topActions"></div>
  </header>

  <div id="authErrorBox" class="notice error" style="display:none"></div>
  <div id="announcementBox" class="notice" style="display:none"></div>

  <section class="hero-stage">
    <div class="hero-stats" id="heroStats"></div>
    <div class="capsule-window" id="capsuleWindow">
      <div class="capsule-rarity" id="capRarity">BLIND BOX</div>
      <div class="capsule-title" id="capTitle">准备就绪 · 点击下方开启盲盒</div>
      <div class="capsule-sub" id="capSub">抽中后即刻锁定对应模型的 Key 库存，零超发保障</div>
    </div>
    <div id="ctaArea"></div>
    <div class="cta-hint" id="ctaHint"></div>
  </section>

  <div class="ticker" id="winnerTicker" style="display:none"></div>

  <div class="section-head">
    <h2>🎁 当前奖池与实时余量</h2>
    <span id="poolSummary">加载中…</span>
  </div>
  <div class="prize-grid" id="prizeGrid"></div>

  <div id="myInvitesSection" style="display:none">
    <div class="section-head">
      <h2>🎟️ 我的中奖邀请码</h2>
      <span>点击「去兑换站领 Key」即可核销或找回已领的 Key</span>
    </div>
    <div class="card">
      <div class="invite-list" id="myInviteList"></div>
    </div>
  </div>
</div>

<div class="modal-mask" id="resultModal">
  <div class="modal">
    <div id="modalBadge"></div>
    <h3 id="modalTitle">恭喜中奖！</h3>
    <p id="modalDesc" style="font-size:13.5px;color:var(--muted)"></p>
    <div class="big-code-box" id="modalCode" style="display:none"></div>
    <div id="modalExtra" style="font-size:12.5px;color:var(--muted)"></div>
    <div class="modal-actions" id="modalActions"></div>
  </div>
</div>

<div class="toast" id="toast"></div>

<script>
const DISCORD_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994.021-.041.001-.09-.041-.106a13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z"/></svg>';

let state = null;
let spinning = false;
let toastTimer = null;

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('已复制' + (label ? '：' + label : ''));
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('已复制' + (label ? '：' + label : ''));
  }
}

function fmtTime(ts) {
  if (!ts) return '-';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function buildClaimHref(code) {
  if (!state || !state.claimPublicUrl) return '';
  return state.claimPublicUrl + '/?code=' + encodeURIComponent(code);
}

function launchConfetti() {
  const canvas = document.getElementById('confettiCanvas');
  const ctx = canvas.getContext('2d');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const colors = ['#f59e0b', '#fb7185', '#34d399', '#38bdf8', '#fde68a', '#c084fc'];
  const pieces = [];
  for (let i = 0; i < 85; i++) {
    pieces.push({
      x: canvas.width / 2 + (Math.random() - 0.5) * 200,
      y: canvas.height * 0.42,
      vx: (Math.random() - 0.5) * 14,
      vy: -Math.random() * 13 - 4,
      size: Math.random() * 7 + 4,
      color: colors[i % colors.length],
      rot: Math.random() * 360,
      vrot: (Math.random() - 0.5) * 12,
      life: 1,
    });
  }
  let frame = 0;
  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    let alive = false;
    for (const p of pieces) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.32;
      p.rot += p.vrot;
      p.life -= 0.012;
      if (p.life > 0) {
        alive = true;
        ctx.save();
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rot * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
        ctx.restore();
      }
    }
    frame++;
    if (alive && frame < 140) requestAnimationFrame(tick);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  requestAnimationFrame(tick);
}

function render() {
  if (!state) return;
  document.title = state.siteTitle;
  document.getElementById('siteTitle').textContent = state.siteTitle;
  document.getElementById('siteSubtitle').textContent = state.siteSubtitle || '';

  const annEl = document.getElementById('announcementBox');
  if (state.announcement) {
    annEl.style.display = 'flex';
    annEl.innerHTML = '<span>📢 ' + esc(state.announcement) + '</span>' +
      (state.claimPublicUrl ? '<a class="btn btn-sm" href="' + esc(state.claimPublicUrl) + '" target="_blank">🔑 前往兑 Key 站 →</a>' : '');
  } else {
    annEl.style.display = 'none';
  }

  // Top bar user area
  const topEl = document.getElementById('topActions');
  let topHtml = '';
  if (state.claimPublicUrl) {
    topHtml += '<a class="btn btn-sm" href="' + esc(state.claimPublicUrl) + '" target="_blank">🔑 邀请码兑 Key 站</a>';
  }
  if (state.me) {
    topHtml += '<div class="user-pill">' +
      '<img src="' + esc(state.me.user.avatar) + '" alt="avatar" />' +
      '<div><strong>' + esc(state.me.user.globalName) + '</strong><span> · 账龄 ' + state.me.user.accountAgeDays + ' 天</span></div>' +
      '</div>' +
      '<button class="btn btn-sm" onclick="logoutDiscord()">退出</button>';
  } else {
    topHtml += '<a class="btn btn-discord" href="/auth/discord">' + DISCORD_SVG + ' 使用 Discord 登录</a>';
  }
  topEl.innerHTML = topHtml;

  // Hero stats
  const resetStr = String(state.resetHourBjt).padStart(2, '0') + ':00 BJT';
  const heroStats = [
    '<div class="stat-chip">奖池剩余总库存 <b>' + state.totalAvailableKeys + '</b> 把 Key</div>',
    '<div class="stat-chip">每日免费机会 <b>' + state.dailyDrawLimit + '</b> 次（' + resetStr + ' 刷新）</div>',
  ];
  if (state.me) {
    heroStats.push('<div class="stat-chip">你当前可抽 <b style="color:#fde68a">' + state.me.canDrawCount + '</b> 次' +
      (state.me.bonusDraws > 0 ? '（含奖励 ' + state.me.bonusDraws + ' 次）' : '') + '</div>');
  }
  if (state.minAccountAgeDays > 0) {
    heroStats.push('<div class="stat-chip">防小号门槛 <b>Discord 满 ' + state.minAccountAgeDays + ' 天</b></div>');
  }
  if (state.requireGuild) {
    heroStats.push('<div class="stat-chip">资格要求 <b>指定服务器成员</b></div>');
  }
  document.getElementById('heroStats').innerHTML = heroStats.join('');

  // CTA area
  const ctaEl = document.getElementById('ctaArea');
  const hintEl = document.getElementById('ctaHint');
  if (!state.lotteryEnabled) {
    ctaEl.innerHTML = '<button class="btn draw-cta" disabled>⏸️ 抽奖活动暂未开启</button>';
    hintEl.textContent = '请等待站长开启活动后刷新页面';
  } else if (!state.me) {
    let html = '<a class="btn btn-discord draw-cta" href="/auth/discord">' + DISCORD_SVG + ' Discord 验证登录并抽奖</a>';
    if (state.devMockEnabled) {
      html += '<div style="margin-top:10px"><button class="btn btn-sm" onclick="devMockLogin()">🧪 本机模拟账号试抽（开发模式）</button></div>';
    }
    ctaEl.innerHTML = html;
    hintEl.textContent = state.discordConfigured
      ? '仅读取你的 Discord 基础身份用于限次核验，绝不会发消息或获取私密信息'
      : '提示：站长尚未在后台填写 Discord OAuth2 Client ID / Secret';
  } else if (state.me.eligibilityError) {
    ctaEl.innerHTML = '<button class="btn draw-cta" disabled>🚫 暂不满足参与条件</button>';
    hintEl.innerHTML = '<span style="color:#fca5a5">' + esc(state.me.eligibilityError) + '</span>';
  } else if (state.totalAvailableKeys <= 0) {
    ctaEl.innerHTML = '<button class="btn draw-cta" disabled>📦 本期 Key 库存已全部抽完</button>';
    hintEl.textContent = '等待站长上传新一批模型 Key 后即可继续抽奖';
  } else if (state.me.canDrawCount <= 0) {
    ctaEl.innerHTML = '<button class="btn draw-cta" disabled>⏳ 本周期抽奖次数已用完</button>';
    hintEl.textContent = '下次刷新时间：' + fmtTime(state.me.nextResetAt) + '（北京时间）';
  } else {
    ctaEl.innerHTML = '<button class="btn btn-primary draw-cta" id="spinBtn" onclick="startDraw()">🎰 立即抽取模型邀请码（剩余 ' + state.me.canDrawCount + ' 次）</button>';
    hintEl.textContent = '抽中后将为你锁定 1 把对应模型的专属 Key，凭邀请码前往兑换站即可领取';
  }

  // Ticker
  const ticker = document.getElementById('winnerTicker');
  if (state.recentWinners && state.recentWinners.length > 0) {
    ticker.style.display = 'flex';
    ticker.innerHTML = state.recentWinners.map((w) =>
      '<div class="ticker-item">🎉 <b>' + esc(w.userMasked) + '</b> 抽中了 [' + esc(w.rarity) + '] ' + esc(w.prizeName) + '</div>'
    ).join('');
  } else {
    ticker.style.display = 'none';
  }

  // Prizes grid
  const activeCount = state.prizes.filter((p) => p.availableKeys > 0).length;
  document.getElementById('poolSummary').textContent =
    '共 ' + state.prizes.length + ' 个奖池，' + activeCount + ' 个有货' +
    (state.missProbability > 0 ? ' · 未中奖概率 ' + state.missProbability + '%' : ' · 当前 100% 必中奖池');

  const grid = document.getElementById('prizeGrid');
  if (state.prizes.length === 0) {
    grid.innerHTML = '<div class="card" style="grid-column:1/-1;text-align:center;color:var(--muted)">站长尚未上架奖池，请稍后再来～</div>';
  } else {
    grid.innerHTML = state.prizes.map((p) => {
      const soldOut = p.availableKeys <= 0;
      return '<div class="prize-card rarity-' + esc(p.rarity) + (soldOut ? ' sold-out' : '') + '">' +
        '<div class="prize-top">' +
        '<span class="badge badge-' + esc(p.rarity) + '">' + esc(p.rarity) + '</span>' +
        '<span style="font-size:12px;color:var(--muted)">' + (soldOut ? '已抽完' : '概率 ' + p.probability + '%') + '</span>' +
        '</div>' +
        '<div class="prize-name">' + esc(p.name) + '</div>' +
        '<div class="prize-model">' + esc(p.modelTag) + '</div>' +
        '<div class="prize-desc">' + esc(p.description || '对应模型专属额度 Key') + '</div>' +
        '<div class="prize-foot">' +
        '<span>剩余库存 <strong>' + p.availableKeys + '</strong></span>' +
        '<span>已发 ' + p.claimedKeys + '</span>' +
        '</div>' +
        '</div>';
    }).join('');
  }

  // My Invites
  const sec = document.getElementById('myInvitesSection');
  const list = document.getElementById('myInviteList');
  if (state.me && state.me.myInvites && state.me.myInvites.length > 0) {
    sec.style.display = 'block';
    list.innerHTML = state.me.myInvites.map((inv) => {
      const statusBadge =
        inv.status === 'ISSUED' ? '<span class="badge badge-warn">待兑换</span>' :
        inv.status === 'CLAIMED' ? '<span class="badge badge-ok">已领取 Key</span>' :
        inv.status === 'EXPIRED' ? '<span class="badge badge-muted">已过期</span>' :
        '<span class="badge badge-muted">已作废</span>';
      const href = buildClaimHref(inv.code);
      return '<div class="invite-row">' +
        '<div>' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
        '<span class="badge badge-' + esc(inv.rarity) + '">' + esc(inv.rarity) + '</span>' +
        '<strong>' + esc(inv.prize_name) + '</strong>' +
        statusBadge +
        '</div>' +
        '<div style="margin-top:5px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">' +
        '<span class="code-mono">' + esc(inv.code) + '</span>' +
        '<span style="font-size:12px;color:var(--muted)">抽中时间 ' + fmtTime(inv.created_at) + '</span>' +
        '</div>' +
        '</div>' +
        '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
        '<button class="btn btn-sm" data-copy="' + esc(inv.code) + '" data-label="邀请码" onclick="copyText(this.dataset.copy, this.dataset.label)">复制邀请码</button>' +
        (href && (inv.status === 'ISSUED' || inv.status === 'CLAIMED')
          ? '<a class="btn btn-sm btn-primary" href="' + esc(href) + '" target="_blank">' + (inv.status === 'CLAIMED' ? '找回 Key →' : '去领 Key →') + '</a>'
          : '') +
        '</div>' +
        '</div>';
    }).join('');
  } else {
    sec.style.display = 'none';
  }
}

async function startDraw() {
  if (spinning) return;
  spinning = true;
  const btn = document.getElementById('spinBtn');
  if (btn) { btn.disabled = true; btn.textContent = '🎲 正在抽取中…'; }

  const capWin = document.getElementById('capsuleWindow');
  const capRarity = document.getElementById('capRarity');
  const capTitle = document.getElementById('capTitle');
  const capSub = document.getElementById('capSub');
  capWin.classList.add('spinning');

  const activePrizes = (state && state.prizes || []).filter((p) => p.availableKeys > 0);
  let idx = 0;
  const rollTimer = setInterval(() => {
    if (activePrizes.length > 0) {
      const p = activePrizes[idx % activePrizes.length];
      capRarity.textContent = p.rarity;
      capTitle.textContent = p.name;
      capSub.textContent = p.modelTag;
      idx++;
    }
  }, 85);

  try {
    const [resp] = await Promise.all([
      fetch('/api/draw/spin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      new Promise((r) => setTimeout(r, 1250)),
    ]);
    const data = await resp.json();
    clearInterval(rollTimer);
    capWin.classList.remove('spinning');

    if (!resp.ok) {
      capRarity.textContent = 'NOTICE';
      capTitle.textContent = '未能完成抽奖';
      capSub.textContent = data.error || '请稍后再试';
      showToast(data.error || '抽奖失败');
      await loadBootstrap();
      return;
    }

    state.me = data.me;
    state.prizes = data.prizes;
    state.totalAvailableKeys = data.totalAvailableKeys;
    state.recentWinners = data.recentWinners;
    render();

    const r = data.result;
    if (r.outcome === 'WIN') {
      capRarity.textContent = r.prize.rarity;
      capTitle.textContent = '🎉 ' + r.prize.name;
      capSub.textContent = '邀请码：' + r.inviteCode;
      launchConfetti();
      openResultModal(r);
    } else {
      capRarity.textContent = 'MISS';
      capTitle.textContent = '这次差了一点点～';
      capSub.textContent = r.message || '下次好运！';
      openResultModal(r);
    }
  } catch (err) {
    clearInterval(rollTimer);
    capWin.classList.remove('spinning');
    showToast('网络异常：' + (err.message || err));
  } finally {
    spinning = false;
  }
}

function openResultModal(r) {
  const modal = document.getElementById('resultModal');
  const badgeEl = document.getElementById('modalBadge');
  const titleEl = document.getElementById('modalTitle');
  const descEl = document.getElementById('modalDesc');
  const codeEl = document.getElementById('modalCode');
  const extraEl = document.getElementById('modalExtra');
  const actionsEl = document.getElementById('modalActions');

  if (r.outcome === 'WIN') {
    badgeEl.innerHTML = '<span class="badge badge-' + esc(r.prize.rarity) + '" style="font-size:13px;padding:4px 14px">' + esc(r.prize.rarity) + ' · ' + esc(r.prize.modelTag) + '</span>';
    titleEl.textContent = '🎉 恭喜抽中：' + r.prize.name;
    descEl.textContent = r.prize.quotaHint || r.prize.description || '已为你锁定 1 把专属模型 API Key';
    codeEl.style.display = 'block';
    codeEl.textContent = r.inviteCode;
    extraEl.textContent = r.expiresAt
      ? '请在 ' + fmtTime(r.expiresAt) + ' 前前往兑换站核销领取'
      : '请复制邀请码并前往兑换站领取对应模型的 API Key';
    const claimHref = r.claimUrl || buildClaimHref(r.inviteCode);
    actionsEl.innerHTML =
      '<button class="btn" data-copy="' + esc(r.inviteCode) + '" data-label="邀请码" onclick="copyText(this.dataset.copy, this.dataset.label)">📋 复制邀请码</button>' +
      (claimHref ? '<a class="btn btn-primary" href="' + esc(claimHref) + '" target="_blank">🔑 前往兑换站领 Key →</a>' : '') +
      '<button class="btn" onclick="closeResultModal()">关闭</button>';
  } else {
    badgeEl.innerHTML = '<span class="badge badge-muted" style="font-size:13px;padding:4px 14px">未中奖</span>';
    titleEl.textContent = '感谢参与';
    descEl.textContent = r.message || '下次再来试试手气！';
    codeEl.style.display = 'none';
    extraEl.textContent = '';
    actionsEl.innerHTML = '<button class="btn btn-primary" onclick="closeResultModal()">知道了</button>';
  }
  modal.classList.add('show');
}

function closeResultModal() {
  document.getElementById('resultModal').classList.remove('show');
}

async function logoutDiscord() {
  await fetch('/auth/logout', { method: 'POST' });
  showToast('已退出登录');
  await loadBootstrap();
}

async function devMockLogin() {
  const rand = String(Math.floor(1000 + Math.random() * 9000));
  const resp = await fetch('/auth/dev-mock', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ discordId: '90000000000000' + rand, username: 'TestUser_' + rand }),
  });
  const data = await resp.json();
  if (!resp.ok) { showToast(data.error || '登录失败'); return; }
  showToast('已用测试账号登录：' + data.user.username);
  await loadBootstrap();
}

async function loadBootstrap() {
  const resp = await fetch('/api/draw/bootstrap');
  state = await resp.json();
  render();
}

(function init() {
  const params = new URLSearchParams(window.location.search);
  const authErr = params.get('auth_error');
  if (authErr) {
    const box = document.getElementById('authErrorBox');
    box.style.display = 'flex';
    box.textContent = '⚠️ ' + authErr;
    window.history.replaceState({}, '', window.location.pathname);
  }
  document.getElementById('resultModal').addEventListener('click', (e) => {
    if (e.target.id === 'resultModal') closeResultModal();
  });
  loadBootstrap();
})();
</script>
</body>
</html>`;
}

module.exports = { renderDrawPage };
