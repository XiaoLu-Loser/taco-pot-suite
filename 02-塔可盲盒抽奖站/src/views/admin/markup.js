/**
 * 模块职责：管理后台页面主体 HTML 骨架，包含管理员登录页、五大功能标签页
 *          （概览与连接 / 奖池与上传 Key / 邀请码管理 / Discord 验证与用户 / 双域名隧道与安全）、
 *          奖池编辑与批量导入弹窗及 Toast 提示容器。
 * 依赖关系：无外部或内部依赖。
 * 核心导出：renderAdminMarkup
 */
'use strict';

function renderAdminMarkup({ drawPort = 3101, claimPort = 3102, adminPort = 3103 } = {}) {
  return `<div class="login-wrap" id="loginView">
  <div class="login-card">
    <h1>🌮 塔可抽奖站 · 管理后台</h1>
    <p>首次启动的随机管理员密码已写入 <code>data/admin-credentials.txt</code> 并在启动终端打印。</p>
    <div class="field">
      <label>管理员密码</label>
      <input id="loginPwd" class="input" type="password" placeholder="输入管理员密码…" />
    </div>
    <div id="loginErr" style="color:var(--danger);font-size:12.5px;margin-bottom:10px"></div>
    <button class="btn btn-primary" style="width:100%;justify-content:center;padding:10px" onclick="doLogin()">登录后台</button>
  </div>
</div>

<div class="app" id="appView">
  <header class="header">
    <div>
      <strong style="font-size:17px">🌮 塔可抽奖站 · 管理员控制台</strong>
      <div style="font-size:12px;color:var(--muted)" id="headerSub">三端口独立运行 · SQLite 原子锁库</div>
    </div>
    <div class="row">
      <a class="btn btn-sm" id="openDrawLink" href="http://127.0.0.1:${drawPort}" target="_blank">🎰 打开抽奖站</a>
      <a class="btn btn-sm" id="openClaimLink" href="http://127.0.0.1:${claimPort}" target="_blank">🔑 打开兑 Key 站</a>
      <button class="btn btn-sm" onclick="refreshAll()">🔄 刷新数据</button>
      <button class="btn btn-sm btn-danger" onclick="doLogout()">退出</button>
    </div>
  </header>

  <nav class="tabs">
    <button class="tab active" data-tab="overview" onclick="switchTab('overview')">📊 概览与连接</button>
    <button class="tab" data-tab="prizes" onclick="switchTab('prizes')">🎁 奖池与上传 Key</button>
    <button class="tab" data-tab="invites" onclick="switchTab('invites')">🎟️ 邀请码管理</button>
    <button class="tab" data-tab="discord" onclick="switchTab('discord')">🛡️ Discord 验证与用户</button>
    <button class="tab" data-tab="deploy" onclick="switchTab('deploy')">🌐 双域名隧道与安全</button>
  </nav>

  <!-- TAB 1: OVERVIEW -->
  <section class="pane active" id="pane-overview">
    <div class="grid-6" id="kpiGrid"></div>

    <div class="card">
      <div class="card-title">
        <span>🔌 塔可小锅饭「一键批量生成 & 直推上传」连接凭据</span>
        <button class="btn btn-sm btn-danger" onclick="rotateToken()">轮换直推 Token</button>
      </div>
      <p style="font-size:12.5px;color:var(--muted);margin-bottom:10px">
        在「塔可小锅饭 → 小锅饭分饭 → 批量生成 / 推送抽奖站」里填入下面两个信息，即可本地批量生成 <code>taco-...</code> 饭票 Key 并一键上传到指定奖池！
      </p>
      <div class="grid-2">
        <div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:4px">抽奖站后台地址</div>
          <div class="code-box">
            <span id="adminApiOrigin">http://127.0.0.1:${adminPort}</span>
            <button class="btn btn-sm" onclick="copyText(document.getElementById('adminApiOrigin').textContent, '后台地址')">复制</button>
          </div>
        </div>
        <div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:4px">直推 API Token (X-Admin-Token)</div>
          <div class="code-box">
            <span id="adminApiTokenBox">加载中…</span>
            <button class="btn btn-sm btn-primary" onclick="copyText(currentSettings.admin_api_token || '', '直推 Token')">复制 Token</button>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span>⚙️ 站点外观与公网基础地址</span></div>
      <div class="grid-2">
        <div class="field">
          <label>抽奖站标题</label>
          <input class="input" id="s_site_title" />
        </div>
        <div class="field">
          <label>兑 Key 站标题</label>
          <input class="input" id="s_claim_title" />
        </div>
        <div class="field">
          <label>抽奖站对外公网地址（用于 Discord 回调，例 https://draw.your-domain.com）</label>
          <input class="input" id="s_draw_public_url" placeholder="http://127.0.0.1:${drawPort}" />
        </div>
        <div class="field">
          <label>兑 Key 站对外公网地址（中奖后一键跳转，例 https://claim.your-domain.com）</label>
          <input class="input" id="s_claim_public_url" placeholder="http://127.0.0.1:${claimPort}" />
        </div>
        <div class="field">
          <label>默认展示给用户的 OpenAI API 地址</label>
          <input class="input" id="s_api_base_url" placeholder="https://api.your-domain.com/v1" />
        </div>
        <div class="field">
          <label>默认展示的实时查余量根地址</label>
          <input class="input" id="s_quota_portal_base_url" placeholder="https://api.your-domain.com" />
        </div>
      </div>
      <div class="field">
        <label>抽奖站顶部公告</label>
        <input class="input" id="s_announcement" />
      </div>
      <div class="row" style="justify-content:space-between;margin-top:8px">
        <label class="check-inline">
          <input type="checkbox" id="s_lottery_enabled" />
          <strong>开启抽奖活动（关闭后前台暂停抽奖，已抽到的邀请码仍可兑换）</strong>
        </label>
        <button class="btn btn-primary" onclick="saveOverviewSettings()">💾 保存基础设置</button>
      </div>
    </div>
  </section>

  <!-- TAB 2: PRIZES & KEYS -->
  <section class="pane" id="pane-prizes">
    <div class="card">
      <div class="card-title">
        <span>🎁 模型奖池列表</span>
        <div class="row">
          <button class="btn btn-sm btn-ok" onclick="openUploadModal('')">📤 批量上传 Key</button>
          <button class="btn btn-sm btn-primary" onclick="openPrizeModal(null)">➕ 新建模型奖池</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>奖品名称</th>
              <th>对应模型标识</th>
              <th>稀有度</th>
              <th>权重</th>
              <th>在库可抽</th>
              <th>已锁待兑</th>
              <th>已领走</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="prizesTbody"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>🔑 Key 库存明细</span>
        <div class="row">
          <select class="select" id="filterKeyPrize" style="width:180px" onchange="loadKeys()">
            <option value="">全部奖池</option>
          </select>
          <select class="select" id="filterKeyStatus" style="width:130px" onchange="loadKeys()">
            <option value="">全部状态</option>
            <option value="AVAILABLE">在库可抽</option>
            <option value="RESERVED">已锁待兑</option>
            <option value="CLAIMED">已领取</option>
            <option value="DISABLED">已停用</option>
          </select>
          <input class="input" id="filterKeySearch" style="width:180px" placeholder="搜 Key / 备注 / 邀请码" onkeydown="if(event.key==='Enter')loadKeys()" />
          <button class="btn btn-sm" onclick="loadKeys()">筛选</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>所属奖池</th>
              <th>API Key</th>
              <th>备注 / 额度提示</th>
              <th>状态</th>
              <th>绑定邀请码 / 领取人</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="keysTbody"></tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- TAB 3: INVITES -->
  <section class="pane" id="pane-invites">
    <div class="card">
      <div class="card-title"><span>🎟️ 手动生成邀请码（直接发群福利，自动锁定库存）</span></div>
      <div class="grid-3">
        <div class="field">
          <label>选择奖池</label>
          <select class="select" id="manualPrizeId"></select>
        </div>
        <div class="field">
          <label>生成数量 (1~100)</label>
          <input class="input" id="manualCount" type="number" min="1" max="100" value="5" />
        </div>
        <div class="field">
          <label>备注（可选）</label>
          <input class="input" id="manualNote" placeholder="例如：群内抢楼福利" />
        </div>
      </div>
      <div class="row" style="justify-content:space-between">
        <button class="btn btn-sm" onclick="releaseExpired()">♻️ 回收全部过期未兑邀请码</button>
        <button class="btn btn-primary" onclick="generateManualInvites()">✨ 生成邀请码</button>
      </div>
      <div id="manualResultBox" style="display:none;margin-top:12px">
        <div class="row" style="justify-content:space-between;margin-bottom:6px">
          <strong style="color:#fde68a">已生成以下邀请码（已锁定对应模型 Key）：</strong>
          <button class="btn btn-sm btn-primary" onclick="copyText(document.getElementById('manualCodesOut').value, '手动邀请码')">复制全部</button>
        </div>
        <textarea class="textarea" id="manualCodesOut" readonly style="min-height:80px"></textarea>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>📋 全部邀请码记录</span>
        <div class="row">
          <select class="select" id="filterInvStatus" style="width:130px" onchange="loadInvites()">
            <option value="">全部状态</option>
            <option value="ISSUED">待兑换</option>
            <option value="CLAIMED">已领取</option>
            <option value="REVOKED">已作废</option>
            <option value="EXPIRED">已过期</option>
          </select>
          <input class="input" id="filterInvSearch" style="width:180px" placeholder="搜邀请码 / Discord用户" onkeydown="if(event.key==='Enter')loadInvites()" />
          <button class="btn btn-sm" onclick="loadInvites()">筛选</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>邀请码</th>
              <th>奖池 / 模型</th>
              <th>来源 / 归属用户</th>
              <th>状态</th>
              <th>生成时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="invitesTbody"></tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- TAB 4: DISCORD & USERS -->
  <section class="pane" id="pane-discord">
    <div class="card">
      <div class="card-title">
        <span>🛡️ Discord OAuth2 登录配置</span>
        <button class="btn btn-sm btn-ok" onclick="testDiscordConn()">📡 测试连接 Discord API</button>
      </div>
      <div class="pre" style="margin-bottom:12px">配置步骤：
1. 打开 https://discord.com/developers/applications → New Application 创建应用
2. 左侧进入 OAuth2 → 复制 Client ID 与 Client Secret 填到下方
3. 在 OAuth2 → Redirects 添加下方两个回调地址并保存！</div>

      <div class="grid-2" style="margin-bottom:12px">
        <div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:4px">抽奖站 Redirect URI（必填到 Discord Redirects）</div>
          <div class="code-box">
            <span id="drawCallbackPreview"></span>
            <button class="btn btn-sm" onclick="copyText(document.getElementById('drawCallbackPreview').textContent, '抽奖站回调地址')">复制</button>
          </div>
        </div>
        <div>
          <div style="font-size:12px;color:var(--muted);margin-bottom:4px">兑 Key 站 Redirect URI（仅开启「兑码校验 Discord」时需要）</div>
          <div class="code-box">
            <span id="claimCallbackPreview"></span>
            <button class="btn btn-sm" onclick="copyText(document.getElementById('claimCallbackPreview').textContent, '兑Key站回调地址')">复制</button>
          </div>
        </div>
      </div>

      <div id="secretSuspectWarn" style="display:none;margin-bottom:12px;padding:10px 14px;border-radius:10px;background:rgba(248,113,113,0.16);border:1px solid rgba(248,113,113,0.45);color:#fecaca;font-size:12.5px">
        ⚠️ 检测到当前保存的 Discord Client Secret 异常（与管理员密码相同，系浏览器密码自动填充覆盖），会导致所有用户登录报 <code>invalid_client</code>！请立即点击下方「更换 Secret」并重新粘贴 Discord 开发者后台的真实 Client Secret 后保存。
      </div>

      <div class="grid-2">
        <div class="field">
          <label>Discord Client ID</label>
          <input class="input" id="s_discord_client_id" autocomplete="off" data-lpignore="true" placeholder="18~20 位数字 ID" />
        </div>
        <div class="field">
          <label>Discord Client Secret <span id="secretHint" style="color:#6ee7b7"></span></label>
          <div class="row">
            <input class="input" style="flex:1" id="s_discord_client_secret" name="discord_oauth_secret_nofill" type="text" autocomplete="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" oninput="onSecretInput(event)" placeholder="点击右侧「更换 Secret」后粘贴真实 Secret" />
            <button type="button" class="btn btn-sm" id="secretUnlockBtn" onclick="toggleSecretEdit()">更换 Secret</button>
          </div>
        </div>
        <div class="field">
          <label>仅限指定 Discord 服务器成员（填 Guild ID，可逗号填多个；留空不限制）</label>
          <input class="input" id="s_discord_required_guild_id" placeholder="留空表示任意 Discord 账号均可抽" />
        </div>
        <div class="field">
          <label>访问 Discord 的本机代理（国内电脑必填，如 http://127.0.0.1:7897；海外服务器留空）</label>
          <input class="input" id="s_discord_proxy_url" placeholder="http://127.0.0.1:7897" />
        </div>
      </div>

      <hr style="border:none;border-top:1px solid var(--border);margin:14px 0" />
      <div class="card-title"><span>🎲 抽奖频次与概率规则</span></div>
      <div class="grid-3">
        <div class="field">
          <label>每人每周期可抽次数</label>
          <input class="input" id="s_daily_draw_limit" type="number" min="0" />
        </div>
        <div class="field">
          <label>每日刷新时刻（北京时间 0~23，默认 16）</label>
          <input class="input" id="s_reset_hour_bjt" type="number" min="0" max="23" />
        </div>
        <div class="field">
          <label>每人活动总限抽次数（0 = 不限）</label>
          <input class="input" id="s_total_draw_limit" type="number" min="0" />
        </div>
        <div class="field">
          <label>每人最多中奖次数（0 = 不限）</label>
          <input class="input" id="s_max_wins_per_user" type="number" min="0" />
        </div>
        <div class="field">
          <label>Discord 账号最小注册天数（防小号，0 = 不限）</label>
          <input class="input" id="s_discord_min_account_age_days" type="number" min="0" />
        </div>
        <div class="field">
          <label>邀请码有效期（小时，0 = 永不过期）</label>
          <input class="input" id="s_invite_ttl_hours" type="number" min="0" />
        </div>
        <div class="field">
          <label>邀请码前缀（如 TACO）</label>
          <input class="input" id="s_invite_code_prefix" />
        </div>
        <div class="field">
          <label>未中奖「谢谢参与」权重（0 = 100%必中）</label>
          <input class="input" id="s_miss_weight" type="number" min="0" />
        </div>
        <div class="field">
          <label>未中奖提示文案</label>
          <input class="input" id="s_miss_message" />
        </div>
      </div>

      <div class="row" style="justify-content:space-between;margin-top:8px">
        <div class="row" style="gap:16px">
          <label class="check-inline">
            <input type="checkbox" id="s_claim_require_discord" />
            兑换 Key 时要求登录同一 Discord 账号（防倒卖）
          </label>
          <label class="check-inline">
            <input type="checkbox" id="s_dev_mock_login_enabled" />
            允许本机模拟账号试抽（仅开发调试时开启）
          </label>
        </div>
        <button class="btn btn-primary" onclick="saveDiscordSettings()">💾 保存验证与规则</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span>👥 已登录 Discord 用户管理</span></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Discord 用户</th>
              <th>Discord ID</th>
              <th>账龄</th>
              <th>已抽 / 已中</th>
              <th>奖励次数</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody id="usersTbody"></tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><span>📜 最近抽奖日志</span></div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>时间</th>
              <th>周期</th>
              <th>Discord 用户</th>
              <th>结果</th>
              <th>奖品 / 邀请码</th>
            </tr>
          </thead>
          <tbody id="drawsTbody"></tbody>
        </table>
      </div>
    </div>
  </section>

  <!-- TAB 5: DEPLOY & SECURITY -->
  <section class="pane" id="pane-deploy">
    <div class="card">
      <div class="card-title"><span>🌐 Cloudflare Zero Trust 固定双域名配置对照</span></div>
      <p style="font-size:12.5px;color:var(--muted);margin-bottom:10px">
        你可以直接复用现有的 Cloudflare 隧道（如 <code>taco</code>），在「路由 → 添加已发布的应用程序」里新增以下两条公网路由即可把两个站点独立挂到公网，而管理后台 <code>127.0.0.1:${adminPort}</code> 保持仅本机访问最安全：
      </p>
      <div class="pre">路由 1（站点 A · Discord 抽奖站）：
  公网主机名: draw.your-domain.com
  Service URL: http://127.0.0.1:${drawPort}

路由 2（站点 B · 凭邀请码领 Key 站）：
  公网主机名: claim.your-domain.com
  Service URL: http://127.0.0.1:${claimPort}

配置完成后，请回到「概览与连接」把两个公网地址填入，再把回调地址添加到 Discord Developer Portal → OAuth2 → Redirects！</div>
    </div>

    <div class="card">
      <div class="card-title"><span>🔐 修改管理员后台密码</span></div>
      <div class="grid-2">
        <div class="field">
          <label>当前密码</label>
          <input class="input" id="pwdCurrent" type="password" autocomplete="current-password" />
        </div>
        <div class="field">
          <label>新密码（至少 6 位）</label>
          <input class="input" id="pwdNew" type="password" autocomplete="new-password" />
        </div>
      </div>
      <button class="btn btn-primary" onclick="changePassword()">更新管理员密码</button>
    </div>
  </section>
</div>

<!-- MODAL: CREATE / EDIT PRIZE -->
<div class="modal-mask" id="prizeModal">
  <div class="modal">
    <div class="card-title">
      <span id="prizeModalTitle">新建模型奖池</span>
      <button class="btn btn-sm" onclick="closeModal('prizeModal')">关闭</button>
    </div>
    <input type="hidden" id="pm_id" />
    <div class="grid-2">
      <div class="field">
        <label>奖品展示名（如 Gemini 4 Carbon · 30次体验卡）</label>
        <input class="input" id="pm_name" placeholder="Gemini 4 Carbon · 30次/日" />
      </div>
      <div class="field">
        <label>对应模型标识（如 pg-gemini-4-carbon / wb:*）</label>
        <input class="input" id="pm_modelTag" placeholder="pg-gemini-4-carbon" />
      </div>
      <div class="field">
        <label>稀有度徽章</label>
        <select class="select" id="pm_rarity">
          <option value="SSR">SSR（传说金）</option>
          <option value="SR">SR（史诗紫）</option>
          <option value="R" selected>R（稀有蓝）</option>
          <option value="N">N（普通银）</option>
        </select>
      </div>
      <div class="field">
        <label>抽奖权重（数值越大概率越高）</label>
        <input class="input" id="pm_weight" type="number" min="0" value="20" />
      </div>
    </div>
    <div class="field">
      <label>额度与有效期说明（展示在抽奖站与领 Key 卡面上）</label>
      <input class="input" id="pm_desc" placeholder="每日 30 次 · 16:00 BJT 刷新 · 7天有效" />
    </div>
    <div class="row" style="justify-content:space-between;margin-top:12px">
      <label class="check-inline"><input type="checkbox" id="pm_enabled" checked /> 启用该奖池</label>
      <button class="btn btn-primary" onclick="savePrize()">💾 保存奖池</button>
    </div>
  </div>
</div>

<!-- MODAL: BATCH UPLOAD KEYS -->
<div class="modal-mask" id="uploadModal">
  <div class="modal">
    <div class="card-title">
      <span>📤 批量上传模型 Key 到奖池</span>
      <button class="btn btn-sm" onclick="closeModal('uploadModal')">关闭</button>
    </div>
    <div class="field">
      <label>目标模型奖池</label>
      <select class="select" id="up_prizeId"></select>
    </div>
    <div class="field">
      <label>从本地文件导入（支持 .txt / .csv / .json）</label>
      <input type="file" id="up_file" accept=".txt,.csv,.json" onchange="handleUploadFile(event)" />
    </div>
    <div class="field">
      <label>或直接粘贴 Key（每行一个 Key；或 CSV 格式 <code>key,备注,额度说明</code>；或塔可小锅饭导出的 JSON）</label>
      <textarea class="textarea" id="up_rawKeys" placeholder="taco-xxxxxxxxxxxxxxxxxxxxxxxx&#10;taco-yyyyyyyyyyyyyyyyyyyyyyyy,抽奖4N-02,4N 50次/日"></textarea>
    </div>
    <div class="row" style="justify-content:flex-end">
      <button class="btn" onclick="closeModal('uploadModal')">取消</button>
      <button class="btn btn-primary" onclick="submitUploadKeys()">🚀 确认上传入库</button>
    </div>
  </div>
</div>

<div class="toast" id="toast"></div>`;
}

module.exports = { renderAdminMarkup };
