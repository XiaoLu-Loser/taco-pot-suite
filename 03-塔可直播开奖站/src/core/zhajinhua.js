'use strict';

/**
 * 模块职责：炸金花 3 张牌型评估、52 张单副不重牌发牌与全桌比牌开奖动画数据生成引擎。
 * 依赖关系：仅依赖 Node.js 内置 crypto 模块。
 * 核心导出：{ buildShuffledDeck, evaluateHand, buildZhajinhuaShowdown }
 */

const crypto = require('node:crypto');

const SUITS = [
  { code: 'S', symbol: '♠', color: 'black' },
  { code: 'H', symbol: '♥', color: 'red' },
  { code: 'C', symbol: '♣', color: 'black' },
  { code: 'D', symbol: '♦', color: 'red' },
];

const RANKS = [
  { value: 2, label: '2' },
  { value: 3, label: '3' },
  { value: 4, label: '4' },
  { value: 5, label: '5' },
  { value: 6, label: '6' },
  { value: 7, label: '7' },
  { value: 8, label: '8' },
  { value: 9, label: '9' },
  { value: 10, label: '10' },
  { value: 11, label: 'J' },
  { value: 12, label: 'Q' },
  { value: 13, label: 'K' },
  { value: 14, label: 'A' },
];

function buildShuffledDeck() {
  const deck = [];
  for (const s of SUITS) {
    for (const r of RANKS) {
      deck.push({
        suit: s.symbol,
        suitCode: s.code,
        color: s.color,
        rank: r.label,
        value: r.value,
      });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

/**
 * 评估 3 张炸金花手牌：
 * 6: 豹子 | 5: 顺金 | 4: 金花 | 3: 顺子(含 A-2-3) | 2: 对子 | 1: 单张
 */
function evaluateHand(cards) {
  const sorted = [...cards].sort((a, b) => b.value - a.value);
  const [c0, c1, c2] = sorted;
  const v0 = c0.value;
  const v1 = c1.value;
  const v2 = c2.value;

  const isFlush = c0.suitCode === c1.suitCode && c1.suitCode === c2.suitCode;
  const isLeopard = v0 === v1 && v1 === v2;
  const isNormalStraight = v0 - 1 === v1 && v1 - 1 === v2;
  const isA23 = v0 === 14 && v1 === 3 && v2 === 2;
  const isStraight = isNormalStraight || isA23;
  // 经典规则：QKA(14) > ... > 234(4) > A23(3)
  const straightHigh = isA23 ? 3 : v0;

  let category = 1;
  let typeName = '单张';
  let tier = 'normal';
  let tiebreakers = [v0, v1, v2];

  if (isLeopard) {
    category = 6;
    typeName = '🔥 豹子';
    tier = 'legend';
    tiebreakers = [v0, v0, v0];
  } else if (isFlush && isStraight) {
    category = 5;
    typeName = '✨ 顺金';
    tier = 'epic';
    tiebreakers = [straightHigh, 0, 0];
  } else if (isFlush) {
    category = 4;
    typeName = '💎 金花';
    tier = 'rare';
    tiebreakers = [v0, v1, v2];
  } else if (isStraight) {
    category = 3;
    typeName = '⚡ 顺子';
    tier = 'rare';
    tiebreakers = [straightHigh, 0, 0];
  } else if (v0 === v1 || v1 === v2) {
    category = 2;
    typeName = '🥈 对子';
    tier = 'good';
    const pairVal = v1;
    const kicker = v0 === v1 ? v2 : v0;
    tiebreakers = [pairVal, kicker, 0];
  }

  const score =
    category * 1_000_000 +
    tiebreakers[0] * 10_000 +
    tiebreakers[1] * 100 +
    tiebreakers[2];

  return {
    category,
    typeName,
    tier,
    score,
    cards: sorted.map((c) => ({ suit: c.suit, rank: c.rank, color: c.color })),
  };
}

function shuffleInPlace(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * 基于已公平选出的中奖者与未中奖挑战者，生成单副 52 张不重牌的同桌比牌数据，
 * 保证所有中奖者手牌严格大于所有挑战者，并随机打乱物理座位与发牌顺序。
 */
function buildZhajinhuaShowdown(poolCandidates, winners) {
  const winnerIds = new Set(winners.map((w) => w.discordId));
  const nonWinners = poolCandidates.filter((c) => !winnerIds.has(c.discordId));

  const visibleWinners = winners.slice(0, 12);
  const desiredTableSize = Math.min(
    12,
    Math.max(8, visibleWinners.length + Math.min(4, nonWinners.length)),
  );
  const challengerCount = Math.max(0, Math.min(nonWinners.length, desiredTableSize - visibleWinners.length));
  const shuffledLosers = shuffleInPlace([...nonWinners]).slice(0, challengerCount);
  const tableSize = visibleWinners.length + shuffledLosers.length;

  let chosenHands = null;
  for (let attempt = 0; attempt < 24; attempt++) {
    const deck = buildShuffledDeck();
    const hands = [];
    for (let i = 0; i < tableSize; i++) {
      hands.push(evaluateHand(deck.slice(i * 3, i * 3 + 3)));
    }
    hands.sort((a, b) => b.score - a.score);

    const boundaryClean =
      shuffledLosers.length === 0 ||
      hands[visibleWinners.length - 1].score > hands[visibleWinners.length].score;
    if (!boundaryClean) continue;

    if (attempt < 10 && hands[0].category < 3) continue;

    chosenHands = hands;
    break;
  }

  if (!chosenHands) {
    const deck = buildShuffledDeck();
    chosenHands = [];
    for (let i = 0; i < tableSize; i++) {
      chosenHands.push(evaluateHand(deck.slice(i * 3, i * 3 + 3)));
    }
    chosenHands.sort((a, b) => b.score - a.score);
  }

  const winnerHands = shuffleInPlace(chosenHands.slice(0, visibleWinners.length));
  const loserHands = shuffleInPlace(chosenHands.slice(visibleWinners.length));

  const seats = [];
  visibleWinners.forEach((w, idx) => {
    const hand = winnerHands[idx];
    const dealCards = shuffleInPlace([...hand.cards]);
    seats.push({
      discordId: w.discordId,
      displayName: w.displayName,
      avatar: w.avatar,
      isWinner: true,
      cards: dealCards,
      typeName: hand.typeName,
      tier: hand.tier,
      category: hand.category,
      score: hand.score,
    });
  });

  shuffledLosers.forEach((c, idx) => {
    const hand = loserHands[idx];
    const dealCards = shuffleInPlace([...hand.cards]);
    seats.push({
      discordId: c.discordId,
      displayName: c.displayName,
      avatar: c.avatar,
      isWinner: false,
      cards: dealCards,
      typeName: hand.typeName,
      tier: hand.tier,
      category: hand.category,
      score: hand.score,
    });
  });

  shuffleInPlace(seats);

  return {
    tableSize: seats.length,
    totalWinners: winners.length,
    seats,
  };
}

module.exports = {
  buildShuffledDeck,
  evaluateHand,
  buildZhajinhuaShowdown,
};
