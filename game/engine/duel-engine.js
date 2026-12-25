/**
 * BotArena deterministic primitives and duel engine.
 *
 *   runDuel({ seed, botA, botB })  -> full two-playing duel log (seats swapped)
 *   generateOrderSequence(seed)    -> 30 deterministic orders (size 1..5, ceiling 8..28)
 *   playOrderSequence(options)     -> one 30-order playing from fresh 24 capacity
 *   hashDuelLog(log)               -> SHA-256 of canonical JSON log
 */

import {
  ARENA_RULES,
  COST_PER_UNIT,
  ORDER_COUNT,
  PLAYINGS_PER_DUEL,
  START_CAPACITY,
  createMoment,
  describeBot,
  requestBotBid,
} from './bot-interface.js';

export const DUEL_LOG_SCHEMA = 'botarena.duel-log/v1';

/** Run one complete fair duel: same 30 orders twice, with Seat 1 and Seat 2 swapped. */
export function runDuel({ seed, botA, botB }) {
  if (!botA || !botB) throw new Error('runDuel requires botA and botB');
  const seedText = String(seed);
  const orders = generateOrderSequence(seedText);

  const playing1 = playOrderSequence({
    orders,
    seat1Bot: botA,
    seat2Bot: botB,
    seatEntrants: { seat1: 'A', seat2: 'B' },
  });
  const playing2 = playOrderSequence({
    orders,
    seat1Bot: botB,
    seat2Bot: botA,
    seatEntrants: { seat1: 'B', seat2: 'A' },
  });

  const entrants = { A: describeBot(botA), B: describeBot(botB) };
  const scores = {
    A: playing1.totals.A + playing2.totals.A,
    B: playing1.totals.B + playing2.totals.B,
  };
  const diff = scores.A - scores.B;
  const winner = diff > 0 ? 'A' : diff < 0 ? 'B' : null;

  return {
    schema: DUEL_LOG_SCHEMA,
    ruleset: { ...ARENA_RULES },
    seed: seedText,
    orders,
    entrants,
    playings: [
      { playing: 1, seats: { seat1: 'A', seat2: 'B' }, steps: playing1.steps, totals: playing1.totals },
      { playing: 2, seats: { seat1: 'B', seat2: 'A' }, steps: playing2.steps, totals: playing2.totals },
    ],
    final: {
      scores,
      winner,
      winnerId: winner === null ? null : entrants[winner].id,
      margin: Math.abs(diff),
      draw: diff === 0,
    },
  };
}

/** Generate exactly 30 orders from a seed text with Mulberry32 over FNV-1a/xmur mixing. */
export function generateOrderSequence(seed, count = ORDER_COUNT) {
  const rng = createSeededRng(String(seed));
  const orders = [];
  for (let orderIndex = 0; orderIndex < count; orderIndex += 1) {
    const sizeSpan = ARENA_RULES.maxOrderSize - ARENA_RULES.minOrderSize + 1;
    const ceilingSpan = ARENA_RULES.maxCeiling - ARENA_RULES.minCeiling + 1;
    const size = ARENA_RULES.minOrderSize + Math.floor(rng() * sizeSpan);
    const ceiling = ARENA_RULES.minCeiling + Math.floor(rng() * ceilingSpan);
    orders.push({ orderIndex, size, ceiling });
  }
  return orders;
}

/** Play one 30-order sequence with two bots starting from 24 capacity each. */
export function playOrderSequence({ orders, seat1Bot, seat2Bot, seatEntrants = { seat1: 'A', seat2: 'B' } }) {
  const states = {
    seat1: { bot: seat1Bot, capacity: START_CAPACITY, score: 0 },
    seat2: { bot: seat2Bot, capacity: START_CAPACITY, score: 0 },
  };
  const steps = [];

  for (const order of orders) {
    const before = seatSnapshot(states);
    const moment1 = createMoment({
      orderIndex: order.orderIndex,
      size: order.size,
      ceiling: order.ceiling,
      capacity: states.seat1.capacity,
      seat: 1,
    });
    const moment2 = createMoment({
      orderIndex: order.orderIndex,
      size: order.size,
      ceiling: order.ceiling,
      capacity: states.seat2.capacity,
      seat: 2,
    });

    // Sealed bids: both bots decide from the order, their own capacity and their seat only.
    const choice1 = requestBotBid(seat1Bot, moment1);
    const choice2 = requestBotBid(seat2Bot, moment2);
    const auction = resolveAuction(choice1, choice2, order, states);
    const after = seatSnapshot(states);
    const winnerEntrant = auction.winnerSeat === null ? null : seatEntrants[`seat${auction.winnerSeat}`];

    steps.push({
      orderIndex: order.orderIndex,
      size: order.size,
      ceiling: order.ceiling,
      cost: order.size * COST_PER_UNIT,
      minValidBid: order.size * COST_PER_UNIT + 1,
      before,
      bids: {
        seat1: { entrant: seatEntrants.seat1, ...choice1 },
        seat2: { entrant: seatEntrants.seat2, ...choice2 },
      },
      outcome: {
        winnerSeat: auction.winnerSeat,
        winnerEntrant,
        winningBid: auction.winningBid,
        decision: auction.decision,
        tie: auction.tie,
        payment: auction.payment,
        profit: auction.profit,
      },
      after,
    });
  }

  const totals = { A: 0, B: 0 };
  totals[seatEntrants.seat1] += states.seat1.score;
  totals[seatEntrants.seat2] += states.seat2.score;
  return { steps, totals };
}

/** SHA-256 of the canonical JSON form of a duel log. */
export function hashDuelLog(log) {
  return sha256Hex(canonicalJsonStringify(log));
}

/** Synchronous SHA-256 (hex) for canonical duel log hashing; UTF-8 input. */
export function sha256Hex(message) {
  const bytes = new TextEncoder().encode(String(message));
  const bitLength = bytes.length * 8;
  const paddedLength = ((bytes.length + 9 + 63) >> 6) << 6;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0];
    let b = h[1];
    let c = h[2];
    let d = h[3];
    let e = h[4];
    let f = h[5];
    let g = h[6];
    let hh = h[7];
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  let hex = '';
  for (let i = 0; i < 8; i += 1) hex += h[i].toString(16).padStart(8, '0');
  return hex;
}

/** Stable JSON: object keys sorted lexicographically at every depth. */
export function canonicalJsonStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJsonStringify(item)).join(',')}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJsonStringify(value[key])}`).join(',')}}`;
}

/** Deterministic PRNG seeded from arbitrary text (FNV-1a + xmur avalanche -> Mulberry32). */
export function createSeededRng(seedText) {
  let h = 2166136261 >>> 0;
  const text = String(seedText ?? '');
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909) >>> 0;
  h ^= h >>> 16;
  let state = h >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- internal duel helpers ----

function rotr(value, bits) {
  return (value >>> bits) | (value << (32 - bits));
}

function seatSnapshot(states) {
  return {
    seat1: { capacity: states.seat1.capacity, score: states.seat1.score },
    seat2: { capacity: states.seat2.capacity, score: states.seat2.score },
  };
}

function resolveAuction(seat1Choice, seat2Choice, order, states) {
  const validBids = [];
  if (seat1Choice.kind === 'bid') validBids.push({ seat: 1, bid: seat1Choice.bid });
  if (seat2Choice.kind === 'bid') validBids.push({ seat: 2, bid: seat2Choice.bid });

  if (validBids.length === 0) {
    return { winnerSeat: null, winningBid: null, decision: 'no-valid-bids', tie: false, payment: 0, profit: 0 };
  }

  const winningBid = Math.min(...validBids.map((entry) => entry.bid));
  const leaders = validBids.filter((entry) => entry.bid === winningBid).map((entry) => entry.seat);
  const winnerSeat = leaders.length > 1 ? 1 : leaders[0];
  const decision = leaders.length > 1 ? 'tie-seat-1' : validBids.length === 1 ? 'sole-valid-bid' : 'lowest-valid-bid';
  const cost = order.size * COST_PER_UNIT;
  const profit = winningBid - cost;
  const winner = states[`seat${winnerSeat}`];
  if (winner.capacity < order.size) {
    throw new Error(`internal error: winning seat ${winnerSeat} lacks capacity ${order.size}`);
  }
  winner.capacity -= order.size;
  winner.score += profit;

  return { winnerSeat, winningBid, decision, tie: decision === 'tie-seat-1', payment: winningBid, profit };
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export { ORDER_COUNT, PLAYINGS_PER_DUEL, START_CAPACITY };
