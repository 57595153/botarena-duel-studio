/**
 * BotArena replay codec: JSON log export/import, SHA-256 verification,
 * rule-consistent log validation, combined-step replay frames and plain-English
 * explanations of why each order was won, lost or left unsold.
 */

import {
  ARENA_RULES,
  COST_PER_UNIT,
  ORDER_COUNT,
  PLAYINGS_PER_DUEL,
  START_CAPACITY,
  validateBid,
} from './bot-interface.js';
import { DUEL_LOG_SCHEMA, hashDuelLog } from './duel-engine.js';

/** Serialize a full duel log into a deterministic, hash-stamped JSON export. */
export function exportDuelLogJson(log) {
  const check = validateDuelLog(log);
  if (!check.valid) throw new Error(`Cannot export an invalid duel log: ${check.errors[0]}`);
  return `${JSON.stringify(
    {
      format: DUEL_EXPORT_FORMAT,
      hashAlgorithm: HASH_ALGORITHM,
      logHash: hashDuelLog(log),
      log,
    },
    null,
    2,
  )}\n`;
}

/** Import and verify a BotArena JSON duel log (export wrapper or raw log). */
export function importDuelLogJson(jsonText) {
  if (typeof jsonText !== 'string' || jsonText.trim().length === 0) {
    throw new Error('Paste or choose a JSON duel log first.');
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`That is not valid JSON: ${error.message}`);
  }
  if (!isObject(parsed)) throw new Error('A BotArena export is a JSON object.');

  let log;
  let claimedHash = null;
  let source;
  if (parsed.format === DUEL_EXPORT_FORMAT) {
    if (parsed.hashAlgorithm !== HASH_ALGORITHM) {
      throw new Error(`Unsupported hashAlgorithm. Expected "${HASH_ALGORITHM}".`);
    }
    if (typeof parsed.logHash !== 'string' || !HEX_64.test(parsed.logHash.toLowerCase())) {
      throw new Error('The export is missing its 64-character SHA-256 logHash.');
    }
    log = parsed.log;
    claimedHash = parsed.logHash.toLowerCase();
    source = 'export';
  } else if (parsed.schema === DUEL_LOG_SCHEMA) {
    log = parsed;
    source = 'raw';
  } else {
    throw new Error('Unrecognized JSON. Choose a BotArena duel-log export or a raw log carrying the BotArena schema.');
  }

  const check = validateDuelLog(log);
  if (!check.valid) {
    const more = check.errors.length > 1 ? ` (+${check.errors.length - 1} more)` : '';
    throw new Error(`Invalid BotArena duel log: ${check.errors[0]}${more}`);
  }
  const hash = hashDuelLog(log);
  if (claimedHash !== null && claimedHash !== hash) {
    throw new Error(`Log hash mismatch: the export claims ${claimedHash.slice(0, 16)}… but the content hashes to ${hash.slice(0, 16)}…. The log changed after export.`);
  }
  return { log, hash, shortHash: shortLogHash(hash), source };
}

/** Independently replay a log's bids and state transitions; returns every rule break found. */
export function validateDuelLog(log) {
  const errors = [];
  const add = (message) => {
    if (errors.length < 40) errors.push(message);
  };
  if (!isObject(log)) return { valid: false, errors: ['log is not a JSON object'] };

  if (log.schema !== DUEL_LOG_SCHEMA) add(`schema must be ${DUEL_LOG_SCHEMA}`);
  if (typeof log.seed !== 'string') add('seed must be a string');

  if (!isObject(log.ruleset)) {
    add('ruleset is missing');
  } else {
    for (const [key, value] of Object.entries(ARENA_RULES)) {
      if (log.ruleset[key] !== value) add(`ruleset.${key} must be ${value}`);
    }
  }

  if (!Array.isArray(log.orders) || log.orders.length !== ORDER_COUNT) {
    add(`orders must hold exactly ${ORDER_COUNT} orders`);
  } else {
    for (let i = 0; i < ORDER_COUNT; i += 1) {
      const order = log.orders[i];
      if (!isObject(order)) {
        add(`orders[${i}] is not an object`);
        continue;
      }
      if (order.orderIndex !== i) add(`orders[${i}].orderIndex must be ${i}`);
      if (!isInt(order.size) || order.size < ARENA_RULES.minOrderSize || order.size > ARENA_RULES.maxOrderSize) {
        add(`orders[${i}].size must be an integer in 1..5`);
      }
      if (!isInt(order.ceiling) || order.ceiling < ARENA_RULES.minCeiling || order.ceiling > ARENA_RULES.maxCeiling) {
        add(`orders[${i}].ceiling must be an integer in 8..28`);
      }
    }
  }

  for (const key of ['A', 'B']) {
    const entrant = log.entrants && log.entrants[key];
    if (!isObject(entrant)) add(`entrants.${key} is missing`);
    else {
      for (const field of ['id', 'name', 'version', 'family']) {
        if (typeof entrant[field] !== 'string' || entrant[field].length === 0) {
          add(`entrants.${key}.${field} must be a non-empty string`);
        }
      }
    }
  }

  if (!Array.isArray(log.playings) || log.playings.length !== PLAYINGS_PER_DUEL) {
    add(`playings must hold exactly ${PLAYINGS_PER_DUEL} playings`);
    return { valid: false, errors };
  }

  const expectedSeats = [
    { seat1: 'A', seat2: 'B' },
    { seat1: 'B', seat2: 'A' },
  ];
  const expectedPlayingScores = [];

  for (let p = 0; p < PLAYINGS_PER_DUEL; p += 1) {
    const playing = log.playings[p];
    if (!isObject(playing)) {
      add(`playings[${p}] is not an object`);
      expectedPlayingScores.push({ A: 0, B: 0 });
      continue;
    }
    if (playing.playing !== p + 1) add(`playings[${p}].playing must be ${p + 1}`);
    const seatMap = expectedSeats[p];
    if (!isObject(playing.seats) || playing.seats.seat1 !== seatMap.seat1 || playing.seats.seat2 !== seatMap.seat2) {
      add(`playings[${p}].seats must be ${seatMap.seat1} in Seat 1 and ${seatMap.seat2} in Seat 2`);
    }
    if (!Array.isArray(playing.steps) || playing.steps.length !== ORDER_COUNT) {
      add(`playings[${p}].steps must hold exactly ${ORDER_COUNT} steps`);
      expectedPlayingScores.push({ A: 0, B: 0 });
      continue;
    }

    const state = {
      seat1: { capacity: START_CAPACITY, score: 0 },
      seat2: { capacity: START_CAPACITY, score: 0 },
    };

    for (let i = 0; i < ORDER_COUNT; i += 1) {
      const step = playing.steps[i];
      const order = Array.isArray(log.orders) ? log.orders[i] : null;
      const where = `playings[${p}].steps[${i}]`;
      if (!isObject(step)) {
        add(`${where} is not an object`);
        continue;
      }
      if (!order || !isObject(order)) continue;
      if (step.orderIndex !== i) add(`${where}.orderIndex must be ${i}`);
      if (step.size !== order.size) add(`${where}.size must match orders[${i}].size`);
      if (step.ceiling !== order.ceiling) add(`${where}.ceiling must match orders[${i}].ceiling`);
      if (step.cost !== order.size * COST_PER_UNIT) add(`${where}.cost must be ${order.size * COST_PER_UNIT}`);
      if (step.minValidBid !== order.size * COST_PER_UNIT + 1) add(`${where}.minValidBid must be ${order.size * COST_PER_UNIT + 1}`);

      const beforeOk =
        isObject(step.before) &&
        isObject(step.before.seat1) &&
        isObject(step.before.seat2) &&
        step.before.seat1.capacity === state.seat1.capacity &&
        step.before.seat1.score === state.seat1.score &&
        step.before.seat2.capacity === state.seat2.capacity &&
        step.before.seat2.score === state.seat2.score;
      if (!beforeOk) add(`${where}.before does not continue the previous state`);

      const moment1 = { size: order.size, ceiling: order.ceiling, capacity: state.seat1.capacity, cost: order.size * COST_PER_UNIT, minValidBid: order.size * COST_PER_UNIT + 1 };
      const moment2 = { size: order.size, ceiling: order.ceiling, capacity: state.seat2.capacity, cost: order.size * COST_PER_UNIT, minValidBid: order.size * COST_PER_UNIT + 1 };
      const bids = isObject(step.bids) ? step.bids : {};
      const check1 = checkBidEntry(bids.seat1, 1, seatMap.seat1, moment1);
      const check2 = checkBidEntry(bids.seat2, 2, seatMap.seat2, moment2);
      for (const issue of [...check1.issues, ...check2.issues]) add(`${where}: ${issue}`);

      const valid = [];
      if (check1.kind === 'bid') valid.push({ seat: 1, bid: check1.bid });
      if (check2.kind === 'bid') valid.push({ seat: 2, bid: check2.bid });

      let expectedOutcome;
      if (valid.length === 0) {
        expectedOutcome = { winnerSeat: null, winnerEntrant: null, winningBid: null, decision: 'no-valid-bids', tie: false, payment: 0, profit: 0 };
      } else {
        const winningBid = Math.min(...valid.map((entry) => entry.bid));
        const leaders = valid.filter((entry) => entry.bid === winningBid).map((entry) => entry.seat);
        const winnerSeat = leaders.length > 1 ? 1 : leaders[0];
        const decision = leaders.length > 1 ? 'tie-seat-1' : valid.length === 1 ? 'sole-valid-bid' : 'lowest-valid-bid';
        const profit = winningBid - order.size * COST_PER_UNIT;
        if (winnerSeat === 1) {
          state.seat1.capacity -= order.size;
          state.seat1.score += profit;
        } else {
          state.seat2.capacity -= order.size;
          state.seat2.score += profit;
        }
        expectedOutcome = {
          winnerSeat,
          winnerEntrant: seatMap[`seat${winnerSeat}`],
          winningBid,
          decision,
          tie: decision === 'tie-seat-1',
          payment: winningBid,
          profit,
        };
      }

      const outcome = isObject(step.outcome) ? step.outcome : {};
      for (const field of ['winnerSeat', 'winnerEntrant', 'winningBid', 'decision', 'tie', 'payment', 'profit']) {
        if (outcome[field] !== expectedOutcome[field]) {
          add(`${where}.outcome.${field} should be ${JSON.stringify(expectedOutcome[field])}, found ${JSON.stringify(outcome[field])}`);
        }
      }

      const afterOk =
        isObject(step.after) &&
        isObject(step.after.seat1) &&
        isObject(step.after.seat2) &&
        step.after.seat1.capacity === state.seat1.capacity &&
        step.after.seat1.score === state.seat1.score &&
        step.after.seat2.capacity === state.seat2.capacity &&
        step.after.seat2.score === state.seat2.score;
      if (!afterOk) add(`${where}.after does not match bids and state`);
    }

    const totals = { A: 0, B: 0 };
    totals[seatMap.seat1] += state.seat1.score;
    totals[seatMap.seat2] += state.seat2.score;
    expectedPlayingScores.push(totals);
    if (!isObject(playing.totals) || playing.totals.A !== totals.A || playing.totals.B !== totals.B) {
      add(`playings[${p}].totals should be ${JSON.stringify(totals)}`);
    }
  }

  const scores = {
    A: expectedPlayingScores[0].A + expectedPlayingScores[1].A,
    B: expectedPlayingScores[0].B + expectedPlayingScores[1].B,
  };
  const diff = scores.A - scores.B;
  const winner = diff > 0 ? 'A' : diff < 0 ? 'B' : null;
  const winnerId = winner && log.entrants && log.entrants[winner] ? log.entrants[winner].id : null;
  const expectedFinal = { scores, winner, winnerId, margin: Math.abs(diff), draw: diff === 0 };
  if (!isObject(log.final)) {
    add('final is missing');
  } else {
    for (const field of ['winner', 'winnerId', 'margin', 'draw']) {
      if (log.final[field] !== expectedFinal[field]) add(`final.${field} should be ${JSON.stringify(expectedFinal[field])}`);
    }
    if (!isObject(log.final.scores) || log.final.scores.A !== scores.A || log.final.scores.B !== scores.B) {
      add(`final.scores should be ${JSON.stringify(scores)}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

/** Build cumulative state for combined replay step 0..60 (playing 1, then playing 2). */
export function getReplayFrame(log, requestedStep) {
  const numeric = Number(requestedStep);
  const clamped = Number.isFinite(numeric) ? Math.max(0, Math.min(REPLAY_TOTAL_STEPS, Math.trunc(numeric))) : 0;
  const firstPlaying = log.playings[0];

  if (clamped === 0) {
    return {
      step: 0,
      totalSteps: REPLAY_TOTAL_STEPS,
      playingIndex: 0,
      playingNumber: 1,
      localStep: null,
      orderIndex: null,
      playing: firstPlaying,
      seats: { ...firstPlaying.seats },
      stepEntry: null,
      scores: { A: 0, B: 0 },
      capacitiesBySeat: { seat1: START_CAPACITY, seat2: START_CAPACITY },
      capacitiesByEntrant: { A: START_CAPACITY, B: START_CAPACITY },
      complete: false,
    };
  }

  const playingIndex = Math.floor((clamped - 1) / ORDER_COUNT);
  const localStep = clamped - 1 - playingIndex * ORDER_COUNT;
  const playing = log.playings[playingIndex];
  const stepEntry = playing.steps[localStep];
  const seats = playing.seats;
  const currentByEntrant = {
    [seats.seat1]: stepEntry.after.seat1.score,
    [seats.seat2]: stepEntry.after.seat2.score,
  };
  const base = playingIndex === 1 ? log.playings[0].totals : { A: 0, B: 0 };

  return {
    step: clamped,
    totalSteps: REPLAY_TOTAL_STEPS,
    playingIndex,
    playingNumber: playingIndex + 1,
    localStep,
    orderIndex: stepEntry.orderIndex,
    playing,
    seats: { ...seats },
    stepEntry,
    scores: {
      A: base.A + currentByEntrant.A,
      B: base.B + currentByEntrant.B,
    },
    capacitiesBySeat: {
      seat1: stepEntry.after.seat1.capacity,
      seat2: stepEntry.after.seat2.capacity,
    },
    capacitiesByEntrant: {
      [seats.seat1]: stepEntry.after.seat1.capacity,
      [seats.seat2]: stepEntry.after.seat2.capacity,
    },
    complete: clamped === REPLAY_TOTAL_STEPS,
  };
}

/** Explain the result of one order in plain language (winner, tie rule, pass, invalid or unsold). */
export function describeOrderOutcome(step, log) {
  const bids = step.bids;
  const outcome = step.outcome;
  const seat1Meta = log.entrants[bids.seat1.entrant];
  const seat2Meta = log.entrants[bids.seat2.entrant];
  const seat1Name = botLabel(seat1Meta);
  const seat2Name = botLabel(seat2Meta);
  const winnerMeta = outcome.winnerEntrant ? log.entrants[outcome.winnerEntrant] : null;
  const winnerName = winnerMeta ? botLabel(winnerMeta) : null;

  const seatLine = (seat, meta, entry) => {
    let text;
    let note;
    if (entry.kind === 'bid') {
      text = `Bid ${entry.bid} · valid`;
      note = `Above cost ${step.cost}; at or below ceiling ${step.ceiling}.`;
    } else if (entry.kind === 'pass') {
      text = 'Pass';
      note = 'No bid submitted.';
    } else {
      text = entry.raw === null ? 'Invalid bid' : `Invalid bid (${String(entry.raw)})`;
      note = entry.reason || 'Not a valid bid.';
    }
    return {
      seat,
      entrant: entry.entrant,
      botName: botLabel(meta),
      kind: entry.kind,
      valid: entry.kind === 'bid',
      bid: entry.bid,
      text,
      note,
    };
  };

  let headline;
  let detail;
  if (outcome.decision === 'no-valid-bids') {
    headline = 'Unsold: no valid bid';
    detail = `${seat1Name} ${bidPhrase(bids.seat1)}; ${seat2Name} ${bidPhrase(bids.seat2)}. With no valid bid, the order goes to nobody: no capacity is spent and no points move.`;
  } else if (outcome.decision === 'tie-seat-1') {
    headline = 'Seat 1 wins the equal-bid tie';
    detail = `Both seats bid ${outcome.winningBid}. Seat 1 has fixed tie priority, so ${winnerName} takes the ${step.size}-unit order: pays ${outcome.payment}, costs ${step.cost}, profit +${outcome.profit}.`;
  } else if (outcome.decision === 'lowest-valid-bid') {
    headline = `Seat ${outcome.winnerSeat} wins on the lower bid`;
    detail = `Seat 1 bid ${bids.seat1.bid} and Seat 2 bid ${bids.seat2.bid}. ${winnerName} made the lower valid bid (${outcome.winningBid}): pays ${outcome.payment}, costs ${step.cost}, profit +${outcome.profit}.`;
  } else {
    headline = `Seat ${outcome.winnerSeat} wins as the only valid bid`;
    detail = `${seat1Name} ${bidPhrase(bids.seat1)}; ${seat2Name} ${bidPhrase(bids.seat2)}. ${winnerName} takes the order at ${outcome.winningBid}: pays ${outcome.payment}, costs ${step.cost}, profit +${outcome.profit}.`;
  }

  return {
    headline,
    detail,
    winnerSeat: outcome.winnerSeat,
    winnerName,
    winningBid: outcome.winningBid,
    profit: outcome.profit,
    cost: step.cost,
    payment: outcome.payment,
    decision: outcome.decision,
    tie: outcome.tie,
    seatLines: [seatLine(1, seat1Meta, bids.seat1), seatLine(2, seat2Meta, bids.seat2)],
  };
}

/** Short uppercase hash prefix shown in proof strips (default 16 hex characters). */
export function shortLogHash(logOrHash, length = 16) {
  const hash = typeof logOrHash === 'string' ? logOrHash : hashDuelLog(logOrHash);
  return hash.slice(0, length).toUpperCase();
}

// ---- internal validation helpers ----

export const DUEL_EXPORT_FORMAT = 'botarena.duel-log-export/v1';
export const HASH_ALGORITHM = 'SHA-256(canonical-json(log))';
export const REPLAY_TOTAL_STEPS = ORDER_COUNT * PLAYINGS_PER_DUEL;
const HEX_64 = /^[0-9a-f]{64}$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isInt(value) {
  return typeof value === 'number' && Number.isInteger(value);
}

function botLabel(entrant) {
  return `${entrant.name} v${entrant.version}`;
}

function bidPhrase(entry) {
  if (!entry) return 'made no bid';
  if (entry.kind === 'bid') return `bid ${entry.bid}`;
  if (entry.kind === 'pass') return 'passed';
  return 'made an invalid bid';
}

function checkBidEntry(entry, seat, expectedEntrant, moment) {
  const issues = [];
  if (!isObject(entry)) return { issues: [`bids.seat${seat} is missing`], kind: null, bid: null };
  if (entry.entrant !== expectedEntrant) issues.push(`bids.seat${seat}.entrant should be ${expectedEntrant}`);
  if (!['bid', 'pass', 'invalid'].includes(entry.kind)) {
    issues.push(`bids.seat${seat}.kind is not bid, pass or invalid`);
    return { issues, kind: null, bid: null };
  }
  if (entry.kind === 'bid') {
    const check = validateBid(entry.bid, moment);
    if (!check.valid) issues.push(`bids.seat${seat} marks an invalid bid as valid (${check.reason})`);
    if (entry.raw !== entry.bid) issues.push(`bids.seat${seat}.raw should match bid`);
    return { issues, kind: 'bid', bid: entry.bid };
  }
  if (entry.kind === 'pass') {
    if (entry.bid !== null) issues.push(`bids.seat${seat} pass must carry bid: null`);
    if (entry.raw !== null) issues.push(`bids.seat${seat} pass must carry raw: null`);
    return { issues, kind: 'pass', bid: null };
  }
  if (entry.bid !== null) issues.push(`bids.seat${seat} invalid entry must carry bid: null`);
  const rawOk = entry.raw === null || ['string', 'number', 'boolean'].includes(typeof entry.raw);
  if (!rawOk) issues.push(`bids.seat${seat}.raw must be a JSON primitive or null`);
  if (isInt(entry.raw) && validateBid(entry.raw, moment).valid) {
    issues.push(`bids.seat${seat} marks a valid integer as invalid`);
  }
  return { issues, kind: 'invalid', bid: null };
}
