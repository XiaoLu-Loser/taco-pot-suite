'use strict';

/**
 * 模块职责：主播控场台前端交互脚本，包含房主鉴权、多房间 CRUD（含身份组门槛与每周期可中奖次数上限）、
 *          SSE 实时奖池/聊天/礼盒包同步、一键填入开奖、成员移出/禁言/禁入黑名单管理及 Discord 配置保存。
 * 依赖关系：无外部或内部模块依赖。
 * 核心导出：{ renderHostClientScript }
 */

function renderHostClientScript() {
  return `    (function () {
      const state = {
        rooms: [],
        activeRoom: null,
        activeRoomId: '',
        roundScope: 'ROOM',
        editingRoomId: '',
        settings: {},
        presence: { onlineCount: 0, roomOnlineCount: 0 },
        participants: [],
        bannedUsers: [],
        messages: [],
        rounds: [],
        pendingPacks: [],
        activePackId: '',
        activeDraw: null,
        selectedMode: 'SLOT',
        secretDirty: false,
        sse: null,
      };

      const $ = (id) => document.getElementById(id);

      function esc(str) {
        return String(str == null ? '' : str)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      }

      function fmtTime(ts) {
        if (!ts) return '';
        const d = new Date(ts);
        const p = (n) => String(n).padStart(2, '0');
        return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
      }

      function showToast(msg) {
        const el = $('toast');
        el.textContent = msg;
        el.classList.add('show');
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.remove('show'), 3000);
      }

      async function api(url, opts) {
        const res = await fetch(url, {
          headers: { 'Content-Type': 'application/json' },
          ...opts,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const err = new Error(data.error || ('请求失败 HTTP ' + res.status));
          err.status = res.status;
          throw err;
        }
        return data;
      }

      function renderRoomsBar() {
        const bar = $('hostRoomsBar');
        if (!bar) return;
        const rooms = state.rooms || [];
        const cur = state.activeRoom || rooms.find((r) => r.id === state.activeRoomId) || rooms[0] || null;
        if (cur) {
          state.activeRoom = cur;
          state.activeRoomId = cur.id;
          const rc = cur.accentColor || '#f59e0b';
          const label = (cur.badge || '🎯') + ' ' + cur.name;
          $('activeRoomPill').textContent = label + (cur.enabled ? '' : '（已隐藏）');
          $('activeRoomPill').style.setProperty('--rc', rc);
          $('drawRoomPill').textContent = label;
          $('drawRoomPill').style.setProperty('--rc', rc);
          $('activeRoomUrlHint').textContent = '直达链接: /?room=' + cur.slug;
          $('openCurrentRoomLink').href = '/?room=' + encodeURIComponent(cur.slug);
          $('openCurrentRoomLink').textContent = '↗ 打开「' + (cur.modelTag || cur.name) + '」房间';
        }
        bar.innerHTML = rooms.map((r) => {
          const isAct = r.id === state.activeRoomId;
          const rc = r.accentColor || '#f59e0b';
          const dotCls = r.isDrawing ? 'drawing' : (r.entryOpen ? 'open' : 'locked');
          const hasRoles =
            (Array.isArray(r.requiredRoleIds) && r.requiredRoleIds.length > 0) ||
            (Array.isArray(r.requiredAllRoleIds) && r.requiredAllRoleIds.length > 0);
          return (
            '<button class="host-room-tab' + (isAct ? ' active' : '') + (r.enabled ? '' : ' disabled-room') + '" type="button" data-room-id="' + esc(r.id) + '" style="--rc:' + esc(rc) + ';">' +
              '<span class="host-room-dot ' + dotCls + '"></span>' +
              '<span>' + esc(r.badge || '🎯') + ' ' + esc(r.name) + '</span>' +
              '<span class="pill">池 ' + (r.participantCount || 0) + '</span>' +
              ((Number(r.maxWinsPerCycle) || 1) > 1 ? '<span class="pill" style="background:rgba(56,189,248,0.22);color:#7dd3fc;" title="本房每周期可中奖次数上限">可抽 ' + Number(r.maxWinsPerCycle) + '次</span>' : '') +
              (hasRoles ? '<span class="pill" style="background:rgba(168,85,247,0.22);color:#e9d5ff;" title="限定身份组：' + esc(r.requiredRoleLabel || [...(r.requiredAllRoleIds || []), ...(r.requiredRoleIds || [])].join(',')) + '">🛡️</span>' : '') +
              (r.isDrawing ? '<span class="pill" style="background:rgba(239,68,68,0.28);color:#fecaca;">开奖中</span>' : '') +
              (!r.enabled ? '<span class="pill">已隐藏</span>' : '') +
            '</button>'
          );
        }).join('');
      }

      function renderStatsAndSwitches() {
        const s = state.settings;
        const cur = state.activeRoom;
        const entryOpen = cur ? Boolean(cur.entryOpen) : s.entry_open === 'true';
        const chatOn = s.chat_enabled === 'true';
        const excl = $('drawExcludePrev').checked;
        const eligible = excl ? state.participants.filter((p) => !p.hasWonBefore).length : state.participants.length;

        $('statOnline').textContent = String(state.presence.onlineCount || 0) + ' / ' + String(state.presence.roomOnlineCount || 0);
        $('statPool').textContent = String(state.participants.length);
        $('statEligible').textContent = String(eligible);
        $('statRounds').textContent = String(cur ? (cur.roundCount || state.rounds.length) : state.rounds.length);
        $('poolListCount').textContent = String(state.participants.length);

        const roomPrefix = cur ? '「' + (cur.modelTag || cur.name) + '」' : '';
        $('liveEntryPill').textContent = roomPrefix + (entryOpen ? '🟢 允许入池' : '🔒 已锁定名单');
        $('toggleEntryBtn').textContent = entryOpen ? '🔒 锁定本房入池' : '🔓 开放本房入池';
        $('toggleChatBtn').textContent = chatOn ? '🔇 全员禁言' : '🔊 恢复聊天';

        const isDrawing = Boolean(cur && cur.isDrawing) || Boolean(state.activeDraw && !state.activeDraw.revealed && Date.now() < state.activeDraw.revealAt);
        $('launchDrawBtn').disabled = isDrawing;
        $('drawStateBadge').textContent = isDrawing ? '🎬 本房开奖动画播放中...' : '待命';

        const maxWins = cur ? Math.max(1, Number(cur.maxWinsPerCycle) || 1) : 1;
        if ($('roomMaxWinsVal')) $('roomMaxWinsVal').textContent = maxWins + ' 次';
        if ($('decRoomMaxWinsBtn')) $('decRoomMaxWinsBtn').disabled = maxWins <= 1;
        if ($('incRoomMaxWinsBtn')) $('incRoomMaxWinsBtn').disabled = maxWins >= 99;
      }

      function renderSettingsForms(callbackUrl) {
        const s = state.settings;
        $('setRoomTitle').value = s.room_title || '';
        $('setRoomSubtitle').value = s.room_subtitle || '';
        $('setAutoJoin').checked = s.auto_join_on_login === 'true';
        $('setDanmaku').checked = s.danmaku_enabled === 'true';
        $('setExcludePrev').checked = true;
        $('drawExcludePrev').checked = true;

        if (callbackUrl) $('callbackUrlPreview').value = callbackUrl;
        $('dcClientId').value = s.discord_client_id || '';
        $('dcPublicUrl').value = s.public_url || '';
        $('dcGuildId').value = s.discord_required_guild_id || '';
        if ($('dcRoleGuildId')) $('dcRoleGuildId').value = s.discord_role_guild_id || '';
        $('dcMinDays').value = s.discord_min_account_age_days || '7';
        $('dcProxyUrl').value = s.discord_proxy_url || '';
        $('dcHostIds').value = s.host_discord_ids || '';

        $('secretSuspectWarn').style.display = s.discord_client_secret_suspect ? 'block' : 'none';
        const secInput = $('dcClientSecret');
        const unlockBtn = $('unlockSecretBtn');
        state.secretDirty = false;
        secInput.value = '';
        if (s.discord_client_secret_set) {
          secInput.disabled = true;
          secInput.placeholder = '已配置（防浏览器误填已锁定，点右侧按钮更换）';
          unlockBtn.style.display = 'inline-flex';
          $('secretStatusHint').textContent = '（✅ 已配置）';
        } else {
          secInput.disabled = false;
          secInput.placeholder = '粘贴 Discord OAuth2 Client Secret';
          unlockBtn.style.display = 'none';
          $('secretStatusHint').textContent = '（⚠️ 未配置）';
        }
      }

      function renderParticipantsList() {
        const box = $('poolManageList');
        if (!state.participants.length) {
          box.innerHTML = '<div class="hint" style="text-align:center;padding:24px 0;">奖池为空，等待观众通过 Discord 登录加入，或点上方「本房加 12 假人」排练。</div>';
          return;
        }
        const curCap = state.activeRoom ? Math.max(1, Number(state.activeRoom.maxWinsPerCycle) || 1) : 1;
        box.innerHTML = state.participants.map((p, idx) => {
          const joinedText = p.joinedAt ? ' · 入池 ' + fmtTime(p.joinedAt) : '';
          const winCnt = Number(p.cycleWinCount || 0);
          const winPill = p.hasWonBefore
            ? '<span class="pill pill-win">🏆 已中满</span>'
            : (winCnt > 0 ? '<span class="pill pill-win">🏆 ' + winCnt + '/' + curCap + '</span>' : '');
          return (
            '<div class="list-item">' +
              '<div class="user-cell">' +
                '<img src="' + esc(p.avatar) + '" alt="" />' +
                '<div style="min-width:0;">' +
                  '<div class="truncate" style="font-size:13px;font-weight:700;">#' + (idx + 1) + ' ' + esc(p.displayName) + '</div>' +
                  '<div class="hint mono" style="font-size:11px;">' + esc(p.discordId) + esc(joinedText) + '</div>' +
                '</div>' +
              '</div>' +
              '<div class="row">' +
                winPill +
                (p.muted ? '<span class="pill pill-mute">禁言中</span>' : '') +
                '<button class="btn btn-sm mute-user-btn" type="button" data-uid="' + esc(p.discordId) + '" data-muted="' + (p.muted ? '1' : '0') + '">' + (p.muted ? '解禁' : '禁言') + '</button>' +
                '<button class="btn btn-sm kick-user-btn" type="button" data-uid="' + esc(p.discordId) + '">移出</button>' +
                '<button class="btn btn-red btn-sm ban-user-btn" type="button" data-uid="' + esc(p.discordId) + '" data-name="' + esc(p.displayName) + '">🚫 禁入</button>' +
              '</div>' +
            '</div>'
          );
        }).join('');
      }

      function renderBannedList() {
        const box = $('banManageList');
        const list = state.bannedUsers || [];
        $('banListCount').textContent = String(list.length);
        if (!list.length) {
          box.innerHTML = '<div class="hint" style="text-align:center;padding:14px 0;">暂无禁止加入的黑名单成员</div>';
          return;
        }
        box.innerHTML = list.map((u) => (
          '<div class="list-item">' +
            '<div class="user-cell">' +
              '<img src="' + esc(u.avatar) + '" alt="" />' +
              '<div style="min-width:0;">' +
                '<div class="truncate" style="font-size:13px;font-weight:700;">' + esc(u.displayName) + '</div>' +
                '<div class="hint mono" style="font-size:11px;">' + esc(u.discordId) + '</div>' +
              '</div>' +
            '</div>' +
            '<button class="btn btn-green btn-sm unban-user-btn" type="button" data-uid="' + esc(u.discordId) + '">解除禁止</button>' +
          '</div>'
        )).join('');
      }

      function renderChatList() {
        const box = $('chatManageList');
        if (!state.messages.length) {
          box.innerHTML = '<div class="hint" style="text-align:center;padding:24px 0;">暂无聊天消息</div>';
          return;
        }
        box.innerHTML = [...state.messages].reverse().map((m) => (
          '<div class="list-item">' +
            '<div style="min-width:0;flex:1;">' +
              '<div style="font-size:12px;font-weight:700;color:' + (m.kind === 'HOST' ? '#fde68a' : m.kind === 'SYSTEM' ? '#7dd3fc' : '#e2e8f0') + ';">' + esc(m.displayName) + '</div>' +
              '<div style="font-size:13px;word-break:break-word;margin-top:2px;">' + esc(m.content) + '</div>' +
            '</div>' +
            '<div class="row">' +
              (m.kind === 'USER' && m.discordId ? '<button class="btn btn-red btn-sm ban-chat-user-btn" type="button" data-uid="' + esc(m.discordId) + '" data-name="' + esc(m.displayName) + '">🚫 禁入</button>' : '') +
              '<button class="btn btn-red btn-sm del-msg-btn" type="button" data-mid="' + esc(m.id) + '">删</button>' +
            '</div>' +
          '</div>'
        )).join('');
      }

      function renderRoundsAudit() {
        const box = $('roundsAuditList');
        if (!state.rounds.length) {
          box.innerHTML = '<div class="hint" style="text-align:center;padding:20px 0;">还没有开奖记录</div>';
          return;
        }
        box.innerHTML = state.rounds.map((r) => {
          const rows = (r.winners || []).map((w) => (
            '<div style="margin-top:6px;padding:6px 10px;border-radius:8px;background:rgba(0,0,0,0.28);display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12.5px;">' +
              '<span>🏆 <strong>' + esc(w.displayName) + '</strong> <span class="hint">(' + esc(w.discordId) + ')</span></span>' +
              (w.privateReward ? '<span class="mono" style="color:#fde68a;">🎁 ' + esc(w.privateReward) + '</span>' : '<span class="hint">无私密Key（公开中奖）</span>') +
            '</div>'
          )).join('');
          const roomTagHtml = r.roomName
            ? '<span class="pill" style="margin-right:6px;">' + esc((r.roomBadge || '🎯') + ' ' + r.roomName) + '</span>'
            : '';
          return (
            '<div class="list-item" style="display:block;">' +
              '<div class="row" style="justify-content:space-between;">' +
                '<strong>' + roomTagHtml + '第 ' + r.roundNo + ' 轮 · ' + esc(r.prizeName) + '</strong>' +
                '<span class="hint">' + (r.animationMode === 'SPOTLIGHT' ? '🔦 聚光灯' : r.animationMode === 'ZHAJINHUA' ? '🃏 炸金花' : '🎰 老虎机') + ' · 池 ' + r.poolCount + ' 人 · 抽 ' + r.winnerCount + ' 人</span>' +
              '</div>' +
              rows +
            '</div>'
          );
        }).join('');
      }

      function renderPendingPacks() {
        const wrap = $('pendingPacksWrap');
        const list = $('pendingPacksList');
        const packs = state.pendingPacks || [];
        $('pendingPacksCount').textContent = packs.length + ' 个';
        if (!packs.length) {
          wrap.style.display = 'none';
          return;
        }
        wrap.style.display = 'block';
        const roomMap = new Map((state.rooms || []).map((r) => [r.id, r]));
        list.innerHTML = packs.map((p, idx) => {
          const targetRoom = p.roomId ? roomMap.get(p.roomId) : null;
          const roomTag = targetRoom
            ? '<span class="pill" style="margin-left:4px;border:1px solid rgba(56,189,248,0.45);color:#7dd3fc;">' + esc((targetRoom.badge || '🎯') + ' ' + (targetRoom.modelTag || targetRoom.name)) + '</span>'
            : '';
          return (
            '<div class="list-item" style="padding:8px 10px;">' +
              '<div style="min-width:0;flex:1;">' +
                '<div class="truncate" style="font-size:13px;font-weight:700;color:#e0f2fe;">🎁 ' + esc(p.prizeName) + ' <span class="pill" style="margin-left:4px;">' + (p.rewards ? p.rewards.length : 0) + ' 把 Key</span>' + roomTag + '</div>' +
                (p.prizeDesc ? '<div class="hint truncate">' + esc(p.prizeDesc) + '</div>' : '') +
              '</div>' +
              '<div class="row">' +
                '<button class="btn btn-green btn-sm use-pack-btn" type="button" data-idx="' + idx + '">一键填入</button>' +
                '<button class="btn btn-red btn-sm del-pack-btn" type="button" data-pid="' + esc(p.id) + '">删</button>' +
              '</div>' +
            '</div>'
          );
        }).join('');
      }

      async function loadState(targetRoomId) {
        const rid = targetRoomId !== undefined ? targetRoomId : state.activeRoomId;
        const qs = '?roundScope=' + encodeURIComponent(state.roundScope) + (rid ? '&room=' + encodeURIComponent(rid) : '');
        const data = await api('/api/host/state' + qs);
        state.rooms = data.rooms || [];
        state.activeRoom = data.activeRoom || state.rooms[0] || null;
        state.activeRoomId = state.activeRoom ? state.activeRoom.id : '';
        state.settings = data.settings || {};
        state.presence = data.presence || { onlineCount: 0, roomOnlineCount: 0 };
        state.participants = data.participants || [];
        state.bannedUsers = data.bannedUsers || [];
        state.messages = data.messages || [];
        state.rounds = data.rounds || [];
        state.pendingPacks = data.pendingPacks || [];
        state.activeDraw = data.activeDraw || null;

        $('loginView').style.display = 'none';
        $('appView').style.display = 'block';
        renderRoomsBar();
        renderSettingsForms(data.callbackUrl);
        renderStatsAndSwitches();
        renderPendingPacks();
        renderParticipantsList();
        renderBannedList();
        renderChatList();
        renderRoundsAudit();
        connectSSE();
      }

      function connectSSE() {
        if (state.sse) return;
        const es = new EventSource('/api/stream?room=*');
        state.sse = es;
        es.addEventListener('presence', (e) => {
          const d = JSON.parse(e.data);
          state.presence = {
            onlineCount: d.onlineCount || 0,
            roomOnlineCount: (d.roomCounts && state.activeRoomId) ? (d.roomCounts[state.activeRoomId] || 0) : (d.roomOnlineCount || 0),
          };
          renderStatsAndSwitches();
        });
        es.addEventListener('rooms_update', (e) => {
          const d = JSON.parse(e.data);
          if (Array.isArray(d.rooms)) {
            state.rooms = d.rooms;
            state.activeRoom = state.rooms.find((r) => r.id === state.activeRoomId) || state.activeRoom;
            renderRoomsBar();
            renderStatsAndSwitches();
          }
        });
        es.addEventListener('pool_update', (e) => {
          const d = e.data ? JSON.parse(e.data) : {};
          if (!d.roomId || d.roomId === state.activeRoomId) {
            if (Array.isArray(d.participants)) {
              state.participants = d.participants;
              renderStatsAndSwitches();
              renderParticipantsList();
            } else {
              loadState(state.activeRoomId).catch(() => {});
            }
          }
        });
        es.addEventListener('chat_message', (e) => {
          const m = JSON.parse(e.data);
          if (m.roomId && state.activeRoomId && m.roomId !== state.activeRoomId) return;
          state.messages.push(m);
          if (state.messages.length > 150) state.messages.shift();
          renderChatList();
        });
        es.addEventListener('chat_delete', (e) => {
          const d = JSON.parse(e.data);
          if (d.roomId && state.activeRoomId && d.roomId !== state.activeRoomId) return;
          state.messages = state.messages.filter((m) => m.id !== d.id);
          renderChatList();
        });
        es.addEventListener('chat_clear', (e) => {
          const d = e.data ? JSON.parse(e.data) : {};
          if (d.roomId && d.roomId !== 'ALL' && state.activeRoomId && d.roomId !== state.activeRoomId) return;
          state.messages = [];
          renderChatList();
        });
        es.addEventListener('host_packs_update', (e) => {
          const d = JSON.parse(e.data);
          state.pendingPacks = d.packs || [];
          renderPendingPacks();
          showToast('📦 收到小锅饭新推送的待开奖奖品包！');
        });
        es.addEventListener('draw_reveal', (e) => {
          const d = e.data ? JSON.parse(e.data) : {};
          if (!d.roomId || d.roomId === state.activeRoomId || state.roundScope === 'ALL') {
            loadState(state.activeRoomId).catch(() => {});
          }
        });
      }

      // ---- Event Bindings ----
      $('loginForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/host/login', {
            method: 'POST',
            body: JSON.stringify({ password: $('hostPwdInput').value }),
          });
          await loadState();
          showToast('✅ 已登录房主控场台');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      });

      $('logoutBtn').addEventListener('click', async () => {
        await api('/api/host/logout', { method: 'POST', body: '{}' }).catch(() => {});
        location.reload();
      });

      document.querySelectorAll('.mode-opt').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedMode = btn.dataset.mode || 'SLOT';
          document.querySelectorAll('.mode-opt').forEach((b) => b.classList.toggle('active', b === btn));
        });
      });

      $('drawExcludePrev').addEventListener('change', renderStatsAndSwitches);

      // ---- Multi-Room Switcher & CRUD Modal ----
      $('hostRoomsBar').addEventListener('click', (e) => {
        const tab = e.target.closest('.host-room-tab');
        if (!tab) return;
        const rid = tab.dataset.roomId;
        if (rid && rid !== state.activeRoomId) {
          loadState(rid).then(() => {
            showToast('已切换到房间：' + (state.activeRoom ? state.activeRoom.name : rid));
          }).catch((err) => showToast('❌ 切换房间失败：' + err.message));
        }
      });

      function openRoomModal(roomToEdit) {
        state.editingRoomId = roomToEdit ? roomToEdit.id : '';
        $('roomModalTitle').textContent = roomToEdit ? ('✏️ 编辑房间：' + roomToEdit.name) : '➕ 新建模型奖池房间';
        $('rmName').value = roomToEdit ? roomToEdit.name : '';
        $('rmModelTag').value = roomToEdit ? (roomToEdit.modelTag || '') : '';
        $('rmSlug').value = roomToEdit ? roomToEdit.slug : '';
        $('rmSlug').disabled = Boolean(roomToEdit);
        $('rmBadge').value = roomToEdit ? (roomToEdit.badge || '🎯') : '🎯';
        $('rmSortOrder').value = String(roomToEdit ? (roomToEdit.sortOrder ?? 10) : (state.rooms.length + 1) * 10);
        $('rmAccentColor').value = roomToEdit ? (roomToEdit.accentColor || '#f59e0b') : '#f59e0b';
        $('rmDesc').value = roomToEdit ? (roomToEdit.description || '') : '';
        $('rmAnn').value = roomToEdit ? (roomToEdit.announcement || '') : '';
        $('rmRequiredRoleIds').value = roomToEdit && Array.isArray(roomToEdit.requiredRoleIds) ? roomToEdit.requiredRoleIds.join(',') : '';
        $('rmRequiredAllRoleIds').value = roomToEdit && Array.isArray(roomToEdit.requiredAllRoleIds) ? roomToEdit.requiredAllRoleIds.join(',') : '';
        $('rmRequiredRoleLabel').value = roomToEdit ? (roomToEdit.requiredRoleLabel || '') : '';
        $('rmMaxWinsPerCycle').value = String(roomToEdit ? Math.max(1, Number(roomToEdit.maxWinsPerCycle) || 1) : 1);
        $('rmEntryOpen').checked = roomToEdit ? Boolean(roomToEdit.entryOpen) : true;
        $('rmEnabled').checked = roomToEdit ? Boolean(roomToEdit.enabled) : true;
        $('deleteRoomBtn').style.display = roomToEdit ? 'inline-flex' : 'none';
        $('roomModal').classList.add('open');
      }

      function closeRoomModal() { $('roomModal').classList.remove('open'); }
      $('createRoomBtn').addEventListener('click', () => openRoomModal(null));
      $('editCurrentRoomBtn').addEventListener('click', () => { if (state.activeRoom) openRoomModal(state.activeRoom); });
      $('closeRoomModalBtn').addEventListener('click', closeRoomModal);
      $('cancelRoomModalBtn').addEventListener('click', closeRoomModal);
      $('roomModal').addEventListener('click', (e) => { if (e.target === $('roomModal')) closeRoomModal(); });
      $('rmColorSwatches').addEventListener('click', (e) => {
        const sw = e.target.closest('.color-swatch');
        if (sw) $('rmAccentColor').value = sw.dataset.color || '#f59e0b';
      });

      $('roomForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
          name: $('rmName').value.trim(),
          modelTag: $('rmModelTag').value.trim(),
          slug: $('rmSlug').value.trim(),
          badge: $('rmBadge').value.trim() || '🎯',
          sortOrder: Number($('rmSortOrder').value) || 0,
          accentColor: $('rmAccentColor').value.trim() || '#f59e0b',
          description: $('rmDesc').value.trim(),
          announcement: $('rmAnn').value.trim(),
          requiredRoleIds: $('rmRequiredRoleIds').value.trim(),
          requiredAllRoleIds: $('rmRequiredAllRoleIds').value.trim(),
          requiredRoleLabel: $('rmRequiredRoleLabel').value.trim(),
          maxWinsPerCycle: Math.max(1, Math.min(99, Number($('rmMaxWinsPerCycle').value) || 1)),
          entryOpen: $('rmEntryOpen').checked,
          enabled: $('rmEnabled').checked,
        };
        try {
          if (state.editingRoomId) {
            const r = await api('/api/host/rooms/' + encodeURIComponent(state.editingRoomId), { method: 'PUT', body: JSON.stringify(payload) });
            closeRoomModal();
            await loadState(r.room.id);
            showToast('✅ 已更新房间「' + r.room.name + '」');
          } else {
            const r = await api('/api/host/rooms', { method: 'POST', body: JSON.stringify(payload) });
            closeRoomModal();
            await loadState(r.room.id);
            showToast('✅ 已创建新房间「' + r.room.name + '」');
          }
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      });

      $('deleteRoomBtn').addEventListener('click', async () => {
        if (!state.editingRoomId) return;
        if (!confirm('确定永久删除该奖池房间及其本房池内排队数据吗？（历史轮次记录仍保留）')) return;
        try {
          const r = await api('/api/host/rooms/' + encodeURIComponent(state.editingRoomId), { method: 'DELETE' });
          closeRoomModal();
          const nextId = r.rooms && r.rooms[0] ? r.rooms[0].id : '';
          await loadState(nextId);
          showToast('🗑️ 已删除该房间');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      });

      $('drawForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('launchDrawBtn');
        btn.disabled = true;
        try {
          const res = await api('/api/host/draw', {
            method: 'POST',
            body: JSON.stringify({
              roomId: state.activeRoomId,
              prizeName: $('prizeName').value.trim(),
              prizeDesc: $('prizeDesc').value.trim(),
              winnerCount: Number($('winnerCount').value) || 1,
              animationMode: state.selectedMode,
              countdownMs: Number($('countdownMs').value) || 0,
              animDurationMs: Number($('animDurationMs').value) || 7000,
              excludePreviousWinners: $('drawExcludePrev').checked,
              privateRewards: $('privateRewards').value,
              consumePackId: state.activePackId || '',
            }),
          });
          $('drawStateBadge').textContent = '🎬 第 ' + res.draw.roundNo + ' 轮开奖动画播放中...';
          showToast('🚀 已向「' + (state.activeRoom ? state.activeRoom.name : '当前房间') + '」全员推送开奖动画！');
          $('privateRewards').value = '';
          state.activePackId = '';
          const wait = Math.max(1000, res.draw.revealAt - Date.now() + 300);
          setTimeout(() => {
            btn.disabled = false;
            $('drawStateBadge').textContent = '待命';
          }, wait);
        } catch (err) {
          btn.disabled = false;
          showToast('❌ ' + err.message);
        }
      });

      $('toggleEntryBtn').addEventListener('click', async () => {
        if (!state.activeRoom) return;
        const nextOpen = !state.activeRoom.entryOpen;
        try {
          const r = await api('/api/host/rooms/' + encodeURIComponent(state.activeRoom.id), {
            method: 'PUT',
            body: JSON.stringify({ entryOpen: nextOpen }),
          });
          state.rooms = r.rooms || state.rooms;
          state.activeRoom = state.rooms.find((x) => x.id === state.activeRoomId) || r.room;
          renderRoomsBar();
          renderStatsAndSwitches();
          showToast(nextOpen ? '🔓 已开放「' + state.activeRoom.name + '」入池' : '🔒 已锁定「' + state.activeRoom.name + '」名单');
        } catch (err) { showToast('❌ ' + err.message); }
      });

      $('toggleChatBtn').addEventListener('click', async () => {
        const next = state.settings.chat_enabled === 'true' ? 'false' : 'true';
        try {
          const r = await api('/api/host/settings', { method: 'PUT', body: JSON.stringify({ chat_enabled: next }) });
          state.settings = r.settings;
          renderStatsAndSwitches();
          showToast(next === 'true' ? '🔊 已恢复聊天室发言' : '🔇 已开启全员禁言');
        } catch (err) { showToast('❌ ' + err.message); }
      });

      $('addMockBtn').addEventListener('click', async () => {
        try {
          const r = await api('/api/host/participants/mock', {
            method: 'POST',
            body: JSON.stringify({ roomId: state.activeRoomId, count: 12 }),
          });
          state.participants = r.participants || state.participants;
          renderStatsAndSwitches();
          renderParticipantsList();
          showToast('🧪 已向「' + (state.activeRoom ? state.activeRoom.name : '当前房间') + '」注入 ' + r.added + ' 位测试成员！');
        } catch (err) { showToast('❌ ' + err.message); }
      });

      $('announceForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const content = $('announceInput').value.trim();
        if (!content) return;
        try {
          await api('/api/host/announce', {
            method: 'POST',
            body: JSON.stringify({
              roomId: state.activeRoomId,
              content,
              updateBanner: $('announceUpdateBanner').checked,
              asSystem: $('announceAsSystem').checked,
            }),
          });
          $('announceInput').value = '';
          showToast('📢 广播已推送到「' + (state.activeRoom ? state.activeRoom.name : '当前房间') + '」');
        } catch (err) { showToast('❌ ' + err.message); }
      });

      $('roomSettingsForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const r = await api('/api/host/settings', {
            method: 'PUT',
            body: JSON.stringify({
              room_title: $('setRoomTitle').value.trim(),
              room_subtitle: $('setRoomSubtitle').value.trim(),
              auto_join_on_login: $('setAutoJoin').checked ? 'true' : 'false',
              danmaku_enabled: $('setDanmaku').checked ? 'true' : 'false',
              exclude_previous_winners: $('setExcludePrev').checked ? 'true' : 'false',
            }),
          });
          state.settings = r.settings;
          renderStatsAndSwitches();
          showToast('✅ 房间设置已保存并实时同步');
        } catch (err) { showToast('❌ ' + err.message); }
      });

      $('pendingPacksList').addEventListener('click', async (e) => {
        const useBtn = e.target.closest('.use-pack-btn');
        if (useBtn) {
          const pack = state.pendingPacks[Number(useBtn.dataset.idx)];
          if (!pack) return;
          let switchedNote = '';
          if (pack.roomId && pack.roomId !== state.activeRoomId && (state.rooms || []).some((r) => r.id === pack.roomId)) {
            await loadState(pack.roomId).catch(() => {});
            switchedNote = '（已自动切换至「' + (state.activeRoom ? state.activeRoom.name : pack.roomId) + '」）';
          }
          $('prizeName').value = pack.prizeName || '';
          $('prizeDesc').value = pack.prizeDesc || '';
          $('winnerCount').value = String(Math.max(1, (pack.rewards || []).length));
          $('privateRewards').value = (pack.rewards || []).join('\\n');
          state.activePackId = pack.id;
          showToast('✅ 已一键填入「' + pack.prizeName + '」（' + (pack.rewards || []).length + ' 把 Key）' + switchedNote);
          return;
        }
        const delBtn = e.target.closest('.del-pack-btn');
        if (delBtn) {
          const pid = delBtn.dataset.pid;
          try {
            const r = await api('/api/host/pending-packs/' + encodeURIComponent(pid), { method: 'DELETE' });
            state.pendingPacks = r.packs || [];
            if (state.activePackId === pid) state.activePackId = '';
            renderPendingPacks();
          } catch (err) {
            showToast('❌ ' + err.message);
          }
        }
      });

      $('poolManageList').addEventListener('click', async (e) => {
        const banBtn = e.target.closest('.ban-user-btn');
        if (banBtn) {
          const uid = banBtn.dataset.uid;
          const uname = banBtn.dataset.name || uid;
          if (!confirm('确定禁止「' + uname + '」加入本场抽奖吗？（会立即移出奖池并禁言）')) return;
          try {
            const r = await api('/api/host/users/' + encodeURIComponent(uid), {
              method: 'PUT',
              body: JSON.stringify({ roomId: state.activeRoomId, banned: true }),
            });
            state.bannedUsers = r.bannedUsers || state.bannedUsers;
            state.participants = r.participants || state.participants;
            renderStatsAndSwitches();
            renderParticipantsList();
            renderBannedList();
            showToast('🚫 已禁止「' + uname + '」加入抽奖');
          } catch (err) {
            showToast('❌ ' + err.message);
          }
          return;
        }
        const kickBtn = e.target.closest('.kick-user-btn');
        if (kickBtn) {
          const uid = kickBtn.dataset.uid;
          try {
            const r = await api('/api/host/participants/' + encodeURIComponent(uid) + '?room=' + encodeURIComponent(state.activeRoomId), { method: 'DELETE' });
            state.participants = r.participants || state.participants;
            renderStatsAndSwitches();
            renderParticipantsList();
          } catch (err) {
            showToast(err.message);
          }
          return;
        }
        const muteBtn = e.target.closest('.mute-user-btn');
        if (muteBtn) {
          const uid = muteBtn.dataset.uid;
          const nextMuted = muteBtn.dataset.muted !== '1';
          try {
            const r = await api('/api/host/users/' + encodeURIComponent(uid), {
              method: 'PUT',
              body: JSON.stringify({ roomId: state.activeRoomId, muted: nextMuted }),
            });
            state.participants = r.participants || state.participants;
            renderParticipantsList();
          } catch (err) {
            showToast(err.message);
          }
        }
      });

      $('banAddForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const rawId = $('banDiscordIdInput').value.trim();
        const remark = $('banRemarkInput').value.trim();
        if (!rawId) return;
        try {
          const r = await api('/api/host/bans', {
            method: 'POST',
            body: JSON.stringify({ roomId: state.activeRoomId, discordId: rawId, displayName: remark }),
          });
          state.bannedUsers = r.bannedUsers || [];
          state.participants = r.participants || state.participants;
          $('banDiscordIdInput').value = '';
          $('banRemarkInput').value = '';
          renderStatsAndSwitches();
          renderParticipantsList();
          renderBannedList();
          showToast('🚫 已将 ' + r.count + ' 个账号加入禁止加入黑名单');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      });

      $('banManageList').addEventListener('click', async (e) => {
        const btn = e.target.closest('.unban-user-btn');
        if (!btn) return;
        const uid = btn.dataset.uid;
        try {
          const r = await api('/api/host/bans/' + encodeURIComponent(uid), { method: 'DELETE' });
          state.bannedUsers = r.bannedUsers || [];
          renderBannedList();
          showToast('✅ 已解除该账号的禁止加入限制');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      });

      $('chatManageList').addEventListener('click', async (e) => {
        const banBtn = e.target.closest('.ban-chat-user-btn');
        if (banBtn) {
          const uid = banBtn.dataset.uid;
          const uname = banBtn.dataset.name || uid;
          if (!confirm('确定禁止「' + uname + '」加入本场抽奖吗？')) return;
          try {
            const r = await api('/api/host/users/' + encodeURIComponent(uid), {
              method: 'PUT',
              body: JSON.stringify({ roomId: state.activeRoomId, banned: true }),
            });
            state.bannedUsers = r.bannedUsers || state.bannedUsers;
            state.participants = r.participants || state.participants;
            renderStatsAndSwitches();
            renderParticipantsList();
            renderBannedList();
            showToast('🚫 已禁止「' + uname + '」加入抽奖');
          } catch (err) {
            showToast('❌ ' + err.message);
          }
          return;
        }
        const btn = e.target.closest('.del-msg-btn');
        if (!btn) return;
        await api('/api/host/chat/' + encodeURIComponent(btn.dataset.mid), { method: 'DELETE' }).catch((err) => showToast(err.message));
      });

      $('clearPoolBtn').addEventListener('click', async () => {
        const rName = state.activeRoom ? state.activeRoom.name : '当前房间';
        if (!confirm('确定要清空「' + rName + '」抽奖池所有成员吗？')) return;
        await api('/api/host/participants/clear', { method: 'POST', body: JSON.stringify({ roomId: state.activeRoomId }) }).catch((err) => showToast(err.message));
        showToast('已清空「' + rName + '」奖池');
      });

      $('clearChatBtn').addEventListener('click', async () => {
        const rName = state.activeRoom ? state.activeRoom.name : '当前房间';
        if (!confirm('确定清空「' + rName + '」全部聊天记录吗？')) return;
        await api('/api/host/chat/clear', { method: 'POST', body: JSON.stringify({ roomId: state.activeRoomId }) }).catch((err) => showToast(err.message));
        showToast('已清空「' + rName + '」聊天记录');
      });

      async function adjustActiveRoomMaxWins(delta) {
        if (!state.activeRoom) return;
        const curVal = Math.max(1, Number(state.activeRoom.maxWinsPerCycle) || 1);
        const nextVal = Math.max(1, Math.min(99, curVal + delta));
        if (nextVal === curVal) return;
        try {
          const r = await api('/api/host/rooms/' + encodeURIComponent(state.activeRoom.id), {
            method: 'PUT',
            body: JSON.stringify({ maxWinsPerCycle: nextVal }),
          });
          await loadState(r.room.id);
          showToast(
            '🎟 「' + r.room.name + '」本周期可中奖次数上限已调至 ' + nextVal + ' 次' +
            (nextVal > curVal ? '（已中过奖的成员现可重新入池）' : ''),
          );
        } catch (err) {
          showToast('❌ 调整失败：' + err.message);
        }
      }

      $('incRoomMaxWinsBtn').addEventListener('click', () => adjustActiveRoomMaxWins(1));
      $('decRoomMaxWinsBtn').addEventListener('click', () => adjustActiveRoomMaxWins(-1));

      $('roundsScopeRoomBtn').addEventListener('click', () => {
        state.roundScope = 'ROOM';
        $('roundsScopeRoomBtn').classList.add('active-tab');
        $('roundsScopeAllBtn').classList.remove('active-tab');
        loadState(state.activeRoomId).catch(() => {});
      });

      $('roundsScopeAllBtn').addEventListener('click', () => {
        state.roundScope = 'ALL';
        $('roundsScopeAllBtn').classList.add('active-tab');
        $('roundsScopeRoomBtn').classList.remove('active-tab');
        loadState(state.activeRoomId).catch(() => {});
      });

      $('resetRoomRoundsBtn').addEventListener('click', async () => {
        const rName = state.activeRoom ? state.activeRoom.name : '当前房间';
        if (!confirm('确定仅重置「' + rName + '」的历史开奖轮次与中奖记录吗？')) return;
        await api('/api/host/rounds/reset', { method: 'POST', body: JSON.stringify({ roomId: state.activeRoomId }) }).catch((err) => showToast(err.message));
        await loadState(state.activeRoomId).catch(() => {});
        showToast('已重置「' + rName + '」开奖记录');
      });

      $('resetRoundsBtn').addEventListener('click', async () => {
        if (!confirm('确定重置【全部房间】的所有历史开奖轮次与中奖记录吗？')) return;
        await api('/api/host/rounds/reset', { method: 'POST', body: JSON.stringify({ roomId: 'ALL' }) }).catch((err) => showToast(err.message));
        await loadState(state.activeRoomId).catch(() => {});
        showToast('已重置全部房间开奖记录');
      });

      $('unlockSecretBtn').addEventListener('click', () => {
        const input = $('dcClientSecret');
        input.disabled = false;
        input.value = '';
        input.focus();
        state.secretDirty = false;
      });
      $('dcClientSecret').addEventListener('input', (e) => {
        if (e.isTrusted) state.secretDirty = true;
      });

      $('copyCallbackBtn').addEventListener('click', () => {
        navigator.clipboard.writeText($('callbackUrlPreview').value).then(
          () => showToast('✅ 回调地址已复制'),
          () => showToast('请手动复制'),
        );
      });

      $('discordForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
          discord_client_id: $('dcClientId').value.trim(),
          public_url: $('dcPublicUrl').value.trim(),
          discord_required_guild_id: $('dcGuildId').value.trim(),
          discord_role_guild_id: $('dcRoleGuildId') ? $('dcRoleGuildId').value.trim() : '',
          discord_min_account_age_days: $('dcMinDays').value.trim() || '0',
          discord_proxy_url: $('dcProxyUrl').value.trim(),
          host_discord_ids: $('dcHostIds').value.trim(),
        };
        const secVal = $('dcClientSecret').value.trim();
        if (!$('dcClientSecret').disabled && state.secretDirty && secVal) {
          payload.discord_client_secret = secVal;
        }
        try {
          const r = await api('/api/host/settings', { method: 'PUT', body: JSON.stringify(payload) });
          state.settings = r.settings;
          renderSettingsForms();
          showToast('✅ Discord 配置已保存');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      });

      $('testDiscordBtn').addEventListener('click', async () => {
        const out = $('discordTestResult');
        out.textContent = '测试中...';
        try {
          const r = await api('/api/host/discord/test', {
            method: 'POST',
            body: JSON.stringify({ proxyUrl: $('dcProxyUrl').value.trim() }),
          });
          out.textContent = '✅ 连接成功（延迟 ' + r.latencyMs + ' ms）';
        } catch (err) {
          out.textContent = '❌ ' + err.message;
        }
      });

      $('pwdForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/host/password', {
            method: 'POST',
            body: JSON.stringify({
              oldPassword: $('oldPwd').value,
              newPassword: $('newPwd').value,
            }),
          });
          $('oldPwd').value = '';
          $('newPwd').value = '';
          showToast('✅ 房主密码已修改');
        } catch (err) {
          showToast('❌ ' + err.message);
        }
      });

      loadState().catch(() => {
        $('loginView').style.display = 'grid';
        $('appView').style.display = 'none';
      });
    })();`;
}

module.exports = { renderHostClientScript };
