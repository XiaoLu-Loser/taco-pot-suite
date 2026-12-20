'use strict';

/**
 * 模块职责：主播控场台 (/host) HTML 页面骨架（登录页、顶栏、多房间管理、统计卡片、礼盒队列与开奖区、
 *          房间控制、成员与聊天管理、黑名单、开奖台账与本房可抽次数快捷控制、Discord 身份组配置与密码表单）。
 * 依赖关系：无外部或内部模块依赖。
 * 核心导出：{ renderHostMarkup }
 */

function renderHostMarkup() {
  return `  <!-- Login View -->
  <div class="login-wrap" id="loginView">
    <div class="login-card">
      <h2 style="margin:0 0 6px;font-size:21px;">🎛 房主控场台登录</h2>
      <p class="hint" style="margin:0 0 18px;">输入房主密码以操控开奖动画、管理奖池与 Discord 配置。</p>
      <form id="loginForm">
        <div class="field">
          <label for="hostPwdInput">房主密码</label>
          <input class="input" id="hostPwdInput" type="password" placeholder="请输入房主密码" autocomplete="current-password" required />
        </div>
        <button class="btn btn-primary" type="submit" style="width:100%;padding:11px;">进入控场台</button>
      </form>
      <div style="margin-top:14px;text-align:center;">
        <a class="hint" href="/">← 返回直播开奖大厅</a>
      </div>
    </div>
  </div>

  <!-- Main Dashboard -->
  <div id="appView" style="display:none;">
    <header class="topbar">
      <div class="row">
        <strong style="font-size:17px;">🌮 塔可直播开奖站 · 房主控场台</strong>
        <span class="pill" id="liveEntryPill">加载中</span>
      </div>
      <div class="row">
        <button class="btn btn-amber" type="button" id="toggleEntryBtn">🔒 锁定本房入池</button>
        <button class="btn" type="button" id="toggleChatBtn">💬 切换禁言</button>
        <button class="btn" type="button" id="addMockBtn">🧪 本房加 12 假人</button>
        <a class="btn btn-green" id="openCurrentRoomLink" href="/" target="_blank">↗ 打开当前房间</a>
        <a class="btn" href="/" target="_blank">🏠 全部房间大厅</a>
        <button class="btn btn-red" type="button" id="logoutBtn">退出</button>
      </div>
    </header>

    <main class="container">
      <!-- Multi-Room Switcher & Management Bar -->
      <section class="host-rooms-card">
        <div class="host-rooms-head">
          <div class="row">
            <strong style="font-size:14.5px;">🏠 多模型奖池房间管理</strong>
            <span class="room-badge-pill" id="activeRoomPill">加载中...</span>
            <span class="hint" id="activeRoomUrlHint"></span>
          </div>
          <div class="row">
            <button class="btn btn-sm btn-primary" type="button" id="createRoomBtn">➕ 新建奖池房间</button>
            <button class="btn btn-sm btn-amber" type="button" id="editCurrentRoomBtn">✏️ 编辑当前房间</button>
          </div>
        </div>
        <div class="host-rooms-bar" id="hostRoomsBar"></div>
      </section>

      <div class="stats-row">
        <div class="stat-card">
          <div class="stat-label">🟢 全站 / 本房在线</div>
          <div class="stat-val" id="statOnline">0</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">🎟 本房奖池人数</div>
          <div class="stat-val" id="statPool">0</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">🎯 本房可抽候选人</div>
          <div class="stat-val" id="statEligible">0</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">🏆 本房已开奖轮次</div>
          <div class="stat-val" id="statRounds">0</div>
        </div>
      </div>

      <!-- Row 1: Draw Launcher + Broadcast/Room Settings -->
      <div class="grid-2">
        <section class="card hero">
          <div class="card-title">
            <span>🚀 发起全员同步开奖 <span class="room-badge-pill" id="drawRoomPill" style="margin-left:4px;">当前房间</span></span>
            <span class="pill" id="drawStateBadge">待命</span>
          </div>
          <div id="pendingPacksWrap" style="display:none;margin-bottom:14px;padding:11px 12px;border-radius:12px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.35);">
            <div class="row" style="justify-content:space-between;margin-bottom:8px;">
              <strong style="font-size:13px;color:#7dd3fc;">📦 来自「塔可小锅饭」的待开奖奖品包（点击一键填入）</strong>
              <span class="hint" id="pendingPacksCount">0 个</span>
            </div>
            <div id="pendingPacksList" style="display:flex;flex-direction:column;gap:7px;max-height:170px;overflow-y:auto;"></div>
          </div>
          <form id="drawForm">
            <div class="row">
              <div class="field grow">
                <label for="prizeName">本轮奖品名称 *</label>
                <input class="input" id="prizeName" type="text" placeholder="例如：Gemini 4 Carbon 专属名额" required />
              </div>
              <div class="field" style="width:120px;">
                <label for="winnerCount">抽取人数</label>
                <input class="input" id="winnerCount" type="number" min="1" max="50" value="1" />
              </div>
            </div>

            <div class="field">
              <label for="prizeDesc">奖品补充说明（可选，显示在开奖画面）</label>
              <input class="input" id="prizeDesc" type="text" placeholder="例如：有效期 7 天，中奖后自动弹窗领取" />
            </div>

            <div class="field">
              <label>选择开奖动画模式（全员画面严格同步）</label>
              <div class="mode-grid">
                <button class="mode-opt active" type="button" data-mode="SLOT">
                  <div class="mode-opt-title">🎰 霓虹老虎机</div>
                  <div class="mode-opt-desc">多轨高速滚轮平滑减速锁停</div>
                </button>
                <button class="mode-opt" type="button" data-mode="SPOTLIGHT">
                  <div class="mode-opt-title">🔦 全员聚光灯</div>
                  <div class="mode-opt-desc">多束聚光灯在头像墙极速追逐</div>
                </button>
                <button class="mode-opt" type="button" data-mode="ZHAJINHUA">
                  <div class="mode-opt-title">🃏 炸金花比牌</div>
                  <div class="mode-opt-desc">真52张发牌亮前两张咪第三张比大小</div>
                </button>
              </div>
            </div>

            <div class="row">
              <div class="field grow">
                <label for="countdownMs">开奖前倒计时</label>
                <select class="select" id="countdownMs">
                  <option value="3000" selected>3-2-1 仪式感倒计时（3秒）</option>
                  <option value="5000">超燃 5 秒倒计时（5秒）</option>
                  <option value="0">跳过倒计时直接开转</option>
                </select>
              </div>
              <div class="field grow">
                <label for="animDurationMs">动画滚动时长</label>
                <select class="select" id="animDurationMs">
                  <option value="5000">紧凑 5 秒</option>
                  <option value="7000" selected>标准悬念 7 秒（推荐）</option>
                  <option value="10000">拉满悬念 10 秒</option>
                </select>
              </div>
            </div>

            <div class="field">
              <label for="privateRewards">🎁 1 对 1 专属私密奖励 / Key（可选，每行 1 条，留空则纯公开公告）</label>
              <textarea class="textarea mono" id="privateRewards" placeholder="可选：粘贴对应数量的 Key 或兑换码，每行一条&#10;例如：&#10;taco-sk-xxxx1&#10;taco-sk-xxxx2&#10;（仅对应中奖的 Discord 本人在动画结束后可见，他人无法偷看）"></textarea>
            </div>

            <div class="row" style="justify-content:space-between;margin-bottom:14px;">
              <label class="check-row" style="color:#fde68a;">
                <input type="checkbox" id="drawExcludePrev" checked disabled />
                <span>🔒 自动排除本周期（每日 16:00 BJT 重置）已达中奖上限成员，达上限后自动移出待抽池</span>
              </label>
            </div>

            <button class="btn btn-primary" id="launchDrawBtn" type="submit" style="width:100%;padding:13px;font-size:15px;">
              🚀 立即全员同步开奖
            </button>
          </form>
        </section>

        <section class="card">
          <div class="card-title"><span>📢 现场喊话 & 房间控制</span></div>

          <form id="announceForm" style="margin-bottom:16px;padding-bottom:14px;border-bottom:1px solid var(--border);">
            <div class="field">
              <label for="announceInput">快速发房主广播 / 聊天室喊话</label>
              <div class="row">
                <input class="input grow" id="announceInput" type="text" placeholder="例如：人快齐啦，1 分钟后锁名单开第一轮！" />
                <button class="btn btn-amber" type="submit">发送</button>
              </div>
            </div>
            <div class="row">
              <label class="check-row"><input type="checkbox" id="announceUpdateBanner" checked /> 同步更新顶部滚动公告条</label>
              <label class="check-row"><input type="checkbox" id="announceAsSystem" /> 以系统提示样式发送</label>
            </div>
          </form>

          <form id="roomSettingsForm">
            <div class="field">
              <label for="setRoomTitle">房间标题</label>
              <input class="input" id="setRoomTitle" type="text" />
            </div>
            <div class="field">
              <label for="setRoomSubtitle">副标题</label>
              <input class="input" id="setRoomSubtitle" type="text" />
            </div>
            <div class="row" style="margin-bottom:12px;">
              <label class="check-row"><input type="checkbox" id="setAutoJoin" /> Discord 登录后自动入池</label>
              <label class="check-row"><input type="checkbox" id="setDanmaku" /> 开启舞台飘屏弹幕</label>
              <label class="check-row"><input type="checkbox" id="setExcludePrev" /> 默认排除已达上限中奖者</label>
            </div>
            <button class="btn btn-green" type="submit">💾 保存房间外观与开关</button>
          </form>
        </section>
      </div>

      <!-- Row 2: Participants + Live Chat Moderation -->
      <div class="grid-2">
        <section class="card">
          <div class="card-title">
            <span>👥 本房奖池成员管理 (<span id="poolListCount">0</span>)</span>
            <button class="btn btn-red btn-sm" type="button" id="clearPoolBtn">清空本房奖池</button>
          </div>
          <div class="list-box" id="poolManageList"></div>
        </section>

        <section class="card">
          <div class="card-title">
            <span>💬 本房实时聊天管理</span>
            <button class="btn btn-red btn-sm" type="button" id="clearChatBtn">清空本房聊天</button>
          </div>
          <div class="list-box" id="chatManageList"></div>
        </section>
      </div>

      <!-- Row 2.5: Banned Users -->
      <section class="card">
        <div class="card-title">
          <span>🚫 禁止加入黑名单 (<span id="banListCount">0</span>)</span>
          <span class="hint">被禁止的 Discord 账号将被立即移出奖池，且无法再次加入或发言（支持提前填入 Discord ID 拉黑）</span>
        </div>
        <form id="banAddForm" class="row" style="margin-bottom:12px;">
          <input class="input mono grow" id="banDiscordIdInput" type="text" placeholder="输入 Discord ID（支持逗号/空格批量填入多个 ID）" required />
          <input class="input" id="banRemarkInput" type="text" style="width:200px;" placeholder="备注昵称（可选）" />
          <button class="btn btn-red" type="submit">🚫 添加禁止加入</button>
        </form>
        <div class="list-box" id="banManageList" style="max-height:220px;"></div>
      </section>

      <!-- Row 3: Rounds & Private Reward Audit -->
      <section class="card">
        <div class="card-title">
          <span>🏆 开奖记录与私密奖励台账（仅房主可见完整 Key）</span>
          <div class="row">
            <div class="row" style="gap:5px;padding:3px 8px;border-radius:10px;background:rgba(56,189,248,0.10);border:1px solid rgba(56,189,248,0.32);" title="调高本房间每周期（每日 16:00 BJT）可中奖次数上限后，本周期已中过奖的成员可重新入池再抽">
              <span style="font-size:12px;color:#7dd3fc;font-weight:700;">🎟 本房可抽次数</span>
              <button class="btn btn-sm" type="button" id="decRoomMaxWinsBtn" style="padding:2px 8px;min-width:26px;" title="减少 1 次">−</button>
              <strong id="roomMaxWinsVal" style="font-size:13px;color:#f8fafc;min-width:34px;text-align:center;">1 次</strong>
              <button class="btn btn-sm btn-primary" type="button" id="incRoomMaxWinsBtn" style="padding:2px 9px;" title="增加本房间每周期可中奖次数 +1">+1 次</button>
            </div>
            <button class="btn btn-sm active-tab" type="button" id="roundsScopeRoomBtn">仅看当前房间</button>
            <button class="btn btn-sm" type="button" id="roundsScopeAllBtn">全部房间</button>
            <button class="btn btn-red btn-sm" type="button" id="resetRoomRoundsBtn">重置本房记录</button>
            <button class="btn btn-red btn-sm" type="button" id="resetRoundsBtn">重置全部房间</button>
          </div>
        </div>
        <div class="list-box" id="roundsAuditList" style="max-height:360px;"></div>
      </section>

      <!-- Row 4: Discord OAuth2 & Security -->
      <div class="grid-2">
        <section class="card">
          <div class="card-title"><span>🔐 Discord OAuth2 登录与身份组配置</span></div>
          <div id="secretSuspectWarn" class="warn-box" style="display:none;">
            ⚠️ 检测到当前保存的 Discord Client Secret 与房主密码相同（疑似浏览器自动填充），请点击「更换 Secret」并重新粘贴 Discord 开发者后台的真实 Client Secret！
          </div>
          <div class="field">
            <label>Discord 回调地址 (Redirect URI，需添加到 Discord Developer Portal → OAuth2)</label>
            <div class="row">
              <input class="input mono grow" id="callbackUrlPreview" type="text" readonly />
              <button class="btn btn-sm" type="button" id="copyCallbackBtn">复制</button>
            </div>
          </div>
          <form id="discordForm" autocomplete="off">
            <div class="row">
              <div class="field grow">
                <label for="dcClientId">Discord Client ID</label>
                <input class="input mono" id="dcClientId" type="text" autocomplete="off" />
              </div>
              <div class="field grow">
                <label for="dcPublicUrl">公网访问地址 (可选，如 https://live.example.com)</label>
                <input class="input mono" id="dcPublicUrl" type="text" autocomplete="off" placeholder="https://live.example.com" />
              </div>
            </div>
            <div class="field">
              <label for="dcClientSecret">Discord Client Secret <span class="hint" id="secretStatusHint"></span></label>
              <div class="row">
                <input class="input mono grow" id="dcClientSecret" type="text" autocomplete="off" data-lpignore="true" spellcheck="false" placeholder="粘贴 Discord OAuth2 Client Secret" />
                <button class="btn btn-sm" type="button" id="unlockSecretBtn" style="display:none;">🔑 更换 Secret</button>
              </div>
            </div>
            <div class="row">
              <div class="field grow">
                <label for="dcGuildId">限定服务器 Guild ID（留空则不限）</label>
                <input class="input mono" id="dcGuildId" type="text" autocomplete="off" placeholder="留空表示不限制服务器" />
              </div>
              <div class="field grow">
                <label for="dcRoleGuildId">身份组校验服务器 ID (Guild ID)（留空自动取左侧第 1 个）</label>
                <input class="input mono" id="dcRoleGuildId" type="text" autocomplete="off" placeholder="用于免 Bot 拉取成员身份组的服务器 ID" />
              </div>
              <div class="field" style="width:150px;">
                <label for="dcMinDays">账号最低注册天数</label>
                <input class="input" id="dcMinDays" type="number" min="0" max="3650" />
              </div>
            </div>
            <div class="row">
              <div class="field grow">
                <label for="dcProxyUrl">HTTP 代理地址（国内本地运行填如 http://127.0.0.1:7897，海外 VPS 留空）</label>
                <input class="input mono" id="dcProxyUrl" type="text" autocomplete="off" />
              </div>
              <div class="field grow">
                <label for="dcHostIds">房主 Discord ID（逗号分隔，聊天室显示👑房主标）</label>
                <input class="input mono" id="dcHostIds" type="text" autocomplete="off" />
              </div>
            </div>
            <div class="row">
              <button class="btn btn-primary" type="submit">💾 保存 Discord 配置</button>
              <button class="btn" type="button" id="testDiscordBtn">🔌 测试连接 Discord API</button>
              <span class="hint" id="discordTestResult"></span>
            </div>
          </form>
        </section>

        <section class="card">
          <div class="card-title"><span>🛡️ 修改房主控场密码</span></div>
          <form id="pwdForm">
            <div class="field">
              <label for="oldPwd">当前房主密码</label>
              <input class="input" id="oldPwd" type="password" autocomplete="current-password" required />
            </div>
            <div class="field">
              <label for="newPwd">新密码（至少 4 位）</label>
              <input class="input" id="newPwd" type="password" autocomplete="new-password" required />
            </div>
            <button class="btn btn-amber" type="submit">修改房主密码</button>
          </form>
        </section>
      </div>
    </main>
  </div>

  <!-- Create / Edit Room Modal -->
  <div class="modal-backdrop" id="roomModal">
    <div class="modal-card">
      <div class="card-title" style="margin-bottom:12px;">
        <span id="roomModalTitle">➕ 新建奖池房间</span>
        <button class="btn btn-sm" type="button" id="closeRoomModalBtn">关闭</button>
      </div>
      <form id="roomForm">
        <div class="row">
          <div class="field grow">
            <label for="rmName">房间显示名称 *</label>
            <input class="input" id="rmName" type="text" placeholder="例如：4C · Carbon 专场" required />
          </div>
          <div class="field" style="width:155px;">
            <label for="rmModelTag">模型短标</label>
            <input class="input" id="rmModelTag" type="text" placeholder="如 4C / 4N / 4He" />
          </div>
        </div>
        <div class="row">
          <div class="field grow">
            <label for="rmSlug">房间路径标识（英文/数字，如 4c、4he）</label>
            <input class="input mono" id="rmSlug" type="text" placeholder="留空自动生成" />
          </div>
          <div class="field" style="width:90px;">
            <label for="rmBadge">图标</label>
            <input class="input" id="rmBadge" type="text" value="🎯" maxlength="4" />
          </div>
          <div class="field" style="width:90px;">
            <label for="rmSortOrder">排序</label>
            <input class="input" id="rmSortOrder" type="number" value="10" />
          </div>
        </div>
        <div class="field">
          <label for="rmAccentColor">主题强调色</label>
          <div class="row">
            <input class="input mono" id="rmAccentColor" type="text" value="#f59e0b" style="width:120px;" />
            <div class="color-swatch-row" id="rmColorSwatches">
              <button class="color-swatch" type="button" data-color="#f59e0b" style="background:#f59e0b;"></button>
              <button class="color-swatch" type="button" data-color="#38bdf8" style="background:#38bdf8;"></button>
              <button class="color-swatch" type="button" data-color="#a855f7" style="background:#a855f7;"></button>
              <button class="color-swatch" type="button" data-color="#10b981" style="background:#10b981;"></button>
              <button class="color-swatch" type="button" data-color="#ec4899" style="background:#ec4899;"></button>
              <button class="color-swatch" type="button" data-color="#ef4444" style="background:#ef4444;"></button>
            </div>
          </div>
        </div>
        <div class="field">
          <label for="rmDesc">房间简介（显示在玩家大厅卡片）</label>
          <input class="input" id="rmDesc" type="text" placeholder="例如：Gemini 4 Carbon 高配模型专属开奖池" />
        </div>
        <div class="field">
          <label for="rmAnn">本房专属顶部公告（可选，留空则显示全站公告）</label>
          <input class="input" id="rmAnn" type="text" placeholder="例如：本房今晚 21:00 准点开抽 10 个 4C 名额" />
        </div>
        <div class="field">
          <label for="rmRequiredRoleIds">🛡️ 满足任一身份组 ID (OR)（逗号分隔 Role ID，拥有任意 1 个即达标，留空不限）</label>
          <input class="input mono" id="rmRequiredRoleIds" type="text" placeholder="例如：role_id_1,role_id_2" />
        </div>
        <div class="field">
          <label for="rmRequiredAllRoleIds">🛡️ 必须集齐身份组 ID (AND)（逗号分隔 Role ID，须同时拥有全部；与上方 OR 为「或」关系，留空不启用）</label>
          <input class="input mono" id="rmRequiredAllRoleIds" type="text" placeholder="例如：role_id_a,role_id_b" />
        </div>
        <div class="field">
          <label for="rmRequiredRoleLabel">身份组要求展示文案（面向观众提示，如：核心成员 / 创作者）</label>
          <input class="input" id="rmRequiredRoleLabel" type="text" placeholder="例如：核心成员 / 创作者" />
        </div>
        <div class="field">
          <label for="rmMaxWinsPerCycle">🎟 本房每周期每人可中奖次数上限（默认 1 次，范围 1~99）</label>
          <input class="input" id="rmMaxWinsPerCycle" type="number" min="1" max="99" value="1" />
        </div>
        <div class="row" style="margin-bottom:16px;">
          <label class="check-row"><input type="checkbox" id="rmEntryOpen" checked /> 开放玩家入池</label>
          <label class="check-row"><input type="checkbox" id="rmEnabled" checked /> 在大厅展示该房间</label>
        </div>
        <div class="row" style="justify-content:space-between;">
          <button class="btn btn-red" type="button" id="deleteRoomBtn" style="display:none;">🗑️ 删除此房间</button>
          <div class="row" style="margin-left:auto;">
            <button class="btn" type="button" id="cancelRoomModalBtn">取消</button>
            <button class="btn btn-primary" type="submit" id="saveRoomBtn">💾 保存房间</button>
          </div>
        </div>
      </form>
    </div>
  </div>

  <div class="toast" id="toast"></div>`;
}

module.exports = { renderHostMarkup };
