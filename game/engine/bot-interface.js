/**
 * BotArena bot interface and sealed-bid validity rules.
 * A bot is { id, name, version, family, description, decideBid(moment) }.
 * decideBid sees only public order facts and the bot's OWN remaining capacity,
 * and returns an integer bid or null (pass). Pure JS only: no dynamic code execution.
 */

/** Build the read-only moment passed to a bot's decideBid(moment). */
export function createMoment({ orderIndex, size, ceiling, capacity, seat }) {
  const cost = size * COST_PER_UNIT;
  const canCarry = capacity >= size;
  const minValidBid = cost + 1;
  const maxValidBid = canCarry && ceiling >= minValidBid ? ceiling : null;
  return Object.freeze({
    orderIndex,
    ordersLeft: ORDER_COUNT - orderIndex,
    size,
    ceiling,
    capacity,
    seat,
    costPerUnit: COST_PER_UNIT,
    cost,
    minValidBid,
    maxValidBid,
  });
}

/** Check an integer bid against the four validity rules. */
export function validateBid(bid, moment) {
  if (bid === null || bid === undefined) {
    return { valid: false, kind: 'pass', reason: 'pass' };
  }
  if (typeof bid !== 'number' || !Number.isFinite(bid) || !Number.isInteger(bid)) {
    return { valid: false, kind: 'invalid', reason: 'bid must be a whole number' };
  }
  if (moment.capacity < moment.size) {
    return {
      valid: false,
      kind: 'invalid',
      reason: `not enough capacity: order needs ${moment.size}, only ${moment.capacity} left`,
    };
  }
  if (moment.ceiling < moment.minValidBid) {
    return {
      valid: false,
      kind: 'invalid',
      reason: `ceiling ${moment.ceiling} is below the lowest valid bid ${moment.minValidBid}`,
    };
  }
  if (bid <= moment.cost) {
    return { valid: false, kind: 'invalid', reason: `bid ${bid} must be above cost ${moment.cost} (3 x ${moment.size})` };
  }
  if (bid > moment.ceiling) {
    return { valid: false, kind: 'invalid', reason: `bid ${bid} exceeds ceiling ${moment.ceiling}` };
  }
  return { valid: true, kind: 'bid', reason: 'valid bid' };
}

/** Ask one bot for a sealed bid and normalize the result for the log. */
export function requestBotBid(bot, moment) {
  if (!bot || typeof bot.decideBid !== 'function') {
    return { kind: 'invalid', bid: null, raw: null, reason: 'bot has no decideBid(moment) function' };
  }
  let raw;
  try {
    raw = bot.decideBid(moment);
  } catch (error) {
    return {
      kind: 'invalid',
      bid: null,
      raw: null,
      reason: `decideBid threw: ${error && error.message ? error.message : String(error)}`,
    };
  }
  return normalizeBid(raw, moment);
}

/** Freeze a bot definition and validate that it carries decideBid. */
export function createBot(definition) {
  if (!definition || typeof definition.decideBid !== 'function') {
    throw new Error('createBot requires a decideBid(moment) function');
  }
  return Object.freeze({
    id: String(definition.id),
    name: String(definition.name),
    version: String(definition.version),
    family: String(definition.family || definition.name),
    description: String(definition.description || ''),
    decideBid: definition.decideBid,
  });
}

export function normalizeBid(raw, moment) {
  if (raw === null || raw === undefined) {
    return { kind: 'pass', bid: null, raw: null, reason: 'pass' };
  }
  if (typeof raw !== 'number' || !Number.isFinite(raw) || !Number.isInteger(raw)) {
    const shown = typeof raw === 'string' ? JSON.stringify(raw) : String(raw);
    return {
      kind: 'invalid',
      bid: null,
      raw: jsonSafeRaw(raw),
      reason: `returned ${shown}; must be a whole number or null`,
    };
  }
  const check = validateBid(raw, moment);
  if (check.valid) return { kind: 'bid', bid: raw, raw, reason: check.reason };
  return { kind: 'invalid', bid: null, raw, reason: check.reason };
}

export function describeBot(bot) {
  return {
    id: bot.id,
    name: bot.name,
    version: bot.version,
    family: bot.family || bot.name,
    description: bot.description || '',
  };
}

export function botLabel(bot) {
  return `${bot.name} v${bot.version}`;
}

export function jsonSafeRaw(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : String(raw);
  if (typeof raw === 'string' || typeof raw === 'boolean') return raw;
  return `[${typeof raw}]`;
}

export const COST_PER_UNIT = 3;
export const START_CAPACITY = 24;
export const ORDER_COUNT = 30;
export const PLAYINGS_PER_DUEL = 2;
export const SEAT_PRIORITY = 1;
export const MIN_ORDER_SIZE = 1;
export const MAX_ORDER_SIZE = 5;
export const MIN_CEILING = 8;
export const MAX_CEILING = 28;

export const ARENA_RULES = Object.freeze({
  orderCount: ORDER_COUNT,
  playingsPerDuel: PLAYINGS_PER_DUEL,
  startCapacity: START_CAPACITY,
  costPerUnit: COST_PER_UNIT,
  seatPriority: SEAT_PRIORITY,
  minOrderSize: MIN_ORDER_SIZE,
  maxOrderSize: MAX_ORDER_SIZE,
  minCeiling: MIN_CEILING,
  maxCeiling: MAX_CEILING,
});

export const BOT_INTERFACE_DOC = Object.freeze({
  signature: 'decideBid(moment) -> integer bid | null',
  moment: [
    ['orderIndex', '0..29, zero-based position in the order sequence'],
    ['ordersLeft', 'orders remaining including this one (30 - orderIndex)'],
    ['size', '1..5 capacity units this order needs'],
    ['ceiling', '8..28 maximum allowed bid in points'],
    ['capacity', 'this bot\'s OWN remaining capacity units (0..24)'],
    ['seat', '1 or 2; Seat 1 wins equal-bid ties'],
    ['costPerUnit', '3 points per capacity unit'],
    ['cost', 'size * 3 (the bid must be strictly above this)'],
    ['minValidBid', 'cost + 1'],
    ['maxValidBid', 'ceiling when capacity >= size and ceiling >= cost + 1, else null (pass)'],
  ],
  validity: [
    'bid must be a whole number (integer)',
    'bid > 3 * size (strictly above cost)',
    'bid <= ceiling',
    'size <= remaining capacity',
    'lowest valid bid wins; equal bids go to Seat 1 (fixed seat priority)',
    'an order with no valid bid goes to nobody; the winner pays its own bid and earns bid - 3*size',
  ],
});
