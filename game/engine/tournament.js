/**
 * Deterministic round-robin league over the built-in bots.
 * Every unordered pair meets twice, once with each seat order.
 * League points: 3 per win, 1 per draw, 0 per loss.
 */

import { botLabel } from './bot-interface.js';
import { canonicalJsonStringify, hashDuelLog, runDuel, sha256Hex } from './duel-engine.js';

/** Run every pair of bots twice (both seat orders) and return standings plus match records. */
export function runRoundRobinTournament(bots) {
  if (!Array.isArray(bots) || bots.length < 2) {
    throw new Error('runRoundRobinTournament needs at least two bots');
  }
  const rowsById = new Map(bots.map((bot) => [bot.id, emptyRow(bot)]));
  const matches = [];

  for (let i = 0; i < bots.length; i += 1) {
    for (let j = i + 1; j < bots.length; j += 1) {
      const first = bots[i];
      const second = bots[j];
      for (const leg of [1, 2]) {
        // Leg 1: first bot is entrant A (Seat 1 in playing 1). Leg 2: second bot is entrant A.
        const entrantA = leg === 1 ? first : second;
        const entrantB = leg === 1 ? second : first;
        const seed = leagueMatchSeed({ botFirstId: first.id, botSecondId: second.id, leg });
        const log = runDuel({ seed, botA: entrantA, botB: entrantB });
        const scoreOf = (id) => (id === entrantA.id ? log.final.scores.A : log.final.scores.B);
        const firstScore = scoreOf(first.id);
        const secondScore = scoreOf(second.id);
        const draw = firstScore === secondScore;
        const winnerId = draw ? null : firstScore > secondScore ? first.id : second.id;

        const firstRow = rowsById.get(first.id);
        const secondRow = rowsById.get(second.id);
        firstRow.played += 1;
        secondRow.played += 1;
        firstRow.scoreFor += firstScore;
        firstRow.scoreAgainst += secondScore;
        secondRow.scoreFor += secondScore;
        secondRow.scoreAgainst += firstScore;

        if (draw) {
          firstRow.draws += 1;
          secondRow.draws += 1;
          firstRow.points += LEAGUE_POINT_RULES.draw;
          secondRow.points += LEAGUE_POINT_RULES.draw;
        } else if (winnerId === first.id) {
          firstRow.wins += 1;
          secondRow.losses += 1;
          firstRow.points += LEAGUE_POINT_RULES.win;
        } else {
          secondRow.wins += 1;
          firstRow.losses += 1;
          secondRow.points += LEAGUE_POINT_RULES.win;
        }

        matches.push({
          matchNumber: matches.length + 1,
          pairIndex: i * 1000 + j,
          leg,
          seed,
          firstId: first.id,
          firstLabel: botLabel(first),
          secondId: second.id,
          secondLabel: botLabel(second),
          firstScore,
          secondScore,
          winnerId,
          draw,
          seatOrder: leg === 1 ? [first.id, second.id] : [second.id, first.id],
          logHash: hashDuelLog(log),
        });
      }
    }
  }

  const rows = sortLeaderboardRows(
    [...rowsById.values()].map((row) => ({
      ...row,
      scoreDiff: row.scoreFor - row.scoreAgainst,
      avgScore: row.played === 0 ? 0 : row.scoreFor / row.played,
      avgMargin: row.played === 0 ? 0 : (row.scoreFor - row.scoreAgainst) / row.played,
    })),
  ).map((row, index) => ({ ...row, rank: index + 1 }));

  const fingerprint = sha256Hex(
    canonicalJsonStringify(
      matches.map((match) => [match.matchNumber, match.seed, match.firstScore, match.secondScore, match.logHash]),
    ),
  );

  return {
    rows,
    matches,
    totalMatches: matches.length,
    totalDuels: matches.length,
    pointRules: LEAGUE_POINT_RULES,
    fingerprint,
    shortFingerprint: fingerprint.slice(0, 12).toUpperCase(),
  };
}

export function sortLeaderboardRows(rows) {
  return [...rows].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.avgMargin !== a.avgMargin) return b.avgMargin - a.avgMargin;
    if (b.avgScore !== a.avgScore) return b.avgScore - a.avgScore;
    return a.label.localeCompare(b.label);
  });
}

export function leagueMatchSeed({ botFirstId, botSecondId, leg }) {
  return `botarena-league-v1|${leg}|${botFirstId}|${botSecondId}`;
}

export const LEAGUE_POINT_RULES = Object.freeze({ win: 3, draw: 1, loss: 0 });

function emptyRow(bot) {
  return {
    id: bot.id,
    name: bot.name,
    version: bot.version,
    family: bot.family || bot.name,
    label: botLabel(bot),
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    points: 0,
    scoreFor: 0,
    scoreAgainst: 0,
    avgScore: 0,
    avgMargin: 0,
    scoreDiff: 0,
  };
}
