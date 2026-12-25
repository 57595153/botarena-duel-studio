/**
 * Bot version comparison on identical tasks:
 * version X and version Y each face the same three opponents on the same three seeds.
 * Each duel is the full fair duel (30 orders played twice, seats swapped).
 * Lists every order where the candidate's result (order winner or profit) changed.
 */

import { runDuel } from './duel-engine.js';

export const COMPARISON_SEEDS = Object.freeze(['compare-01', 'compare-02', 'compare-03']);
export const COMPARISON_OPPONENT_COUNT = 3;
export const COMPARISON_SEED_COUNT = 3;

function labelOf(bot) {
  return `${bot.name} v${bot.version}`;
}

function outcomeOf(candidateScore, opponentScore) {
  if (candidateScore > opponentScore) return 'win';
  if (candidateScore < opponentScore) return 'loss';
  return 'draw';
}

function candidatePerspective(step, playing) {
  const candidateSeat = playing.seats.seat1 === 'A' ? 1 : 2;
  const candidateEntry = step.bids[`seat${candidateSeat}`];
  const opponentEntry = step.bids[`seat${candidateSeat === 1 ? 2 : 1}`];
  let outcome;
  if (step.outcome.winnerSeat === null) outcome = 'unsold';
  else if (step.outcome.winnerEntrant === 'A') outcome = 'won';
  else outcome = 'lost';
  const profit = outcome === 'won' ? step.outcome.profit : 0;
  return {
    outcome,
    profit,
    bid: candidateEntry.bid,
    bidKind: candidateEntry.kind,
    raw: candidateEntry.raw,
    candidateSeat,
    opponentOutcome: outcome === 'won' ? 'lost' : outcome === 'lost' ? 'won' : outcome,
    opponentProfit: outcome === 'lost' ? step.outcome.profit : 0,
    opponentBid: opponentEntry.bid,
    opponentBidKind: opponentEntry.kind,
  };
}

function emptyTally() {
  return { wins: 0, draws: 0, losses: 0, totalDiff: 0, totalScore: 0, totalOpponentScore: 0 };
}

function addTally(tally, duel) {
  if (duel.outcome === 'win') tally.wins += 1;
  else if (duel.outcome === 'draw') tally.draws += 1;
  else tally.losses += 1;
  tally.totalDiff += duel.diff;
  tally.totalScore += duel.candidateScore;
  tally.totalOpponentScore += duel.opponentScore;
}

function finalizeTally(tally, count) {
  return {
    ...tally,
    avgDiff: count === 0 ? 0 : tally.totalDiff / count,
    avgScore: count === 0 ? 0 : tally.totalScore / count,
  };
}

function describeBidOutcome(side) {
  if (side.outcome === 'won') return `won +${side.profit}`;
  if (side.outcome === 'lost') return 'lost';
  return 'unsold';
}

export function evaluateCandidateAgainstOpponent(seed, candidateBot, opponentBot) {
  const log = runDuel({ seed, botA: candidateBot, botB: opponentBot });
  return {
    candidateScore: log.final.scores.A,
    opponentScore: log.final.scores.B,
    diff: log.final.scores.A - log.final.scores.B,
    outcome: outcomeOf(log.final.scores.A, log.final.scores.B),
    log,
  };
}

export function listChangedOrders(xLog, yLog, context) {
  const changed = [];
  for (let p = 0; p < xLog.playings.length; p += 1) {
    const xPlaying = xLog.playings[p];
    const yPlaying = yLog.playings[p];
    for (let i = 0; i < xPlaying.steps.length; i += 1) {
      const xStep = xPlaying.steps[i];
      const yStep = yPlaying.steps[i];
      const xSide = candidatePerspective(xStep, xPlaying);
      const ySide = candidatePerspective(yStep, yPlaying);
      const outcomeChanged = xSide.outcome !== ySide.outcome;
      const profitChanged = xSide.profit !== ySide.profit;
      if (!outcomeChanged && !profitChanged) continue;
      changed.push({
        opponentId: context.opponentId,
        opponentLabel: context.opponentLabel,
        seed: context.seed,
        playingNumber: p + 1,
        orderIndex: i,
        orderNumber: i + 1,
        size: xStep.size,
        ceiling: xStep.ceiling,
        cost: xStep.cost,
        x: {
          ...xSide,
          resultText: describeBidOutcome(xSide),
        },
        y: {
          ...ySide,
          resultText: describeBidOutcome(ySide),
        },
        outcomeChanged,
        profitChanged,
        deltaProfit: ySide.profit - xSide.profit,
        deltaDiff: yStep.outcome.profit * (ySide.outcome === 'won' ? 1 : ySide.outcome === 'lost' ? -1 : 0) -
          xStep.outcome.profit * (xSide.outcome === 'won' ? 1 : xSide.outcome === 'lost' ? -1 : 0),
      });
    }
  }
  return changed;
}

export function compareBotVersions({ botX, botY, opponents, seeds = COMPARISON_SEEDS }) {
  if (!botX || !botY) throw new Error('compareBotVersions needs botX and botY');
  if (!Array.isArray(opponents) || opponents.length !== COMPARISON_OPPONENT_COUNT) {
    throw new Error(`Version comparison needs exactly ${COMPARISON_OPPONENT_COUNT} opponents`);
  }
  if (!Array.isArray(seeds) || seeds.length !== COMPARISON_SEED_COUNT) {
    throw new Error(`Version comparison needs exactly ${COMPARISON_SEED_COUNT} seeds`);
  }

  const xTally = emptyTally();
  const yTally = emptyTally();
  const perOpponent = [];
  const changedOrders = [];

  for (const opponent of opponents) {
    const opponentX = emptyTally();
    const opponentY = emptyTally();
    for (const seed of seeds) {
      const xRun = evaluateCandidateAgainstOpponent(seed, botX, opponent);
      const yRun = evaluateCandidateAgainstOpponent(seed, botY, opponent);
      const xDuel = {
        candidateScore: xRun.candidateScore,
        opponentScore: xRun.opponentScore,
        diff: xRun.diff,
        outcome: xRun.outcome,
      };
      const yDuel = {
        candidateScore: yRun.candidateScore,
        opponentScore: yRun.opponentScore,
        diff: yRun.diff,
        outcome: yRun.outcome,
      };
      addTally(xTally, xDuel);
      addTally(yTally, yDuel);
      addTally(opponentX, xDuel);
      addTally(opponentY, yDuel);

      const changed = listChangedOrders(xRun.log, yRun.log, {
        opponentId: opponent.id,
        opponentLabel: labelOf(opponent),
        seed,
      });
      changedOrders.push(...changed);
    }
    const finalizedX = finalizeTally(opponentX, seeds.length);
    const finalizedY = finalizeTally(opponentY, seeds.length);
    perOpponent.push({
      opponentId: opponent.id,
      opponentLabel: labelOf(opponent),
      x: finalizedX,
      y: finalizedY,
      deltaAvgMargin: finalizedY.avgDiff - finalizedX.avgDiff,
      deltaTotalDiff: finalizedY.totalDiff - finalizedX.totalDiff,
    });
  }

  const duelCount = opponents.length * seeds.length;
  const finalizedX = finalizeTally(xTally, duelCount);
  const finalizedY = finalizeTally(yTally, duelCount);
  const changedOutcomeCount = changedOrders.filter((row) => row.outcomeChanged).length;
  const changedProfitOnlyCount = changedOrders.length - changedOutcomeCount;

  return {
    x: { id: botX.id, name: botX.name, version: botX.version, label: labelOf(botX) },
    y: { id: botY.id, name: botY.name, version: botY.version, label: labelOf(botY) },
    opponents: opponents.map((bot) => ({ id: bot.id, label: labelOf(bot) })),
    seeds: [...seeds],
    summary: {
      x: finalizedX,
      y: finalizedY,
      delta: {
        wins: finalizedY.wins - finalizedX.wins,
        draws: finalizedY.draws - finalizedX.draws,
        losses: finalizedY.losses - finalizedX.losses,
        totalDiff: finalizedY.totalDiff - finalizedX.totalDiff,
        avgMargin: finalizedY.avgDiff - finalizedX.avgDiff,
        avgScore: finalizedY.avgScore - finalizedX.avgScore,
      },
    },
    perOpponent,
    changedOrders,
    changedOrderCount: changedOrders.length,
    changedOutcomeCount,
    changedProfitOnlyCount,
    pairingsCount: duelCount,
    duelsPerVersion: duelCount,
    totalDuels: duelCount * 2,
  };
}
