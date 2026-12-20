'use strict';

/**
 * 模块职责：观众大厅前端动画与特效脚本片段，包含 WebAudio 零文件合成音效、Canvas 礼花特效、
 *          舞台飘屏弹幕，以及三套全员同步开奖动画引擎（霓虹老虎机/多轨矩阵、聚光灯、炸金花比牌）。
 * 依赖关系：作为内联脚本片段嵌入 ./clientScript 的统一 IIFE 作用域，复用 state、$、serverNow、esc 等符号。
 * 核心导出：{ renderRoomAnimationsScript }
 */

function renderRoomAnimationsScript() {
  return `
      // ---- WebAudio Synthesizer (Zero External Audio Files) ----
      function ensureAudio() {
        if (!state.soundOn) return null;
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        if (!state.audioCtx) state.audioCtx = new AC();
        if (state.audioCtx.state === 'suspended') {
          state.audioCtx.resume().catch(() => {});
        }
        return state.audioCtx;
      }

      function playTone(freq, dur, type, vol) {
        const ctx = ensureAudio();
        if (!ctx) return;
        try {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = type || 'sine';
          osc.frequency.setValueAtTime(freq, ctx.currentTime);
          gain.gain.setValueAtTime(vol || 0.08, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + dur);
        } catch {}
      }

      function playTick() {
        playTone(760 + Math.random() * 140, 0.045, 'triangle', 0.06);
      }

      function playCountdownBeep(n) {
        const map = { 3: 440, 2: 523.25, 1: 659.25, 0: 880 };
        playTone(map[n] || 520, n === 0 ? 0.28 : 0.16, 'sine', 0.1);
      }

      function playWinFanfare() {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((f, idx) => {
          setTimeout(() => playTone(f, 0.42, 'triangle', 0.11), idx * 110);
        });
      }

      // ---- Confetti Canvas ----
      function fireConfetti() {
        const canvas = $('confettiCanvas');
        const ctx = canvas.getContext('2d');
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
        const colors = ['#f59e0b', '#ef4444', '#38bdf8', '#22c55e', '#f472b6', '#fde047'];
        const particles = [];
        for (let i = 0; i < 140; i++) {
          particles.push({
            x: canvas.width * (0.2 + Math.random() * 0.6),
            y: canvas.height * 0.35,
            vx: (Math.random() - 0.5) * 14,
            vy: -Math.random() * 13 - 4,
            size: 5 + Math.random() * 6,
            color: colors[i % colors.length],
            rot: Math.random() * 360,
            vrot: (Math.random() - 0.5) * 12,
            life: 1,
          });
        }
        let frames = 0;
        function step() {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          let alive = false;
          for (const p of particles) {
            p.x += p.vx;
            p.y += p.vy;
            p.vy += 0.28;
            p.rot += p.vrot;
            p.life -= 0.008;
            if (p.life > 0 && p.y < canvas.height + 30) {
              alive = true;
              ctx.save();
              ctx.globalAlpha = Math.max(0, p.life);
              ctx.translate(p.x, p.y);
              ctx.rotate((p.rot * Math.PI) / 180);
              ctx.fillStyle = p.color;
              ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.65);
              ctx.restore();
            }
          }
          frames++;
          if (alive && frames < 200) {
            requestAnimationFrame(step);
          } else {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
          }
        }
        requestAnimationFrame(step);
      }

      // ---- Danmaku ----
      function spawnDanmaku(msg) {
        if (!state.danmakuOn || !state.settings.danmakuEnabled) return;
        if (!msg || msg.kind === 'SYSTEM') return;
        const layer = $('danmakuLayer');
        if (!layer) return;
        const el = document.createElement('div');
        el.className = 'danmaku-item' + (msg.kind === 'HOST' ? ' host' : '');
        el.textContent = (msg.kind === 'HOST' ? '👑 ' : '') + msg.displayName + ': ' + msg.content;
        const topPct = 10 + Math.floor(Math.random() * 72);
        el.style.top = topPct + '%';
        el.style.animationDuration = (6.5 + Math.random() * 3.5).toFixed(2) + 's';
        layer.appendChild(el);
        setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 11000);
      }

      // ---- Theater Idle & Draw Animation Engine ----
      function stopAnimation() {
        if (state.animRaf) {
          cancelAnimationFrame(state.animRaf);
          state.animRaf = null;
        }
      }

      function renderIdleStage() {
        stopAnimation();
        const card = $('theaterCard');
        card.classList.remove('drawing', 'zjh-felt');
        const st = $('stageStatus');
        const entryOpen = state.settings.entryOpen;
        st.className = 'stage-status' + (entryOpen ? '' : ' locked');
        st.textContent = entryOpen ? '🟢 报名开放中 · 等待人齐开奖' : '🔒 名单已锁定 · 即将开奖';
        $('stageMeta').textContent = '当前奖池 ' + state.participants.length + ' 人';

        const cur = state.currentRoom;
        const roomLabel = cur ? (cur.badge || '🎯') + ' ' + cur.name : '当前房间';
        const rc = cur && cur.accentColor ? cur.accentColor : '#f59e0b';
        let ctaHtml = '';
        if (!state.user) {
          ctaHtml = '<a class="btn btn-discord btn-lg" href="' + getDiscordLoginHref() + '">使用 Discord 登录并入池</a>';
        } else if (state.user.eligibilityError) {
          ctaHtml = '<div class="btn btn-ghost" style="border-color:rgba(239,68,68,0.5);color:#fca5a5;cursor:default;">⚠️ ' + esc(state.user.eligibilityError) + '</div>';
        } else if (state.user.roomRoleError) {
          ctaHtml =
            '<div class="btn btn-ghost" style="border-color:rgba(168,85,247,0.55);color:#e9d5ff;cursor:default;">🛡️ ' + esc(state.user.roomRoleError) + '</div>' +
            '<button class="btn btn-discord" type="button" id="stageReloginRolesBtn">🔄 退出重登刷新身份组</button>' +
            '<button class="btn" type="button" id="stageSwitchRoomBtn">🔀 切换其他符合条件的房间</button>';
        } else if (state.user.wonThisCycle) {
          const cap = Math.max(1, Number(cur && cur.maxWinsPerCycle) || Number(state.user.roomMaxWinsPerCycle) || 1);
          ctaHtml =
            '<span class="btn btn-active btn-lg" style="cursor:default;">🏆 本房间本周期已中满 ' + cap + ' 次（可切换其他模型房间继续抽）</span>' +
            '<button class="btn btn-primary" type="button" id="stageMyWinsBtn">🎁 查看我的中奖</button>' +
            '<button class="btn" type="button" id="stageSwitchRoomBtn">🔀 切换其他房间</button>';
        } else if (state.isJoined) {
          const cap = Math.max(1, Number(cur && cur.maxWinsPerCycle) || 1);
          const wCnt = Number(state.user.cycleWinCount || 0);
          const extraHint = cap > 1 && wCnt > 0 ? ' · 已中 ' + wCnt + '/' + cap + ' 次' : '';
          ctaHtml =
            '<span class="btn btn-green btn-lg" style="cursor:default;">✅ 你已在「' + esc(cur ? cur.modelTag || cur.name : '本房') + '」抽奖池' + extraHint + ' · 坐等开奖</span>' +
            (entryOpen ? '<button class="btn btn-ghost" type="button" id="stageLeaveBtn">暂退本房奖池</button>' : '');
        } else if (entryOpen) {
          const cap = Math.max(1, Number(cur && cur.maxWinsPerCycle) || 1);
          const wCnt = Number(state.user.cycleWinCount || 0);
          const subLabel = cap > 1 && wCnt > 0 ? '（本周期已中 ' + wCnt + '/' + cap + ' 次，还可再抽）' : '';
          ctaHtml = '<button class="btn btn-primary btn-lg" type="button" id="stageJoinBtn">🎟 立即加入「' + esc(cur ? cur.modelTag || cur.name : '本场') + '」抽奖池' + subLabel + '</button>';
        } else {
          ctaHtml = '<div class="btn btn-ghost" style="cursor:default;">🔒 本轮名单已锁定，请关注下一轮或其他房间</div>';
        }

        const hasRoleReq = hasRoomRoleRequirement(cur);
        $('theaterBody').innerHTML =
          '<div class="idle-box">' +
            '<div style="display:flex;justify-content:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;">' +
              '<span class="room-pill-tag" style="--rc:' + esc(rc) + ';">' + esc(roomLabel) + '</span>' +
              '<span class="idle-badge" style="margin-bottom:0;">LIVE DRAW STAGE</span>' +
              (hasRoleReq ? '<span class="room-role-req" style="margin-top:0;">🛡️ 本房限：' + esc(cur.requiredRoleLabel || '指定身份组') + '</span>' : '') +
            '</div>' +
            '<h2 class="idle-title">' + (entryOpen ? '等人齐 · 房主一声令下全员同步开奖' : '名单已锁定 · 屏息等待开奖') + '</h2>' +
            '<p class="idle-desc">' + esc(cur && cur.description ? cur.description + ' · ' : '') + '聊天室边聊边等，开奖瞬间所有在线观众画面与倒计时严格同步，支持老虎机、聚光灯与炸金花比牌三模式！</p>' +
            '<div class="cta-row">' + ctaHtml + '</div>' +
          '</div>';

        const joinBtn = $('stageJoinBtn');
        if (joinBtn) joinBtn.addEventListener('click', handleJoinPool);
        const leaveBtn = $('stageLeaveBtn');
        if (leaveBtn) leaveBtn.addEventListener('click', handleLeavePool);
        const reloginBtn = $('stageReloginRolesBtn');
        if (reloginBtn) reloginBtn.addEventListener('click', handleReloginRefreshRoles);
        const myWinsIdleBtn = $('stageMyWinsBtn');
        if (myWinsIdleBtn) myWinsIdleBtn.addEventListener('click', () => openMyWinsModal(true));
        const swBtn = $('stageSwitchRoomBtn');
        if (swBtn) swBtn.addEventListener('click', () => enterLobby(true));
      }

      function flushPendingReveal() {
        if (state.pendingReveal) {
          const d = state.pendingReveal;
          state.pendingReveal = null;
          if (d.rounds) state.rounds = d.rounds;
          if (d.participants) state.participants = d.participants;
        }
        if (state.bufferedRevealChats.length > 0) {
          const pendingMsgs = state.bufferedRevealChats.splice(0);
          for (const m of pendingMsgs) {
            appendChatMessage(m);
          }
        }
        renderHeader();
        renderParticipants();
        renderRounds();
      }

      function renderRevealStage(draw, isFresh) {
        stopAnimation();
        if (state.activeDraw && state.activeDraw.roundId === draw.roundId) {
          state.activeDraw.revealed = true;
        }
        flushPendingReveal();
        const card = $('theaterCard');
        card.classList.remove('drawing', 'zjh-felt');
        const st = $('stageStatus');
        st.className = 'stage-status locked';
        st.textContent = '🎉 第 ' + draw.roundNo + ' 轮已揭晓';
        $('stageMeta').textContent = draw.prizeName;

        const myId = state.user ? state.user.discordId : '';
        const iWon = Boolean(myId && (draw.winners || []).some((w) => w.discordId === myId));
        if (iWon && state.user) {
          if (state.lastCountedWinRoundId !== draw.roundId) {
            state.lastCountedWinRoundId = draw.roundId;
            state.user.cycleWinCount = Number(state.user.cycleWinCount || 0) + 1;
          }
          const cap = Math.max(1, Number(state.currentRoom && state.currentRoom.maxWinsPerCycle) || Number(state.user.roomMaxWinsPerCycle) || 1);
          state.user.roomMaxWinsPerCycle = cap;
          state.user.wonThisCycle = state.user.cycleWinCount >= cap;
        }

        const zjhHandById = {};
        if (draw.zhajinhua && Array.isArray(draw.zhajinhua.seats)) {
          draw.zhajinhua.seats.forEach((s) => {
            zjhHandById[s.discordId] = s;
          });
        }

        const cardsHtml = (draw.winners || []).map((w) => {
          const isMe = w.discordId === myId;
          const zSeat = zjhHandById[w.discordId];
          const handText = zSeat
            ? zSeat.typeName + ' · ' + zSeat.cards.map((c) => c.rank + c.suit).join(' ')
            : '';
          return (
            '<div class="winner-card' + (isMe ? ' is-me' : '') + '">' +
              '<img src="' + esc(w.avatar) + '" alt="" />' +
              '<div class="winner-name">' + esc(w.displayName) + '</div>' +
              (handText ? '<div class="winner-hand-pill">' + esc(handText) + '</div>' : '') +
              '<div class="winner-tag">' + (isMe ? '🌟 恭喜你中奖啦！' : '🏆 本轮中奖') + '</div>' +
              (w.hasPrivateReward ? '<div style="font-size:11px;color:#86efac;">🎁 专属奖励已派发</div>' : '') +
            '</div>'
          );
        }).join('');

        const denseGrid = (draw.winners || []).length >= 5;
        $('theaterBody').innerHTML =
          '<div class="reveal-wrap">' +
            '<div class="prize-banner">🏆 第 ' + draw.roundNo + ' 轮 · ' + esc(draw.prizeName) + '</div>' +
            '<div class="reveal-title">' + (iWon ? '🎊 天选之子！恭喜你中奖了！🎊' : '🎉 恭喜以下幸运儿中奖！') + '</div>' +
            (draw.prizeDesc ? '<div class="reveal-sub">' + esc(draw.prizeDesc) + '</div>' : '<div class="reveal-sub">共 ' + (draw.poolSnapshot ? draw.poolSnapshot.length : state.participants.length) + ' 位成员参与本轮角逐</div>') +
            '<div class="winner-grid' + (denseGrid ? ' dense' : '') + '">' + cardsHtml + '</div>' +
            '<div class="cta-row">' +
              (iWon ? '<button class="btn btn-primary" type="button" id="openMyRewardNowBtn">🎁 查看我的中奖奖励</button>' : '') +
              '<button class="btn btn-ghost" type="button" id="backIdleBtn">返回等待大厅</button>' +
            '</div>' +
          '</div>';

        const backBtn = $('backIdleBtn');
        if (backBtn) backBtn.addEventListener('click', renderIdleStage);
        const rwBtn = $('openMyRewardNowBtn');
        if (rwBtn) rwBtn.addEventListener('click', () => openMyWinsModal(true));

        if (isFresh && !state.revealedRoundIds.has(draw.roundId)) {
          state.revealedRoundIds.add(draw.roundId);
          playWinFanfare();
          fireConfetti();
          if (iWon) {
            setTimeout(() => refreshMyWins(true), 450);
          }
        }
      }

      // Deterministic pseudo-random sequence seeded by roundId
      function makeSeededRand(seedStr) {
        let h = 2166136261 >>> 0;
        for (let i = 0; i < seedStr.length; i++) {
          h ^= seedStr.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        return function () {
          h += 0x6d2b79f5;
          let t = Math.imul(h ^ (h >>> 15), 1 | h);
          t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      }

      function startDrawAnimation(draw) {
        stopAnimation();
        state.activeDraw = draw;
        const now = serverNow();
        if (draw.revealed || now >= draw.revealAt) {
          renderRevealStage(draw, !draw.revealed);
          return;
        }

        const card = $('theaterCard');
        card.classList.add('drawing');
        card.classList.toggle('zjh-felt', draw.animationMode === 'ZHAJINHUA');
        const st = $('stageStatus');
        st.className = 'stage-status rolling';
        st.textContent = '🎬 第 ' + draw.roundNo + ' 轮开奖进行中';
        const modeLabel =
          draw.animationMode === 'SPOTLIGHT'
            ? '聚光灯选人模式'
            : draw.animationMode === 'ZHAJINHUA'
              ? '🃏 炸金花比牌模式'
              : '霓虹老虎机模式';
        $('stageMeta').textContent = modeLabel + ' · 抽 ' + draw.winners.length + ' 人';

        const rollStartAt = draw.startedAt + (draw.countdownMs || 0);
        let phase = 'INIT';
        let lastCdShown = -1;
        let slotSetup = null;
        let spotSetup = null;
        let zjhSetup = null;

        function setupSlotDom() {
          const pool = draw.poolSnapshot && draw.poolSnapshot.length ? draw.poolSnapshot : draw.winners;
          const rand = makeSeededRand(draw.roundId + '_slot');
          const totalWinners = draw.winners.length;

          if (totalWinners <= 3) {
            const itemStride = 146;
            const totalItems = 64;
            const landIndex = 54;
            const lanesHtml = draw.winners.map((_, li) => (
              '<div class="slot-lane" id="slotLane_' + li + '">' +
                '<div class="slot-pointer"></div>' +
                '<div class="slot-track" id="slotTrack_' + li + '"></div>' +
              '</div>'
            )).join('');

            $('theaterBody').innerHTML =
              '<div class="slot-stage">' +
                '<div class="prize-banner">🎰 第 ' + draw.roundNo + ' 轮 · ' + esc(draw.prizeName) + '（抽 ' + totalWinners + ' 人）</div>' +
                lanesHtml +
                '<div class="progress-wrap"><div class="progress-bar" id="drawProgressBar"></div></div>' +
              '</div>';

            const lanes = draw.winners.map((winner, li) => {
              const track = $('slotTrack_' + li);
              const lane = $('slotLane_' + li);
              const items = [];
              for (let i = 0; i < totalItems; i++) {
                const p = i === landIndex ? winner : pool[Math.floor(rand() * pool.length)];
                items.push(
                  '<div class="slot-item">' +
                    '<img src="' + esc(p.avatar) + '" alt="" />' +
                    '<div class="name">' + esc(p.displayName) + '</div>' +
                  '</div>'
                );
              }
              track.innerHTML = items.join('');
              const laneWidth = lane.clientWidth || 760;
              const centerX = laneWidth / 2;
              const targetX = centerX - (landIndex * itemStride + 68);
              const startX = centerX - (2 * itemStride + 68);
              return { track, cardEl: lane, startPos: startX, targetPos: targetX, stride: itemStride, endP: 1, locked: false };
            });

            slotSetup = { axis: 'X', lanes };
            state.lastTickIdx = -1;
            return;
          }

          const visibleWinners = draw.winners.slice(0, 15);
          const extraCount = totalWinners - visibleWinners.length;
          const isCompact = visibleWinners.length > 8;
          const cols5 = visibleWinners.length > 12;
          const itemH = isCompact ? 70 : 80;
          const gapH = 8;
          const strideY = itemH + gapH;
          const totalItems = 48;
          const landIndex = 40;

          const cardsHtml = visibleWinners.map((_, li) => (
            '<div class="vslot-card" id="vslotCard_' + li + '">' +
              '<div class="vslot-seat">#' + (li + 1) + '</div>' +
              '<div class="vslot-pointer"></div>' +
              '<div class="vslot-track" id="vslotTrack_' + li + '"></div>' +
            '</div>'
          )).join('');

          $('theaterBody').innerHTML =
            '<div class="slot-stage">' +
              '<div class="prize-banner">🎰 第 ' + draw.roundNo + ' 轮 · ' + esc(draw.prizeName) + '（' + totalWinners + ' 人同步开奖' + (extraCount > 0 ? ' · 展示前 ' + visibleWinners.length + ' 席' : '') + '）</div>' +
              '<div class="slot-matrix' + (isCompact ? ' compact' : '') + (cols5 ? ' cols-5' : '') + '">' + cardsHtml + '</div>' +
              '<div class="progress-wrap"><div class="progress-bar" id="drawProgressBar"></div></div>' +
            '</div>';

          const lanes = visibleWinners.map((winner, li) => {
            const track = $('vslotTrack_' + li);
            const cardEl = $('vslotCard_' + li);
            const items = [];
            for (let i = 0; i < totalItems; i++) {
              const p = i === landIndex ? winner : pool[Math.floor(rand() * pool.length)];
              items.push(
                '<div class="vslot-item">' +
                  '<img src="' + esc(p.avatar) + '" alt="" />' +
                  '<div class="name">' + esc(p.displayName) + '</div>' +
                '</div>'
              );
            }
            track.innerHTML = items.join('');
            const cardH = cardEl.clientHeight || (isCompact ? 128 : 164);
            const centerY = cardH / 2;
            const targetY = centerY - (landIndex * strideY + itemH / 2);
            const startY = centerY - (2 * strideY + itemH / 2);
            const ratio = visibleWinners.length > 1 ? li / (visibleWinners.length - 1) : 1;
            const endP = 0.72 + ratio * 0.26;
            return { track, cardEl, startPos: startY, targetPos: targetY, stride: strideY, endP, locked: false };
          });

          slotSetup = { axis: 'Y', lanes };
          state.lastTickIdx = -1;
        }

        function setupSpotlightDom() {
          const pool = draw.poolSnapshot && draw.poolSnapshot.length ? draw.poolSnapshot : draw.winners;
          const rand = makeSeededRand(draw.roundId + '_spot');
          const winnerIdSet = new Set(draw.winners.map((w) => w.discordId));
          const winnerIndices = [];
          pool.forEach((p, idx) => {
            if (winnerIdSet.has(p.discordId)) winnerIndices.push(idx);
          });
          if (winnerIndices.length === 0) winnerIndices.push(0);

          const gridHtml = pool.map((p, idx) => (
            '<div class="spot-card" id="spotCard_' + idx + '">' +
              '<img src="' + esc(p.avatar) + '" alt="" />' +
              '<div class="name">' + esc(p.displayName) + '</div>' +
            '</div>'
          )).join('');

          $('theaterBody').innerHTML =
            '<div class="spotlight-stage">' +
              '<div class="prize-banner">🔦 第 ' + draw.roundNo + ' 轮 · ' + esc(draw.prizeName) + '（' + draw.winners.length + ' 束聚光灯同步选人）</div>' +
              '<div class="spotlight-grid" id="spotlightGrid">' + gridHtml + '</div>' +
              '<div class="progress-wrap"><div class="progress-bar" id="drawProgressBar"></div></div>' +
            '</div>';

          const beamCount = Math.min(winnerIndices.length, 12);
          const hopCount = Math.max(26, Math.min(50, pool.length * 3));
          const beams = [];
          for (let b = 0; b < beamCount; b++) {
            const hops = [];
            let prev = -1;
            for (let i = 0; i < hopCount - 1; i++) {
              let pick = Math.floor(rand() * pool.length);
              if (pool.length > 1 && pick === prev) pick = (pick + 1) % pool.length;
              hops.push(pick);
              prev = pick;
            }
            hops.push(winnerIndices[b]);
            const ratio = beamCount > 1 ? b / (beamCount - 1) : 1;
            beams.push({
              hops,
              winnerIdx: winnerIndices[b],
              endP: 0.68 + ratio * 0.29,
              lastLit: -1,
              lastHopIdx: -1,
              locked: false,
            });
          }
          spotSetup = { beams, winnerIndices };
        }

        function setupZhajinhuaDom() {
          const zjh = draw.zhajinhua;
          const seats = (zjh && Array.isArray(zjh.seats) && zjh.seats.length) ? zjh.seats : [];
          if (!seats.length) {
            setupSlotDom();
            return;
          }
          const extraWinners = Math.max(0, (draw.winners || []).length - seats.filter((s) => s.isWinner).length);
          const seatsHtml = seats.map((s, si) => {
            const cardsHtml = s.cards.map((c, ci) => (
              '<div class="poker-card" id="zjhCard_' + si + '_' + ci + '">' +
                '<div class="poker-face poker-back">✦</div>' +
                '<div class="poker-face poker-front' + (c.color === 'red' ? ' red' : '') + '">' +
                  '<div class="poker-rank">' + esc(c.rank) + '</div>' +
                  '<div class="poker-suit">' + esc(c.suit) + '</div>' +
                '</div>' +
              '</div>'
            )).join('');
            return (
              '<div class="zjh-seat" id="zjhSeat_' + si + '">' +
                '<div class="zjh-head">' +
                  '<div class="zjh-player">' +
                    '<img src="' + esc(s.avatar) + '" alt="" />' +
                    '<div class="zjh-name">' + esc(s.displayName) + '</div>' +
                  '</div>' +
                  '<span class="zjh-badge" id="zjhBadge_' + si + '">等待发牌</span>' +
                '</div>' +
                '<div class="zjh-cards">' + cardsHtml + '</div>' +
              '</div>'
            );
          }).join('');

          $('theaterBody').innerHTML =
            '<div class="zjh-stage">' +
              '<div class="prize-banner">🃏 第 ' + draw.roundNo + ' 轮 · ' + esc(draw.prizeName) + '（' + seats.length + ' 人同桌比牌，取最大 ' + draw.winners.length + ' 席' + (extraWinners > 0 ? '' : '') + '）</div>' +
              '<div class="zjh-phase-pill" id="zjhPhaseText">🎴 荷官发牌中…</div>' +
              '<div class="zjh-grid">' + seatsHtml + '</div>' +
              '<div class="progress-wrap"><div class="progress-bar" id="drawProgressBar"></div></div>' +
            '</div>';

          zjhSetup = {
            seats,
            dealtCount: 0,
            flipped1Count: 0,
            flipped2Count: 0,
            flipped3Count: 0,
            settled: false,
          };
        }

        function tick() {
          const tNow = serverNow();
          if (tNow >= draw.revealAt) {
            renderRevealStage(draw, true);
            return;
          }

          if (tNow < rollStartAt) {
            const remainSec = Math.ceil((rollStartAt - tNow) / 1000);
            if (phase !== 'COUNTDOWN' || remainSec !== lastCdShown) {
              phase = 'COUNTDOWN';
              lastCdShown = remainSec;
              playCountdownBeep(remainSec);
              $('theaterBody').innerHTML =
                '<div class="countdown-wrap">' +
                  '<div class="prize-banner">🎁 第 ' + draw.roundNo + ' 轮 · ' + esc(draw.prizeName) + '</div>' +
                  '<div class="countdown-num">' + remainSec + '</div>' +
                  '<div style="color:var(--muted);margin-top:12px;font-size:14px;">全员倒计时同步中，准备揭晓！</div>' +
                '</div>';
            }
          } else {
            if (phase !== 'ROLLING') {
              phase = 'ROLLING';
              playCountdownBeep(0);
              if (draw.animationMode === 'SPOTLIGHT') {
                setupSpotlightDom();
              } else if (draw.animationMode === 'ZHAJINHUA') {
                setupZhajinhuaDom();
              } else {
                setupSlotDom();
              }
            }

            const totalRoll = Math.max(500, draw.revealAt - rollStartAt);
            const rawP = Math.max(0, Math.min(1, (tNow - rollStartAt) / totalRoll));
            const eased = 1 - Math.pow(1 - rawP, 3.2);
            const bar = $('drawProgressBar');
            if (bar) bar.style.width = (rawP * 100).toFixed(1) + '%';

            if (draw.animationMode === 'ZHAJINHUA' && zjhSetup) {
              const seats = zjhSetup.seats;
              const n = seats.length;
              const phaseEl = $('zjhPhaseText');

              const totalDeals = n * 3;
              const targetDeal = rawP >= 0.20 ? totalDeals : Math.floor((rawP / 0.20) * totalDeals);
              while (zjhSetup.dealtCount < targetDeal) {
                const dIdx = zjhSetup.dealtCount;
                const si = dIdx % n;
                const ci = Math.floor(dIdx / n);
                const cEl = $('zjhCard_' + si + '_' + ci);
                if (cEl) cEl.classList.add('dealt');
                if (ci === 2) {
                  const bEl = $('zjhBadge_' + si);
                  if (bEl) bEl.textContent = '暗牌就绪';
                }
                zjhSetup.dealtCount++;
                if (dIdx % 2 === 0) playTone(520 + (dIdx % 6) * 45, 0.035, 'triangle', 0.05);
              }

              if (rawP >= 0.20) {
                if (phaseEl && rawP < 0.52) phaseEl.textContent = '👀 亮出前两张牌，看看谁在听大牌！';
                const targetF1 = rawP >= 0.36 ? n : Math.floor(((rawP - 0.20) / 0.16) * n);
                while (zjhSetup.flipped1Count < targetF1) {
                  const si = zjhSetup.flipped1Count;
                  const cEl = $('zjhCard_' + si + '_0');
                  if (cEl) cEl.classList.add('flipped');
                  zjhSetup.flipped1Count++;
                  playTick();
                }
              }

              if (rawP >= 0.36) {
                const targetF2 = rawP >= 0.52 ? n : Math.floor(((rawP - 0.36) / 0.16) * n);
                while (zjhSetup.flipped2Count < targetF2) {
                  const si = zjhSetup.flipped2Count;
                  const cEl = $('zjhCard_' + si + '_1');
                  if (cEl) cEl.classList.add('flipped');
                  const bEl = $('zjhBadge_' + si);
                  if (bEl) bEl.textContent = '等待第3张';
                  zjhSetup.flipped2Count++;
                  playTick();
                }
              }

              if (rawP >= 0.52) {
                if (phaseEl && rawP < 0.86) phaseEl.textContent = '🔥 咪牌时刻！逐席翻开决胜第 3 张！';
                const targetF3 = rawP >= 0.86 ? n : Math.floor(((rawP - 0.52) / 0.34) * n);
                while (zjhSetup.flipped3Count < targetF3) {
                  const si = zjhSetup.flipped3Count;
                  const s = seats[si];
                  const cEl = $('zjhCard_' + si + '_2');
                  if (cEl) cEl.classList.add('flipped');
                  const seatEl = $('zjhSeat_' + si);
                  if (seatEl) seatEl.classList.add('peeking');
                  const bEl = $('zjhBadge_' + si);
                  if (bEl) {
                    bEl.textContent = s.typeName;
                    bEl.className = 'zjh-badge tier-' + s.tier;
                  }
                  zjhSetup.flipped3Count++;
                  if (s.category >= 4) {
                    playTone(987.77, 0.14, 'triangle', 0.1);
                  } else if (s.category >= 2) {
                    playTone(783.99, 0.09, 'triangle', 0.075);
                  } else {
                    playTick();
                  }
                }
              }

              if (rawP >= 0.86 && !zjhSetup.settled) {
                zjhSetup.settled = true;
                if (phaseEl) phaseEl.textContent = '👑 全桌比牌结算完成！最大牌型胜出！';
                seats.forEach((s, si) => {
                  const seatEl = $('zjhSeat_' + si);
                  if (!seatEl) return;
                  seatEl.classList.remove('peeking');
                  seatEl.classList.add(s.isWinner ? 'win' : 'lose');
                });
                playTone(1046.5, 0.25, 'triangle', 0.11);
              }
            } else if (draw.animationMode === 'SPOTLIGHT' && spotSetup) {
              let ticked = false;
              const activeLit = new Set();
              for (const beam of spotSetup.beams) {
                const localP = Math.min(1, rawP / beam.endP);
                const localEased = 1 - Math.pow(1 - localP, 3.0);
                const hopIdx = Math.min(beam.hops.length - 1, Math.floor(localEased * beam.hops.length));
                const cur = localP >= 1 ? beam.winnerIdx : beam.hops[hopIdx];
                if (hopIdx !== beam.lastHopIdx) {
                  beam.lastHopIdx = hopIdx;
                  ticked = true;
                }
                if (localP >= 1) {
                  if (!beam.locked) {
                    beam.locked = true;
                    const winEl = $('spotCard_' + beam.winnerIdx);
                    if (winEl) winEl.classList.add('locked-win');
                    playTone(880, 0.09, 'triangle', 0.08);
                  }
                } else {
                  activeLit.add(cur);
                }
                beam.lastLit = cur;
              }
              const gridEl = $('spotlightGrid');
              if (gridEl) {
                const cards = gridEl.children;
                for (let ci = 0; ci < cards.length; ci++) {
                  cards[ci].classList.toggle('lit', activeLit.has(ci));
                }
              }
              if (ticked) playTick();
              if (rawP > 0.96) {
                spotSetup.winnerIndices.forEach((wi) => {
                  const el = $('spotCard_' + wi);
                  if (el) el.classList.add('locked-win');
                });
              }
            } else if (slotSetup) {
              for (const lane of slotSetup.lanes) {
                const localP = Math.min(1, rawP / lane.endP);
                const localEased = 1 - Math.pow(1 - localP, 3.2);
                const curPos = lane.startPos + (lane.targetPos - lane.startPos) * localEased;
                if (slotSetup.axis === 'Y') {
                  lane.track.style.transform = 'translate3d(0, ' + curPos.toFixed(1) + 'px, 0)';
                } else {
                  lane.track.style.transform = 'translate3d(' + curPos.toFixed(1) + 'px, 0, 0)';
                }
                if (localP >= 1 && !lane.locked) {
                  lane.locked = true;
                  if (lane.cardEl && slotSetup.axis === 'Y') {
                    lane.cardEl.classList.add('locked');
                    playTone(880, 0.08, 'triangle', 0.07);
                  }
                }
              }
              const lead = slotSetup.lanes[slotSetup.lanes.length - 1];
              const approxIdx = Math.floor(Math.abs((lead.targetPos - lead.startPos) * eased) / lead.stride);
              if (approxIdx !== state.lastTickIdx) {
                state.lastTickIdx = approxIdx;
                playTick();
              }
            }
          }

          state.animRaf = requestAnimationFrame(tick);
        }

        state.animRaf = requestAnimationFrame(tick);
      }
`;
}

module.exports = { renderRoomAnimationsScript };
