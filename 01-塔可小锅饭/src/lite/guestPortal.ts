export function renderGuestPortalHtml(brandName = '塔可小锅饭'): string {
  const safeBrand = brandName
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${safeBrand} · 实时余额与调用日志</title>
  <style>
    :root {
      --bg: #07090e;
      --card: rgba(18, 22, 32, 0.86);
      --card-soft: rgba(255, 255, 255, 0.038);
      --border: rgba(255, 255, 255, 0.095);
      --text: #f3f5fa;
      --muted: #98a2b3;
      --accent: #f59e0b;
      --accent2: #fb7185;
      --ok: #34d399;
      --warn: #fbbf24;
      --danger: #fb7185;
      --info: #60a5fa;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
      background:
        radial-gradient(680px 420px at 14% -8%, rgba(245, 158, 11, 0.16), transparent 65%),
        radial-gradient(560px 380px at 90% 2%, rgba(251, 113, 133, 0.12), transparent 65%),
        var(--bg);
      color: var(--text);
      padding: 24px 16px 52px;
    }
    .wrap { max-width: 920px; margin: 0 auto; }
    .hero {
      display: flex; align-items: center; justify-content: space-between; gap: 14px;
      margin-bottom: 16px; flex-wrap: wrap;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 44px; height: 44px; border-radius: 13px;
      background: linear-gradient(135deg, #f59e0b, #ea4359);
      display: grid; place-items: center; font-size: 23px;
      box-shadow: 0 8px 24px rgba(245, 158, 11, 0.28);
      flex-shrink: 0;
    }
    h1 { margin: 0; font-size: 20px; letter-spacing: -0.2px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .sub { font-size: 12.5px; color: var(--muted); margin-top: 3px; font-variant-numeric: tabular-nums; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 18px 20px;
      backdrop-filter: blur(20px);
      margin-bottom: 14px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    }
    .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .between { justify-content: space-between; }
    input[type="password"], input[type="text"], input[type="number"], select {
      background: rgba(255,255,255,0.05);
      border: 1px solid rgba(255,255,255,0.13);
      border-radius: 10px;
      padding: 9px 12px;
      color: var(--text);
      font-family: Consolas, ui-monospace, monospace;
      font-size: 13px;
      outline: none;
    }
    select option { background: #10141f; color: var(--text); }
    input:focus, select:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.18); }
    .key-input { flex: 1; min-width: 220px; }
    button {
      border: none; cursor: pointer; border-radius: 10px;
      padding: 9px 15px; font-weight: 600; font-size: 13px;
      background: linear-gradient(135deg, #f59e0b, #f97316);
      color: #161005; transition: transform .12s, opacity .15s;
    }
    button:hover { opacity: 0.92; }
    button:active { transform: scale(0.98); }
    button.ghost {
      background: rgba(255,255,255,0.06); color: var(--text);
      border: 1px solid var(--border); padding: 6px 11px; font-size: 12px; font-weight: 500;
    }
    button.ghost:hover { border-color: rgba(245, 158, 11, 0.45); }
    button.danger-ghost {
      background: rgba(251, 113, 133, 0.12); color: var(--danger);
      border: 1px solid rgba(251, 113, 133, 0.25); padding: 5px 10px; font-size: 12px;
    }
    .badge {
      display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px;
      font-size: 11.5px; font-weight: 600; background: rgba(255,255,255,0.08); color: var(--text);
    }
    .badge.ok { background: rgba(52, 211, 153, 0.16); color: var(--ok); }
    .badge.danger { background: rgba(251, 113, 133, 0.16); color: var(--danger); }
    .badge.accent { background: rgba(245, 158, 11, 0.18); color: #fcd34d; }
    .badge.info { background: rgba(96, 165, 250, 0.16); color: #93c5fd; }
    .badge.warn { background: rgba(251, 191, 36, 0.16); color: var(--warn); }

    .live-dot {
      width: 7px; height: 7px; border-radius: 50%; background: var(--ok);
      box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.7);
      animation: livePulse 1.8s infinite;
    }
    .live-dot.warn { background: var(--warn); animation: none; }
    .live-dot.info { background: var(--info); animation: livePulseBlue 1.2s infinite; }
    @keyframes livePulse {
      0% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0.7); }
      70% { box-shadow: 0 0 0 7px rgba(52, 211, 153, 0); }
      100% { box-shadow: 0 0 0 0 rgba(52, 211, 153, 0); }
    }
    @keyframes livePulseBlue {
      0% { box-shadow: 0 0 0 0 rgba(96, 165, 250, 0.8); }
      70% { box-shadow: 0 0 0 7px rgba(96, 165, 250, 0); }
      100% { box-shadow: 0 0 0 0 rgba(96, 165, 250, 0); }
    }

    .live-banner {
      display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
      padding: 10px 14px; border-radius: 13px; margin-bottom: 14px;
      background: linear-gradient(135deg, rgba(52, 211, 153, 0.11), rgba(245, 158, 11, 0.08));
      border: 1px solid rgba(52, 211, 153, 0.26);
      font-size: 12.5px;
    }

    .model-quota-grid {
      display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px; margin-bottom: 14px;
    }
    .mq-card {
      background: var(--card); border: 1px solid var(--border); border-radius: 15px;
      padding: 15px 17px; backdrop-filter: blur(18px);
      transition: border-color .2s ease;
    }
    .mq-card.wb-card {
      border-color: rgba(96, 165, 250, 0.28);
      background: linear-gradient(160deg, rgba(96, 165, 250, 0.08), var(--card));
    }
    .mq-card.paused-card {
      border-color: rgba(251, 113, 133, 0.42);
      background: linear-gradient(160deg, rgba(251, 113, 133, 0.11), var(--card));
    }
    .mq-pause-note {
      margin-top: 8px; padding: 6px 9px; border-radius: 9px;
      background: rgba(251, 113, 133, 0.12); border: 1px solid rgba(251, 113, 133, 0.28);
      color: #fda4af; font-size: 11.5px; line-height: 1.45;
    }
    .mq-top { display: flex; justify-content: space-between; align-items: baseline; gap: 10px; margin-bottom: 10px; }
    .mq-tag { font-size: 16.5px; font-weight: 800; letter-spacing: 0.2px; }
    .mq-id { font-size: 11.5px; color: var(--muted); font-family: Consolas, monospace; cursor: pointer; margin-top: 2px; }
    .mq-id:hover { color: var(--accent); }
    .mq-rem { font-size: 15.5px; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .bar { height: 7px; border-radius: 99px; background: rgba(255,255,255,0.08); overflow: hidden; }
    .fill { height: 100%; border-radius: 99px; background: linear-gradient(90deg, var(--ok), var(--accent)); transition: width .35s ease; }
    .fill.wb { background: linear-gradient(90deg, #60a5fa, #34d399); }
    .fill.warn { background: linear-gradient(90deg, #f59e0b, #fbbf24); }
    .fill.danger { background: var(--danger); }
    .mq-foot { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted); margin-top: 8px; font-variant-numeric: tabular-nums; }

    .grid-metrics { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; margin-top: 12px; }
    .metric {
      background: var(--card-soft); border: 1px solid var(--border);
      border-radius: 12px; padding: 11px 14px;
    }
    .mlabel { font-size: 11.5px; color: var(--muted); }
    .mval { font-size: 17px; font-weight: 700; margin: 4px 0 6px; font-variant-numeric: tabular-nums; }

    .table-wrap { width: 100%; overflow-x: auto; margin-top: 10px; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th, td { text-align: left; padding: 9px 10px; border-bottom: 1px solid rgba(255,255,255,0.07); white-space: nowrap; }
    th { font-size: 11.5px; color: var(--muted); font-weight: 600; }
    tbody tr:hover { background: rgba(255,255,255,0.03); }
    .mono { font-family: Consolas, ui-monospace, monospace; font-variant-numeric: tabular-nums; }
    .status-pill {
      display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 700;
    }
    .status-ok { background: rgba(52, 211, 153, 0.16); color: var(--ok); }
    .status-err { background: rgba(251, 113, 133, 0.16); color: var(--danger); }
    .status-warn { background: rgba(96, 165, 250, 0.18); color: #93c5fd; }

    .models { display: flex; flex-wrap: wrap; gap: 7px; margin-top: 8px; }
    .mchip {
      display: inline-flex; align-items: center; gap: 6px;
      padding: 5px 10px; border-radius: 9px; font-size: 12px;
      background: rgba(255,255,255,0.05); border: 1px solid var(--border);
      font-family: Consolas, ui-monospace, monospace; cursor: pointer;
    }
    .mchip:hover { border-color: rgba(245,158,11,0.55); color: #fde68a; }
    .mchip.wb { border-color: rgba(96,165,250,0.22); }
    .mchip.wb:hover { border-color: rgba(96,165,250,0.6); color: #bfdbfe; }
    .mchip.antitrunc {
      border-color: rgba(245,158,11,0.34);
      background: rgba(245,158,11,0.09);
      color: #fde68a;
    }
    .mchip.antitrunc:hover { border-color: rgba(245,158,11,0.75); background: rgba(245,158,11,0.16); }
    .mchip.pseudostream {
      border-color: rgba(56,189,248,0.34);
      background: rgba(56,189,248,0.09);
      color: #bae6fd;
    }
    .mchip.pseudostream:hover { border-color: rgba(56,189,248,0.75); background: rgba(56,189,248,0.16); }
    .antitrunc-toggle {
      display: inline-flex; align-items: center; gap: 5px; font-size: 12px;
      color: var(--muted); cursor: pointer; user-select: none;
    }
    .antitrunc-hint {
      font-size: 11.5px; color: #fcd34d; margin-top: 8px;
      padding: 6px 10px; border-radius: 9px;
      background: rgba(245,158,11,0.09); border: 1px solid rgba(245,158,11,0.24);
    }
    .section-sub {
      font-size: 12px; color: var(--muted); font-weight: 600; margin-top: 12px;
      display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
    }
    .codebox {
      background: rgba(0,0,0,0.34); border: 1px solid var(--border); border-radius: 10px;
      padding: 9px 12px; font-family: Consolas, ui-monospace, monospace; font-size: 12.5px;
      display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-top: 8px;
      word-break: break-all;
    }
    pre.json-view {
      background: rgba(0,0,0,0.42); border: 1px solid var(--border); border-radius: 12px;
      padding: 12px; font-family: Consolas, monospace; font-size: 12px; overflow: auto;
      max-height: 360px; margin: 12px 0 0; color: #d8e1f0;
    }
    .err { color: var(--danger); font-size: 13px; margin-top: 10px; }
    .toast {
      position: fixed; bottom: 20px; left: 50%; transform: translateX(-50%);
      background: rgba(18,22,32,0.96); border: 1px solid rgba(245,158,11,0.45);
      color: var(--text); padding: 9px 16px; border-radius: 999px; font-size: 13px;
      display: none; z-index: 99; box-shadow: 0 10px 26px rgba(0,0,0,0.45);
    }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hero">
      <div class="brand">
        <div class="logo">🌮</div>
        <div>
          <h1 id="pageTitle">${safeBrand}</h1>
          <div class="sub" id="pageSub">个人专属实时余额页 · 自动推送最新余量、并发与调用日志</div>
        </div>
      </div>
      <div class="row">
        <span class="badge ok" id="liveBadge" style="display:none"><span class="live-dot" id="liveDot"></span><span id="liveText">实时同步中</span></span>
        <span class="badge info" id="inflightBadge" style="display:none"><span class="live-dot info"></span><span id="inflightText"></span></span>
        <button class="ghost" id="copyLinkBtn" style="display:none" onclick="copyMyLink()">复制本页链接</button>
        <button class="ghost" id="switchKeyBtn" style="display:none" onclick="toggleSearchCard()">切换 Key</button>
        <button class="ghost" id="refreshBtn" style="display:none" onclick="manualRefresh()">刷新</button>
        <button class="ghost" id="jsonBtn" style="display:none" onclick="toggleJson()">JSON</button>
      </div>
    </div>

    <div class="card" id="searchCard">
      <div class="row">
        <input id="keyInput" class="key-input" type="password" placeholder="粘贴你的专属饭票 Key（如 taco-xxxxxxxx...）" autocomplete="off" />
        <button id="queryBtn">查看实时余额</button>
      </div>
      <div class="sub" style="margin-top:8px">提示：每个人仅能看到自己 Key 的余额与日志，数据与服务器实时同步（无需手动刷新）。</div>
      <div class="err" id="errBox" style="display:none"></div>
    </div>

    <div id="resultBox" style="display:none">
      <div class="live-banner">
        <div class="row">
          <strong id="memberName" style="font-size:15px"></strong>
          <span id="statusBadge" class="badge ok"></span>
          <span class="badge warn" title="已取消错退机制，报错或中断同样计入调用次数">报错计次</span>
          <span id="subKeyBadge" class="badge accent" style="display:none">临时孙 Key</span>
          <span id="rpmBadge" class="badge" style="display:none"></span>
        </div>
        <div class="sub" id="countdownText" style="margin:0"></div>
      </div>

      <pre id="jsonBox" class="json-view" style="display:none"></pre>

      <!-- Per-model + WorkBuddy real-time balance cards -->
      <div id="modelQuotaCards" class="model-quota-grid"></div>

      <!-- Overall summary card -->
      <div class="card">
        <div class="row between">
          <strong style="font-size:14.5px">本周期与累计用量</strong>
          <span class="sub" id="cycleText" style="margin:0"></span>
        </div>

        <div class="grid-metrics">
          <div class="metric">
            <div class="mlabel">今日总调用</div>
            <div class="mval" id="dailyReqVal">-</div>
            <div class="bar"><div class="fill" id="dailyReqBar"></div></div>
          </div>
          <div class="metric">
            <div class="mlabel">今日总 Token</div>
            <div class="mval" id="dailyTokVal">-</div>
            <div class="bar"><div class="fill" id="dailyTokBar"></div></div>
          </div>
          <div class="metric">
            <div class="mlabel">累计调用</div>
            <div class="mval" id="totalReqVal">-</div>
            <div class="bar"><div class="fill" id="totalReqBar"></div></div>
          </div>
          <div class="metric">
            <div class="mlabel">累计 Token</div>
            <div class="mval" id="totalTokVal">-</div>
            <div class="bar"><div class="fill" id="totalTokBar"></div></div>
          </div>
        </div>
      </div>

      <!-- Recent 20 Request Logs (self-scoped, real-time) -->
      <div class="card">
        <div class="row between">
          <strong style="font-size:15px">最近 20 条实时请求日志</strong>
          <span class="sub" id="lastSyncText" style="margin:0">仅展示本 Key 记录 · 调用开始与完成均自动推送</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>时间 (BJT)</th>
                <th>模型</th>
                <th>状态</th>
                <th>Token (入/出)</th>
                <th>耗时</th>
                <th>说明</th>
              </tr>
            </thead>
            <tbody id="logTbody">
              <tr><td colspan="6" style="text-align:center;color:var(--muted);padding:18px">暂无调用记录</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Optional Sub-Share Card (only shown when admin enabled allowSubShare) -->
      <div class="card" id="subShareCard" style="display:none">
        <div class="row between" style="margin-bottom:10px">
          <div>
            <strong style="font-size:15px">分临时孙 Key 给朋友</strong>
            <div class="sub">从你本周期剩余次数中划出一张临时子饭票，次日 16:00 自动到期并归还额度</div>
          </div>
        </div>
        <div class="row" style="margin-bottom:10px">
          <input id="subName" type="text" placeholder="朋友备注（如：小王）" style="width:170px" />
          <select id="subModel" style="width:210px"></select>
          <input id="subCount" type="number" min="1" value="10" style="width:95px" placeholder="次数" />
          <button onclick="createSubKey()">生成临时孙 Key</button>
        </div>
        <div id="subKeyList"></div>
      </div>

      <!-- Authorized models & Client integration -->
      <div class="card">
        <div class="row between">
          <div style="font-weight:600;font-size:14.5px">可用模型（点击复制 ID）与客户端接入地址</div>
          <div class="row">
            <label class="antitrunc-toggle" id="antiTruncToggleWrap" style="display:none">
              <input id="showAntiTruncChk" type="checkbox" checked onchange="renderModelLists()" />
              <span>显示抗截断模型</span>
            </label>
            <label class="antitrunc-toggle" id="pseudoStreamToggleWrap" style="display:none">
              <input id="showPseudoStreamChk" type="checkbox" checked onchange="renderModelLists()" />
              <span>显示假流式模型</span>
            </label>
            <input id="modelFilter" type="text" placeholder="搜索模型 ID…" style="width:190px;padding:6px 10px;font-size:12px" oninput="renderModelLists()" />
          </div>
        </div>
        <div class="antitrunc-hint" id="antiTruncHint" style="display:none">
          所有可用模型均支持 <strong>-抗截断</strong>（断流或中途截断自动无感续写）与 <strong>-假流式</strong>（完整生成后推流防超时）变体，均共用对应正常模型额度，不额外扣次。
        </div>
        <div id="geminiModelsWrap" style="display:none">
          <div class="section-sub"><span id="geminiCountLabel">Gemini 模型</span></div>
          <div class="models" id="geminiModelList"></div>
        </div>
        <div id="wbModelsWrap" style="display:none">
          <div class="section-sub">
            <span id="wbCountLabel">WorkBuddy 模型</span>
            <button class="ghost" id="wbExpandBtn" style="padding:3px 9px;font-size:11.5px;display:none" onclick="toggleWbExpand()">展开全部</button>
          </div>
          <div class="models" id="wbModelList"></div>
        </div>
        <div class="codebox" style="margin-top:14px">
          <span>OpenAI Base URL：<strong id="openaiUrl"></strong></span>
          <button class="ghost" onclick="copyText(document.getElementById('openaiUrl').textContent)">复制</button>
        </div>
        <div class="codebox">
          <span>Gemini 原生地址：<strong id="geminiUrl"></strong></span>
          <button class="ghost" onclick="copyText(document.getElementById('geminiUrl').textContent)">复制</button>
        </div>
        <div class="codebox">
          <span>当前饭票 Key：<strong id="maskedKeyText"></strong></span>
          <button class="ghost" onclick="copyText(activeKey)">复制 Key</button>
        </div>
      </div>
    </div>
  </div>
  <div class="toast" id="toast"></div>

  <script>
    const origin = window.location.origin;
    document.getElementById('openaiUrl').textContent = origin + '/v1';
    document.getElementById('geminiUrl').textContent = origin;

    const SHORT_TAGS = {
      'gemini-4-carbon': '4C · Carbon',
      'gemini-4-neon': '4N · Neon',
      'gemini-helium': '4He · Helium',
      'gemini-4-hydrogen': '4H · Hydrogen',
      'wb:*': 'WB · WorkBuddy',
      'gemini-3.8-flash': '3.8F',
      'gemini-3.6-flash': '3.6F',
      'gemini-3.1-pro-preview': '3.1P',
      'gemini-3.5-flash-lite': '3.5FL',
      'gemini-3-flash-preview': '3F',
      'gemini-3.1-flash-lite': '3.1FL'
    };

    let activeKey = '';
    let lastData = null;
    let jsonVisible = false;
    let wbExpanded = false;
    let sseSource = null;
    let fallbackTimer = null;
    let clockOffsetMs = 0;

    function toast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg; el.style.display = 'block';
      clearTimeout(window.__tt); window.__tt = setTimeout(() => el.style.display = 'none', 2400);
    }
    function copyText(txt) {
      if (!txt) return;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(txt).then(() => toast('已复制')).catch(() => fallbackCopy(txt));
      } else {
        fallbackCopy(txt);
      }
    }
    function fallbackCopy(txt) {
      try {
        const ta = document.createElement('textarea');
        ta.value = txt; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove();
        toast('已复制');
      } catch { toast('复制失败，请手动复制'); }
    }
    function copyMyLink() {
      if (!activeKey) return;
      copyText(origin + '/q?k=' + encodeURIComponent(activeKey));
      toast('已复制个人专属实时余额链接');
    }
    function toggleSearchCard() {
      const sc = document.getElementById('searchCard');
      sc.style.display = sc.style.display === 'none' ? 'block' : 'none';
      if (sc.style.display === 'block') document.getElementById('keyInput').focus();
    }
    function fmtTok(n) {
      if (n == null || n < 0) return '-';
      if (n >= 1000000) return (n / 1000000).toFixed(n >= 10000000 ? 1 : 2).replace(/\\.?0+$/, '') + 'M';
      if (n >= 1000) return (n / 1000).toFixed(1).replace(/\\.0$/, '') + 'k';
      return String(n);
    }
    function fmtBjt(ts) {
      try {
        const d = new Date(ts);
        const p = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
        }).formatToParts(d);
        const g = (t) => (p.find(x => x.type === t)?.value || '00');
        const hh = g('hour') === '24' ? '00' : g('hour');
        return g('month') + '-' + g('day') + ' ' + hh + ':' + g('minute') + ':' + g('second');
      } catch { return ''; }
    }
    function fmtClock(ts) {
      try {
        return new Date(ts).toLocaleTimeString('zh-CN', { hour12: false });
      } catch { return ''; }
    }
    function fmtDur(ms) {
      if (!ms || ms < 1000) return (ms || 0) + 'ms';
      return (ms / 1000).toFixed(1) + 's';
    }
    function fmtCountdown(ms) {
      if (ms <= 0) return '即将刷新';
      const s = Math.floor(ms / 1000);
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      const sec = s % 60;
      const pad = (v) => String(v).padStart(2, '0');
      return h > 0 ? (h + '小时 ' + pad(m) + '分 ' + pad(sec) + '秒') : (m + '分 ' + pad(sec) + '秒');
    }
    function isGeminiModel(m) {
      const s = String(m || '').toLowerCase();
      return s.startsWith('gemini-') || s.startsWith('pg-');
    }
    function setBar(valEl, barEl, used, limit, isTok) {
      if (limit < 0) {
        valEl.textContent = (isTok ? fmtTok(used) : used) + ' / 不限';
        barEl.style.width = '100%'; barEl.className = 'fill';
        return;
      }
      const rem = Math.max(0, limit - used);
      valEl.textContent = isTok ? ('剩 ' + fmtTok(rem) + ' / ' + fmtTok(limit)) : ('剩 ' + rem + ' / ' + limit);
      const pct = limit > 0 ? Math.max(0, Math.min(100, (rem / limit) * 100)) : 0;
      barEl.style.width = pct + '%';
      barEl.className = 'fill' + (pct <= 10 ? ' danger' : pct <= 25 ? ' warn' : '');
    }
    function toggleJson() {
      jsonVisible = !jsonVisible;
      const jb = document.getElementById('jsonBox');
      jb.style.display = jsonVisible ? 'block' : 'none';
      if (jsonVisible && lastData) jb.textContent = JSON.stringify(lastData, null, 2);
    }
    function toggleWbExpand() {
      wbExpanded = !wbExpanded;
      renderModelLists();
    }

    function setLiveIndicator(mode, text) {
      const badge = document.getElementById('liveBadge');
      const dot = document.getElementById('liveDot');
      const txt = document.getElementById('liveText');
      badge.style.display = 'inline-flex';
      if (mode === 'live') {
        badge.className = 'badge ok';
        dot.className = 'live-dot';
        txt.textContent = text || '实时同步中';
      } else {
        badge.className = 'badge warn';
        dot.className = 'live-dot warn';
        txt.textContent = text || '重连中…';
      }
    }

    function stopStream() {
      if (sseSource) {
        try { sseSource.close(); } catch {}
        sseSource = null;
      }
      if (fallbackTimer) {
        clearInterval(fallbackTimer);
        fallbackTimer = null;
      }
    }

    function startLiveStream(key) {
      stopStream();
      if (!key) return;
      try {
        sseSource = new EventSource('/v1/quota/stream?key=' + encodeURIComponent(key));
        sseSource.addEventListener('quota', (ev) => {
          try {
            const data = JSON.parse(ev.data);
            renderData(data);
            setLiveIndicator('live', '实时同步 · ' + fmtClock(Date.now()));
          } catch {}
        });
        sseSource.addEventListener('revoked', (ev) => {
          stopStream();
          let msg = '此饭票 Key 已被管理员删除';
          try { msg = JSON.parse(ev.data).message || msg; } catch {}
          document.getElementById('resultBox').style.display = 'none';
          document.getElementById('searchCard').style.display = 'block';
          const errBox = document.getElementById('errBox');
          errBox.textContent = msg;
          errBox.style.display = 'block';
          setLiveIndicator('warn', '已失效');
        });
        sseSource.onopen = () => setLiveIndicator('live', '实时同步中');
        sseSource.onerror = () => setLiveIndicator('warn', '重连中…');
      } catch {
        setLiveIndicator('warn', '轮询同步中');
      }
      // Lightweight fallback sync in case proxy buffers SSE
      fallbackTimer = setInterval(() => {
        if (activeKey && (!sseSource || sseSource.readyState !== EventSource.OPEN)) {
          void fetchOnce(activeKey, true);
        }
      }, 10000);
    }

    function renderModelLists() {
      if (!lastData) return;
      const filter = (document.getElementById('modelFilter').value || '').trim().toLowerCase();
      const antiTruncEnabled = lastData.antiTruncationEnabled !== false;
      const pseudoStreamEnabled = lastData.pseudoStreamEnabled !== false;
      const toggleWrap = document.getElementById('antiTruncToggleWrap');
      const pseudoToggleWrap = document.getElementById('pseudoStreamToggleWrap');
      const hintEl = document.getElementById('antiTruncHint');
      const showAntiChk = document.getElementById('showAntiTruncChk');
      const showPseudoChk = document.getElementById('showPseudoStreamChk');
      if (toggleWrap) toggleWrap.style.display = antiTruncEnabled ? 'inline-flex' : 'none';
      if (pseudoToggleWrap) pseudoToggleWrap.style.display = pseudoStreamEnabled ? 'inline-flex' : 'none';
      if (hintEl) hintEl.style.display = (antiTruncEnabled || pseudoStreamEnabled) ? 'block' : 'none';
      const showAnti = antiTruncEnabled && Boolean(showAntiChk && showAntiChk.checked);
      const showPseudo = pseudoStreamEnabled && Boolean(showPseudoChk && showPseudoChk.checked);

      const allowed = (lastData.models || []).filter(m => !m.blocked && m.upstreamModel !== 'wb:*');
      const matchesFilter = (id) => {
        if (!filter) return true;
        const low = id.toLowerCase();
        return (
          low.includes(filter) ||
          (showAnti && (low + '-抗截断').includes(filter)) ||
          (showPseudo && (low + '-假流式').includes(filter))
        );
      };
      const gemini = allowed.filter(m => isGeminiModel(m.upstreamModel) && matchesFilter(m.id));
      const wb = allowed.filter(m => !isGeminiModel(m.upstreamModel) && matchesFilter(m.id));

      const gWrap = document.getElementById('geminiModelsWrap');
      const gList = document.getElementById('geminiModelList');
      gList.innerHTML = '';
      if (gemini.length > 0) {
        gWrap.style.display = 'block';
        let gCount = 0;
        for (const m of gemini) {
          if (!filter || m.id.toLowerCase().includes(filter)) {
            const el = document.createElement('span');
            el.className = 'mchip';
            el.textContent = m.id;
            el.onclick = () => copyText(m.id);
            gList.appendChild(el);
            gCount++;
          }
          if (showAnti) {
            const antiId = m.id + '-抗截断';
            if (!filter || antiId.toLowerCase().includes(filter)) {
              const aEl = document.createElement('span');
              aEl.className = 'mchip antitrunc';
              aEl.textContent = antiId;
              aEl.title = '流式抗截断变体 · 共用 ' + m.id + ' 额度';
              aEl.onclick = () => copyText(antiId);
              gList.appendChild(aEl);
              gCount++;
            }
          }
          if (showPseudo) {
            const pseudoId = m.id + '-假流式';
            if (!filter || pseudoId.toLowerCase().includes(filter)) {
              const pEl = document.createElement('span');
              pEl.className = 'mchip pseudostream';
              pEl.textContent = pseudoId;
              pEl.title = '假流式变体 · 完整生成后推流防超时 · 共用 ' + m.id + ' 额度';
              pEl.onclick = () => copyText(pseudoId);
              gList.appendChild(pEl);
              gCount++;
            }
          }
        }
        document.getElementById('geminiCountLabel').textContent = 'Gemini 模型 (' + gCount + ')';
      } else {
        gWrap.style.display = 'none';
      }

      const wWrap = document.getElementById('wbModelsWrap');
      const wList = document.getElementById('wbModelList');
      const wBtn = document.getElementById('wbExpandBtn');
      wList.innerHTML = '';
      if (wb.length > 0) {
        wWrap.style.display = 'block';
        const showAll = wbExpanded || Boolean(filter) || wb.length <= 14;
        const visible = showAll ? wb : wb.slice(0, 12);
        const mult = 1 + (showAnti ? 1 : 0) + (showPseudo ? 1 : 0);
        let wRendered = 0;
        for (const m of visible) {
          if (!filter || m.id.toLowerCase().includes(filter)) {
            const el = document.createElement('span');
            el.className = 'mchip wb';
            el.textContent = m.id;
            el.onclick = () => copyText(m.id);
            wList.appendChild(el);
            wRendered++;
          }
          if (showAnti) {
            const antiId = m.id + '-抗截断';
            if (!filter || antiId.toLowerCase().includes(filter)) {
              const aEl = document.createElement('span');
              aEl.className = 'mchip wb antitrunc';
              aEl.textContent = antiId;
              aEl.title = '流式抗截断变体 · 共用 ' + m.id + ' 额度';
              aEl.onclick = () => copyText(antiId);
              wList.appendChild(aEl);
              wRendered++;
            }
          }
          if (showPseudo) {
            const pseudoId = m.id + '-假流式';
            if (!filter || pseudoId.toLowerCase().includes(filter)) {
              const pEl = document.createElement('span');
              pEl.className = 'mchip wb pseudostream';
              pEl.textContent = pseudoId;
              pEl.title = '假流式变体 · 完整生成后推流防超时 · 共用 ' + m.id + ' 额度';
              pEl.onclick = () => copyText(pseudoId);
              wList.appendChild(pEl);
              wRendered++;
            }
          }
        }
        document.getElementById('wbCountLabel').textContent = 'WorkBuddy 模型 (' + (filter ? wRendered : wb.length * mult) + ')';
        if (wb.length > 14 && !filter) {
          wBtn.style.display = 'inline-block';
          wBtn.textContent = wbExpanded ? '收起列表' : ('展开全部 ' + wb.length + ' 个');
        } else {
          wBtn.style.display = 'none';
        }
      } else {
        wWrap.style.display = 'none';
      }
    }

    function updateLiveCountdown() {
      if (!lastData) return;
      const now = Date.now() + clockOffsetMs;
      const el = document.getElementById('countdownText');
      const parts = [];
      if (lastData.expiresAt) {
        const remExp = lastData.expiresAt - now;
        parts.push(remExp > 0 ? ('到期倒计时 ' + fmtCountdown(remExp)) : '已到期');
      }
      if (lastData.cycleEndAt && lastData.cycleReset === 'DAILY_1600') {
        const remReset = lastData.cycleEndAt - now;
        parts.push('距 16:00 自动刷新 ' + fmtCountdown(remReset));
        if (remReset <= 0 && remReset > -3000 && activeKey) {
          void fetchOnce(activeKey, true);
        }
      }
      el.textContent = parts.join(' · ');
    }

    function renderData(data) {
      lastData = data;
      if (typeof data.serverTime === 'number') {
        clockOffsetMs = data.serverTime - Date.now();
      }
      document.getElementById('resultBox').style.display = 'block';
      document.getElementById('searchCard').style.display = 'none';
      document.getElementById('copyLinkBtn').style.display = 'inline-block';
      document.getElementById('switchKeyBtn').style.display = 'inline-block';
      document.getElementById('refreshBtn').style.display = 'inline-block';
      document.getElementById('jsonBtn').style.display = 'inline-block';
      document.getElementById('maskedKeyText').textContent = data.keyMasked || '';
      if (jsonVisible) document.getElementById('jsonBox').textContent = JSON.stringify(data, null, 2);

      document.getElementById('pageTitle').textContent = (data.name || '${safeBrand}') + ' · 实时余额';
      const concText = data.maxConcurrency > 0 ? ('并发: ' + data.inFlight + '/' + data.maxConcurrency) : ('并发: ' + data.inFlight + '/不限');
      const resetTxt = data.cycleReset === 'ONE_CYCLE' ? '单周期有效' : (data.cycleReset === 'NEVER' ? '按累计额度' : '每日 16:00 BJT 刷新');
      const expTxt = data.expiresAt ? ('到期: ' + fmtBjt(data.expiresAt)) : '长期有效';
      document.getElementById('pageSub').textContent = concText + ' · ' + resetTxt + ' · ' + expTxt;

      const ifBadge = document.getElementById('inflightBadge');
      if (data.inFlight > 0) {
        ifBadge.style.display = 'inline-flex';
        document.getElementById('inflightText').textContent = data.inFlight + ' 条请求进行中';
      } else {
        ifBadge.style.display = 'none';
      }

      document.getElementById('memberName').textContent = data.name + (data.note ? '（' + data.note + '）' : '');
      const sb = document.getElementById('statusBadge');
      if (!data.enabled) { sb.textContent = '已停用'; sb.className = 'badge danger'; }
      else if (data.expired) { sb.textContent = '已过期'; sb.className = 'badge danger'; }
      else { sb.textContent = '生效中'; sb.className = 'badge ok'; }
      document.getElementById('subKeyBadge').style.display = data.isSubKey ? 'inline-flex' : 'none';
      const rpmEl = document.getElementById('rpmBadge');
      if (data.limits?.rpmLimit > 0) {
        rpmEl.style.display = 'inline-flex';
        rpmEl.textContent = '限速 ' + data.limits.rpmLimit + ' 次/分';
      } else {
        rpmEl.style.display = 'none';
      }
      document.getElementById('cycleText').textContent = data.cycleRangeBjt || data.quotaCycleText || '';
      document.getElementById('lastSyncText').textContent = '实时推送已连接 · 最近同步 ' + fmtClock(Date.now());
      updateLiveCountdown();

      setBar(document.getElementById('dailyReqVal'), document.getElementById('dailyReqBar'), data.usage.todayRequests, data.limits.dailyRequests, false);
      setBar(document.getElementById('dailyTokVal'), document.getElementById('dailyTokBar'), data.usage.todayTokens, data.limits.dailyTokens, true);
      setBar(document.getElementById('totalReqVal'), document.getElementById('totalReqBar'), data.usage.totalRequests, data.limits.totalRequests, false);
      setBar(document.getElementById('totalTokVal'), document.getElementById('totalTokBar'), data.usage.totalTokens, data.limits.totalTokens, true);

      // Render hero balance cards (capped models + paused models + WorkBuddy summary card)
      const escHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const mq = document.getElementById('modelQuotaCards');
      mq.innerHTML = '';
      const allowedModels = (data.models || []).filter(m => !m.blocked);
      const visibleHeroModels = (data.models || []).filter(
        m => (!m.blocked || m.pausedByGate) && m.upstreamModel !== 'wb:*' && (m.pausedByGate || m.dailyLimitRequests >= 0 || m.totalLimitRequests >= 0)
      );
      for (const m of visibleHeroModels) {
        const cap = m.dailyLimitRequests >= 0 ? m.dailyLimitRequests : m.totalLimitRequests;
        const used = m.dailyLimitRequests >= 0 ? (m.todayRequests + (m.todayAllocatedToSubKeys || 0)) : m.totalRequests;
        const rem = cap >= 0 ? Math.max(0, cap - used) : -1;
        const usedPct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
        const barCls = m.pausedByGate ? 'danger' : usedPct >= 95 ? 'danger' : usedPct >= 75 ? 'warn' : '';
        const tag = SHORT_TAGS[m.upstreamModel] || m.upstreamModel;
        const div = document.createElement('div');
        div.className = 'mq-card' + (m.pausedByGate ? ' paused-card' : '');
        const rightHtml = m.pausedByGate
          ? '<span class="badge danger">已关停发放</span>'
          : (cap >= 0 ? '<div class="mq-rem">剩 ' + rem + ' / ' + cap + '</div>' : '<div class="mq-rem" style="color:var(--ok)">不限次数</div>');
        const pauseHtml = m.pausedByGate
          ? '<div class="mq-pause-note">' + escHtml(m.pauseNotice || '管理员已临时关停该模型发放，请改用其他模型或等待恢复。') + '</div>'
          : '';
        div.innerHTML =
          '<div class="mq-top">' +
            '<div><div class="mq-tag">' + escHtml(tag) + '</div><div class="mq-id" title="点击复制模型 ID">' + escHtml(m.id) + '</div></div>' +
            rightHtml +
          '</div>' +
          '<div class="bar"><div class="fill ' + barCls + '" style="width:' + (m.pausedByGate ? 100 : (cap >= 0 ? Math.max(0, 100 - usedPct) : 100)) + '%"></div></div>' +
          '<div class="mq-foot"><span>已用 ' + m.todayRequests + ' 次' + (cap >= 0 ? ' (' + usedPct + '%)' : '') +
          (m.todayAllocatedToSubKeys > 0 ? ' · 孙Key ' + m.todayAllocatedToSubKeys : '') +
          '</span><span>' + (m.pausedByGate && cap >= 0 ? '余 ' + rem + '/' + cap + ' · ' : '') + 'Token ' + fmtTok(m.todayTokens) + '</span></div>' +
          pauseHtml;
        div.querySelector('.mq-id').onclick = () => copyText(m.id);
        mq.appendChild(div);
      }

      // Dedicated WorkBuddy balance card
      const wb = data.workbuddySummary;
      if (wb && wb.enabled) {
        const wbCap = wb.dailyLimitRequests >= 0 ? wb.dailyLimitRequests : wb.totalLimitRequests;
        const div = document.createElement('div');
        div.className = 'mq-card wb-card' + (wb.pausedByGate ? ' paused-card' : '');
        const wbPauseHtml = wb.pausedByGate
          ? '<div class="mq-pause-note">' + escHtml(wb.pauseNotice || '管理员已临时关停 WorkBuddy 模型发放，请等待恢复。') + '</div>'
          : '';
        if (wbCap >= 0) {
          const used = wb.dailyLimitRequests >= 0 ? (wb.todayRequests + (wb.todayAllocatedToSubKeys || 0)) : wb.totalRequests;
          const rem = Math.max(0, wbCap - used);
          const usedPct = wbCap > 0 ? Math.min(100, Math.round((used / wbCap) * 100)) : 0;
          const barCls = wb.pausedByGate ? 'danger' : usedPct >= 95 ? 'danger' : usedPct >= 75 ? 'warn' : 'wb';
          div.innerHTML =
            '<div class="mq-top">' +
              '<div><div class="mq-tag">WB · WorkBuddy</div><div class="mq-id">' + (wb.pausedByGate ? '当前已临时关停发放' : '已开放 ' + (wb.allowedModelCount || '全部') + ' 个 WB 模型') + '</div></div>' +
              (wb.pausedByGate ? '<span class="badge danger">已关停发放</span>' : '<div class="mq-rem">剩 ' + rem + ' / ' + wbCap + '</div>') +
            '</div>' +
            '<div class="bar"><div class="fill ' + barCls + '" style="width:' + (wb.pausedByGate ? 100 : Math.max(0, 100 - usedPct)) + '%"></div></div>' +
            '<div class="mq-foot"><span>已用 ' + wb.todayRequests + ' 次 (' + usedPct + '%)</span><span>Token ' + fmtTok(wb.todayTokens) + '</span></div>' +
            wbPauseHtml;
        } else {
          div.innerHTML =
            '<div class="mq-top">' +
              '<div><div class="mq-tag">WB · WorkBuddy</div><div class="mq-id">' + (wb.pausedByGate ? '当前已临时关停发放' : '已开放 ' + (wb.allowedModelCount || '全部') + ' 个 WB 模型') + '</div></div>' +
              (wb.pausedByGate ? '<span class="badge danger">已关停发放</span>' : '<div class="mq-rem" style="color:var(--ok)">不限次数</div>') +
            '</div>' +
            '<div class="bar"><div class="fill ' + (wb.pausedByGate ? 'danger' : 'wb') + '" style="width:100%"></div></div>' +
            '<div class="mq-foot"><span>今日已用 ' + wb.todayRequests + ' 次</span><span>Token ' + fmtTok(wb.todayTokens) + '</span></div>' +
            wbPauseHtml;
        }
        mq.appendChild(div);
      }

      // Render recent 20 request logs
      const tb = document.getElementById('logTbody');
      tb.innerHTML = '';
      const logs = data.recentLogs || [];
      if (logs.length === 0) {
        tb.innerHTML = '<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:18px">暂无调用记录</td></tr>';
      } else {
        for (const item of logs) {
          const tr = document.createElement('tr');
          const stCls = item.status === 'SUCCESS' ? 'status-ok' : (item.status === 'ACTIVE' ? 'status-warn' : 'status-err');
          const stHtml = item.status === 'ACTIVE'
            ? '<span class="live-dot info"></span>进行中'
            : String(item.httpStatus);
          const tokStr = (item.inputTokens != null || item.outputTokens != null)
            ? (fmtTok(item.inputTokens || 0) + ' / ' + fmtTok(item.outputTokens || 0))
            : (item.totalTokens != null ? fmtTok(item.totalTokens) : '-');
          tr.innerHTML =
            '<td class="mono">' + fmtBjt(item.startedAt) + '</td>' +
            '<td class="mono">' + item.model + '</td>' +
            '<td><span class="status-pill ' + stCls + '">' + stHtml + '</span></td>' +
            '<td class="mono">' + tokStr + '</td>' +
            '<td class="mono">' + fmtDur(item.durationMs) + '</td>' +
            '<td style="max-width:240px;overflow:hidden;text-overflow:ellipsis;color:' + (item.status === 'SUCCESS' || item.status === 'ACTIVE' ? 'var(--muted)' : 'var(--danger)') + '" title="' + String(item.note || '').replace(/"/g, '&quot;') + '">' + (item.note || 'ok') + '</td>';
          tb.appendChild(tr);
        }
      }

      renderModelLists();

      // Render sub-share panel if allowed
      const subCard = document.getElementById('subShareCard');
      if (data.allowSubShare && allowedModels.length > 0) {
        subCard.style.display = 'block';
        const sel = document.getElementById('subModel');
        const prevSel = sel.value;
        sel.innerHTML = '';
        for (const m of allowedModels) {
          const opt = document.createElement('option');
          opt.value = m.upstreamModel;
          opt.textContent = (SHORT_TAGS[m.upstreamModel] ? SHORT_TAGS[m.upstreamModel] + ' · ' : '') + m.id;
          sel.appendChild(opt);
        }
        if (prevSel) sel.value = prevSel;
        const listEl = document.getElementById('subKeyList');
        listEl.innerHTML = '';
        for (const sk of (data.subKeys || [])) {
          const row = document.createElement('div');
          row.className = 'codebox';
          const limStr = Object.entries(sk.modelLimits || {}).map(([mn, r]) => (SHORT_TAGS[mn] || mn) + ':' + r.dailyRequests).join(', ');
          row.innerHTML =
            '<span><strong>' + sk.name + '</strong> (' + limStr + ') · ' + sk.key + (sk.expired ? ' [已过期]' : '') + '</span>' +
            '<div class="row">' +
              '<button class="ghost" onclick="copyText(\\'' + origin + '/q?k=' + encodeURIComponent(sk.key) + '\\')">复制余量页</button>' +
              '<button class="ghost" onclick="copyText(\\'' + sk.key + '\\')">复制 Key</button>' +
              '<button class="danger-ghost" onclick="revokeSubKey(\\'' + sk.id + '\\')">收回</button>' +
            '</div>';
          listEl.appendChild(row);
        }
      } else {
        subCard.style.display = 'none';
      }
    }

    async function fetchOnce(key, silent) {
      const errBox = document.getElementById('errBox');
      if (!silent) errBox.style.display = 'none';
      try {
        const res = await fetch('/v1/quota', { headers: { Authorization: 'Bearer ' + key } });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || data?.error || ('HTTP ' + res.status));
        renderData(data);
        return true;
      } catch (e) {
        if (!silent) {
          document.getElementById('resultBox').style.display = 'none';
          document.getElementById('searchCard').style.display = 'block';
          errBox.textContent = '查询失败：' + (e.message || e);
          errBox.style.display = 'block';
        }
        return false;
      }
    }

    async function connectWithKey(key) {
      const cleaned = String(key || '').trim();
      const errBox = document.getElementById('errBox');
      errBox.style.display = 'none';
      if (!cleaned) {
        errBox.textContent = '请先输入你的饭票 Key';
        errBox.style.display = 'block';
        return;
      }
      activeKey = cleaned;
      localStorage.setItem('taco_guest_key', cleaned);
      const ok = await fetchOnce(cleaned, false);
      if (ok) {
        startLiveStream(cleaned);
      } else {
        stopStream();
      }
    }

    async function manualRefresh() {
      if (!activeKey) return;
      const ok = await fetchOnce(activeKey, false);
      if (ok) {
        toast('已同步最新余额');
        if (!sseSource || sseSource.readyState !== EventSource.OPEN) startLiveStream(activeKey);
      }
    }

    async function createSubKey() {
      const name = document.getElementById('subName').value.trim();
      const model = document.getElementById('subModel').value;
      const count = Number(document.getElementById('subCount').value || 0);
      if (!model || count <= 0) { toast('请填写大于 0 的次数'); return; }
      try {
        const res = await fetch('/v1/quota/subkey', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + activeKey },
          body: JSON.stringify({ name, modelQuotas: { [model]: count }, maxConcurrency: 1 })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error?.message || data?.error || ('HTTP ' + res.status));
        document.getElementById('subName').value = '';
        toast('已生成临时孙 Key，可复制 Key 或余量链接给朋友');
        await fetchOnce(activeKey, true);
      } catch (e) {
        toast('分出失败：' + (e.message || e));
      }
    }

    async function revokeSubKey(id) {
      try {
        const res = await fetch('/v1/quota/subkey?id=' + encodeURIComponent(id), {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + activeKey }
        });
        if (!res.ok) throw new Error('收回失败');
        toast('已收回临时孙 Key 并归还额度');
        await fetchOnce(activeKey, true);
      } catch (e) {
        toast(e.message || String(e));
      }
    }

    document.getElementById('queryBtn').onclick = () => connectWithKey(document.getElementById('keyInput').value);
    document.getElementById('keyInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') connectWithKey(document.getElementById('keyInput').value);
    });
    setInterval(updateLiveCountdown, 1000);
    window.addEventListener('beforeunload', stopStream);

    // Support /q?k=<key>, /?key=<key>, or /u/<key>
    const params = new URLSearchParams(window.location.search);
    let initialKey = params.get('k') || params.get('key') || '';
    if (!initialKey && window.location.pathname.startsWith('/u/')) {
      try {
        initialKey = decodeURIComponent(window.location.pathname.slice(3).replace(/\\/+$/, ''));
      } catch {}
    }
    if (initialKey) {
      document.getElementById('keyInput').value = initialKey.trim();
      try { window.history.replaceState({}, '', '/q'); } catch {}
      connectWithKey(initialKey.trim());
    } else {
      const saved = localStorage.getItem('taco_guest_key');
      if (saved) {
        document.getElementById('keyInput').value = saved;
        connectWithKey(saved);
      }
    }
  </script>
</body>
</html>`;
}
