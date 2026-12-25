/**
 * Built-in BotArena strategies. Every bot is a pure, stateless decideBid(moment)
 * function of the visible moment, so replays and leaderboards are deterministic.
 */

import { createBot } from '../engine/bot-interface.js';
import { createSeededRng } from '../engine/duel-engine.js';

/** Marge v1.0 — margin first: skips thin spreads and bids high inside the ceiling. */
export function createMargeBotV1() {
  return createBot({
    id: 'marge-v1',
    name: 'Marge',
    version: '1.0',
    family: 'Marge',
    description: 'Margin first: skips thin spreads and bids high inside the ceiling.',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null;
      const spread = moment.ceiling - moment.cost;
      if (spread < 6) return null;
      return legalBid(moment.cost + Math.ceil(spread * 0.7), moment);
    },
  });
}

/** Marge v2.0 — paced margin: shades bids lower to win more and rations capacity. */
export function createMargeBotV2() {
  return createBot({
    id: 'marge-v2',
    name: 'Marge',
    version: '2.0',
    family: 'Marge',
    description: 'Paced margin: shades bids lower to win more orders and rations capacity.',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null;
      const spread = moment.ceiling - moment.cost;
      const endgame = moment.ordersLeft <= 5;
      if (spread < (endgame ? 3 : 5)) return null;
      const capacityPerOrder = moment.capacity / moment.ordersLeft;
      if (!endgame && moment.size > capacityPerOrder * 1.4 && spread < 9) return null;
      const share = capacityPerOrder >= moment.size * 1.25 ? 0.42 : 0.58;
      return legalBid(moment.cost + Math.max(1, Math.round(spread * share)), moment);
    },
  });
}

/** Sprint v1.0 — volume first: always bids the lowest legal amount. */
export function createSprintBotV1() {
  return createBot({
    id: 'sprint-v1',
    name: 'Sprint',
    version: '1.0',
    family: 'Sprint',
    description: 'Volume first: always bids the lowest legal amount to win as many orders as possible.',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null;
      return moment.minValidBid;
    },
  });
}

/** Sprint v2.0 — paced volume: skips oversized early orders, adds a late point of margin. */
export function createSprintBotV2() {
  return createBot({
    id: 'sprint-v2',
    name: 'Sprint',
    version: '2.0',
    family: 'Sprint',
    description: 'Paced volume: skips oversized early orders when capacity is thin, adds a late point of margin.',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null;
      const capacityPerOrder = moment.capacity / moment.ordersLeft;
      if (moment.ordersLeft > 5 && moment.size > Math.max(2, capacityPerOrder * 1.6)) return null;
      const lateBonus = moment.ordersLeft <= 5 && moment.maxValidBid > moment.minValidBid ? 1 : 0;
      return legalBid(moment.minValidBid + lateBonus, moment);
    },
  });
}

/** Taktik v1.0 — adaptive: reads own capacity per remaining order and skips heavy early orders. */
export function createTaktikBotV1() {
  return createBot({
    id: 'taktik-v1',
    name: 'Taktik',
    version: '1.0',
    family: 'Taktik',
    description: 'Adaptive: reads own capacity per remaining order, skips heavy early orders, shades tight bids.',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null;
      const endgame = moment.ordersLeft <= 5;
      const capacityPerOrder = moment.capacity / moment.ordersLeft;
      if (!endgame && moment.size >= 4 && capacityPerOrder < 1.2) return null;
      if (!endgame && moment.size === 3 && capacityPerOrder < 0.55) return null;
      let bid = moment.minValidBid;
      if ((capacityPerOrder >= 1.35 || endgame) && bid < moment.maxValidBid) bid += 1;
      return legalBid(bid, moment);
    },
  });
}

/** Zufall-Fix v1.0 — seeded pseudo-random from a hash of the visible moment. */
export function createZufallFixBotV1() {
  return createBot({
    id: 'zufall-v1',
    name: 'Zufall-Fix',
    version: '1.0',
    family: 'Zufall-Fix',
    description: 'Seeded pseudo-random: hashes the visible moment for repeatable mixed bids and occasional passes.',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null;
      const seed = `zufall-fix-v1|${moment.orderIndex}|${moment.size}|${moment.ceiling}|${moment.capacity}|${moment.seat}`;
      const rng = createSeededRng(seed);
      const passDraw = rng();
      const bidDraw = rng();
      if (passDraw < 0.18 && moment.ordersLeft > 4) return null;
      const spread = Math.min(moment.maxValidBid - moment.minValidBid, 5);
      return legalBid(moment.minValidBid + Math.floor(bidDraw * (spread + 1)), moment);
    },
  });
}

export const BUILTIN_BOTS = Object.freeze([
  createMargeBotV1(),
  createMargeBotV2(),
  createSprintBotV1(),
  createSprintBotV2(),
  createTaktikBotV1(),
  createZufallFixBotV1(),
]);

export function findBuiltinBot(id) {
  return BUILTIN_BOTS.find((bot) => bot.id === id) || null;
}

export function requireBuiltinBot(id) {
  const bot = findBuiltinBot(id);
  if (!bot) throw new Error(`Unknown built-in bot id: ${id}`);
  return bot;
}

export function listBuiltinBots() {
  return [...BUILTIN_BOTS];
}

function legalBid(target, moment) {
  if (moment.maxValidBid === null) return null;
  const rounded = Math.round(target);
  return Math.max(moment.minValidBid, Math.min(moment.maxValidBid, rounded));
}
