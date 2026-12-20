'use strict';

/**
 * 模块职责：观众直播大厅客户端状态机脚本，包含多房间大厅、房间身份组门槛提示、每周期可中奖次数展示、
 *          入池/退池/聊天/中奖弹窗交互、SSE 事件订阅（含防剧透缓冲）与启动引导。
 * 依赖关系：无静态模块依赖；由 ./index 注入 animationsScript 与 initialRoom。
 * 核心导出：{ renderRoomClientScript }
 */

function renderRoomClientScript({ animationsScript = '', initialRoom = '' } = {}) {
  return `    (function () {
      const INITIAL_ROOM = ${JSON.stringify(initialRoom || '')};
      const state = {
        viewMode: 'LOBBY',
        rooms: [],
        currentRoom: null,
        sse: null,
        clockOffset: 0,
        settings: {},
        presence: { onlineCount: 1, roomOnlineCount: 1, uniqueLoggedIn: 0 },
        user: null,
        isHost: false,
        isJoined: false,
        participants: [],
        messages: [],
        rounds: [],
        myWins: [],
        activeDraw: null,
        pendingReveal: null,
        bufferedRevealChats: [],
        lastCountedWinRoundId: '',
        soundOn: true,
        danmakuOn: true,
        animRaf: null,
        lastTickIdx: -1,
        audioCtx: null,
        revealedRoundIds: new Set(),
      };

      const $ = (id) => document.getElementById(id);

      function serverNow() {
        return Date.now() + state.clockOffset;
      }

      function esc(str) {
        return String(str == null ? '' : str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function showToast(msg) {
        const el = $('toast');
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.remove('show'), 2800);
      }

      function formatTime(ts) {
        const d = new Date(ts);
        return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      }

${animationsScript}

      function getDiscordLoginHref() {
        if (state.viewMode === 'ROOM' && state.currentRoom && state.currentRoom.slug) {
          return '/auth/discord?room=' + encodeURIComponent(state.currentRoom.slug);
        }
        return '/auth/discord';
      }

      function hasRoomRoleRequirement(room) {
        return Boolean(
          room &&
          ((Array.isArray(room.requiredRoleIds) && room.requiredRoleIds.length > 0) ||
            (Array.isArray(room.requiredAllRoleIds) && room.requiredAllRoleIds.length > 0)),
        );
      }

      function roomRoleRuleSig(room) {
        if (!room) return '';
        const anyStr = Array.isArray(room.requiredRoleIds) ? room.requiredRoleIds.join(',') : '';
        const allStr = Array.isArray(room.requiredAllRoleIds) ? room.requiredAllRoleIds.join(',') : '';
        return anyStr + '|' + allStr;
      }

      function computeLocalRoleEligibility(room) {
        if (!state.user || !hasRoomRoleRequirement(room)) {
          return { eligible: true, error: '' };
        }
        if (!state.user.guildRolesSynced) {
          return {
            eligible: false,
            error: '当前房间需校验 Discord 服务器身份组，请点击右上角「退出」后重新 Discord 登录完成身份组同步',
          };
        }
        const userRoles = Array.isArray(state.user.guildRoles) ? state.user.guildRoles.map(String) : [];
        const anyIds = Array.isArray(room.requiredRoleIds) ? room.requiredRoleIds : [];
        const allIds = Array.isArray(room.requiredAllRoleIds) ? room.requiredAllRoleIds : [];
        const matchedAny = anyIds.length > 0 && anyIds.some((id) => userRoles.includes(String(id)));
        const matchedAll = allIds.length > 0 && allIds.every((id) => userRoles.includes(String(id)));
        if (matchedAny || matchedAll) return { eligible: true, error: '' };
        return {
          eligible: false,
          error: '本房间仅限满足【' + (room.requiredRoleLabel || '指定身份组') + '】条件的服务器成员参与',
        };
      }

      function mergeRoomsSummary(incomingRooms) {
        if (!Array.isArray(incomingRooms)) return;
        const prevMap = new Map((state.rooms || []).map((r) => [r.id, r]));
        state.rooms = incomingRooms.map((r) => {
          const prev = prevMap.get(r.id);
          const merged = Object.assign({}, r);
          if (state.currentRoom && state.currentRoom.id === r.id) {
            merged.joined = state.isJoined;
            const cap = Math.max(1, Number(merged.maxWinsPerCycle) || 1);
            const wCnt = state.user ? Number(state.user.cycleWinCount || 0) : 0;
            merged.cycleWinCount = wCnt;
            merged.wonThisCycle = Boolean(state.user && (wCnt >= cap || (wCnt === 0 && state.user.wonThisCycle && cap <= (state.user.roomMaxWinsPerCycle || 1))));
          } else if (prev) {
            if (merged.joined === undefined || merged.joined === false) merged.joined = Boolean(prev.joined);
            const prevCap = Math.max(1, Number(prev.maxWinsPerCycle) || 1);
            const nextCap = Math.max(1, Number(merged.maxWinsPerCycle) || 1);
            const prevCnt = Number(prev.cycleWinCount || (prev.wonThisCycle ? prevCap : 0));
            merged.cycleWinCount = prevCnt;
            if (merged.wonThisCycle === undefined || merged.wonThisCycle === false) {
              merged.wonThisCycle = prevCnt > 0 ? prevCnt >= nextCap : Boolean(prev.wonThisCycle && nextCap <= prevCap);
            }
          }
          if (state.user) {
            const prevSig = roomRoleRuleSig(prev);
            const nextSig = roomRoleRuleSig(merged);
            if (prev && prevSig === nextSig && !merged.roleEligibilityError) {
              merged.roleEligible = prev.roleEligible !== undefined ? Boolean(prev.roleEligible) : true;
              merged.roleEligibilityError = prev.roleEligibilityError || '';
            } else if (!merged.roleEligibilityError && hasRoomRoleRequirement(merged)) {
              const local = computeLocalRoleEligibility(merged);
              merged.roleEligible = local.eligible;
              merged.roleEligibilityError = local.error;
            }
          }
          return merged;
        });
        if (state.currentRoom) {
          const updatedCur = state.rooms.find((r) => r.id === state.currentRoom.id);
          if (updatedCur) {
            const prevSig = roomRoleRuleSig(state.currentRoom);
            const nextSig = roomRoleRuleSig(updatedCur);
            const prevCap = Math.max(1, Number(state.currentRoom.maxWinsPerCycle) || 1);
            const nextCap = Math.max(1, Number(updatedCur.maxWinsPerCycle) || 1);
            state.currentRoom = Object.assign({}, state.currentRoom, updatedCur);
            if (state.user && prevSig !== nextSig) {
              state.user.roomRoleError = computeLocalRoleEligibility(state.currentRoom).error;
            }
            if (state.user && prevCap !== nextCap) {
              state.user.roomMaxWinsPerCycle = nextCap;
              state.user.wonThisCycle = Number(state.user.cycleWinCount || 0) >= nextCap;
            }
          }
        }
      }

      function renderLobby() {
        const grid = $('lobbyGrid');
        const cta = $('lobbyAuthCta');
        const siteTitle = state.settings.roomTitle || '🌮 塔可现场直播开奖厅';
        $('lobbyTitle').textContent = siteTitle + ' · 选择模型奖池房间';
        $('lobbyDesc').textContent =
          (state.settings.roomSubtitle ? state.settings.roomSubtitle + ' · ' : '') +
          '支持同时加入多个模型奖池房间，各房间独立开奖、中奖资格按房间独立计算（每日 16:00 重置）。';

        if (!state.user) {
          cta.innerHTML = '<a class="btn btn-discord btn-lg" href="/auth/discord">Discord 登录后一键参与多房间抽奖</a>';
        } else {
          const joinedCnt = (state.rooms || []).filter((r) => r.joined).length;
          cta.innerHTML =
            '<span class="stat-chip" style="border-color:rgba(34,197,94,0.45);color:#86efac;">✅ 已登录：' + esc(state.user.displayName) + ' · 已加入 ' + joinedCnt + ' 个房间</span>';
        }

        if (!state.rooms || state.rooms.length === 0) {
          grid.innerHTML = '<div class="empty-tip" style="grid-column:1/-1;">暂未开放任何奖池房间，请等待房主开启。</div>';
          return;
        }

        grid.innerHTML = state.rooms.map((r) => {
          const rc = r.accentColor || '#f59e0b';
          let statusHtml = '';
          if (r.isDrawing) statusHtml = '<span class="room-status-pill drawing">🔴 正在开奖中</span>';
          else if (r.entryOpen) statusHtml = '<span class="room-status-pill open">🟢 报名开放中</span>';
          else statusHtml = '<span class="room-status-pill locked">🔒 名单已锁定</span>';
          const flags = [];
          const hasRoleReq = hasRoomRoleRequirement(r);
          if (r.wonThisCycle) flags.push('<span class="room-user-flag won">🏆 本周期已中满</span>');
          else if (r.joined) flags.push('<span class="room-user-flag joined">✅ 已入池</span>');
          else if (state.user && hasRoleReq) {
            if (r.roleEligible === false) flags.push('<span class="room-user-flag role-locked">🔒 需对应身份组</span>');
            else flags.push('<span class="room-user-flag role-ok">✅ 身份组达标</span>');
          }
          const maxWins = Math.max(1, Number(r.maxWinsPerCycle) || 1);
          return (
            '<div class="room-card' + (r.isDrawing ? ' is-drawing' : '') + '" data-room-slug="' + esc(r.slug) + '" style="--rc:' + esc(rc) + ';">' +
              '<div>' +
                '<div class="room-card-top">' +
                  '<div class="room-badge-icon">' + esc(r.badge || '🎯') + '</div>' +
                  '<div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">' +
                    (r.modelTag ? '<span class="room-tag">' + esc(r.modelTag) + '</span>' : '') +
                    flags.join('') +
                  '</div>' +
                '</div>' +
                '<div class="room-card-title">' + esc(r.name) + '</div>' +
                '<div class="room-card-desc">' + esc(r.description || '点击进入该模型专属实时直播开奖间') + '</div>' +
                (hasRoleReq ? '<div class="room-role-req">🛡️ 限：' + esc(r.requiredRoleLabel || '指定身份组') + '</div>' : '') +
              '</div>' +
              '<div>' +
                '<div class="room-card-stats" style="margin-bottom:10px;">' +
                  '<span class="room-mini-stat">🎟 奖池 <strong>' + (r.participantCount || 0) + '</strong> 人</span>' +
                  '<span class="room-mini-stat">🟢 在线 <strong>' + (r.onlineCount || 0) + '</strong></span>' +
                  '<span class="room-mini-stat">🏆 已开 <strong>' + (r.roundCount || 0) + '</strong> 轮</span>' +
                  (maxWins > 1 ? '<span class="room-mini-stat">🎯 限中 <strong>' + maxWins + '</strong> 次</span>' : '') +
                '</div>' +
                '<div class="room-card-foot">' +
                  statusHtml +
                  '<span class="btn btn-primary" style="padding:5px 12px;font-size:12px;">进入房间 →</span>' +
                '</div>' +
              '</div>' +
            '</div>'
          );
        }).join('');
      }

      function renderRoomSwitcher() {
        const bar = $('roomSwitcherBar');
        if (!bar) return;
        const backBtn = '<button class="room-tab" type="button" data-action="back-lobby">← 全部房间</button>';
        const tabs = (state.rooms || []).map((r) => {
          const active = state.currentRoom && state.currentRoom.id === r.id;
          const rc = r.accentColor || '#f59e0b';
          const dot = r.isDrawing
            ? '<span class="room-tab-dot drawing" title="正在开奖"></span>'
            : r.joined
              ? '<span class="room-tab-dot joined" title="你已入池"></span>'
              : '';
          return (
            '<button class="room-tab' + (active ? ' active' : '') + '" type="button" data-room-slug="' + esc(r.slug) + '" style="--rc:' + esc(rc) + ';">' +
              dot +
              '<span>' + esc(r.badge || '🎯') + ' ' + esc(r.modelTag || r.name) + '</span>' +
              '<span class="room-tab-count">' + (r.participantCount || 0) + '</span>' +
            '</button>'
          );
        }).join('');
        bar.innerHTML = backBtn + tabs;
      }

      // ---- Render Header & Settings ----
      function renderHeader() {
        const s = state.settings;
        const cur = state.viewMode === 'ROOM' ? state.currentRoom : null;
        const siteTitle = s.roomTitle || '🌮 塔可现场直播开奖厅';
        if (cur) {
          $('brandIcon').textContent = cur.badge || '🌮';
          $('roomTitle').textContent = cur.name + ' · ' + siteTitle;
          document.title = cur.name + ' - ' + siteTitle;
          $('roomSubtitle').textContent = cur.description || s.roomSubtitle || 'Discord 登录入池 · 实时聊天 · 同步动画开奖';
          $('poolCountLabelTop').textContent = '本房奖池';
          $('poolCountTop').textContent = String(state.participants.length);
          $('poolCountBadge').textContent = state.participants.length + ' 人';
        } else {
          $('brandIcon').textContent = '🌮';
          $('roomTitle').textContent = siteTitle;
          document.title = siteTitle;
          $('roomSubtitle').textContent = s.roomSubtitle || '多模型独立奖池 · 实时直播开奖大厅';
          const totalPool = (state.rooms || []).reduce((sum, r) => sum + (r.participantCount || 0), 0);
          $('poolCountLabelTop').textContent = '总入池';
          $('poolCountTop').textContent = String(totalPool);
        }
        $('onlineCount').textContent = String(state.presence.onlineCount || 1);

        if (cur && s.announcement) {
          $('announceBar').style.display = 'flex';
          $('announceText').textContent = s.announcement;
        } else {
          $('announceBar').style.display = 'none';
        }

        const curCap = cur ? Math.max(1, Number(cur.maxWinsPerCycle) || 1) : 1;
        const ruleParts = [
          'Discord 登录入池',
          '可同时加入多房间',
          curCap > 1 ? '本房每周期(16:00刷新)可中 ' + curCap + ' 次' : '各房间每周期(16:00刷新)独立限中 1 次',
        ];
        if (s.discordMinAccountAgeDays > 0) ruleParts.push('注册满 ' + s.discordMinAccountAgeDays + ' 天');
        if (s.discordRequiredGuild) ruleParts.push('限指定服务器成员');
        if (hasRoomRoleRequirement(cur)) {
          ruleParts.push('本房限身份组：' + (cur.requiredRoleLabel || '指定身份组'));
        }
        $('ruleHint').textContent = ruleParts.join(' · ');

        $('chatStatusTag').textContent = s.chatEnabled ? '畅聊中' : '全员禁言';
        const chatInput = $('chatInput');
        const chatSendBtn = $('chatSendBtn');
        if (!state.user && !state.isHost) {
          chatInput.disabled = true;
          chatSendBtn.disabled = true;
          chatInput.placeholder = '请先使用 Discord 登录后发言';
        } else if (!state.isHost && !s.chatEnabled) {
          chatInput.disabled = true;
          chatSendBtn.disabled = true;
          chatInput.placeholder = '房主已临时开启全员禁言';
        } else if (!state.isHost && state.user && (state.user.muted || state.user.banned)) {
          chatInput.disabled = true;
          chatSendBtn.disabled = true;
          chatInput.placeholder = '你已被房主禁言';
        } else {
          chatInput.disabled = false;
          chatSendBtn.disabled = false;
          chatInput.placeholder = state.isHost && !state.user ? '以 👑 房主 身份发言...' : '输入聊天内容，回车发送...';
        }

        const authArea = $('authArea');
        if (state.user) {
          authArea.innerHTML =
            '<div class="user-pill">' +
              '<img src="' + esc(state.user.avatar) + '" alt="" />' +
              '<span>' + esc(state.user.displayName) + '</span>' +
              '<button class="btn btn-ghost" type="button" id="logoutBtn" style="padding:3px 8px;font-size:11px;">退出</button>' +
            '</div>';
          const lb = $('logoutBtn');
          if (lb) lb.addEventListener('click', handleLogout);
          $('myWinsBtn').style.display = 'inline-flex';
          $('myWinsBadge').textContent = state.myWins.length > 0 ? '(' + state.myWins.length + ')' : '';
        } else {
          authArea.innerHTML = '<a class="btn btn-discord" href="' + getDiscordLoginHref() + '">Discord 登录</a>';
          $('myWinsBtn').style.display = 'none';
        }
      }

      // ---- Render Participant Wall ----
      function renderParticipants() {
        const grid = $('poolGrid');
        const inline = $('poolActionInline');
        const myId = state.user ? state.user.discordId : '';
        state.isJoined = Boolean(myId && state.participants.some((p) => p.discordId === myId));

        if (state.user && !state.user.eligibilityError && !state.user.roomRoleError && !state.user.wonThisCycle) {
          if (state.isJoined && state.settings.entryOpen) {
            inline.innerHTML = '<button class="btn btn-ghost" type="button" id="leavePoolSmallBtn" style="padding:5px 10px;font-size:12px;">退出奖池</button>';
            $('leavePoolSmallBtn').addEventListener('click', handleLeavePool);
          } else if (!state.isJoined && state.settings.entryOpen) {
            inline.innerHTML = '<button class="btn btn-primary" type="button" id="joinPoolSmallBtn" style="padding:5px 12px;font-size:12px;">🎟 加入奖池</button>';
            $('joinPoolSmallBtn').addEventListener('click', handleJoinPool);
          } else {
            inline.innerHTML = '';
          }
        } else {
          inline.innerHTML = '';
        }

        if (state.participants.length === 0) {
          grid.innerHTML = '<div class="empty-tip" style="grid-column:1/-1;">暂无成员入池，快抢沙发！</div>';
          return;
        }

        const curCap = state.currentRoom ? Math.max(1, Number(state.currentRoom.maxWinsPerCycle) || 1) : 1;
        grid.innerHTML = state.participants.map((p, idx) => {
          const isMe = p.discordId === myId;
          const winCnt = Number(p.cycleWinCount || 0);
          const cls = 'pool-chip' + (isMe ? ' me' : '') + (p.hasWonBefore ? ' won' : '');
          const sub = p.hasWonBefore
            ? '🏆 已中满'
            : (winCnt > 0 && curCap > 1 ? '🏆 ' + winCnt + '/' + curCap + (isMe ? ' · 我' : '') : '#' + (idx + 1) + (isMe ? ' · 我' : ''));
          return (
            '<div class="' + cls + '">' +
              '<img src="' + esc(p.avatar) + '" alt="" />' +
              '<div class="pool-chip-meta">' +
                '<div class="pool-chip-name">' + esc(p.displayName) + '</div>' +
                '<div class="pool-chip-sub">' + sub + '</div>' +
              '</div>' +
            '</div>'
          );
        }).join('');
      }

      // ---- Render Rounds History ----
      function renderRounds() {
        const list = $('roundList');
        const activeUnrevealedId =
          state.activeDraw && !state.activeDraw.revealed ? state.activeDraw.roundId : '';
        const visibleRounds = (state.rounds || []).filter((r) => {
          if (activeUnrevealedId && r.id === activeUnrevealedId) return false;
          if (r.revealAt && r.revealAt > serverNow()) return false;
          return true;
        });
        $('roundCountHint').textContent = '共 ' + visibleRounds.length + ' 轮';
        if (visibleRounds.length === 0) {
          list.innerHTML = '<div class="empty-tip">尚未开奖，等房主发车！</div>';
          return;
        }
        list.innerHTML = visibleRounds.map((r) => {
          const chips = (r.winners || []).map((w) => (
            '<span class="mini-winner">' +
              '<img src="' + esc(w.avatar) + '" alt="" />' +
              '<span>' + esc(w.displayName) + '</span>' +
            '</span>'
          )).join('');
          return (
            '<div class="round-item">' +
              '<div class="round-top">' +
                '<span>第 ' + r.roundNo + ' 轮 · ' + esc(r.prizeName) + '</span>' +
                '<span style="font-size:11.5px;color:var(--muted);">' + formatTime(r.revealAt) + ' · ' + r.poolCount + '人参与</span>' +
              '</div>' +
              '<div class="round-winners">' + chips + '</div>' +
            '</div>'
          );
        }).join('');
      }

      // ---- Render Chat ----
      function renderChatMessageEl(m) {
        if (m.kind === 'SYSTEM') {
          const div = document.createElement('div');
          div.className = 'msg-sys';
          div.dataset.msgId = m.id;
          div.textContent = m.content;
          return div;
        }
        const row = document.createElement('div');
        row.className = 'msg-row' + (m.kind === 'HOST' ? ' host' : '');
        row.dataset.msgId = m.id;
        const avatarHtml = m.avatar
          ? '<img class="msg-avatar" src="' + esc(m.avatar) + '" alt="" />'
          : '<div class="msg-avatar">' + (m.kind === 'HOST' ? '👑' : '🌮') + '</div>';
        const hostTag = m.kind === 'HOST' ? '<span class="msg-host-tag">房主</span>' : '';
        row.innerHTML =
          avatarHtml +
          '<div class="msg-body">' +
            '<div class="msg-meta">' +
              '<span class="msg-name">' + esc(m.displayName) + '</span>' +
              hostTag +
              '<span class="msg-time">' + formatTime(m.createdAt) + '</span>' +
            '</div>' +
            '<div class="msg-bubble">' + esc(m.content) + '</div>' +
          '</div>';
        return row;
      }

      function renderChatAll() {
        const feed = $('chatFeed');
        if (state.messages.length === 0) {
          feed.innerHTML = '<div class="empty-tip">欢迎进入开奖现场，发条消息暖暖场吧！</div>';
          return;
        }
        feed.innerHTML = '';
        for (const m of state.messages) {
          feed.appendChild(renderChatMessageEl(m));
        }
        feed.scrollTop = feed.scrollHeight;
      }

      function appendChatMessage(m) {
        state.messages.push(m);
        if (state.messages.length > 150) state.messages.shift();
        const feed = $('chatFeed');
        const empty = feed.querySelector('.empty-tip');
        if (empty) empty.remove();
        const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 120;
        feed.appendChild(renderChatMessageEl(m));
        if (nearBottom) feed.scrollTop = feed.scrollHeight;
        spawnDanmaku(m);
      }

      // ---- Actions ----
      async function api(url, opts) {
        const extraHeaders = (opts && opts.headers) || {};
        const mergedHeaders = Object.assign({ 'Content-Type': 'application/json' }, extraHeaders);
        const res = await fetch(url, {
          ...opts,
          headers: mergedHeaders,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('请求失败 HTTP ' + res.status));
        return data;
      }

      async function handleJoinPool() {
        if (!state.currentRoom) return;
        try {
          await api('/api/room/join', { method: 'POST', body: JSON.stringify({ roomId: state.currentRoom.id }) });
          state.isJoined = true;
          const rObj = (state.rooms || []).find((r) => r.id === state.currentRoom.id);
          if (rObj) rObj.joined = true;
          renderRoomSwitcher();
          showToast('🎟 成功加入「' + state.currentRoom.name + '」抽奖池！坐等房主开奖');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      }

      async function handleLeavePool() {
        if (!state.currentRoom) return;
        try {
          await api('/api/room/leave', { method: 'POST', body: JSON.stringify({ roomId: state.currentRoom.id }) });
          state.isJoined = false;
          const rObj = (state.rooms || []).find((r) => r.id === state.currentRoom.id);
          if (rObj) rObj.joined = false;
          renderRoomSwitcher();
          showToast('已退出「' + state.currentRoom.name + '」抽奖池');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      }

      async function handleLogout() {
        try {
          await api('/auth/logout', { method: 'POST', body: '{}' });
          location.reload();
        } catch (err) {
          showToast(err.message);
        }
      }

      async function handleReloginRefreshRoles() {
        try {
          await api('/auth/logout', { method: 'POST', body: '{}' });
        } catch {}
        location.href = getDiscordLoginHref();
      }

      async function sendChat(text) {
        if (!state.currentRoom) return;
        const clean = String(text || '').trim();
        if (!clean) return;
        try {
          await api('/api/room/chat', {
            method: 'POST',
            body: JSON.stringify({ roomId: state.currentRoom.id, content: clean }),
          });
        } catch (err) {
          showToast('⚠️ ' + err.message);
        }
      }

      async function refreshMyWins(autoOpenIfReward) {
        if (!state.user) return;
        try {
          const data = await api('/api/room/my-wins');
          state.myWins = data.wins || [];
          renderHeader();
          if (autoOpenIfReward && state.myWins.length > 0) {
            renderMyWinsModal();
            if (state.myWins[0].privateReward) {
              $('winsModal').classList.add('open');
            }
          }
        } catch {}
      }

      function renderMyWinsModal() {
        const box = $('myWinsList');
        if (!state.myWins.length) {
          box.innerHTML = '<div class="empty-tip">你暂时还没有中奖记录，下一轮好运降临！</div>';
          return;
        }
        box.innerHTML = state.myWins.map((w, idx) => (
          '<div class="round-item" style="margin-bottom:10px;">' +
            '<div class="round-top">' +
              '<span>' +
                (w.roomName ? '<span class="room-tag" style="margin-right:6px;">' + esc((w.roomBadge || '🎯') + ' ' + w.roomName) + '</span>' : '') +
                '🏆 第 ' + w.roundNo + ' 轮 · ' + esc(w.prizeName) +
              '</span>' +
              '<span style="font-size:11px;color:var(--muted);">' + formatTime(w.wonAt) + '</span>' +
            '</div>' +
            (w.privateReward
              ? '<div class="reward-code">' +
                  '<span>' + esc(w.privateReward) + '</span>' +
                  '<button class="btn btn-primary copy-reward-btn" type="button" data-idx="' + idx + '" style="padding:4px 10px;font-size:12px;flex-shrink:0;">复制</button>' +
                '</div>'
              : '<div style="font-size:12px;color:var(--muted);">本轮为公开实物/人工发奖，请联系房主领取</div>') +
          '</div>'
        )).join('');

        box.querySelectorAll('.copy-reward-btn').forEach((btn) => {
          btn.addEventListener('click', () => {
            const item = state.myWins[Number(btn.dataset.idx)];
            if (!item || !item.privateReward) return;
            navigator.clipboard.writeText(item.privateReward).then(
              () => showToast('✅ 专属奖励已复制到剪贴板'),
              () => showToast('复制失败，请手动选中复制'),
            );
          });
        });
      }

      async function openMyWinsModal(forceFetch) {
        if (forceFetch) await refreshMyWins(false);
        renderMyWinsModal();
        $('winsModal').classList.add('open');
      }

      // ---- SSE Connection (Room-Aware) ----
      function connectSSE(streamRoomKey) {
        if (state.sse) {
          try { state.sse.close(); } catch {}
          state.sse = null;
        }
        const key = streamRoomKey || (state.currentRoom ? state.currentRoom.slug : 'lobby');
        const es = new EventSource('/api/stream?room=' + encodeURIComponent(key));
        state.sse = es;

        function matchesCurrentRoom(payload) {
          if (state.viewMode !== 'ROOM' || !state.currentRoom) return false;
          if (!payload || !payload.roomId || payload.roomId === 'ALL') return true;
          return payload.roomId === state.currentRoom.id;
        }

        es.addEventListener('hello', (e) => {
          const d = JSON.parse(e.data);
          state.clockOffset = (d.serverTime || Date.now()) - Date.now();
          state.presence = {
            onlineCount: d.onlineCount,
            roomOnlineCount: d.roomOnlineCount,
            uniqueLoggedIn: d.uniqueLoggedIn,
          };
          if (d.rooms) mergeRoomsSummary(d.rooms);
          if ($('sseStatusText')) $('sseStatusText').textContent = '⚡ 实时通道已连接';
          renderHeader();
          if (state.viewMode === 'LOBBY') renderLobby();
          else renderRoomSwitcher();
        });
        es.addEventListener('presence', (e) => {
          const d = JSON.parse(e.data);
          state.presence = {
            onlineCount: d.onlineCount,
            roomOnlineCount: d.roomOnlineCount,
            uniqueLoggedIn: d.uniqueLoggedIn,
          };
          $('onlineCount').textContent = String(d.onlineCount || 1);
          if (d.roomCounts && Array.isArray(state.rooms)) {
            state.rooms.forEach((r) => { r.onlineCount = Number(d.roomCounts[r.id] || 0); });
            if (state.viewMode === 'LOBBY') renderLobby();
          }
        });
        es.addEventListener('rooms_update', (e) => {
          const d = JSON.parse(e.data);
          if (d.rooms) {
            mergeRoomsSummary(d.rooms);
            renderHeader();
            if (state.viewMode === 'LOBBY') renderLobby();
            else renderRoomSwitcher();
          }
        });
        es.addEventListener('pool_update', (e) => {
          const d = JSON.parse(e.data);
          if (!matchesCurrentRoom(d)) return;
          state.participants = d.participants || [];
          renderHeader();
          renderParticipants();
          const curInList = (state.rooms || []).find((r) => state.currentRoom && r.id === state.currentRoom.id);
          if (curInList) {
            curInList.participantCount = state.participants.length;
            curInList.joined = state.isJoined;
          }
          renderRoomSwitcher();
          if (!state.activeDraw || state.activeDraw.revealed) {
            if (!$('theaterBody').querySelector('.reveal-wrap')) renderIdleStage();
          }
        });
        es.addEventListener('room_settings', (e) => {
          const d = JSON.parse(e.data);
          if (state.viewMode === 'LOBBY') {
            if (d.settings) state.settings = d.settings;
            renderHeader();
            renderLobby();
            return;
          }
          if (!matchesCurrentRoom(d)) return;
          if (d.room) {
            const prevSig = roomRoleRuleSig(state.currentRoom);
            const prevCap = state.currentRoom ? Math.max(1, Number(state.currentRoom.maxWinsPerCycle) || 1) : 1;
            state.currentRoom = Object.assign({}, state.currentRoom, d.room);
            const nextSig = roomRoleRuleSig(state.currentRoom);
            const nextCap = Math.max(1, Number(state.currentRoom.maxWinsPerCycle) || 1);
            if (state.user && prevSig !== nextSig) {
              state.user.roomRoleError = computeLocalRoleEligibility(state.currentRoom).error;
            }
            if (state.user && prevCap !== nextCap) {
              state.user.roomMaxWinsPerCycle = nextCap;
              state.user.wonThisCycle = Number(state.user.cycleWinCount || 0) >= nextCap;
            }
          }
          state.settings = d.settings || {};
          renderHeader();
          renderRoomSwitcher();
          renderParticipants();
          if (!state.activeDraw || state.activeDraw.revealed) {
            if (!$('theaterBody').querySelector('.reveal-wrap')) renderIdleStage();
          }
        });
        es.addEventListener('user_status_change', (e) => {
          const d = JSON.parse(e.data);
          if (!state.user || d.discordId !== state.user.discordId) return;
          if (d.banned !== undefined) {
            state.user.banned = Boolean(d.banned);
            state.user.eligibilityError = state.user.banned ? '你已被房主限制参与本场活动' : '';
            showToast(state.user.banned ? '⚠️ 你已被房主禁止加入本场抽奖' : '✅ 房主已解除你的参与限制');
          }
          if (d.muted !== undefined) state.user.muted = Boolean(d.muted);
          renderHeader();
          if (state.viewMode === 'ROOM') {
            renderParticipants();
            if (!state.activeDraw || state.activeDraw.revealed) {
              if (!$('theaterBody').querySelector('.reveal-wrap')) renderIdleStage();
            }
          }
        });
        es.addEventListener('chat_message', (e) => {
          const msg = JSON.parse(e.data);
          if (!matchesCurrentRoom(msg)) return;
          if (
            msg.kind === 'SYSTEM' &&
            String(msg.displayName || '').includes('开奖公告') &&
            state.animRaf !== null &&
            state.activeDraw &&
            !state.activeDraw.revealed
          ) {
            state.bufferedRevealChats.push(msg);
            return;
          }
          appendChatMessage(msg);
        });
        es.addEventListener('chat_delete', (e) => {
          const d = JSON.parse(e.data);
          if (!matchesCurrentRoom(d)) return;
          state.messages = state.messages.filter((m) => m.id !== d.id);
          const el = $('chatFeed').querySelector('[data-msg-id="' + CSS.escape(d.id) + '"]');
          if (el) el.remove();
        });
        es.addEventListener('chat_clear', (e) => {
          const d = e.data ? JSON.parse(e.data) : {};
          if (!matchesCurrentRoom(d)) return;
          state.messages = [];
          renderChatAll();
        });
        es.addEventListener('draw_start', (e) => {
          const d = JSON.parse(e.data);
          if (!matchesCurrentRoom(d)) return;
          if (d.serverTime) state.clockOffset = d.serverTime - Date.now();
          state.pendingReveal = null;
          state.bufferedRevealChats = [];
          startDrawAnimation(d.draw);
        });
        es.addEventListener('draw_reveal', (e) => {
          const d = JSON.parse(e.data);
          if (!matchesCurrentRoom(d)) return;
          if (
            state.animRaf !== null &&
            state.activeDraw &&
            state.activeDraw.roundId === d.roundId &&
            !state.activeDraw.revealed &&
            serverNow() < state.activeDraw.revealAt
          ) {
            state.pendingReveal = d;
            return;
          }
          if (d.rounds) state.rounds = d.rounds;
          if (d.participants) state.participants = d.participants;
          if (state.activeDraw && state.activeDraw.roundId === d.roundId) state.activeDraw.revealed = true;
          renderHeader();
          renderParticipants();
          renderRounds();
          if (state.activeDraw && state.activeDraw.roundId === d.roundId && !$('theaterBody').querySelector('.reveal-wrap')) {
            renderRevealStage(state.activeDraw, true);
          }
        });
        es.addEventListener('rounds_reset', (e) => {
          const d = e.data ? JSON.parse(e.data) : {};
          if (!matchesCurrentRoom(d)) return;
          state.rounds = [];
          state.activeDraw = null;
          if (d.roomId === 'ALL') state.myWins = [];
          if (state.user) {
            state.user.wonThisCycle = false;
            state.user.cycleWinCount = 0;
          }
          renderHeader();
          renderParticipants();
          renderRounds();
          renderIdleStage();
        });
        es.onerror = () => {
          if ($('sseStatusText')) $('sseStatusText').textContent = '🔄 实时通道重连中...';
        };
      }

      // ---- Navigation: Lobby <-> Room ----
      async function enterLobby(pushHistory) {
        stopAnimation();
        state.viewMode = 'LOBBY';
        state.currentRoom = null;
        state.activeDraw = null;
        state.pendingReveal = null;
        state.bufferedRevealChats = [];
        $('lobbyView').style.display = 'block';
        $('roomSwitcherWrap').style.display = 'none';
        $('roomLayout').style.display = 'none';
        if (pushHistory) history.pushState({ view: 'LOBBY' }, '', '/');
        const data = await api('/api/rooms');
        state.clockOffset = (data.serverTime || Date.now()) - Date.now();
        state.settings = data.settings || {};
        state.presence = data.presence || { onlineCount: 1, uniqueLoggedIn: 0 };
        state.user = data.user || null;
        state.isHost = Boolean(data.isHost);
        state.rooms = data.rooms || [];
        state.myWins = data.myWins || [];
        renderHeader();
        renderLobby();
        connectSSE('lobby');
      }

      async function enterRoom(slug, pushHistory) {
        stopAnimation();
        state.viewMode = 'ROOM';
        state.pendingReveal = null;
        state.bufferedRevealChats = [];
        $('lobbyView').style.display = 'none';
        $('roomSwitcherWrap').style.display = 'block';
        $('roomLayout').style.display = 'grid';

        const data = await api('/api/room/bootstrap?room=' + encodeURIComponent(slug || ''));
        state.clockOffset = (data.serverTime || Date.now()) - Date.now();
        state.currentRoom = data.room || null;
        state.rooms = data.rooms || [];
        state.settings = data.settings || {};
        state.presence = data.presence || { onlineCount: 1, uniqueLoggedIn: 0 };
        state.user = data.user || null;
        state.isHost = Boolean(data.isHost);
        state.isJoined = Boolean(data.isJoined);
        state.participants = data.participants || [];
        state.messages = data.messages || [];
        state.rounds = data.rounds || [];
        state.myWins = data.myWins || [];
        state.activeDraw = data.activeDraw || null;

        if (pushHistory && state.currentRoom) {
          history.pushState({ view: 'ROOM', room: state.currentRoom.slug }, '', '/?room=' + encodeURIComponent(state.currentRoom.slug));
        }

        renderHeader();
        renderRoomSwitcher();
        renderParticipants();
        renderRounds();
        renderChatAll();

        if (state.activeDraw && !state.activeDraw.revealed && serverNow() < state.activeDraw.revealAt) {
          startDrawAnimation(state.activeDraw);
        } else {
          renderIdleStage();
        }
        connectSSE(state.currentRoom ? state.currentRoom.slug : '');
      }

      // ---- Bootstrap ----
      async function bootstrap() {
        const params = new URLSearchParams(location.search);
        const queryRoom = (params.get('room') || '').trim();
        const targetRoom = INITIAL_ROOM || queryRoom;
        const cleanUrl = targetRoom ? '/?room=' + encodeURIComponent(targetRoom) : '/';
        if (params.get('auth_err')) {
          showToast('❌ ' + params.get('auth_err'));
          history.replaceState(null, '', cleanUrl);
        } else if (params.get('auth_ok')) {
          showToast('✅ Discord 登录成功！');
          history.replaceState(null, '', cleanUrl);
        }

        if (targetRoom) await enterRoom(targetRoom, false);
        else await enterLobby(false);
      }

      window.addEventListener('popstate', () => {
        const params = new URLSearchParams(location.search);
        const qRoom = (params.get('room') || '').trim();
        const slug = location.pathname.startsWith('/r/')
          ? decodeURIComponent(location.pathname.slice(3).split('/')[0])
          : qRoom;
        if (slug) enterRoom(slug, false).catch((err) => showToast('切房失败: ' + err.message));
        else enterLobby(false).catch((err) => showToast('返回大厅失败: ' + err.message));
      });

      $('brandHomeBtn').addEventListener('click', () => {
        if (state.viewMode !== 'LOBBY') {
          enterLobby(true).catch((err) => showToast('返回大厅失败: ' + err.message));
        }
      });

      $('lobbyGrid').addEventListener('click', (e) => {
        const card = e.target.closest('.room-card');
        if (!card) return;
        const slug = card.dataset.roomSlug;
        if (slug) enterRoom(slug, true).catch((err) => showToast('进入房间失败: ' + err.message));
      });

      $('roomSwitcherBar').addEventListener('click', (e) => {
        const back = e.target.closest('[data-action="back-lobby"]');
        if (back) {
          enterLobby(true).catch((err) => showToast('返回大厅失败: ' + err.message));
          return;
        }
        const tab = e.target.closest('.room-tab[data-room-slug]');
        if (!tab) return;
        const slug = tab.dataset.roomSlug;
        if (slug && (!state.currentRoom || state.currentRoom.slug !== slug)) {
          enterRoom(slug, true).catch((err) => showToast('切房失败: ' + err.message));
        }
      });

      // ---- Event Bindings ----
      $('soundToggleBtn').addEventListener('click', () => {
        state.soundOn = !state.soundOn;
        $('soundToggleBtn').textContent = state.soundOn ? '🔊 音效开' : '🔇 音效关';
        $('soundToggleBtn').classList.toggle('btn-active', state.soundOn);
        if (state.soundOn) playTick();
      });

      $('danmakuToggleBtn').addEventListener('click', () => {
        state.danmakuOn = !state.danmakuOn;
        $('danmakuToggleBtn').textContent = state.danmakuOn ? '💬 弹幕开' : '💬 弹幕关';
        $('danmakuToggleBtn').classList.toggle('btn-active', state.danmakuOn);
      });

      $('myWinsBtn').addEventListener('click', () => openMyWinsModal(true));
      $('closeWinsModalBtn').addEventListener('click', () => $('winsModal').classList.remove('open'));
      $('winsModal').addEventListener('click', (e) => {
        if (e.target === $('winsModal')) $('winsModal').classList.remove('open');
      });

      $('chatForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = $('chatInput');
        const val = input.value.trim();
        if (!val) return;
        input.value = '';
        await sendChat(val);
      });

      $('quickBar').querySelectorAll('.quick-chip').forEach((btn) => {
        btn.addEventListener('click', () => {
          ensureAudio();
          sendChat(btn.dataset.quick || '');
        });
      });

      bootstrap().catch((err) => {
        showToast('初始化失败: ' + err.message);
      });
    })();`;
}

module.exports = { renderRoomClientScript };
