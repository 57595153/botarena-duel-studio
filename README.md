# botarena-duel-studio

[![make.fun — u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/57595153/botarena-duel-studio/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/57595153/botarena-duel-studio/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

**BotArena** is a complete, offline, static browser app for replayable sealed-bid bot duels. Two deterministic bots bid on 30 delivery orders, play the same sequence twice with the seats swapped, and produce a canonical JSON duel log with a SHA-256 hash. Developers can watch a live duel, replay any order and see why it was won or lost, inspect a round-robin league, compare two versions of a bot against identical opponents and seeds, and export or import full duel logs.

Built for the [make.fun BotArena bounty](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b). No build step, no network requests, no sign-in, no wallet, no tracking, no external fonts or scripts.

## Open it

```sh
# from the repository root (Node 22 or later, standard library only)
node serve.ts
# open http://localhost:8080
```

`serve.ts` is a tiny static file server for `game/`. Any static HTTP server works too; `game/index.html` and all modules load as plain source files with no build step. Desktop Chrome is the target browser.

To write the make.fun submission output locally:

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts
# PowerShell: $env:MAKEFUN_OUTPUT_DIR='out'; node main.ts
```

`main.ts` copies `game/` and `screenshots/` to the output folder and writes `dossier.json` with the unchanged `vendor/makefun-game.ts` library from the kit.

## Screens

| # | Screen | What it does |
|---|--------|--------------|
| 01 | **Arena** | Pick Bot A, Bot B and a seed. Play, pause, step forward or back through 60 orders. Both sealed bids, the winner, capacity left, running duel score, order trail, seed and log hash stay visible. |
| 02 | **Replay** | Rebuild any finished duel from its seed (or open an imported log), step through every order, jump via the 30-order map, and read a plain-language explanation of why each order was won, lost or left unsold. |
| 03 | **Leaderboard** | A deterministic round-robin of all built-in bots: every pair meets twice, once in each seat order. Shows played, wins, draws, losses, league points (3 per win, 1 per draw), average duel score and average margin; every match can be opened as a replay. |
| 04 | **Version Compare** | Runs version X and version Y against the same three opponents on the same three seeds (18 fair duels), shows wins/draws/losses, average margin, total difference, per-opponent splits, and lists every order where the winner or candidate profit changed. Includes a compact Developer rail for bot interface, log export and log import. |
| 05 | **Developer** | Bot interface reference, example bot module, how to add a bot, and a local log studio to export a full duel log, or import/verify a JSON log and open it in Replay. |

`?shot=arena`, `?shot=replay`, `?shot=leaderboard` and `?shot=compare` stage deterministic frames for the four real screenshots in `screenshots/`. `?shot=arena` and `?shot=replay` use the same default duel so the seed and log hash match across the two screenshots.

## Sealed-bid rules (implemented exactly)

- A duel has exactly **30 delivery orders**. Each order needs **1–5 capacity units** and pays at most a price ceiling of **8–28 points**.
- Each bot starts **each of the two playings** with **24 capacity units**.
- On every order both bots see the order size, the price ceiling and their own remaining capacity. Each submits one hidden whole-number bid, or passes (`null`).
- Cost is **3 points per capacity unit**, so `cost = 3 × size`.
- A bid is valid only if it is a whole number **strictly above cost**, **at or below the ceiling**, and the bot has enough capacity left (`size <= remaining capacity`).
- The **lowest valid bid wins**. On equal valid bids, **Seat 1 wins**; this seat priority is fixed for the entire duel and is shown throughout the UI.
- If no valid bid is made, the order is **unsold**: nobody spends capacity and no points move.
- The winner spends the order size in capacity and earns `own bid − cost` points.
- Every 30-order sequence is played **twice with the seats swapped** as one fair duel. Higher total score across both playings wins; equal totals are a **draw**.

Seat 1 is the tie-priority seat in playing 1 for Bot A and in playing 2 for Bot B, so each bot gets priority in exactly one playing.

## Determinism and the duel log hash

- Order books use a deterministic hash-seeded Mulberry32 generator (`createSeededRng`), never `Math.random` or wall-clock time.
- The same seed, rules and bot pair always produce the same 30 orders and the same 60 resolved steps.
- `hashDuelLog(log)` computes **SHA-256 over the canonical JSON** of the log (object keys sorted at every depth, arrays kept in order).
- The UI shows the seed and the first 16 hex characters of the SHA-256 log hash; the full 64-character hash is in the JSON export and Developer screen.
- A log stores both playings, both seats, every bid (including pass/invalid reasons), before/after capacity and score, the auction decision (`lowest-valid-bid`, `tie-seat-1`, `sole-valid-bid`, `no-valid-bids`), profit, totals and final winner.
- JSON export/import round-trips byte-identically and imports are fully re-validated before opening in Replay: schema, 30 orders, both seat layouts, legal integer bids, capacity flow, score/profit flow, ties, final result and the SHA-256 hash.

Default screenshot duel: seed `arena-2026`, Sprint v2.0 vs Taktik v1.0, final **23–22**, log hash `2A353C679FBA9D12…`.

## Built-in bots

All built-in bots are pure, stateless `decideBid(moment)` functions shipped in `game/bots/builtin-bots.js`.

| Bot | Version | Behaviour |
|-----|---------|-----------|
| **Marge** | 1.0 | Margin first: skips thin spreads and bids high inside the ceiling. |
| **Marge** | 2.0 | Paced margin: shades bids lower to win more orders and rations capacity. |
| **Sprint** | 1.0 | Volume first: always bids the lowest legal amount. |
| **Sprint** | 2.0 | Paced volume: skips oversized early orders when capacity is thin, adds a late point of margin. |
| **Taktik** | 1.0 | Adaptive: reads its own capacity per remaining order, skips heavy early orders, shades tight bids. |
| **Zufall-Fix** | 1.0 | Seeded pseudo-random: hashes the visible moment for repeatable mixed bids and occasional passes. |

No bot sees the opponent's capacity, bid or identity; `moment` contains only the public order facts and the bot's own state.

## Bot interface

A bot is a plain JavaScript object with a `decideBid(moment)` method. It returns a whole-number bid or `null` to pass.

```js
export function createMyBot() {
  return createBot({
    id: 'my-bot',
    name: 'My Bot',
    version: '1.0',
    family: 'MyBot',
    description: 'Bids just above cost on every legal order.',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null; // pass
      return moment.cost + 1;                        // lowest legal bid
    },
  });
}
```

`moment` fields:

| Field | Meaning |
|-------|---------|
| `orderIndex` | 0..29, zero-based position in the order sequence |
| `ordersLeft` | Orders remaining including this one (`30 - orderIndex`) |
| `size` | 1..5 capacity units this order needs |
| `ceiling` | 8..28 maximum allowed bid in points |
| `capacity` | This bot's OWN remaining capacity units (0..24) |
| `seat` | 1 or 2; Seat 1 wins equal-bid ties |
| `costPerUnit` | 3 points per capacity unit |
| `cost` | `size × 3`; the bid must be strictly above this |
| `minValidBid` | `cost + 1` |
| `maxValidBid` | `ceiling` when legal, else `null` (pass) |

Validity: whole number, `bid > 3 × size`, `bid <= ceiling`, `size <= capacity`. Lowest valid bid wins; equal valid bids go to Seat 1; no valid bids means unsold.

### Add a bot

1. Add a `createXBot()` factory in `game/bots/builtin-bots.js` using `createBot({ ... })`.
2. Add the factory result to the `BUILTIN_BOTS` array in the same file.
3. Reload `game/index.html`; Arena, the League and Version Compare all pick it up from `BUILTIN_BOTS` automatically.

Keep bots stateless and deterministic: the same `moment` must always return the same bid or pass. Bots must not read the network, DOM, clock, or unseeded randomness, and `decideBid` must not mutate `moment`.

## JSON duel log export and import

The Developer screen (and the Developer rail on Version Compare) can export the Arena or Replay log and import a log back:

- **Export** produces a deterministic JSON envelope:

  ```json
  {
    "format": "botarena.duel-log-export/v1",
    "hashAlgorithm": "SHA-256(canonical-json(log))",
    "logHash": "<64 hex characters>",
    "log": { "schema": "botarena.duel-log/v1" }
  }
  ```

- **Import** accepts an export envelope or a raw `botarena.duel-log/v1` log. It validates every rule-consistent step and verifies the SHA-256 hash. Tampered logs, mismatched hashes, wrong seat layouts, illegal bids, bad capacity/score flow or wrong totals are rejected with a specific error; valid logs open immediately in Replay.
- Files are read in the browser with `FileReader`/`File.text()`; nothing is uploaded and no network request is made.

## Project layout

```text
.
├── LICENSE                    MIT license with SPDX identifier
├── README.md
├── main.ts                    Node 22 standard-library entrypoint -> dossier
├── serve.ts                   tiny local static server for game/
├── shots.json                 screenshot scene list (?shot=...)
├── screenshots/               real 1280x720 captures (4 PNG files)
├── vendor/
│   └── makefun-game.ts        make.fun dossier library, unchanged from starter
└── game/
    ├── index.html             single static entry
    ├── styles.css             offline design system, no external fonts
    ├── bots/
    │   └── builtin-bots.js    Marge 1/2, Sprint 1/2, Taktik, Zufall-Fix
    ├── engine/
    │   ├── bot-interface.js   createMoment, validateBid, requestBotBid, createBot
    │   ├── duel-engine.js     runDuel, generateOrderSequence, playOrderSequence, hashDuelLog, SHA-256
    │   ├── replay-codec.js    exportDuelLogJson, importDuelLogJson, validateDuelLog, getReplayFrame
    │   ├── tournament.js      runRoundRobinTournament (both seat orders)
    │   └── version-compare.js compareBotVersions, listChangedOrders
    └── ui/
        └── app.js             Arena, Replay, Leaderboard, Compare, Developer views
```

`game/` contains only plain static files and relative ES-module imports. No bundler, no dependencies, no network requests.

## Credits and license

- Original work for this bounty. No third-party frontend libraries are used.
- `vendor/makefun-game.ts` is the make.fun kit's dossier-building helper, used unchanged under its MIT license.
- Project code is released under the MIT License; see `LICENSE`.
