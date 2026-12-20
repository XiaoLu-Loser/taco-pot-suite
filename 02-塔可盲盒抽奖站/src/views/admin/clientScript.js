/**
 * 模块职责：管理后台页面前端交互脚本——负责登录鉴权、配置读写、奖池与 Key CRUD、
 *          手动邀请码生成、用户次数发放/封禁管理与抽奖日志查询。
 * 依赖关系：无外部或内部依赖，生成脚本可安全嵌入 <script> 并通过 new Function 校验。
 * 核心导出：renderAdminClientScript
 */
'use strict';

function renderAdminClientScript({ drawPort = 3101, claimPort = 3102 } = {}) {
  return `let currentOverview = null;
let currentSettings = {};
let prizesCache = [];
let toastTimer = null;
let secretEditUnlocked = false;
let secretUserEdited = false;

function lockSecretInput(isSet, isSuspect) {
  const inp = document.getElementById('s_discord_client_secret');
  const btn = document.getElementById('secretUnlockBtn');
  const hint = document.getElementById('secretHint');
  const warn = document.getElementById('secretSuspectWarn');
  if (!inp || !btn || !hint) return;
  inp.value = '';
  secretUserEdited = false;
  if (warn) warn.style.display = isSuspect ? 'block' : 'none';
  if (isSet && !isSuspect) {
    secretEditUnlocked = false;
    inp.disabled = true;
    inp.placeholder = '已配置（已锁定防浏览器自动填充）';
    btn.textContent = '更换 Secret';
    hint.style.color = '#6ee7b7';
    hint.textContent = '（已配置，已防误覆盖）';
  } else {
    secretEditUnlocked = true;
    inp.disabled = false;
    inp.placeholder = isSuspect ? '请重新粘贴 Discord 真实 Client Secret' : '粘贴 Discord Client Secret';
    btn.textContent = '取消';
    hint.style.color = isSuspect ? '#fca5a5' : '#fde68a';
    hint.textContent = isSuspect ? '（⚠️ 异常，需重新填写）' : '（未配置）';
  }
}

function toggleSecretEdit() {
  const inp = document.getElementById('s_discord_client_secret');
  const btn = document.getElementById('secretUnlockBtn');
  if (!inp || !btn) return;
  if (secretEditUnlocked) {
    lockSecretInput(Boolean(currentSettings.discord_client_secret_set), Boolean(currentSettings.discord_client_secret_suspect));
  } else {
    secretEditUnlocked = true;
    secretUserEdited = false;
    inp.disabled = false;
    inp.value = '';
    inp.placeholder = '粘贴新的 Discord Client Secret（留空不改）';
    btn.textContent = '取消';
    inp.focus();
  }
}

function onSecretInput(ev) {
  if (ev && ev.isTrusted && secretEditUnlocked) {
    secretUserEdited = true;
  }
}

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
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
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

async function api(url, opts) {
  const resp = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  });
  const data = await resp.json();
  if (resp.status === 401) {
    document.getElementById('appView').classList.remove('show');
    document.getElementById('loginView').style.display = 'grid';
    throw new Error(data.error || '请重新登录');
  }
  if (!resp.ok) throw new Error(data.error || ('HTTP ' + resp.status));
  return data;
}

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('active', p.id === 'pane-' + name));
  if (name === 'prizes') loadKeys();
  if (name === 'invites') loadInvites();
  if (name === 'discord') { loadUsers(); loadDraws(); }
}

async function doLogin() {
  const pwd = document.getElementById('loginPwd').value;
  const errEl = document.getElementById('loginErr');
  errEl.textContent = '';
  try {
    await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ password: pwd }) });
    document.getElementById('loginView').style.display = 'none';
    document.getElementById('appView').classList.add('show');
    await refreshAll();
  } catch (err) {
    errEl.textContent = err.message;
  }
}

async function doLogout() {
  await fetch('/api/admin/logout', { method: 'POST' });
  document.getElementById('appView').classList.remove('show');
  document.getElementById('loginView').style.display = 'grid';
}

function fillSettingsForms(s) {
  currentSettings = s || {};
  const setVal = (id, key) => { const el = document.getElementById(id); if (el) el.value = s[key] ?? ''; };
  const setChk = (id, key) => { const el = document.getElementById(id); if (el) el.checked = s[key] === 'true'; };

  setVal('s_site_title', 'site_title');
  setVal('s_claim_title', 'claim_title');
  setVal('s_draw_public_url', 'draw_public_url');
  setVal('s_claim_public_url', 'claim_public_url');
  setVal('s_api_base_url', 'api_base_url');
  setVal('s_quota_portal_base_url', 'quota_portal_base_url');
  setVal('s_announcement', 'announcement');
  setChk('s_lottery_enabled', 'lottery_enabled');

  setVal('s_discord_client_id', 'discord_client_id');
  lockSecretInput(Boolean(s.discord_client_secret_set), Boolean(s.discord_client_secret_suspect));
  setVal('s_discord_required_guild_id', 'discord_required_guild_id');
  setVal('s_discord_proxy_url', 'discord_proxy_url');
  setVal('s_daily_draw_limit', 'daily_draw_limit');
  setVal('s_reset_hour_bjt', 'reset_hour_bjt');
  setVal('s_total_draw_limit', 'total_draw_limit');
  setVal('s_max_wins_per_user', 'max_wins_per_user');
  setVal('s_discord_min_account_age_days', 'discord_min_account_age_days');
  setVal('s_invite_ttl_hours', 'invite_ttl_hours');
  setVal('s_invite_code_prefix', 'invite_code_prefix');
  setVal('s_miss_weight', 'miss_weight');
  setVal('s_miss_message', 'miss_message');
  setChk('s_claim_require_discord', 'claim_require_discord');
  setChk('s_dev_mock_login_enabled', 'dev_mock_login_enabled');

  document.getElementById('adminApiOrigin').textContent = window.location.origin;
  document.getElementById('adminApiTokenBox').textContent = s.admin_api_token || '';
  const drawBase = (s.draw_public_url || 'http://127.0.0.1:${drawPort}').replace(/\\/+$/, '');
  const claimBase = (s.claim_public_url || 'http://127.0.0.1:${claimPort}').replace(/\\/+$/, '');
  document.getElementById('drawCallbackPreview').textContent = drawBase + '/auth/discord/callback';
  document.getElementById('claimCallbackPreview').textContent = claimBase + '/auth/discord/callback';
  document.getElementById('openDrawLink').href = drawBase;
  document.getElementById('openClaimLink').href = claimBase;
}

function renderOverview(ov) {
  currentOverview = ov;
  prizesCache = ov.prizes || [];
  const ks = ov.keyStats || {};
  const is = ov.inviteStats || {};
  document.getElementById('kpiGrid').innerHTML = [
    { l: '在库可抽 Key', v: ks.available || 0, c: '#34d399' },
    { l: '已锁待兑 Key', v: ks.reserved || 0, c: '#fde68a' },
    { l: '已领取 Key', v: ks.claimed || 0, c: '#38bdf8' },
    { l: '待兑换邀请码', v: is.issued || 0, c: '#fb7185' },
    { l: '本周期抽奖次数', v: ov.todayDraws || 0, c: '#c084fc' },
    { l: '累计 Discord 用户', v: ov.totalUsers || 0, c: '#f8fafc' },
  ].map((x) => '<div class="kpi"><div class="kpi-label">' + x.l + '</div><div class="kpi-val" style="color:' + x.c + '">' + x.v + '</div></div>').join('');

  renderPrizesTable();
  populatePrizeSelects();
}

function renderPrizesTable() {
  const tb = document.getElementById('prizesTbody');
  if (prizesCache.length === 0) {
    tb.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:20px">暂无奖池，点击右上角「新建模型奖池」开始配置</td></tr>';
    return;
  }
  tb.innerHTML = prizesCache.map((p) =>
    '<tr>' +
    '<td><strong>' + esc(p.name) + '</strong><div style="font-size:11.5px;color:var(--muted)">' + esc(p.description) + '</div></td>' +
    '<td class="mono" style="color:#7dd3fc">' + esc(p.modelTag) + '</td>' +
    '<td><span class="badge b-warn">' + esc(p.rarity) + '</span></td>' +
    '<td>' + p.weight + '</td>' +
    '<td style="color:#6ee7b7;font-weight:800">' + p.availableKeys + '</td>' +
    '<td style="color:#fde68a">' + p.reservedKeys + '</td>' +
    '<td style="color:#7dd3fc">' + p.claimedKeys + '</td>' +
    '<td>' + (p.enabled ? '<span class="badge b-ok">启用</span>' : '<span class="badge b-muted">停用</span>') + '</td>' +
    '<td><div class="row">' +
      '<button class="btn btn-sm btn-ok" data-id="' + esc(p.id) + '" onclick="openUploadModal(this.dataset.id)">传 Key</button>' +
      '<button class="btn btn-sm" data-id="' + esc(p.id) + '" onclick="openPrizeModal(this.dataset.id)">编辑</button>' +
      '<button class="btn btn-sm btn-danger" data-id="' + esc(p.id) + '" data-name="' + esc(p.name) + '" onclick="deletePrize(this.dataset.id, this.dataset.name)">删</button>' +
    '</div></td>' +
    '</tr>'
  ).join('');
}

function populatePrizeSelects() {
  const opts = prizesCache.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name) + '（余 ' + p.availableKeys + '）</option>').join('');
  const fk = document.getElementById('filterKeyPrize');
  const prevFk = fk.value;
  fk.innerHTML = '<option value="">全部奖池</option>' + opts;
  fk.value = prevFk;

  const mp = document.getElementById('manualPrizeId');
  const prevMp = mp.value;
  mp.innerHTML = opts || '<option value="">请先创建奖池</option>';
  if (prevMp) mp.value = prevMp;

  const up = document.getElementById('up_prizeId');
  const prevUp = up.value;
  up.innerHTML = opts || '<option value="">请先创建奖池</option>';
  if (prevUp) up.value = prevUp;
}

async function refreshAll() {
  const data = await api('/api/admin/overview');
  fillSettingsForms(data.settings);
  renderOverview(data.overview);
  await Promise.all([loadKeys(), loadInvites()]);
  const discordPane = document.getElementById('pane-discord');
  if (discordPane && discordPane.classList.contains('active')) {
    await Promise.all([loadUsers(), loadDraws()]);
  }
}

async function saveOverviewSettings() {
  try {
    const res = await api('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        site_title: document.getElementById('s_site_title').value,
        claim_title: document.getElementById('s_claim_title').value,
        draw_public_url: document.getElementById('s_draw_public_url').value,
        claim_public_url: document.getElementById('s_claim_public_url').value,
        api_base_url: document.getElementById('s_api_base_url').value,
        quota_portal_base_url: document.getElementById('s_quota_portal_base_url').value,
        announcement: document.getElementById('s_announcement').value,
        lottery_enabled: document.getElementById('s_lottery_enabled').checked ? 'true' : 'false',
      }),
    });
    fillSettingsForms(res.settings);
    showToast('已保存基础设置');
  } catch (err) { showToast(err.message); }
}

async function saveDiscordSettings() {
  try {
    const payload = {
      discord_client_id: document.getElementById('s_discord_client_id').value,
      discord_required_guild_id: document.getElementById('s_discord_required_guild_id').value,
      discord_proxy_url: document.getElementById('s_discord_proxy_url').value,
      daily_draw_limit: document.getElementById('s_daily_draw_limit').value,
      reset_hour_bjt: document.getElementById('s_reset_hour_bjt').value,
      total_draw_limit: document.getElementById('s_total_draw_limit').value,
      max_wins_per_user: document.getElementById('s_max_wins_per_user').value,
      discord_min_account_age_days: document.getElementById('s_discord_min_account_age_days').value,
      invite_ttl_hours: document.getElementById('s_invite_ttl_hours').value,
      invite_code_prefix: document.getElementById('s_invite_code_prefix').value,
      miss_weight: document.getElementById('s_miss_weight').value,
      miss_message: document.getElementById('s_miss_message').value,
      claim_require_discord: document.getElementById('s_claim_require_discord').checked ? 'true' : 'false',
      dev_mock_login_enabled: document.getElementById('s_dev_mock_login_enabled').checked ? 'true' : 'false',
    };
    const sec = document.getElementById('s_discord_client_secret').value.trim();
    if (secretEditUnlocked && secretUserEdited && sec) {
      payload.discord_client_secret = sec;
    }
    const res = await api('/api/admin/settings', { method: 'PUT', body: JSON.stringify(payload) });
    fillSettingsForms(res.settings);
    showToast('已保存 Discord 验证与抽奖规则');
  } catch (err) { showToast(err.message); }
}

async function testDiscordConn() {
  try {
    showToast('正在测试连接 Discord API…');
    const proxyUrl = document.getElementById('s_discord_proxy_url').value.trim();
    const res = await api('/api/admin/discord/test', { method: 'POST', body: JSON.stringify({ proxyUrl }) });
    showToast('✅ 连接 Discord 成功！延迟 ' + res.latencyMs + 'ms');
  } catch (err) {
    showToast('❌ ' + err.message);
  }
}

async function rotateToken() {
  if (!confirm('轮换后需同步更新「塔可小锅饭」里保存的 Token，确定继续？')) return;
  try {
    const res = await api('/api/admin/rotate-token', { method: 'POST', body: '{}' });
    currentSettings.admin_api_token = res.adminApiToken;
    document.getElementById('adminApiTokenBox').textContent = res.adminApiToken;
    showToast('已生成新的直推 Token');
  } catch (err) { showToast(err.message); }
}

function closeModal(id) { document.getElementById(id).classList.remove('show'); }

function openPrizeModal(prizeId) {
  const p = prizeId ? prizesCache.find((x) => x.id === prizeId) : null;
  document.getElementById('prizeModalTitle').textContent = p ? '编辑模型奖池' : '新建模型奖池';
  document.getElementById('pm_id').value = p ? p.id : '';
  document.getElementById('pm_name').value = p ? p.name : '';
  document.getElementById('pm_modelTag').value = p ? p.modelTag : '';
  document.getElementById('pm_rarity').value = p ? p.rarity : 'R';
  document.getElementById('pm_weight').value = p ? p.weight : 20;
  document.getElementById('pm_desc').value = p ? p.description : '';
  document.getElementById('pm_enabled').checked = p ? p.enabled : true;
  document.getElementById('prizeModal').classList.add('show');
}

async function savePrize() {
  const id = document.getElementById('pm_id').value;
  const payload = {
    name: document.getElementById('pm_name').value,
    modelTag: document.getElementById('pm_modelTag').value,
    rarity: document.getElementById('pm_rarity').value,
    weight: Number(document.getElementById('pm_weight').value || 0),
    description: document.getElementById('pm_desc').value,
    enabled: document.getElementById('pm_enabled').checked,
  };
  try {
    if (id) {
      await api('/api/admin/prizes/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(payload) });
    } else {
      await api('/api/admin/prizes', { method: 'POST', body: JSON.stringify(payload) });
    }
    closeModal('prizeModal');
    showToast('奖池已保存');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

async function deletePrize(id, name) {
  if (!confirm('确定删除奖池「' + name + '」及其未发出的 Key？')) return;
  try {
    await api('/api/admin/prizes/' + encodeURIComponent(id), { method: 'DELETE' });
    showToast('已删除奖池');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

function openUploadModal(prizeId) {
  populatePrizeSelects();
  if (prizeId) document.getElementById('up_prizeId').value = prizeId;
  document.getElementById('up_rawKeys').value = '';
  document.getElementById('up_file').value = '';
  document.getElementById('uploadModal').classList.add('show');
}

function handleUploadFile(ev) {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById('up_rawKeys').value = String(reader.result || '');
    showToast('已读取文件：' + file.name);
  };
  reader.readAsText(file, 'utf-8');
}

async function submitUploadKeys() {
  const prizeId = document.getElementById('up_prizeId').value;
  const rawKeys = document.getElementById('up_rawKeys').value;
  if (!prizeId) { showToast('请先创建一个奖池'); return; }
  if (!rawKeys.trim()) { showToast('请粘贴或上传 Key 内容'); return; }
  try {
    const res = await api('/api/admin/keys/import', {
      method: 'POST',
      body: JSON.stringify({ prizeId, rawKeys }),
    });
    closeModal('uploadModal');
    showToast('上传完成：入库 ' + res.imported + ' 把（重复跳过 ' + res.duplicates + '，无效 ' + res.invalid + '）');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

async function loadKeys() {
  const q = new URLSearchParams({
    prizeId: document.getElementById('filterKeyPrize').value,
    status: document.getElementById('filterKeyStatus').value,
    search: document.getElementById('filterKeySearch').value,
  });
  const res = await api('/api/admin/keys?' + q.toString());
  const tb = document.getElementById('keysTbody');
  if (!res.keys.length) {
    tb.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:18px">暂无匹配的 Key</td></tr>';
    return;
  }
  tb.innerHTML = res.keys.map((k) => {
    const badge =
      k.status === 'AVAILABLE' ? '<span class="badge b-ok">在库可抽</span>' :
      k.status === 'RESERVED' ? '<span class="badge b-warn">已锁待兑</span>' :
      k.status === 'CLAIMED' ? '<span class="badge b-info">已领取</span>' :
      '<span class="badge b-muted">已停用</span>';
    const shortKey = k.key_value.length > 22 ? k.key_value.slice(0, 12) + '…' + k.key_value.slice(-6) : k.key_value;
    const locked = k.status === 'RESERVED' || k.status === 'CLAIMED';
    return '<tr>' +
      '<td>' + esc(k.prize_name) + '<div class="mono" style="font-size:11px;color:#7dd3fc">' + esc(k.model_tag) + '</div></td>' +
      '<td class="mono">' + esc(shortKey) + ' <button class="btn btn-sm" style="padding:2px 6px" data-copy="' + esc(k.key_value) + '" data-label="Key" onclick="copyText(this.dataset.copy, this.dataset.label)">复制</button></td>' +
      '<td>' + esc(k.key_label || '-') + '<div style="font-size:11px;color:var(--muted)">' + esc(k.quota_hint || '') + '</div></td>' +
      '<td>' + badge + '</td>' +
      '<td class="mono">' + esc(k.invite_code || '-') + (k.discord_username ? '<div style="font-size:11px;color:var(--muted)">' + esc(k.discord_username) + '</div>' : '') + '</td>' +
      '<td>' + (locked ? '<span style="color:var(--muted);font-size:11.5px">已绑定</span>' :
        '<div class="row">' +
        '<button class="btn btn-sm" data-id="' + esc(k.id) + '" data-next="' + (k.status === 'AVAILABLE' ? 'DISABLED' : 'AVAILABLE') + '" onclick="toggleKeyStatus(this.dataset.id, this.dataset.next)">' + (k.status === 'AVAILABLE' ? '停用' : '启用') + '</button>' +
        '<button class="btn btn-sm btn-danger" data-id="' + esc(k.id) + '" onclick="deleteKey(this.dataset.id)">删</button>' +
        '</div>') + '</td>' +
      '</tr>';
  }).join('');
}

async function toggleKeyStatus(id, status) {
  try {
    await api('/api/admin/keys/' + encodeURIComponent(id) + '/status', { method: 'POST', body: JSON.stringify({ status }) });
    showToast('已更新 Key 状态');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

async function deleteKey(id) {
  if (!confirm('确定删除这把未发出的 Key？')) return;
  try {
    await api('/api/admin/keys/' + encodeURIComponent(id), { method: 'DELETE' });
    showToast('已删除 Key');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

async function generateManualInvites() {
  try {
    const res = await api('/api/admin/invites/manual', {
      method: 'POST',
      body: JSON.stringify({
        prizeId: document.getElementById('manualPrizeId').value,
        count: Number(document.getElementById('manualCount').value || 1),
        note: document.getElementById('manualNote').value,
      }),
    });
    document.getElementById('manualResultBox').style.display = 'block';
    document.getElementById('manualCodesOut').value = res.codes.join('\\n');
    showToast('已生成 ' + res.codes.length + ' 张邀请码');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

async function releaseExpired() {
  try {
    const res = await api('/api/admin/invites/release-expired', { method: 'POST', body: '{}' });
    showToast(res.released > 0 ? '已回收 ' + res.released + ' 张过期邀请码并释放 Key 回库存' : '暂无过期未兑邀请码');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

async function loadInvites() {
  const q = new URLSearchParams({
    status: document.getElementById('filterInvStatus').value,
    search: document.getElementById('filterInvSearch').value,
  });
  const res = await api('/api/admin/invites?' + q.toString());
  const tb = document.getElementById('invitesTbody');
  if (!res.invites.length) {
    tb.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:18px">暂无邀请码记录</td></tr>';
    return;
  }
  tb.innerHTML = res.invites.map((inv) => {
    const st =
      inv.status === 'ISSUED' ? '<span class="badge b-warn">待兑换</span>' :
      inv.status === 'CLAIMED' ? '<span class="badge b-ok">已领取</span>' :
      inv.status === 'EXPIRED' ? '<span class="badge b-muted">已过期</span>' :
      '<span class="badge b-danger">已作废</span>';
    return '<tr>' +
      '<td class="mono" style="color:#fde68a;font-weight:700">' + esc(inv.code) + ' <button class="btn btn-sm" style="padding:2px 6px" data-copy="' + esc(inv.code) + '" data-label="邀请码" onclick="copyText(this.dataset.copy, this.dataset.label)">复制</button></td>' +
      '<td>' + esc(inv.prize_name) + '<div class="mono" style="font-size:11px;color:#7dd3fc">' + esc(inv.model_tag) + '</div></td>' +
      '<td>' + (inv.source === 'MANUAL' ? '手动发放' : 'Discord 抽奖') + '<div style="font-size:11.5px;color:var(--muted)">' + esc(inv.discord_username || inv.note || '-') + '</div></td>' +
      '<td>' + st + '</td>' +
      '<td>' + fmtTime(inv.created_at) + '</td>' +
      '<td>' + (inv.status === 'ISSUED' ? '<button class="btn btn-sm btn-danger" data-id="' + esc(inv.id) + '" onclick="revokeInvite(this.dataset.id)">作废并回收 Key</button>' : '-') + '</td>' +
      '</tr>';
  }).join('');
}

async function revokeInvite(id) {
  if (!confirm('确定作废这张未兑换的邀请码，并把锁定的 Key 退回库存吗？')) return;
  try {
    await api('/api/admin/invites/' + encodeURIComponent(id) + '/revoke', { method: 'POST', body: '{}' });
    showToast('已作废邀请码并回收 Key');
    await refreshAll();
  } catch (err) { showToast(err.message); }
}

async function loadUsers() {
  const res = await api('/api/admin/users');
  const tb = document.getElementById('usersTbody');
  if (!res.users.length) {
    tb.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:18px">暂无 Discord 登录用户</td></tr>';
    return;
  }
  tb.innerHTML = res.users.map((u) => {
    const age = Math.max(0, Math.floor((Date.now() - u.account_created_at) / 86400000));
    return '<tr>' +
      '<td><strong>' + esc(u.global_name || u.username) + '</strong><div style="font-size:11px;color:var(--muted)">@' + esc(u.username) + '</div></td>' +
      '<td class="mono">' + esc(u.discord_id) + '</td>' +
      '<td>' + age + ' 天</td>' +
      '<td>' + u.total_draws + ' 抽 / ' + u.total_wins + ' 中</td>' +
      '<td><strong style="color:#fde68a">' + u.bonus_draws + '</strong></td>' +
      '<td>' + (u.banned ? '<span class="badge b-danger">已拉黑</span>' : '<span class="badge b-ok">正常</span>') + '</td>' +
      '<td><div class="row">' +
        '<button class="btn btn-sm btn-ok" data-uid="' + esc(u.discord_id) + '" data-next="' + (u.bonus_draws + 1) + '" onclick="addBonusDraw(this.dataset.uid, Number(this.dataset.next))">+1 次数</button>' +
        '<button class="btn btn-sm ' + (u.banned ? '' : 'btn-danger') + '" data-uid="' + esc(u.discord_id) + '" data-ban="' + (!u.banned ? '1' : '0') + '" onclick="toggleBan(this.dataset.uid, Boolean(Number(this.dataset.ban)))">' + (u.banned ? '解封' : '拉黑') + '</button>' +
      '</div></td>' +
      '</tr>';
  }).join('');
}

async function addBonusDraw(discordId, nextVal) {
  try {
    await api('/api/admin/users/' + encodeURIComponent(discordId), { method: 'PUT', body: JSON.stringify({ bonusDraws: nextVal }) });
    showToast('已补发 1 次额外抽奖机会');
    await loadUsers();
  } catch (err) { showToast(err.message); }
}

async function toggleBan(discordId, nextBan) {
  try {
    await api('/api/admin/users/' + encodeURIComponent(discordId), {
      method: 'PUT',
      body: JSON.stringify({ banned: nextBan, banReason: nextBan ? '管理员手动限制' : '' }),
    });
    showToast(nextBan ? '已拉黑该用户' : '已解除拉黑');
    await loadUsers();
  } catch (err) { showToast(err.message); }
}

async function loadDraws() {
  const res = await api('/api/admin/draws?limit=100');
  const tb = document.getElementById('drawsTbody');
  if (!res.draws.length) {
    tb.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--muted);padding:18px">暂无抽奖记录</td></tr>';
    return;
  }
  tb.innerHTML = res.draws.map((d) => {
    return '<tr>' +
      '<td>' + fmtTime(d.created_at) + '</td>' +
      '<td class="mono" style="color:var(--muted)">' + esc(d.cycle_key || '-') + '</td>' +
      '<td>' + esc(d.discord_username) + '</td>' +
      '<td>' + (d.outcome === 'WIN' ? '<span class="badge b-ok">中奖</span>' : '<span class="badge b-muted">未中</span>') + '</td>' +
      '<td>' + esc(d.prize_name || '-') + (d.invite_code ? ' <code class="mono" style="color:#fde68a">' + esc(d.invite_code) + '</code>' : '') + '</td>' +
      '</tr>';
  }).join('');
}

async function changePassword() {
  try {
    await api('/api/admin/change-password', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: document.getElementById('pwdCurrent').value,
        newPassword: document.getElementById('pwdNew').value,
      }),
    });
    document.getElementById('pwdCurrent').value = '';
    document.getElementById('pwdNew').value = '';
    showToast('管理员密码已更新');
  } catch (err) { showToast(err.message); }
}

(async function init() {
  document.getElementById('loginPwd').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  try {
    const me = await fetch('/api/admin/me').then((r) => r.json());
    if (me.authenticated) {
      document.getElementById('loginView').style.display = 'none';
      document.getElementById('appView').classList.add('show');
      await refreshAll();
    }
  } catch {}
})();`;
}

module.exports = { renderAdminClientScript };
