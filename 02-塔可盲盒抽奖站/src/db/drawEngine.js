/**
 * 模块职责：核心抽奖与兑奖事务引擎——提供用户抽奖资格/余次查询（getUserDrawStatus）、
 *          基于 SQLite BEGIN IMMEDIATE 的原子加权抽奖锁库（performDraw）、
 *          邀请码预检（inspectInviteCode）以及原子领 Key/幂等找回（claimInviteCode）。
 * 依赖关系：依赖 Node.js 内置 node:crypto、../core/httpUtils、./schema 与 ./inventoryRepo。
 * 核心导出：getUserDrawStatus, performDraw, inspectInviteCode, claimInviteCode
 */
'use strict';

const crypto = require('node:crypto');
const { randomToken } = require('../core/httpUtils');
const {
  generateInviteCode,
  getCurrentCycleKey,
  getNextResetTimestamp,
} = require('./schema');
const repo = require('./inventoryRepo');

// ---------------- 站点 A：盲盒抽奖状态与原子抽奖 ----------------

function getUserDrawStatus(ctx, discordId) {
  repo.releaseExpiredInvites(ctx);
  const user = repo.getDiscordUser(ctx, discordId);
  if (!user) return null;

  const resetHour = Number(repo.getSetting(ctx, 'reset_hour_bjt', '16')) || 0;
  const cycleKey = getCurrentCycleKey(resetHour);
  const nextResetAt = getNextResetTimestamp(resetHour);

  const dailyLimit = Math.max(0, Math.floor(Number(repo.getSetting(ctx, 'daily_draw_limit', '1')) || 0));
  const totalLimit = Math.max(0, Math.floor(Number(repo.getSetting(ctx, 'total_draw_limit', '0')) || 0));
  const maxWins = Math.max(0, Math.floor(Number(repo.getSetting(ctx, 'max_wins_per_user', '0')) || 0));

  const usedToday = ctx.db
    .prepare('SELECT COUNT(*) AS cnt FROM draw_logs WHERE discord_id = ? AND cycle_key = ?')
    .get(user.discord_id, cycleKey).cnt;
  const usedTotal = ctx.db
    .prepare('SELECT COUNT(*) AS cnt FROM draw_logs WHERE discord_id = ?')
    .get(user.discord_id).cnt;
  const totalWins = ctx.db
    .prepare("SELECT COUNT(*) AS cnt FROM draw_logs WHERE discord_id = ? AND outcome = 'WIN'")
    .get(user.discord_id).cnt;

  const dailyRemaining = Math.max(0, dailyLimit - usedToday);
  const bonusDraws = Math.max(0, user.bonus_draws || 0);
  let canDrawCount = dailyRemaining + bonusDraws;
  if (totalLimit > 0) {
    canDrawCount = Math.min(canDrawCount, Math.max(0, totalLimit - usedTotal));
  }
  if (maxWins > 0 && totalWins >= maxWins) {
    canDrawCount = 0;
  }

  const myInvites = ctx.db
    .prepare(
      `SELECT ic.id, ic.code, ic.status, ic.created_at, ic.expires_at, ic.claimed_at,
              p.name AS prize_name, p.model_tag, p.rarity, p.description
       FROM invite_codes ic
       JOIN prizes p ON p.id = ic.prize_id
       WHERE ic.discord_user_id = ?
       ORDER BY ic.created_at DESC
       LIMIT 50`,
    )
    .all(user.discord_id);

  const minAgeDays = Math.max(0, Number(repo.getSetting(ctx, 'discord_min_account_age_days', '0')) || 0);
  const accountAgeDays = Math.floor((Date.now() - user.account_created_at) / 86_400_000);
  const requiredGuild = repo.getSetting(ctx, 'discord_required_guild_id', '').trim();

  let eligibilityError = '';
  if (user.banned) {
    eligibilityError = user.ban_reason ? `账号已被限制参与：${user.ban_reason}` : '你的账号已被管理员限制参与本次活动';
  } else if (minAgeDays > 0 && accountAgeDays < minAgeDays) {
    eligibilityError = `Discord 账号需注册满 ${minAgeDays} 天才可参与（当前已注册约 ${Math.max(0, accountAgeDays)} 天）`;
  } else if (requiredGuild && !user.in_required_guild) {
    eligibilityError = '你尚未加入指定的 Discord 服务器，请先加群后重新登录验证';
  }

  return {
    user: {
      discordId: user.discord_id,
      username: user.username,
      globalName: user.global_name || user.username,
      avatar: user.avatar,
      accountAgeDays: Math.max(0, accountAgeDays),
      banned: Boolean(user.banned),
    },
    cycleKey,
    resetHourBjt: resetHour,
    nextResetAt,
    dailyLimit,
    totalLimit,
    maxWins,
    usedToday,
    usedTotal,
    totalWins,
    dailyRemaining,
    bonusDraws,
    canDrawCount: eligibilityError ? 0 : canDrawCount,
    eligibilityError,
    myInvites,
  };
}

function performDraw(ctx, discordId) {
  return ctx.runTransaction(() => {
    const now = Date.now();
    repo.releaseExpiredInvitesInternal(ctx, now);

    if (repo.getSetting(ctx, 'lottery_enabled', 'true') !== 'true') {
      throw new Error('抽奖活动当前已暂停，请留意站长通知');
    }

    const user = repo.getDiscordUser(ctx, discordId);
    if (!user) throw new Error('请先使用 Discord 登录验证后再抽奖');
    if (user.banned) {
      throw new Error(user.ban_reason ? `账号已被限制参与：${user.ban_reason}` : '你的账号已被管理员限制参与');
    }

    const minAgeDays = Math.max(0, Number(repo.getSetting(ctx, 'discord_min_account_age_days', '0')) || 0);
    const accountAgeDays = (now - user.account_created_at) / 86_400_000;
    if (minAgeDays > 0 && accountAgeDays < minAgeDays) {
      throw new Error(`Discord 账号需注册满 ${minAgeDays} 天才可抽奖（防小号保护）`);
    }

    const requiredGuild = repo.getSetting(ctx, 'discord_required_guild_id', '').trim();
    if (requiredGuild && !user.in_required_guild) {
      throw new Error('仅限指定 Discord 服务器成员参与，请先加群后退出重新登录验证');
    }

    const resetHour = Number(repo.getSetting(ctx, 'reset_hour_bjt', '16')) || 0;
    const cycleKey = getCurrentCycleKey(resetHour, now);
    const dailyLimit = Math.max(0, Math.floor(Number(repo.getSetting(ctx, 'daily_draw_limit', '1')) || 0));
    const totalLimit = Math.max(0, Math.floor(Number(repo.getSetting(ctx, 'total_draw_limit', '0')) || 0));
    const maxWins = Math.max(0, Math.floor(Number(repo.getSetting(ctx, 'max_wins_per_user', '0')) || 0));

    const usedToday = ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM draw_logs WHERE discord_id = ? AND cycle_key = ?')
      .get(user.discord_id, cycleKey).cnt;
    const usedTotal = ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM draw_logs WHERE discord_id = ?')
      .get(user.discord_id).cnt;
    const totalWins = ctx.db
      .prepare("SELECT COUNT(*) AS cnt FROM draw_logs WHERE discord_id = ? AND outcome = 'WIN'")
      .get(user.discord_id).cnt;

    if (maxWins > 0 && totalWins >= maxWins) {
      throw new Error(`每位用户最多中奖 ${maxWins} 次，你已达到中奖上限`);
    }
    if (totalLimit > 0 && usedTotal >= totalLimit) {
      throw new Error(`你已用完活动总抽奖次数（${totalLimit} 次）`);
    }

    let consumeBonus = false;
    if (usedToday >= dailyLimit) {
      if ((user.bonus_draws || 0) > 0) {
        consumeBonus = true;
      } else {
        throw new Error(`本周期抽奖次数已用完（每日 ${dailyLimit} 次，北京时间 ${String(resetHour).padStart(2, '0')}:00 刷新）`);
      }
    }

    // 参与抽奖的奖池必须已启用、权重 > 0 且当前至少有 1 把 AVAILABLE 库存
    const eligible = ctx.db
      .prepare(
        `SELECT p.id, p.name, p.model_tag, p.description, p.rarity, p.weight,
                COUNT(k.id) AS avail_cnt
         FROM prizes p
         JOIN api_keys k ON k.prize_id = p.id AND k.status = 'AVAILABLE'
         WHERE p.enabled = 1 AND p.weight > 0
         GROUP BY p.id
         HAVING avail_cnt > 0
         ORDER BY p.sort_order ASC, p.created_at ASC`,
      )
      .all();

    if (eligible.length === 0) {
      throw new Error('所有奖池的 Key 库存都已抽完啦！本次未扣除你的抽奖次数，请等待站长补货');
    }

    const missWeight = Math.max(0, Math.floor(Number(repo.getSetting(ctx, 'miss_weight', '0')) || 0));
    let totalWeight = missWeight;
    for (const p of eligible) totalWeight += Number(p.weight);

    const roll = crypto.randomInt(totalWeight);
    let cursor = 0;
    let winner = null;
    for (const p of eligible) {
      cursor += Number(p.weight);
      if (roll < cursor) {
        winner = p;
        break;
      }
    }

    if (consumeBonus) {
      ctx.db.prepare('UPDATE discord_users SET bonus_draws = MAX(0, bonus_draws - 1) WHERE discord_id = ?').run(user.discord_id);
    }

    const displayName = user.global_name || user.username;
    const drawId = `draw_${randomToken(9)}`;

    if (!winner) {
      ctx.db
        .prepare(
          `INSERT INTO draw_logs(
             id, discord_id, discord_username, cycle_key, outcome, prize_id, prize_name, invite_code, created_at
           ) VALUES(?, ?, ?, ?, 'MISS', NULL, '', '', ?)`,
        )
        .run(drawId, user.discord_id, displayName, cycleKey, now);

      return {
        outcome: 'MISS',
        message: repo.getSetting(ctx, 'miss_message', '差一点就抽中啦，下个周期再来试试手气！'),
        drawId,
      };
    }

    // 原子锁定中奖奖池中 1 把 AVAILABLE Key
    const keyRow = ctx.db
      .prepare("SELECT id, key_label, quota_hint FROM api_keys WHERE prize_id = ? AND status = 'AVAILABLE' ORDER BY created_at ASC LIMIT 1")
      .get(winner.id);
    if (!keyRow) {
      throw new Error('库存瞬时变动，请重试');
    }

    const prefix = repo.getSetting(ctx, 'invite_code_prefix', 'TACO');
    const ttlHours = Number(repo.getSetting(ctx, 'invite_ttl_hours', '0')) || 0;
    const expiresAt = ttlHours > 0 ? now + ttlHours * 3600_000 : null;
    const inviteId = `inv_${randomToken(9)}`;

    let code = '';
    for (let attempt = 0; attempt < 10; attempt++) {
      const candidate = generateInviteCode(prefix);
      if (!ctx.db.prepare('SELECT 1 FROM invite_codes WHERE code = ?').get(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) throw new Error('生成唯一邀请码失败，请重试');

    ctx.db
      .prepare(
        `INSERT INTO invite_codes(
           id, code, prize_id, reserved_key_id, source, discord_user_id, discord_username, status, created_at, expires_at
         ) VALUES(?, ?, ?, ?, 'DRAW', ?, ?, 'ISSUED', ?, ?)`,
      )
      .run(inviteId, code, winner.id, keyRow.id, user.discord_id, displayName, now, expiresAt);

    ctx.db
      .prepare("UPDATE api_keys SET status = 'RESERVED', invite_code_id = ?, reserved_at = ? WHERE id = ?")
      .run(inviteId, now, keyRow.id);

    ctx.db
      .prepare(
        `INSERT INTO draw_logs(
           id, discord_id, discord_username, cycle_key, outcome, prize_id, prize_name, invite_code, created_at
         ) VALUES(?, ?, ?, ?, 'WIN', ?, ?, ?, ?)`,
      )
      .run(drawId, user.discord_id, displayName, cycleKey, winner.id, winner.name, code, now);

    const claimBase = repo.getSetting(ctx, 'claim_public_url', '').replace(/\/+$/, '');
    return {
      outcome: 'WIN',
      drawId,
      inviteCode: code,
      expiresAt,
      claimUrl: claimBase ? `${claimBase}/?code=${encodeURIComponent(code)}` : '',
      prize: {
        id: winner.id,
        name: winner.name,
        modelTag: winner.model_tag,
        description: winner.description,
        rarity: winner.rarity,
        quotaHint: keyRow.quota_hint || winner.description,
      },
    };
  });
}

// ---------------- 站点 B：邀请码预检与原子核销 ----------------

function inspectInviteCode(ctx, rawCode) {
  repo.releaseExpiredInvites(ctx);
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) throw new Error('请输入邀请码');
  const row = ctx.db
    .prepare(
      `SELECT ic.id, ic.code, ic.status, ic.source, ic.created_at, ic.expires_at, ic.claimed_at,
              ic.discord_user_id,
              p.name AS prize_name, p.model_tag, p.description, p.rarity
       FROM invite_codes ic
       JOIN prizes p ON p.id = ic.prize_id
       WHERE ic.code = ?`,
    )
    .get(code);
  if (!row) throw new Error('邀请码不存在，请检查是否拼写有误');
  return {
    code: row.code,
    status: row.status,
    source: row.source,
    requiresDiscordOwner:
      repo.getSetting(ctx, 'claim_require_discord', 'false') === 'true' &&
      row.source === 'DRAW' &&
      Boolean(row.discord_user_id),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    claimedAt: row.claimed_at,
    prize: {
      name: row.prize_name,
      modelTag: row.model_tag,
      description: row.description,
      rarity: row.rarity,
    },
  };
}

function claimInviteCode(ctx, rawCode, { discordUser = null } = {}) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) throw new Error('请输入邀请码');

  return ctx.runTransaction(() => {
    const now = Date.now();
    repo.releaseExpiredInvitesInternal(ctx, now);

    const invite = ctx.db
      .prepare(
        `SELECT ic.*, p.name AS prize_name, p.model_tag, p.description AS prize_description, p.rarity
         FROM invite_codes ic
         JOIN prizes p ON p.id = ic.prize_id
         WHERE ic.code = ?`,
      )
      .get(code);

    if (!invite) {
      throw new Error('邀请码无效或不存在，请检查大小写和连字符');
    }
    if (invite.status === 'REVOKED') {
      throw new Error('该邀请码已被管理员作废');
    }
    if (invite.status === 'EXPIRED') {
      throw new Error('该邀请码已过期失效');
    }

    const requireDiscordOnClaim = repo.getSetting(ctx, 'claim_require_discord', 'false') === 'true';
    if (requireDiscordOnClaim && invite.source === 'DRAW' && invite.discord_user_id) {
      if (!discordUser) {
        throw new Error('站长已开启防转卖验证，请先登录中奖对应的 Discord 账号再领取');
      }
      if (String(discordUser.discord_id) !== String(invite.discord_user_id)) {
        throw new Error('该邀请码绑定了其他 Discord 账号，请使用中奖账号登录领取');
      }
    }

    const defaultApiBase = repo.getSetting(ctx, 'api_base_url', '').replace(/\/+$/, '');
    const defaultPortalBase = repo.getSetting(ctx, 'quota_portal_base_url', '').replace(/\/+$/, '');

    const formatResult = (keyRow, alreadyClaimed, claimedAt) => {
      const apiBaseUrl = (keyRow.api_base_url || defaultApiBase).replace(/\/+$/, '');
      const geminiBaseUrl = apiBaseUrl.replace(/\/v1$/i, '');
      const quotaUrl =
        keyRow.quota_url ||
        (defaultPortalBase ? `${defaultPortalBase}/q?k=${encodeURIComponent(keyRow.key_value)}` : '');
      return {
        alreadyClaimed,
        code: invite.code,
        claimedAt,
        prize: {
          id: invite.prize_id,
          name: invite.prize_name,
          modelTag: invite.model_tag,
          description: invite.prize_description,
          rarity: invite.rarity,
        },
        keyValue: keyRow.key_value,
        keyLabel: keyRow.key_label,
        quotaHint: keyRow.quota_hint || invite.prize_description,
        apiBaseUrl,
        geminiBaseUrl,
        quotaUrl,
        ownerDiscordId: invite.discord_user_id || '',
      };
    };

    if (invite.status === 'CLAIMED') {
      const keyRow = ctx.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(invite.reserved_key_id);
      if (!keyRow) throw new Error('该邀请码已核销，但对应 Key 记录不存在');
      return formatResult(keyRow, true, invite.claimed_at || now);
    }

    // 状态为 ISSUED：优先发放锁定 Key，异常时回退同奖池可用 Key
    let keyRow = invite.reserved_key_id
      ? ctx.db.prepare('SELECT * FROM api_keys WHERE id = ?').get(invite.reserved_key_id)
      : null;
    if (!keyRow || (keyRow.status !== 'RESERVED' && keyRow.status !== 'AVAILABLE')) {
      keyRow = ctx.db
        .prepare("SELECT * FROM api_keys WHERE prize_id = ? AND status = 'AVAILABLE' ORDER BY created_at ASC LIMIT 1")
        .get(invite.prize_id);
    }
    if (!keyRow) {
      throw new Error('对应模型奖池当前无可发放 Key，请联系站长补货');
    }

    ctx.db
      .prepare("UPDATE api_keys SET status = 'CLAIMED', invite_code_id = ?, claimed_at = ? WHERE id = ?")
      .run(invite.id, now, keyRow.id);

    ctx.db
      .prepare(
        `UPDATE invite_codes
         SET status = 'CLAIMED', reserved_key_id = ?, claimed_at = ?, claimed_by_discord_id = ?
         WHERE id = ?`,
      )
      .run(
        keyRow.id,
        now,
        discordUser ? String(discordUser.discord_id) : '',
        invite.id,
      );

    return formatResult(keyRow, false, now);
  });
}

module.exports = {
  getUserDrawStatus,
  performDraw,
  inspectInviteCode,
  claimInviteCode,
};
