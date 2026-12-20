'use strict';

/**
 * 模块职责：观众直播开奖大厅 HTML 页面主体骨架（顶栏、开奖舞台、成员墙、历史记录、聊天室、中奖弹窗）。
 * 依赖关系：依赖 ../../core/httpUtils 的 escapeHtml。
 * 核心导出：{ renderRoomMarkup }
 */

const { escapeHtml } = require('../../core/httpUtils');

function renderRoomMarkup({ roomTitle = '🌮 塔可现场直播开奖厅' } = {}) {
  return `  <canvas id="confettiCanvas"></canvas>

  <header class="topbar">
    <div class="brand" id="brandHomeBtn" style="cursor:pointer;" title="返回全部模型奖池大厅">
      <div class="brand-icon" id="brandIcon">🌮</div>
      <div>
        <div class="brand-title">
          <span id="roomTitle">${escapeHtml(roomTitle)}</span>
          <span class="live-pill"><span class="live-dot"></span>LIVE</span>
        </div>
        <div class="brand-sub" id="roomSubtitle">正在连接实时开奖大厅...</div>
      </div>
    </div>

    <div class="top-actions">
      <span class="stat-chip">🟢 在线 <strong id="onlineCount">1</strong></span>
      <span class="stat-chip" id="poolCountChipTop">🎟 <span id="poolCountLabelTop">奖池</span> <strong id="poolCountTop">0</strong></span>
      <button class="btn btn-active" id="soundToggleBtn" type="button">🔊 音效开</button>
      <button class="btn btn-active" id="danmakuToggleBtn" type="button">💬 弹幕开</button>
      <button class="btn" id="myWinsBtn" type="button" style="display:none;">🏆 我的中奖 <span id="myWinsBadge"></span></button>
      <div id="authArea"></div>
    </div>
  </header>

  <!-- Multi-Room Lobby View -->
  <section class="lobby-wrap" id="lobbyView" style="display:none;">
    <div class="lobby-hero">
      <div>
        <div class="idle-badge" style="margin-bottom:8px;">MULTI-POOL LIVE ARENA</div>
        <h1 id="lobbyTitle">选择模型奖池房间进入开奖</h1>
        <p id="lobbyDesc">支持同时加入多个奖池房间！各房间独立排队、独立聊天、独立开奖，且本周期中奖资格按房间独立计算（中了 4C 仍可继续抽 4N / 4He / 4H / 常驻专场）。</p>
      </div>
      <div id="lobbyAuthCta" class="cta-row"></div>
    </div>
    <div class="lobby-grid" id="lobbyGrid">
      <div class="empty-tip" style="grid-column:1/-1;">正在加载奖池房间列表...</div>
    </div>
  </section>

  <!-- In-Room Quick Switcher Bar -->
  <div class="room-switcher-wrap" id="roomSwitcherWrap" style="display:none;">
    <div class="room-switcher" id="roomSwitcherBar"></div>
  </div>

  <main class="layout" id="roomLayout" style="display:none;">
    <section>
      <div class="announce-bar" id="announceBar" style="display:none;">
        <span>📢</span>
        <span id="announceText"></span>
      </div>

      <!-- Main Draw Theater -->
      <div class="card theater" id="theaterCard">
        <div class="danmaku-layer" id="danmakuLayer"></div>

        <div class="theater-head">
          <div class="stage-status" id="stageStatus">⏳ 正在同步房间状态...</div>
          <div style="font-size:12px;color:var(--muted);" id="stageMeta">全员同步 · 实时动画揭晓</div>
        </div>

        <div class="theater-body" id="theaterBody">
          <div class="idle-box">
            <div class="idle-badge">TACO LIVE LOTTERY</div>
            <h1 class="idle-title">正在连接现场...</h1>
            <p class="idle-desc">请稍候，正在同步当前抽奖池与聊天室</p>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--muted);position:relative;z-index:3;">
          <span id="sseStatusText">⚡ 实时通道连接中...</span>
          <span id="ruleHint">Discord 实名入池 · 加密公平随机</span>
        </div>
      </div>

      <!-- Participant Avatar Wall -->
      <div class="card section-card">
        <div class="section-head">
          <div class="section-title">👥 已入池成员墙 <span class="stat-chip" id="poolCountBadge">0 人</span></div>
          <div id="poolActionInline"></div>
        </div>
        <div class="pool-grid" id="poolGrid">
          <div class="empty-tip">暂无成员入池，快抢沙发！</div>
        </div>
      </div>

      <!-- Previous Rounds -->
      <div class="card section-card">
        <div class="section-head">
          <div class="section-title">🏆 本场已开奖记录</div>
          <span style="font-size:12px;color:var(--muted);" id="roundCountHint">共 0 轮</span>
        </div>
        <div class="round-list" id="roundList">
          <div class="empty-tip">尚未开奖，等房主发车！</div>
        </div>
      </div>
    </section>

    <!-- Right Real-time Chatroom -->
    <aside class="card chat-card">
      <div class="chat-head">
        <div class="section-title">💬 现场实时聊天室</div>
        <span style="font-size:12px;color:var(--muted);" id="chatStatusTag">畅聊中</span>
      </div>
      <div class="chat-feed" id="chatFeed">
        <div class="empty-tip">欢迎进入开奖现场，发条消息暖暖场吧！</div>
      </div>
      <div class="quick-bar" id="quickBar">
        <button class="quick-chip" type="button" data-quick="🔥 接欧气！">🔥 接欧气</button>
        <button class="quick-chip" type="button" data-quick="🎉 人齐开冲！">🎉 人齐开冲</button>
        <button class="quick-chip" type="button" data-quick="🌮 塔可保佑中大奖！">🌮 塔可保佑</button>
        <button class="quick-chip" type="button" data-quick="👀 蹲一个幸运儿">👀 蹲大奖</button>
      </div>
      <form class="chat-form" id="chatForm">
        <input class="chat-input" id="chatInput" type="text" maxlength="300" placeholder="输入聊天内容，回车发送..." autocomplete="off" />
        <button class="btn btn-primary" id="chatSendBtn" type="submit">发送</button>
      </form>
    </aside>
  </main>

  <!-- My Wins & Private Rewards Modal -->
  <div class="modal-backdrop" id="winsModal">
    <div class="modal">
      <div class="section-head">
        <div class="section-title">🏆 我的中奖与私密奖励</div>
        <button class="btn btn-ghost" type="button" id="closeWinsModalBtn">关闭</button>
      </div>
      <p style="font-size:12.5px;color:var(--muted);margin:0 0 14px;">
        若房主为本轮配置了 1 对 1 专属 Key / 兑换码，仅中奖本人可在此查看并一键复制。
      </p>
      <div id="myWinsList"></div>
    </div>
  </div>

  <div class="toast" id="toast"></div>`;
}

module.exports = { renderRoomMarkup };
