/**
 * 模块职责：站点 B（独立邀请码兑换页）服务端 HTML 渲染，提供邀请码实时预检、
 *          原子领 Key 保险库展示与一键复制接入文案功能。
 * 依赖关系：依赖 ../core/httpUtils（escapeHtml）。
 * 核心导出：renderClaimPage
 */
'use strict';

const { escapeHtml } = require('../core/httpUtils');

function renderClaimPage({ title = '🔑 塔可邀请码兑换站' } = {}) {
  const safeTitle = escapeHtml(title);
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>${safeTitle}</title>
<style>
  :root {
    --bg: #071019;
    --card: rgba(13, 25, 38, 0.84);
    --border: rgba(255, 255, 255, 0.09);
    --text: #ecfeff;
    --muted: #8ea9bd;
    --accent: #10b981;
    --accent-2: #06b6d4;
    --gold: #f59e0b;
    --discord: #5865f2;
    --danger: #f87171;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    color: var(--text);
    background:
      radial-gradient(ellipse 880px 460px at 18% -8%, rgba(6, 182, 212, 0.18), transparent 65%),
      radial-gradient(ellipse 760px 460px at 86% 10%, rgba(16, 185, 129, 0.16), transparent 62%),
      var(--bg);
    line-height: 1.55;
  }
  .wrap { max-width: 780px; margin: 0 auto; padding: 26px 18px 64px; }
  .topbar {
    display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
    padding: 14px 18px; border-radius: 18px;
    background: var(--card); border: 1px solid var(--border);
    backdrop-filter: blur(16px); margin-bottom: 18px;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand-logo {
    width: 42px; height: 42px; border-radius: 13px; flex-shrink: 0;
    background: linear-gradient(135deg, #06b6d4, #10b981);
    display: grid; place-items: center; font-size: 20px;
    box-shadow: 0 8px 22px rgba(16, 185, 129, 0.34);
  }
  .brand h1 { font-size: 18px; font-weight: 800; }
  .brand p { font-size: 12.5px; color: var(--muted); }
  .btn {
    border: 1px solid var(--border); background: rgba(255,255,255,0.06); color: var(--text);
    padding: 9px 15px; border-radius: 11px; font-size: 13.5px; font-weight: 600;
    cursor: pointer; display: inline-flex; align-items: center; gap: 7px; text-decoration: none;
    transition: all 0.16s ease;
  }
  .btn:hover:not(:disabled) { transform: translateY(-1px); background: rgba(255,255,255,0.12); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-primary {
    background: linear-gradient(135deg, #06b6d4, #10b981); border-color: transparent; color: #031919; font-weight: 800;
    box-shadow: 0 10px 28px rgba(16, 185, 129, 0.32);
  }
  .btn-gold {
    background: linear-gradient(135deg, #f59e0b, #fb7185); border-color: transparent; color: #1a0f03; font-weight: 800;
  }
  .btn-discord { background: var(--discord); border-color: transparent; color: #fff; }
  .btn-sm { padding: 6px 11px; font-size: 12.5px; border-radius: 9px; }

  .notice {
    padding: 11px 16px; border-radius: 13px; margin-bottom: 16px; font-size: 13px;
    background: rgba(6, 182, 212, 0.10); border: 1px solid rgba(6, 182, 212, 0.28); color: #a5f3fc;
  }
  .notice.error { background: rgba(248, 113, 113, 0.12); border-color: rgba(248, 113, 113, 0.35); color: #fecaca; }

  .redeem-card {
    padding: 28px 24px; border-radius: 22px; background: var(--card);
    border: 1px solid rgba(16, 185, 129, 0.28);
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.42);
    text-align: center; margin-bottom: 18px;
  }
  .redeem-card h2 { font-size: 20px; font-weight: 800; margin-bottom: 6px; }
  .redeem-card p { font-size: 13px; color: var(--muted); margin-bottom: 20px; }
  .code-input-wrap {
    display: flex; gap: 10px; max-width: 560px; margin: 0 auto; flex-wrap: wrap;
  }
  .code-input {
    flex: 1; min-width: 220px; padding: 14px 16px; border-radius: 14px;
    background: rgba(3, 8, 16, 0.78); border: 1px solid rgba(6, 182, 212, 0.38);
    color: #fde68a; font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 20px; font-weight: 800; letter-spacing: 2px; text-align: center; text-transform: uppercase;
    outline: none;
  }
  .code-input:focus { border-color: #10b981; box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.2); }
  .preview-bar {
    margin: 14px auto 0; max-width: 560px; padding: 10px 14px; border-radius: 12px;
    background: rgba(255,255,255,0.04); border: 1px solid var(--border);
    font-size: 13px; display: none; text-align: left;
  }

  .vault-card {
    display: none; padding: 24px; border-radius: 22px;
    background: linear-gradient(155deg, rgba(16, 36, 46, 0.94), rgba(10, 20, 32, 0.96));
    border: 1px solid rgba(16, 185, 129, 0.48);
    box-shadow: 0 24px 70px rgba(0, 0, 0, 0.5);
  }
  .vault-card.show { display: block; animation: fadeInUp 0.28s ease; }
  @keyframes fadeInUp { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
  .vault-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 16px; }
  .badge {
    display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px;
    font-size: 11.5px; font-weight: 800;
  }
  .badge-ok { background: rgba(16, 185, 129, 0.18); color: #6ee7b7; border: 1px solid rgba(16, 185, 129, 0.4); }
  .badge-gold { background: rgba(245, 158, 11, 0.18); color: #fde68a; border: 1px solid rgba(245, 158, 11, 0.4); }
  .badge-info { background: rgba(6, 182, 212, 0.18); color: #67e8f9; border: 1px solid rgba(6, 182, 212, 0.4); }

  .field { margin-bottom: 13px; }
  .field-label { font-size: 12px; color: var(--muted); margin-bottom: 5px; display: flex; justify-content: space-between; }
  .copy-row {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
    padding: 11px 14px; border-radius: 12px;
    background: rgba(0, 0, 0, 0.42); border: 1px solid rgba(255, 255, 255, 0.1);
  }
  .copy-row code {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 14px; word-break: break-all; color: #f8fafc;
  }
  .copy-row.key-highlight { border-color: rgba(245, 158, 11, 0.52); }
  .copy-row.key-highlight code { font-size: 15.5px; font-weight: 800; color: #fde68a; }

  .vault-actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
  .tips-box {
    margin-top: 16px; padding: 12px 14px; border-radius: 12px;
    background: rgba(255,255,255,0.03); border: 1px solid var(--border);
    font-size: 12.5px; color: var(--muted);
  }

  .toast {
    position: fixed; bottom: 26px; left: 50%; transform: translateX(-50%) translateY(20px);
    background: rgba(8, 22, 32, 0.96); color: #fff; border: 1px solid rgba(16, 185, 129, 0.5);
    padding: 10px 18px; border-radius: 12px; font-size: 13.5px; opacity: 0; pointer-events: none;
    transition: all 0.22s ease; z-index: 120;
  }
  .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
</style>
</head>
<body>
<div class="wrap">
  <header class="topbar">
    <div class="brand">
      <div class="brand-logo">🔑</div>
      <div>
        <h1 id="claimTitle">${safeTitle}</h1>
        <p id="claimSubtitle">输入抽奖获得的邀请码，立即核验并领取你的专属模型 API Key</p>
      </div>
    </div>
    <div id="topActions" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"></div>
  </header>

  <div id="errBox" class="notice error" style="display:none"></div>
  <div id="discordGateBox" class="notice" style="display:none"></div>

  <section class="redeem-card">
    <h2>输入邀请码 · 领取模型 API Key</h2>
    <p>每张邀请码均对应 1 把已锁定库存的专属 Key；如果之前领过但不小心关了页面，再次输入同一邀请码可随时找回。</p>
    <div class="code-input-wrap">
      <input id="codeInput" class="code-input" type="text" placeholder="例如 TACO-7K9M-2P4X" autocomplete="off" spellcheck="false" />
      <button id="redeemBtn" class="btn btn-primary" style="padding:14px 24px;font-size:15px" onclick="redeemCode()">🔓 立即领取 Key</button>
    </div>
    <div id="previewBar" class="preview-bar"></div>
  </section>

  <section class="vault-card" id="vaultCard">
    <div class="vault-head">
      <div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
          <span class="badge badge-ok" id="vaultStatusBadge">🎉 领取成功</span>
          <span class="badge badge-gold" id="vaultRarityBadge">SR</span>
          <span class="badge badge-info" id="vaultModelBadge">model</span>
        </div>
        <h3 id="vaultPrizeName" style="font-size:19px;margin-top:4px"></h3>
        <div id="vaultQuotaHint" style="font-size:13px;color:var(--muted);margin-top:2px"></div>
      </div>
    </div>

    <div class="field">
      <div class="field-label"><span>🔑 专属 API Key（请妥善保存）</span><span id="vaultKeyLabel"></span></div>
      <div class="copy-row key-highlight">
        <code id="vaultKeyValue"></code>
        <button class="btn btn-sm btn-gold" onclick="copyField('key')">复制 Key</button>
      </div>
    </div>

    <div class="field" id="openaiField">
      <div class="field-label"><span>🌐 OpenAI 兼容接口地址（酒馆 / Cherry Studio / 通用客户端）</span></div>
      <div class="copy-row">
        <code id="vaultApiBase"></code>
        <button class="btn btn-sm" onclick="copyField('openai')">复制地址</button>
      </div>
    </div>

    <div class="field" id="geminiField">
      <div class="field-label"><span>✨ Gemini 原生接口根地址</span></div>
      <div class="copy-row">
        <code id="vaultGeminiBase"></code>
        <button class="btn btn-sm" onclick="copyField('gemini')">复制根地址</button>
      </div>
    </div>

    <div class="vault-actions" id="vaultActions"></div>

    <div class="tips-box">
      💡 使用提示：在 SillyTavern（酒馆）选「自定义 (兼容 OpenAI)」，填入上方 OpenAI 地址与专属 Key，点击连接并拉取模型即可使用。
    </div>
  </section>
</div>

<div class="toast" id="toast"></div>

<script>
let boot = null;
let lastClaimed = null;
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

function setError(msg) {
  const el = document.getElementById('errBox');
  if (!msg) { el.style.display = 'none'; el.textContent = ''; return; }
  el.style.display = 'block';
  el.textContent = '⚠️ ' + msg;
}

function renderTop() {
  if (!boot) return;
  document.title = boot.claimTitle;
  document.getElementById('claimTitle').textContent = boot.claimTitle;
  document.getElementById('claimSubtitle').textContent = boot.claimSubtitle || '';

  let html = '';
  if (boot.drawPublicUrl) {
    html += '<a class="btn btn-sm" href="' + esc(boot.drawPublicUrl) + '">🎰 返回抽奖站</a>';
  }
  if (boot.user) {
    html += '<span class="badge badge-info">Discord: ' + esc(boot.user.globalName) + '</span>' +
      '<button class="btn btn-sm" onclick="logout()">退出</button>';
  } else if (boot.requireDiscord) {
    const code = document.getElementById('codeInput').value.trim();
    html += '<a class="btn btn-sm btn-discord" href="/auth/discord?code=' + encodeURIComponent(code) + '">Discord 登录验证</a>';
  }
  document.getElementById('topActions').innerHTML = html;

  const gate = document.getElementById('discordGateBox');
  if (boot.requireDiscord && !boot.user) {
    const code = document.getElementById('codeInput').value.trim();
    gate.style.display = 'block';
    gate.innerHTML = '🛡️ 站长已开启防转卖校验：抽奖获得的邀请码需要登录对应 Discord 账号后才可领取（手动发放的通用码不受限制）。' +
      ' <a class="btn btn-sm btn-discord" style="margin-left:8px" href="/auth/discord?code=' + encodeURIComponent(code) + '">立即登录 Discord</a>';
  } else {
    gate.style.display = 'none';
  }
}

async function inspectCode(code) {
  const bar = document.getElementById('previewBar');
  if (!code || code.length < 6) { bar.style.display = 'none'; return; }
  try {
    const resp = await fetch('/api/claim/inspect?code=' + encodeURIComponent(code));
    const data = await resp.json();
    if (!resp.ok || !data.invite) {
      bar.style.display = 'block';
      bar.innerHTML = '<span style="color:#fca5a5">❌ ' + esc(data.error || '未找到该邀请码') + '</span>';
      return;
    }
    const inv = data.invite;
    const stText =
      inv.status === 'ISSUED' ? '<b style="color:#6ee7b7">可立即领取</b>' :
      inv.status === 'CLAIMED' ? '<b style="color:#fde68a">已领取（点击可找回原 Key）</b>' :
      '<b style="color:#fca5a5">不可用（' + esc(inv.status) + '）</b>';
    bar.style.display = 'block';
    bar.innerHTML = '🎯 对应奖品：<b>' + esc(inv.prize.name) + '</b>（<code>' + esc(inv.prize.modelTag) + '</code>） · 状态：' + stText;
  } catch {
    bar.style.display = 'none';
  }
}

async function redeemCode() {
  const input = document.getElementById('codeInput');
  const code = input.value.trim().toUpperCase();
  if (!code) { setError('请先输入邀请码'); input.focus(); return; }
  setError('');

  const btn = document.getElementById('redeemBtn');
  btn.disabled = true;
  btn.textContent = '核验中…';
  try {
    const resp = await fetch('/api/claim/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      setError(data.error || '领取失败');
      return;
    }
    lastClaimed = data.claimed;
    renderVault(data.claimed);
    showToast(data.claimed.alreadyClaimed ? '已为你找回原 Key' : '🎉 Key 领取成功！');
  } catch (err) {
    setError('网络请求失败：' + (err.message || err));
  } finally {
    btn.disabled = false;
    btn.textContent = '🔓 立即领取 Key';
  }
}

function renderVault(c) {
  document.getElementById('vaultStatusBadge').textContent = c.alreadyClaimed ? '♻️ 已领取 · 已为你找回' : '🎉 首次领取成功';
  document.getElementById('vaultRarityBadge').textContent = c.prize.rarity || 'R';
  document.getElementById('vaultModelBadge').textContent = c.prize.modelTag || '';
  document.getElementById('vaultPrizeName').textContent = c.prize.name;
  document.getElementById('vaultQuotaHint').textContent = c.quotaHint || c.prize.description || '';
  document.getElementById('vaultKeyLabel').textContent = c.keyLabel ? '批次备注：' + c.keyLabel : '';
  document.getElementById('vaultKeyValue').textContent = c.keyValue;

  const openaiField = document.getElementById('openaiField');
  const geminiField = document.getElementById('geminiField');
  if (c.apiBaseUrl) {
    openaiField.style.display = 'block';
    document.getElementById('vaultApiBase').textContent = c.apiBaseUrl;
  } else {
    openaiField.style.display = 'none';
  }
  if (c.geminiBaseUrl) {
    geminiField.style.display = 'block';
    document.getElementById('vaultGeminiBase').textContent = c.geminiBaseUrl;
  } else {
    geminiField.style.display = 'none';
  }

  let actions = '<button class="btn btn-primary" onclick="copyBundle()">📋 一键复制完整接入文案</button>';
  if (c.quotaUrl) {
    actions += '<a class="btn btn-gold" href="' + esc(c.quotaUrl) + '" target="_blank">📊 打开实时余量查看页 →</a>';
  }
  document.getElementById('vaultActions').innerHTML = actions;
  const card = document.getElementById('vaultCard');
  card.classList.add('show');
  card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function copyField(kind) {
  if (!lastClaimed) return;
  if (kind === 'key') copyText(lastClaimed.keyValue, '专属 API Key');
  else if (kind === 'openai') copyText(lastClaimed.apiBaseUrl, 'OpenAI 接口地址');
  else if (kind === 'gemini') copyText(lastClaimed.geminiBaseUrl, 'Gemini 接口地址');
}

function copyBundle() {
  if (!lastClaimed) return;
  const lines = [
    '🌮 塔可小锅饭 · 抽奖专属模型 Key',
    '• 奖品：' + lastClaimed.prize.name + ' (' + lastClaimed.prize.modelTag + ')',
    lastClaimed.quotaHint ? '• 额度说明：' + lastClaimed.quotaHint : '',
    lastClaimed.apiBaseUrl ? '• OpenAI 地址：' + lastClaimed.apiBaseUrl : '',
    lastClaimed.geminiBaseUrl ? '• Gemini 地址：' + lastClaimed.geminiBaseUrl : '',
    '• 专属 Key：' + lastClaimed.keyValue,
    lastClaimed.quotaUrl ? '• 实时查余量：' + lastClaimed.quotaUrl : '',
    '• 兑换码（可留存找回）：' + lastClaimed.code,
  ].filter(Boolean);
  copyText(lines.join('\\n'), '完整接入文案');
}

async function logout() {
  await fetch('/auth/logout', { method: 'POST' });
  await loadBootstrap();
}

async function loadBootstrap() {
  const resp = await fetch('/api/claim/bootstrap');
  boot = await resp.json();
  renderTop();
}

(function init() {
  const input = document.getElementById('codeInput');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') redeemCode(); });
  let inspectTimer = null;
  input.addEventListener('input', () => {
    clearTimeout(inspectTimer);
    inspectTimer = setTimeout(() => inspectCode(input.value.trim().toUpperCase()), 350);
  });

  const params = new URLSearchParams(window.location.search);
  const authErr = params.get('auth_error');
  if (authErr) setError(authErr);
  const presetCode = (params.get('code') || '').trim().toUpperCase();
  if (presetCode) {
    input.value = presetCode;
    inspectCode(presetCode);
  }
  loadBootstrap();
})();
</script>
</body>
</html>`;
}

module.exports = { renderClaimPage };
