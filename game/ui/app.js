/**
 * BotArena browser app: Arena (live duel), Replay theatre, round-robin Leaderboard,
 * Version comparison, and Developer log studio. All screens are driven by the real
 * deterministic engine; no network requests and no dynamic code execution.
 */

import {
  BOT_INTERFACE_DOC,
  ORDER_COUNT,
  PLAYINGS_PER_DUEL,
  SEAT_PRIORITY,
  START_CAPACITY,
  botLabel,
} from '../engine/bot-interface.js';
import { DUEL_LOG_SCHEMA, hashDuelLog, runDuel } from '../engine/duel-engine.js';
import {
  BUILTIN_BOTS,
  findBuiltinBot,
  requireBuiltinBot,
} from '../bots/builtin-bots.js';
import { runRoundRobinTournament } from '../engine/tournament.js';
import { COMPARISON_SEEDS, compareBotVersions } from '../engine/version-compare.js';
import {
  DUEL_EXPORT_FORMAT,
  HASH_ALGORITHM,
  REPLAY_TOTAL_STEPS,
  describeOrderOutcome,
  exportDuelLogJson,
  getReplayFrame,
  importDuelLogJson,
  shortLogHash,
} from '../engine/replay-codec.js';

const DEFAULT_SEED = 'arena-2026';
const DEFAULT_BOT_A = 'sprint-v2';
const DEFAULT_BOT_B = 'taktik-v1';
const DEFAULT_COMPARE_X = 'sprint-v1';
const DEFAULT_COMPARE_Y = 'sprint-v2';
const DEFAULT_COMPARE_OPPONENTS = ['marge-v1', 'taktik-v1', 'zufall-v1'];
const DEFAULT_ARENA_SHOT_STEP = 26;
const DEFAULT_REPLAY_SHOT_STEP = 50;
const SPEEDS = [0.5, 1, 2];

const NAV_ITEMS = [
  { id: 'arena', label: 'Arena', num: '01' },
  { id: 'replay', label: 'Replay', num: '02' },
  { id: 'leaderboard', label: 'Leaderboard', num: '03' },
  { id: 'compare', label: 'Version Compare', num: '04' },
  { id: 'developer', label: 'Developer', num: '05' },
];

const state = {
  view: 'arena',
  arena: null,
  replay: null,
  tournament: null,
  compare: null,
  dev: { exportSource: 'arena', status: null },
};

let playbackTimer = null;
let shellBound = false;

// ---------------------------------------------------------------------------
// Small formatting helpers
// ---------------------------------------------------------------------------

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, Number(value)));
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function fmtSigned(value, digits = 1, useMinus = true) {
  if (!Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10 ** digits) / 10 ** digits;
  if (rounded === 0) return (0).toFixed(digits);
  const sign = rounded > 0 ? '+' : useMinus ? '−' : '-';
  return `${sign}${Math.abs(rounded).toFixed(digits)}`;
}

function fmtUnsigned(value, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  return Number(value).toFixed(digits);
}

function optionsHtml(bots, selectedId) {
  return bots
    .map((bot) => `<option value="${esc(bot.id)}" ${bot.id === selectedId ? 'selected' : ''}>${esc(botLabel(bot))}</option>`)
    .join('');
}

function shortBotLabel(meta) {
  return `${meta.name} v${meta.version}`;
}

function sanitizeFilename(text) {
  return String(text).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'duel';
}

function parseStepParam(value, fallback) {
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : fallback;
}

function distinctSecondBot(aId, bId) {
  if (bId && bId !== aId && findBuiltinBot(bId)) return bId;
  if (aId !== DEFAULT_BOT_B) return DEFAULT_BOT_B;
  return BUILTIN_BOTS.find((bot) => bot.id !== aId)?.id || DEFAULT_BOT_B;
}

// ---------------------------------------------------------------------------
// State builders
// ---------------------------------------------------------------------------

function buildArenaState(botAId, botBId, seed) {
  const botA = requireBuiltinBot(botAId);
  const botB = requireBuiltinBot(botBId);
  const log = runDuel({ seed, botA, botB });
  const hash = hashDuelLog(log);
  return {
    botAId: botA.id,
    botBId: botB.id,
    seed: log.seed,
    log,
    hash,
    shortHash: shortLogHash(hash),
    step: 0,
    speed: 1,
    playing: false,
  };
}

function buildReplayState(log, { step = 0, source = 'Seed replay · engine verified', sourceKind = 'seed', hash = null, shortHash = null } = {}) {
  const fullHash = hash || hashDuelLog(log);
  return {
    log,
    hash: fullHash,
    shortHash: shortHash || shortLogHash(fullHash),
    step: clamp(step, 0, REPLAY_TOTAL_STEPS),
    source,
    sourceKind,
  };
}

function recomputeCompare() {
  const selected = normalizeCompareSelection(
    state.compare.xId,
    state.compare.yId,
    state.compare.opponentIds,
  );
  state.compare.xId = selected.xId;
  state.compare.yId = selected.yId;
  state.compare.opponentIds = selected.opponentIds;
  const botX = requireBuiltinBot(state.compare.xId);
  const botY = requireBuiltinBot(state.compare.yId);
  const opponents = state.compare.opponentIds.map((id) => requireBuiltinBot(id));
  state.compare.result = compareBotVersions({
    botX,
    botY,
    opponents,
    seeds: COMPARISON_SEEDS,
  });
}

function normalizeCompareSelection(xId, yId, opponentIds) {
  const ids = BUILTIN_BOTS.map((bot) => bot.id);
  let x = ids.includes(xId) ? xId : DEFAULT_COMPARE_X;
  let y = ids.includes(yId) ? yId : DEFAULT_COMPARE_Y;
  if (x === y) y = ids.find((id) => id !== x) || DEFAULT_COMPARE_Y;
  const used = [x, y];
  const opponents = [];
  for (let i = 0; i < 3; i += 1) {
    let candidate = opponentIds && opponentIds[i];
    if (!ids.includes(candidate) || used.includes(candidate)) {
      candidate = ids.find((id) => !used.includes(id)) || DEFAULT_COMPARE_OPPONENTS[i];
    }
    used.push(candidate);
    opponents.push(candidate);
  }
  return { xId: x, yId: y, opponentIds: opponents };
}

function initState() {
  const initialArena = buildArenaState(DEFAULT_BOT_A, DEFAULT_BOT_B, DEFAULT_SEED);
  state.arena = { ...initialArena, step: 0 };
  state.replay = buildReplayState(initialArena.log, {
    step: DEFAULT_REPLAY_SHOT_STEP,
    source: 'From seed + engine',
    sourceKind: 'seed',
    hash: initialArena.hash,
    shortHash: initialArena.shortHash,
  });
  state.tournament = runRoundRobinTournament(BUILTIN_BOTS);
  state.compare = {
    xId: DEFAULT_COMPARE_X,
    yId: DEFAULT_COMPARE_Y,
    opponentIds: [...DEFAULT_COMPARE_OPPONENTS],
    result: null,
  };
  recomputeCompare();
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------

function brandSvg() {
  return `<svg class="brand-mark" viewBox="0 0 34 34" aria-hidden="true">
    <path d="M17 2.6 30 10.1v13.8L17 31.4 4 23.9V10.1L17 2.6Z" fill="none" stroke="currentColor" stroke-width="1.6"/>
    <rect x="10.2" y="12.2" width="4.6" height="9.6" rx="1" fill="currentColor"/>
    <rect x="19.2" y="9.6" width="4.6" height="14.8" rx="1" fill="currentColor" opacity=".55"/>
  </svg>`;
}

function renderShell() {
  return `
    <header class="topbar">
      <div class="brand">
        ${brandSvg()}
        <div>
          <div class="brand-name">BOTARENA</div>
          <div class="brand-sub">SEALED-BID DUEL LAB</div>
        </div>
      </div>
      <nav class="nav" aria-label="BotArena views">
        ${NAV_ITEMS.map((item) => `
          <button class="nav-btn" type="button" data-view="${item.id}">
            <span class="nav-num">${item.num}</span><span>${item.label}</span>
          </button>`).join('')}
      </nav>
      <div class="top-meta">
        <div class="status-pill"><span class="status-dot"></span>LOCAL · OFFLINE</div>
      </div>
    </header>
    <main id="view-root" class="view-root"></main>
    <dialog id="seed-dialog" class="modal">
      <form method="dialog" id="seed-form" class="modal-card">
        <div class="modal-head">
          <div>
            <div class="eyebrow">OPEN FINISHED DUEL</div>
            <h2>Replay from seed</h2>
          </div>
          <button type="button" class="btn small ghost" id="seed-cancel">Close</button>
        </div>
        <p class="modal-sub">The same seed and bot pair rebuild the identical 30-order sequence and SHA-256 log hash.</p>
        <label class="modal-field">
          <span>SEED</span>
          <input id="seed-dialog-seed" type="text" maxlength="64" autocomplete="off" spellcheck="false" aria-label="Seed">
        </label>
        <div class="modal-row">
          <label class="modal-field">
            <span>BOT A</span>
            <select id="seed-dialog-a" aria-label="Bot A">${optionsHtml(BUILTIN_BOTS, DEFAULT_BOT_A)}</select>
          </label>
          <label class="modal-field">
            <span>BOT B</span>
            <select id="seed-dialog-b" aria-label="Bot B">${optionsHtml(BUILTIN_BOTS, DEFAULT_BOT_B)}</select>
          </label>
        </div>
        <div class="modal-actions">
          <button type="button" class="btn ghost" id="seed-cancel-2">Cancel</button>
          <button type="submit" class="btn primary">Load replay →</button>
        </div>
      </form>
    </dialog>
  `;
}

function bindShell() {
  if (shellBound) return;
  shellBound = true;
  const nav = document.querySelector('.nav');
  nav.addEventListener('click', (event) => {
    const button = event.target.closest('[data-view]');
    if (!button) return;
    setView(button.dataset.view);
  });
  const dialog = document.getElementById('seed-dialog');
  const form = document.getElementById('seed-form');
  const close = () => dialog.close();
  document.getElementById('seed-cancel').addEventListener('click', close);
  document.getElementById('seed-cancel-2').addEventListener('click', close);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const seedInput = document.getElementById('seed-dialog-seed');
    const seed = seedInput.value.trim() || DEFAULT_SEED;
    let aId = document.getElementById('seed-dialog-a').value;
    let bId = document.getElementById('seed-dialog-b').value;
    if (aId === bId) {
      bId = BUILTIN_BOTS.find((bot) => bot.id !== aId).id;
    }
    const log = runDuel({ seed, botA: requireBuiltinBot(aId), botB: requireBuiltinBot(bId) });
    state.replay = buildReplayState(log, {
      step: 0,
      source: 'From seed + engine',
      sourceKind: 'seed',
    });
    dialog.close();
    setView('replay');
  });
  document.addEventListener('keydown', handleGlobalKeydown);
}

function openSeedDialog() {
  const dialog = document.getElementById('seed-dialog');
  const seed = state.replay?.log?.seed ?? state.arena?.seed ?? DEFAULT_SEED;
  const aId = state.replay?.log?.entrants?.A?.id ?? DEFAULT_BOT_A;
  const bId = state.replay?.log?.entrants?.B?.id ?? DEFAULT_BOT_B;
  document.getElementById('seed-dialog-seed').value = seed;
  document.getElementById('seed-dialog-a').value = findBuiltinBot(aId) ? aId : DEFAULT_BOT_A;
  document.getElementById('seed-dialog-b').value = findBuiltinBot(bId) ? bId : DEFAULT_BOT_B;
  dialog.showModal();
  const input = document.getElementById('seed-dialog-seed');
  input.focus();
  input.select();
}

function handleGlobalKeydown(event) {
  const dialog = document.getElementById('seed-dialog');
  if (dialog && dialog.open) return;
  const tag = (event.target && event.target.tagName ? event.target.tagName : '').toLowerCase();
  if (['input', 'textarea', 'select'].includes(tag) || event.target?.isContentEditable) return;
  const onControl = tag === 'button' || tag === 'a';
  if (onControl && (event.key === ' ' || event.key === 'Enter')) return;
  if (state.view === 'arena') {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setArenaStep(state.arena.step - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setArenaStep(state.arena.step + 1);
    } else if (event.key === ' ') {
      event.preventDefault();
      toggleArenaPlay();
    }
  } else if (state.view === 'replay') {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setReplayStep(state.replay.step - 1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setReplayStep(state.replay.step + 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setReplayStep(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setReplayStep(REPLAY_TOTAL_STEPS);
    }
  }
}

// ---------------------------------------------------------------------------
// View switching, rendering and playback
// ---------------------------------------------------------------------------

function setView(view) {
  if (!NAV_ITEMS.some((item) => item.id === view)) return;
  if (state.view === 'arena' && view !== 'arena') state.arena.playing = false;
  state.view = view;
  syncPlaybackTimer();
  renderCurrentView();
}

function updateNav() {
  document.querySelectorAll('.nav-btn').forEach((button) => {
    const active = button.dataset.view === state.view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-current', active ? 'page' : 'false');
  });
}

function renderCurrentView() {
  const root = document.getElementById('view-root');
  let html = '';
  if (state.view === 'arena') html = renderArenaView();
  else if (state.view === 'replay') html = renderReplayView();
  else if (state.view === 'leaderboard') html = renderLeaderboardView();
  else if (state.view === 'compare') html = renderCompareView();
  else html = renderDeveloperView();
  root.innerHTML = html;
  updateNav();
  document.body.dataset.view = state.view;
  if (state.view === 'arena') bindArenaView(root);
  else if (state.view === 'replay') bindReplayView(root);
  else if (state.view === 'leaderboard') bindLeaderboardView(root);
  else if (state.view === 'compare') bindCompareView(root);
  else bindDeveloperView(root);
}

function syncPlaybackTimer() {
  if (playbackTimer !== null) {
    clearInterval(playbackTimer);
    playbackTimer = null;
  }
  if (state.view === 'arena' && state.arena.playing) {
    const delay = Math.max(120, Math.round(850 / state.arena.speed));
    playbackTimer = setInterval(arenaTick, delay);
  }
}

function arenaTick() {
  if (state.view !== 'arena' || !state.arena.playing) {
    syncPlaybackTimer();
    return;
  }
  if (state.arena.step >= REPLAY_TOTAL_STEPS) {
    state.arena.playing = false;
    state.arena.step = REPLAY_TOTAL_STEPS;
    syncPlaybackTimer();
    renderCurrentView();
    return;
  }
  state.arena.step += 1;
  if (state.arena.step >= REPLAY_TOTAL_STEPS) {
    state.arena.playing = false;
    syncPlaybackTimer();
  }
  renderCurrentView();
}

function toggleArenaPlay() {
  if (state.arena.step >= REPLAY_TOTAL_STEPS) state.arena.step = 0;
  state.arena.playing = !state.arena.playing;
  syncPlaybackTimer();
  renderCurrentView();
}

function setArenaStep(step) {
  state.arena.playing = false;
  state.arena.step = clamp(step, 0, REPLAY_TOTAL_STEPS);
  syncPlaybackTimer();
  renderCurrentView();
}

function configureArena({ botAId = state.arena.botAId, botBId = state.arena.botBId, seed = state.arena.seed, step = 0 } = {}) {
  state.arena = { ...buildArenaState(botAId, botBId, seed), step: clamp(step, 0, REPLAY_TOTAL_STEPS), speed: state.arena.speed };
  syncPlaybackTimer();
  renderCurrentView();
}

function setReplayStep(step) {
  state.replay.step = clamp(step, 0, REPLAY_TOTAL_STEPS);
  renderCurrentView();
}

function openReplayFromArena() {
  state.replay = buildReplayState(state.arena.log, {
    step: REPLAY_TOTAL_STEPS,
    source: 'Arena duel · engine verified',
    sourceKind: 'arena',
    hash: state.arena.hash,
    shortHash: state.arena.shortHash,
  });
  setView('replay');
}

// ---------------------------------------------------------------------------
// Shared renderers
// ---------------------------------------------------------------------------

function renderProofStrip({ seed, shortHash, large = false, seedId = '', hashId = '', meta = '', extraClass = '' }) {
  return `
    <div class="proof-strip ${large ? 'proof-giant' : ''} ${extraClass}">
      <div class="proof-cell seed-cell">
        <div class="proof-label">SEED</div>
        <div class="proof-value" ${seedId ? `id="${seedId}"` : ''} title="${esc(seed)}">${esc(seed)}</div>
      </div>
      <div class="proof-cell hash-cell">
        <div class="proof-label">LOG HASH <span class="hash-tag">SHA-256 · 16 HEX</span></div>
        <div class="proof-value" ${hashId ? `id="${hashId}"` : ''}>${esc(shortHash)}</div>
      </div>
      ${meta ? `<div class="proof-meta">${meta}</div>` : ''}
    </div>
  `;
}

function renderCapacityPips(capacity) {
  let pips = '';
  for (let i = 1; i <= START_CAPACITY; i += 1) {
    pips += `<span class="cap-pip ${i <= capacity ? 'filled' : ''}"></span>`;
  }
  return pips;
}

function seatColorClass(seat) {
  if (seat === 1) return 'seat1';
  if (seat === 2) return 'seat2';
  return 'unsold';
}

function bidBig(entry) {
  if (!entry) return '—';
  if (entry.kind === 'bid') return String(entry.bid);
  if (entry.kind === 'pass') return 'PASS';
  return 'INVALID';
}

function bidSub(entry) {
  if (!entry) return 'sealed';
  if (entry.kind === 'bid') return 'valid bid';
  if (entry.kind === 'pass') return 'no bid';
  return 'invalid bid';
}

function renderBotCard(seat, entrantKey, meta, capacity, score, stepEntry) {
  const bid = stepEntry ? stepEntry.bids[`seat${seat}`] : null;
  const outcome = stepEntry ? stepEntry.outcome : null;
  const isWinner = Boolean(outcome && outcome.winnerSeat === seat);
  const detail = meta.description || (meta.family ? `${meta.family} strategy` : 'BotArena bot');
  let bidNote = 'Awaiting first order.';
  if (bid && outcome) {
    if (bid.kind === 'bid') {
      if (isWinner) {
        bidNote = `Wins order · pays ${bid.bid} · profit +${outcome.profit}`;
      } else if (outcome.decision === 'tie-seat-1') {
        bidNote = `Equal bid ${bid.bid} · Seat 1 takes the tie`;
      } else {
        bidNote = `Valid bid ${bid.bid} · winner bid ${outcome.winningBid}`;
      }
    } else if (bid.kind === 'pass') {
      bidNote = 'Passed on this order.';
    } else {
      bidNote = `Invalid: ${bid.reason}`;
    }
  }
  const bidClass = !bid ? 'empty' : bid.kind === 'bid' ? (isWinner ? 'win' : 'valid') : bid.kind;
  return `
    <aside class="bot-card ${seatColorClass(seat)} ${isWinner ? 'winner' : ''}" data-entrant="${esc(entrantKey)}">
      <div class="seat-top">
        <span class="seat-chip">SEAT ${seat}</span>
        <span class="seat-note">${seat === SEAT_PRIORITY ? 'TIE PRIORITY' : 'CHALLENGER'}</span>
      </div>
      <div class="bot-name">${esc(meta.name)} <span class="bot-ver">v${esc(meta.version)}</span></div>
      <div class="bot-desc">${esc(detail)}</div>
      <div class="score-box">
        <div>
          <div class="metric-label">DUEL SCORE</div>
          <div class="score-value">${score}</div>
        </div>
        <div class="score-side">${isWinner ? '<span class="win-tag">WINS ORDER</span>' : (stepEntry ? '<span class="lose-tag">NO ORDER</span>' : '')}</div>
      </div>
      <div class="capacity-box">
        <div class="capacity-top">
          <span class="metric-label">CAPACITY LEFT</span>
          <span class="capacity-number">${capacity}<span>/${START_CAPACITY}</span></span>
        </div>
        <div class="cap-bar" role="img" aria-label="${capacity} of ${START_CAPACITY} capacity units left">${renderCapacityPips(capacity)}</div>
        <div class="capacity-meta">${START_CAPACITY - capacity} used${stepEntry ? ` · ${stepEntry.size} needed now` : ' · fresh load'}</div>
      </div>
      <div class="bid-box ${isWinner ? 'win' : ''}">
        <div class="metric-label">${stepEntry ? `BID · ORDER ${stepEntry.orderIndex + 1}` : 'SEALED BID'}</div>
        <div class="bid-value ${bidClass}">${bidBig(bid)}</div>
        <div class="bid-note">${esc(bidNote)}</div>
      </div>
    </aside>
  `;
}

function renderOrderTrail(log, currentStep) {
  const start = Math.max(1, currentStep - 7);
  let chips = '';
  for (let step = start; step <= currentStep; step += 1) {
    const frame = getReplayFrame(log, step);
    const outcome = frame.stepEntry.outcome;
    const cls = seatColorClass(outcome.winnerSeat);
    const mark = outcome.winnerSeat ? `S${outcome.winnerSeat}` : '—';
    chips += `<span class="trail-chip ${cls} ${step === currentStep ? 'current' : ''}" title="Playing ${frame.playingNumber} · Order ${frame.orderIndex + 1}"><b>#${pad2(frame.orderIndex + 1)}</b><i>${mark}</i></span>`;
  }
  return `<div class="order-trail"><span class="trail-label">RECENT ORDERS</span><div class="trail-chips">${chips}</div></div>`;
}

// ---------------------------------------------------------------------------
// Arena view
// ---------------------------------------------------------------------------

function renderArenaView() {
  const arena = state.arena;
  const log = arena.log;
  const frame = getReplayFrame(log, arena.step);
  const entry = frame.stepEntry;
  const seats = frame.seats;
  const seat1Entrant = seats.seat1;
  const seat2Entrant = seats.seat2;
  const meta1 = log.entrants[seat1Entrant];
  const meta2 = log.entrants[seat2Entrant];
  const botA = log.entrants.A;
  const botB = log.entrants.B;

  const seat1Card = renderBotCard(
    1,
    seat1Entrant,
    meta1,
    frame.capacitiesBySeat.seat1,
    frame.scores[seat1Entrant],
    entry,
  );
  const seat2Card = renderBotCard(
    2,
    seat2Entrant,
    meta2,
    frame.capacitiesBySeat.seat2,
    frame.scores[seat2Entrant],
    entry,
  );

  const header = `
    <div class="view-head arena-head">
      <div class="head-copy">
        <div class="eyebrow">ARENA · LIVE DUEL</div>
        <h1>Sealed-bid duel <span class="h1-accent">/ live</span></h1>
        <div class="sub">30 orders · 2 playings with seats swapped · lowest valid bid wins · Seat 1 takes equal-bid ties</div>
      </div>
      ${renderProofStrip({
        seed: log.seed,
        shortHash: arena.shortHash,
        seedId: 'arena-seed-value',
        hashId: 'arena-hash-value',
        extraClass: 'proof-arena',
      })}
    </div>
  `;

  const toolbar = `
    <div class="arena-toolbar">
      <label class="field">
        <span class="field-label">BOT A</span>
        <select id="arena-bot-a" aria-label="Bot A">${optionsHtml(BUILTIN_BOTS, arena.botAId)}</select>
      </label>
      <span class="versus">VS</span>
      <label class="field">
        <span class="field-label">BOT B</span>
        <select id="arena-bot-b" aria-label="Bot B">${optionsHtml(BUILTIN_BOTS, arena.botBId)}</select>
      </label>
      <form id="arena-seed-form" class="field seed-field" autocomplete="off">
        <span class="field-label">SEED</span>
        <input id="arena-seed" type="text" maxlength="64" value="${esc(arena.seed)}" spellcheck="false" aria-label="Seed">
        <button class="btn small primary" type="submit" id="arena-new">New duel</button>
      </form>
      <div class="toolbar-spacer"></div>
      <span class="tie-note"><b>SEAT 1</b> wins equal bids · fixed</span>
      <button class="btn small" type="button" id="arena-open-replay">Open replay →</button>
    </div>
  `;

  let stageBody;
  if (!entry) {
    const preview = log.orders[0];
    const pips = Array.from({ length: preview.size }, () => '<span class="pip on"></span>').join('')
      + Array.from({ length: 5 - preview.size }, () => '<span class="pip"></span>').join('');
    stageBody = `
      <div class="order-stage-head">
        <div class="stage-left">
          <span class="stage-chip">PLAYING 1 / 2</span>
          <span class="stage-mapping"><b>Seat 1</b> ${esc(shortBotLabel(meta1))} <i>vs</i> <b>Seat 2</b> ${esc(shortBotLabel(meta2))}</span>
        </div>
        <div class="order-count"><span>ORDER</span><b>01</b><span>/ 30</span></div>
      </div>
      <div class="order-hero">
        <div class="order-number-block">
          <div class="tiny-label">DELIVERY ORDER</div>
          <div class="order-big">#01</div>
        </div>
        <div class="order-specs">
          <div class="spec"><span>SIZE</span><strong>${preview.size} <small>units</small></strong><div class="size-pips">${pips}</div></div>
          <div class="spec"><span>CEILING</span><strong>${preview.ceiling} <small>pts</small></strong></div>
          <div class="spec"><span>COST</span><strong>${preview.size * 3}</strong></div>
          <div class="spec"><span>MIN VALID</span><strong>${preview.size * 3 + 1}</strong></div>
        </div>
      </div>
      <div class="clash ready-clash">
        <div class="clash-side seat1"><div class="clash-label">SEAT 1</div><div class="clash-bid">—</div><div class="clash-sub">sealed bid</div></div>
        <div class="clash-mid"><div class="win-badge neutral">DUEL READY</div><div class="clash-rule">Press Play or Next to open bidding</div></div>
        <div class="clash-side seat2"><div class="clash-label">SEAT 2</div><div class="clash-bid">—</div><div class="clash-sub">sealed bid</div></div>
      </div>
      <div class="outcome-note"><span class="note-mark">i</span><span>Both bots start each playing with ${START_CAPACITY} capacity and 0 points. Playing 2 replays the same 30 orders with seats swapped.</span></div>
      <div class="stage-footer"><div class="stage-tip">Tip: use ← → to step and Space to play or pause. Equal bids always go to Seat 1.</div></div>
    `;
  } else {
    const outcome = entry.outcome;
    const seat1Bid = entry.bids.seat1;
    const seat2Bid = entry.bids.seat2;
    const winnerSeat = outcome.winnerSeat;
    const pips = Array.from({ length: entry.size }, () => '<span class="pip on"></span>').join('')
      + Array.from({ length: 5 - entry.size }, () => '<span class="pip"></span>').join('');
    const bannerLabel = winnerSeat ? `SEAT ${winnerSeat} WINS` : 'UNSOLD';
    let ruleLine;
    let noteLine;
    if (outcome.decision === 'tie-seat-1') {
      ruleLine = `Equal-bid tie at ${outcome.winningBid} → Seat 1 priority`;
      noteLine = `Both bid ${outcome.winningBid}. Seat 1 wins the tie, pays ${outcome.payment}, costs ${entry.cost}, profit +${outcome.profit}.`;
    } else if (outcome.decision === 'lowest-valid-bid') {
      const otherBid = winnerSeat === 1 ? seat2Bid.bid : seat1Bid.bid;
      ruleLine = `Lower valid bid ${outcome.winningBid} beats ${otherBid}`;
      noteLine = `Seat 1 bid ${seat1Bid.bid}, Seat 2 bid ${seat2Bid.bid}. Seat ${winnerSeat} wins, pays ${outcome.payment}, costs ${entry.cost}, profit +${outcome.profit}.`;
    } else if (outcome.decision === 'sole-valid-bid') {
      ruleLine = `Only valid bid is ${outcome.winningBid}`;
      noteLine = `Seat ${winnerSeat} is the only valid bidder, pays ${outcome.payment}, costs ${entry.cost}, profit +${outcome.profit}.`;
    } else {
      ruleLine = 'No valid bid met the cost, ceiling and capacity rules';
      noteLine = 'No capacity is spent and no points move. The order goes to nobody.';
    }
    const finalRibbon = frame.complete
      ? `<div class="final-ribbon"><span>FINAL</span><b>${log.final.draw ? 'Draw' : `${esc(shortBotLabel(log.entrants[log.final.winner]))} wins`} ${log.final.scores.A}–${log.final.scores.B}</b></div>`
      : '';
    stageBody = `
      <div class="order-stage-head">
        <div class="stage-left">
          <span class="stage-chip">PLAYING ${frame.playingNumber} / ${PLAYINGS_PER_DUEL}</span>
          <span class="stage-mapping"><b>Seat 1</b> ${esc(shortBotLabel(meta1))} <i>vs</i> <b>Seat 2</b> ${esc(shortBotLabel(meta2))}</span>
        </div>
        <div class="order-count"><span>ORDER</span><b>${pad2(entry.orderIndex + 1)}</b><span>/ ${ORDER_COUNT}</span></div>
      </div>
      <div class="order-hero">
        <div class="order-number-block">
          <div class="tiny-label">DELIVERY ORDER</div>
          <div class="order-big">#${pad2(entry.orderIndex + 1)}</div>
        </div>
        <div class="order-specs">
          <div class="spec"><span>SIZE</span><strong>${entry.size} <small>units</small></strong><div class="size-pips">${pips}</div></div>
          <div class="spec"><span>CEILING</span><strong>${entry.ceiling} <small>pts</small></strong></div>
          <div class="spec"><span>COST</span><strong>${entry.cost}</strong></div>
          <div class="spec"><span>MIN VALID</span><strong>${entry.minValidBid}</strong></div>
        </div>
      </div>
      <div class="clash">
        <div class="clash-side seat1 ${winnerSeat === 1 ? 'won' : ''}">
          <div class="clash-label">SEAT 1 · ${esc(meta1.name.toUpperCase())}</div>
          <div class="clash-bid">${bidBig(seat1Bid)}</div>
          <div class="clash-sub">${bidSub(seat1Bid)}</div>
        </div>
        <div class="clash-mid">
          <div class="win-badge ${seatColorClass(winnerSeat)}">${bannerLabel}</div>
          <div class="clash-rule">${esc(ruleLine)}</div>
        </div>
        <div class="clash-side seat2 ${winnerSeat === 2 ? 'won' : ''}">
          <div class="clash-label">SEAT 2 · ${esc(meta2.name.toUpperCase())}</div>
          <div class="clash-bid">${bidBig(seat2Bid)}</div>
          <div class="clash-sub">${bidSub(seat2Bid)}</div>
        </div>
      </div>
      <div class="outcome-note"><span class="note-mark ${seatColorClass(winnerSeat)}">${winnerSeat ? `S${winnerSeat}` : '—'}</span><span>${esc(noteLine)}</span></div>
      <div class="stage-footer">
        ${finalRibbon}
        ${renderOrderTrail(log, arena.step)}
      </div>
    `;
  }

  const timeline = buildTimeline(log, arena.step);
  const transport = `
    <div class="transport">
      <div class="transport-buttons">
        <button class="btn small" type="button" id="arena-back" ${arena.step <= 0 ? 'disabled' : ''} title="Step back (←)">◀ Back</button>
        <button class="btn small primary play-btn" type="button" id="arena-play">${arena.playing ? '❚❚ Pause' : (arena.step >= REPLAY_TOTAL_STEPS ? '↺ Replay' : '▶ Play')}</button>
        <button class="btn small" type="button" id="arena-step" ${arena.step >= REPLAY_TOTAL_STEPS ? 'disabled' : ''} title="Step forward (→)">Next ▶</button>
        <button class="btn small ghost" type="button" id="arena-reset" ${arena.step <= 0 ? 'disabled' : ''} title="Reset to start">Reset</button>
      </div>
      <div class="transport-step"><strong>STEP ${pad2(arena.step)}</strong><span>/ 60</span></div>
      <div class="timeline" id="arena-timeline" role="group" aria-label="Duel timeline">${timeline}</div>
      <div class="speed-group" role="group" aria-label="Playback speed">
        ${SPEEDS.map((speed) => `<button type="button" class="speed-btn ${arena.speed === speed ? 'active' : ''}" data-speed="${speed}">${speed}×</button>`).join('')}
      </div>
    </div>
  `;

  return `
    <section class="view arena-view">
      ${header}
      ${toolbar}
      <div class="arena-grid">
        ${seat1Card}
        <section class="order-stage ${arena.step >= REPLAY_TOTAL_STEPS ? 'complete' : ''}">
          ${stageBody}
        </section>
        ${seat2Card}
      </div>
      ${transport}
    </section>
  `;
}

function buildTimeline(log, currentStep) {
  let html = '';
  for (let step = 1; step <= REPLAY_TOTAL_STEPS; step += 1) {
    if (step === ORDER_COUNT + 1) html += '<span class="timeline-break" aria-hidden="true"></span>';
    const frame = getReplayFrame(log, step);
    const outcome = frame.stepEntry.outcome;
    let cls = 'future';
    if (step <= currentStep) cls = seatColorClass(outcome.winnerSeat);
    if (step === currentStep) cls += ' current';
    const title = `Playing ${frame.playingNumber} · Order ${frame.orderIndex + 1} · ${outcome.winnerSeat ? `Seat ${outcome.winnerSeat} wins` : 'unsold'}`;
    html += `<button type="button" class="${cls}" data-target="${step}" title="${esc(title)}" aria-label="${esc(title)}"></button>`;
  }
  return html;
}

function bindArenaView(root) {
  const botASelect = root.querySelector('#arena-bot-a');
  const botBSelect = root.querySelector('#arena-bot-b');
  botASelect.addEventListener('change', () => {
    const oldA = state.arena.botAId;
    let nextA = botASelect.value;
    let nextB = state.arena.botBId;
    if (nextA === nextB) nextB = oldA;
    configureArena({ botAId: nextA, botBId: nextB, seed: state.arena.seed, step: 0 });
  });
  botBSelect.addEventListener('change', () => {
    const oldB = state.arena.botBId;
    let nextA = state.arena.botAId;
    let nextB = botBSelect.value;
    if (nextB === nextA) nextA = oldB;
    configureArena({ botAId: nextA, botBId: nextB, seed: state.arena.seed, step: 0 });
  });
  root.querySelector('#arena-seed-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const input = root.querySelector('#arena-seed');
    const seed = input.value.trim() || DEFAULT_SEED;
    configureArena({ seed, step: 0 });
  });
  root.querySelector('#arena-back').addEventListener('click', () => setArenaStep(state.arena.step - 1));
  root.querySelector('#arena-step').addEventListener('click', () => setArenaStep(state.arena.step + 1));
  root.querySelector('#arena-reset').addEventListener('click', () => setArenaStep(0));
  root.querySelector('#arena-play').addEventListener('click', toggleArenaPlay);
  root.querySelector('#arena-open-replay').addEventListener('click', openReplayFromArena);
  root.querySelector('#arena-timeline').addEventListener('click', (event) => {
    const button = event.target.closest('[data-target]');
    if (!button) return;
    setArenaStep(Number(button.dataset.target));
  });
  root.querySelectorAll('[data-speed]').forEach((button) => {
    button.addEventListener('click', () => {
      state.arena.speed = Number(button.dataset.speed);
      syncPlaybackTimer();
      renderCurrentView();
    });
  });
}

// ---------------------------------------------------------------------------
// Replay view
// ---------------------------------------------------------------------------

function replayOrderMap(playing, playingIndex, currentPlayingIndex, currentLocalStep) {
  return playing.steps.map((step, index) => {
    const outcome = step.outcome;
    const cls = seatColorClass(outcome.winnerSeat);
    const active = playingIndex === currentPlayingIndex && index === currentLocalStep;
    const mark = outcome.winnerSeat ? `S${outcome.winnerSeat}` : '—';
    const title = `Playing ${playingIndex + 1} · Order ${index + 1} · ${step.size} units, ceiling ${step.ceiling} · ${outcome.winnerSeat ? `Seat ${outcome.winnerSeat} wins` : 'unsold'}`;
    return `
      <button type="button" class="map-tile ${cls} ${active ? 'current' : ''}" data-map-step="${playingIndex * ORDER_COUNT + index + 1}" title="${esc(title)}" aria-label="${esc(title)}">
        <span class="map-num">${pad2(index + 1)}</span>
        <span class="map-meta">${step.size}u·${step.ceiling}</span>
        <span class="map-mark">${mark}</span>
      </button>
    `;
  }).join('');
}

function renderReplayView() {
  const replay = state.replay;
  const log = replay.log;
  const frame = getReplayFrame(log, replay.step);
  const entry = frame.stepEntry;
  const explanation = entry ? describeOrderOutcome(entry, log) : null;
  const seats = frame.seats;
  const seat1Meta = log.entrants[seats.seat1];
  const seat2Meta = log.entrants[seats.seat2];
  const winner = log.final.winner ? log.entrants[log.final.winner] : null;
  const finalLine = log.final.draw ? 'Draw' : `${shortBotLabel(winner)} wins`;
  const mapPlaying = log.playings[frame.playingIndex];
  const mapPlayingIndex = frame.playingIndex;
  const currentLocalStep = frame.localStep;

  const proofMeta = `
    <div class="proof-label">MATCHUP</div>
    <div class="proof-matchup">${esc(shortBotLabel(log.entrants.A))} <span>vs</span> ${esc(shortBotLabel(log.entrants.B))}</div>
    <div class="proof-final">Final ${log.final.scores.A}–${log.final.scores.B} · ${esc(finalLine)}</div>
  `;

  const header = `
    <div class="view-head replay-head">
      <div class="head-copy">
        <div class="eyebrow">REPLAY · EVERY ORDER EXPLAINED</div>
        <h1>Replay theatre</h1>
      </div>
      <div class="head-actions">
        <span class="source-badge"><span class="source-dot"></span>${esc(replay.source)}</span>
        <button class="btn small" type="button" id="replay-open-seed">Open from seed…</button>
        <button class="btn small ghost" type="button" id="replay-to-arena">Arena</button>
      </div>
    </div>
  `;

  const proofStrip = renderProofStrip({
    seed: log.seed,
    shortHash: replay.shortHash,
    large: true,
    seedId: 'replay-seed',
    hashId: 'replay-hash',
    meta: proofMeta,
  });

  const miniFinal = `
    <div class="mini-final">
      <div class="metric-label">FINAL · 2 PLAYINGS</div>
      <div class="mini-final-line"><b>${log.final.scores.A}–${log.final.scores.B}</b> <span>${esc(finalLine)}</span></div>
    </div>
  `;

  const leftPanel = `
    <aside class="panel replay-timeline">
      <div class="panel-head">
        <div class="panel-title">Order map</div>
        <span class="panel-hint">click any order</span>
      </div>
      <div class="playing-tabs" role="tablist" aria-label="Playing">
        <button type="button" role="tab" class="playing-tab ${mapPlayingIndex === 0 ? 'active' : ''}" data-replay-playing="1" id="replay-tab-1">Playing 1 · 30</button>
        <button type="button" role="tab" class="playing-tab ${mapPlayingIndex === 1 ? 'active' : ''}" data-replay-playing="2" id="replay-tab-2">Playing 2 · 30</button>
      </div>
      <div class="order-map" id="replay-order-map">${replayOrderMap(mapPlaying, mapPlayingIndex, mapPlayingIndex, currentLocalStep)}</div>
      ${miniFinal}
      <div class="replay-controls">
        <button class="btn small ghost" type="button" id="replay-first">⏮ Start</button>
        <button class="btn small" type="button" id="replay-prev" ${replay.step <= 0 ? 'disabled' : ''}>◀ Prev</button>
        <button class="btn small primary" type="button" id="replay-next" ${replay.step >= REPLAY_TOTAL_STEPS ? 'disabled' : ''}>Next ▶</button>
      </div>
    </aside>
  `;

  let detailBody;
  if (!entry) {
    const preview = log.orders[0];
    detailBody = `
      <div class="panel-head">
        <span class="stage-chip">PLAYING 1 / ${PLAYINGS_PER_DUEL}</span>
        <span class="mapping">Seat 1 = ${esc(shortBotLabel(log.entrants.A))} · Seat 2 = ${esc(shortBotLabel(log.entrants.B))}</span>
      </div>
      <div class="replay-ready">
        <div class="tiny-label">REPLAY READY · STEP 0 / ${REPLAY_TOTAL_STEPS}</div>
        <div class="replay-ready-title">Order #01 is waiting</div>
        <p>Step forward or click an order in the map. The log for this seed is already fixed: ${esc(replay.shortHash)}.</p>
        <div class="replay-ready-specs">
          <span>${preview.size} units</span><span>ceiling ${preview.ceiling}</span><span>cost ${preview.size * 3}</span><span>min valid ${preview.size * 3 + 1}</span>
        </div>
      </div>
      <div class="replay-after">
        <div class="after-card seat1"><div class="metric-label">SEAT 1 · ${esc(shortBotLabel(log.entrants.A))}</div><div class="after-values"><span>CAPACITY <b>${START_CAPACITY}</b></span><span>SCORE <b>0</b></span></div></div>
        <div class="after-card seat2"><div class="metric-label">SEAT 2 · ${esc(shortBotLabel(log.entrants.B))}</div><div class="after-values"><span>CAPACITY <b>${START_CAPACITY}</b></span><span>SCORE <b>0</b></span></div></div>
      </div>
    `;
  } else {
    const outcome = entry.outcome;
    const winnerSeat = outcome.winnerSeat;
    const b1 = entry.bids.seat1;
    const b2 = entry.bids.seat2;
    const pips = Array.from({ length: entry.size }, () => '<span class="pip on"></span>').join('')
      + Array.from({ length: 5 - entry.size }, () => '<span class="pip"></span>').join('');
    const ruleLine = outcome.decision === 'tie-seat-1'
      ? `Equal-bid tie at ${outcome.winningBid} → Seat 1 priority`
      : outcome.decision === 'lowest-valid-bid'
        ? `Lower valid bid ${outcome.winningBid} wins`
        : outcome.decision === 'sole-valid-bid'
          ? `Only valid bid at ${outcome.winningBid}`
          : 'No valid bids';
    const noteLine = outcome.decision === 'no-valid-bids'
      ? 'Nobody spends capacity and no points move.'
      : `Pays ${outcome.payment} · costs ${entry.cost} · profit +${outcome.profit}`;
    detailBody = `
      <div class="panel-head">
        <span class="stage-chip">PLAYING ${frame.playingNumber} / ${PLAYINGS_PER_DUEL}</span>
        <span class="mapping">Seat 1 = ${esc(shortBotLabel(seat1Meta))} · Seat 2 = ${esc(shortBotLabel(seat2Meta))}</span>
      </div>
      <div class="replay-order-head">
        <div>
          <div class="tiny-label">ORDER ${pad2(entry.orderIndex + 1)} OF ${ORDER_COUNT} · COMBINED STEP ${replay.step} / ${REPLAY_TOTAL_STEPS}</div>
          <div class="replay-order-title">Order #${pad2(entry.orderIndex + 1)}</div>
        </div>
        <div class="replay-spec-chips">
          <span class="spec-chip"><b>${entry.size}</b> units</span>
          <div class="size-pips small">${pips}</div>
          <span class="spec-chip"><b>${entry.ceiling}</b> ceiling</span>
          <span class="spec-chip"><b>${entry.cost}</b> cost</span>
          <span class="spec-chip"><b>${entry.minValidBid}</b> min valid</span>
        </div>
      </div>
      <div class="clash replay-clash">
        <div class="clash-side seat1 ${winnerSeat === 1 ? 'won' : ''}">
          <div class="clash-label">SEAT 1 · ${esc(seat1Meta.name.toUpperCase())}</div>
          <div class="clash-bid">${bidBig(b1)}</div>
          <div class="clash-sub">${bidSub(b1)}</div>
        </div>
        <div class="clash-mid">
          <div class="win-badge ${seatColorClass(winnerSeat)}">${winnerSeat ? `SEAT ${winnerSeat} WINS` : 'UNSOLD'}</div>
          <div class="clash-rule">${esc(ruleLine)}</div>
          <div class="clash-note">${esc(noteLine)}</div>
        </div>
        <div class="clash-side seat2 ${winnerSeat === 2 ? 'won' : ''}">
          <div class="clash-label">SEAT 2 · ${esc(seat2Meta.name.toUpperCase())}</div>
          <div class="clash-bid">${bidBig(b2)}</div>
          <div class="clash-sub">${bidSub(b2)}</div>
        </div>
      </div>
      <div class="replay-after">
        <div class="after-card seat1">
          <div class="metric-label">AFTER · SEAT 1 · ${esc(shortBotLabel(seat1Meta))}</div>
          <div class="after-values"><span>CAPACITY <b>${frame.capacitiesBySeat.seat1}<small>/${START_CAPACITY}</small></b></span><span>DUEL SCORE <b>${frame.scores[seats.seat1]}</b></span></div>
        </div>
        <div class="after-card seat2">
          <div class="metric-label">AFTER · SEAT 2 · ${esc(shortBotLabel(seat2Meta))}</div>
          <div class="after-values"><span>CAPACITY <b>${frame.capacitiesBySeat.seat2}<small>/${START_CAPACITY}</small></b></span><span>DUEL SCORE <b>${frame.scores[seats.seat2]}</b></span></div>
        </div>
      </div>
    `;
  }

  let whyBody;
  if (explanation) {
    const whySeats = explanation.seatLines.map((line) => {
      const won = explanation.winnerSeat === line.seat;
      const tag = explanation.winnerSeat === null ? (line.valid ? 'VALID' : 'NO BID') : won ? 'WINS' : 'LOST';
      return `
        <div class="why-seat ${seatColorClass(line.seat)} ${won ? 'won' : ''}">
          <div class="why-seat-head">
            <span class="seat-dot"></span>
            <span class="why-bot">Seat ${line.seat} · ${esc(line.botName)}</span>
            <span class="why-tag">${tag}</span>
          </div>
          <div class="why-bid">${esc(line.text)}</div>
          <div class="why-note">${esc(line.note)}</div>
        </div>
      `;
    }).join('');
    whyBody = `
      <div class="why-headline ${seatColorClass(explanation.winnerSeat)}">${esc(explanation.headline)}</div>
      <p class="why-detail">${esc(explanation.detail)}</p>
      <div class="why-seat-list">${whySeats}</div>
      <div class="why-rule-note"><b>Fixed tie rule.</b> Seat 1 wins equal bids on every order and in both playings. Each playing starts both bots at ${START_CAPACITY} capacity.</div>
    `;
  } else {
    whyBody = `
      <div class="why-headline neutral">Pick an order to inspect</div>
      <p class="why-detail">Replay steps through all 60 orders: playing 1 with Seat 1 = ${esc(shortBotLabel(log.entrants.A))}, then playing 2 with the seats swapped. Every result is derived from the stored log; no bot runs during replay.</p>
      <div class="why-rule-note"><b>How bids resolve.</b> A valid bid is a whole number above 3 × size and no higher than the ceiling, with enough capacity left. Lowest valid bid wins; Seat 1 wins equal bids.</div>
    `;
  }

  const rightPanel = `
    <aside class="panel replay-why">
      <div class="panel-head">
        <div class="panel-title">Why this order was won or lost</div>
        <span class="rule-tag">LOWEST VALID BID</span>
      </div>
      ${whyBody}
    </aside>
  `;

  return `
    <section class="view replay-view">
      ${header}
      ${proofStrip}
      <div class="replay-grid">
        ${leftPanel}
        <section class="panel replay-detail">${detailBody}</section>
        ${rightPanel}
      </div>
    </section>
  `;
}

function bindReplayView(root) {
  root.querySelector('#replay-prev').addEventListener('click', () => setReplayStep(state.replay.step - 1));
  root.querySelector('#replay-next').addEventListener('click', () => setReplayStep(state.replay.step + 1));
  root.querySelector('#replay-first').addEventListener('click', () => setReplayStep(0));
  root.querySelector('#replay-open-seed').addEventListener('click', openSeedDialog);
  root.querySelector('#replay-to-arena').addEventListener('click', () => setView('arena'));
  root.querySelectorAll('[data-replay-playing]').forEach((button) => {
    button.addEventListener('click', () => {
      const targetPlayingIndex = Number(button.dataset.replayPlaying) - 1;
      const frame = getReplayFrame(state.replay.log, state.replay.step);
      const local = frame.localStep === null ? 0 : frame.localStep;
      setReplayStep(targetPlayingIndex * ORDER_COUNT + local + 1);
    });
  });
  root.querySelector('#replay-order-map').addEventListener('click', (event) => {
    const tile = event.target.closest('[data-map-step]');
    if (!tile) return;
    setReplayStep(Number(tile.dataset.mapStep));
  });
}

// ---------------------------------------------------------------------------
// Leaderboard view
// ---------------------------------------------------------------------------

function renderLeaderboardView() {
  const league = state.tournament;
  const rows = league.rows;
  const maxAvg = Math.max(...rows.map((row) => row.avgScore), 1);
  const tableRows = rows.map((row) => {
    const avgPct = Math.max(4, Math.round((row.avgScore / maxAvg) * 100));
    const marginClass = row.avgMargin > 0 ? 'pos' : row.avgMargin < 0 ? 'neg' : 'zero';
    return `
      <tr class="${row.rank === 1 ? 'champion' : ''}">
        <td class="rank-cell"><span class="rank-pill rank-${row.rank}">${row.rank}</span></td>
        <td class="bot-cell">
          <div class="league-bot">
            <span class="league-bot-name">${esc(row.name)}</span>
            <span class="bot-ver">v${esc(row.version)}</span>
            ${row.rank === 1 ? '<span class="leader-tag">LEADER</span>' : ''}
          </div>
          <div class="league-bot-sub">${esc(row.family)} strategy</div>
        </td>
        <td class="num">${row.played}</td>
        <td class="num win">${row.wins}</td>
        <td class="num draw">${row.draws}</td>
        <td class="num loss">${row.losses}</td>
        <td class="pts-cell"><span class="pts-big">${row.points}</span></td>
        <td class="avg-cell">
          <div class="avg-line"><span>${row.avgScore.toFixed(1)}</span><div class="avg-bar"><i style="width:${avgPct}%"></i></div></div>
        </td>
        <td class="num margin ${marginClass}">${fmtSigned(row.avgMargin, 1)}</td>
      </tr>
    `;
  }).join('');

  const matchRows = league.matches.map((match) => {
    const firstWon = match.winnerId === match.firstId;
    const secondWon = match.winnerId === match.secondId;
    return `
      <div class="result-row">
        <span class="match-no">${pad2(match.matchNumber)}</span>
        <div class="result-main">
          <div class="result-teams">
            <span class="${firstWon ? 'winner-name' : ''}">${esc(match.firstLabel)}</span>
            <b>${match.firstScore}–${match.secondScore}</b>
            <span class="${secondWon ? 'winner-name' : ''}">${esc(match.secondLabel)}</span>
          </div>
          <div class="result-meta">Leg ${match.leg} · ${match.leg === 1 ? 'first bot takes Seat 1' : 'second bot takes Seat 1'}</div>
        </div>
        <button class="btn tiny" type="button" data-league-replay="${match.matchNumber}">Replay</button>
      </div>
    `;
  }).join('');

  return `
    <section class="view leaderboard-view">
      <div class="view-head league-head">
        <div class="head-copy">
          <div class="eyebrow">LEADERBOARD · ROUND ROBIN</div>
          <h1>Built-in bot league</h1>
          <div class="sub">Every pair meets twice — once in each seat order. 3 points for a win, 1 for a draw, 0 for a loss.</div>
        </div>
        <div class="head-chips">
          <span class="stat-chip"><b>${rows.length}</b> bots</span>
          <span class="stat-chip"><b>${league.totalMatches}</b> duels</span>
          <span class="stat-chip"><b>${PLAYINGS_PER_DUEL}</b> playings / duel</span>
        </div>
      </div>
      <div class="league-grid">
        <section class="panel league-panel">
          <div class="panel-head">
            <div class="panel-title">Standings</div>
            <span class="panel-hint">deterministic · same seed schedule every load</span>
          </div>
          <table class="data-table league-table" id="league-table">
            <thead>
              <tr>
                <th class="rank-cell">#</th>
                <th>Bot strategy</th>
                <th class="num" title="Duels played">P</th>
                <th class="num" title="Wins">W</th>
                <th class="num" title="Draws">D</th>
                <th class="num" title="Losses">L</th>
                <th title="League points: 3 per win, 1 per draw">Pts</th>
                <th title="Average duel score across both playings">Avg score</th>
                <th class="num" title="Average score margin per duel">Avg margin</th>
              </tr>
            </thead>
            <tbody>${tableRows}</tbody>
          </table>
          <div class="league-legend">
            <span><b>P</b> played</span><span><b>W/D/L</b> win / draw / loss</span><span><b>Pts</b> 3·1·0 points</span><span><b>Avg score</b> duel points across both playings</span>
          </div>
        </section>
        <div class="league-side">
          <section class="panel league-format">
            <div class="panel-title">League format</div>
            <div class="fact-row"><b>${rows.length}</b><span>built-in bots, all pure &amp; deterministic</span></div>
            <div class="fact-row"><b>${league.totalMatches}</b><span>duels · each pair twice, both seat orders</span></div>
            <div class="fact-row"><b>3 · 1 · 0</b><span>points for win · draw · loss</span></div>
            <p class="small-note">Average score is duel points across both playings. Ties are ordered by average margin, then average score, then name.</p>
            <div class="fingerprint"><span>League fingerprint</span><code>${esc(league.shortFingerprint)}</code></div>
          </section>
          <section class="panel league-results">
            <div class="panel-head">
              <div class="panel-title">All matches <span class="count-pill">${league.totalMatches}</span></div>
              <span class="panel-hint">open any replay</span>
            </div>
            <div class="result-list" id="league-results">${matchRows}</div>
          </section>
        </div>
      </div>
    </section>
  `;
}

function bindLeaderboardView(root) {
  root.querySelector('#league-results').addEventListener('click', (event) => {
    const button = event.target.closest('[data-league-replay]');
    if (!button) return;
    const matchNumber = Number(button.dataset.leagueReplay);
    const match = state.tournament.matches.find((item) => item.matchNumber === matchNumber);
    if (!match) return;
    const botA = requireBuiltinBot(match.seatOrder[0]);
    const botB = requireBuiltinBot(match.seatOrder[1]);
    const log = runDuel({ seed: match.seed, botA, botB });
    const hash = hashDuelLog(log);
    state.replay = buildReplayState(log, {
      step: REPLAY_TOTAL_STEPS,
      source: 'League duel · engine verified',
      sourceKind: 'league',
      hash,
      shortHash: shortLogHash(hash),
    });
    setView('replay');
  });
}

// ---------------------------------------------------------------------------
// Version comparison view
// ---------------------------------------------------------------------------

function compareShortSide(side) {
  const bidText = side.bidKind === 'bid' ? `bid ${side.bid}` : side.bidKind === 'pass' ? 'pass' : 'invalid';
  const resultText = side.outcome === 'won' ? `won +${side.profit}` : side.outcome;
  return `${bidText} → ${resultText}`;
}

function compareOpponentShort(label) {
  return label.replace(/\s+v[\d.]+$/, '');
}

function renderVersionCard(kind, side, result) {
  const isDelta = kind === 'delta';
  if (isDelta) {
    const delta = result.summary.delta;
    const deltaClass = delta.avgMargin > 0 ? 'pos' : delta.avgMargin < 0 ? 'neg' : 'flat';
    return `
      <div class="version-card delta ${deltaClass}">
        <div class="vc-head"><span class="vc-tag">Y − X</span><span class="vc-name">Version delta</span></div>
        <div class="delta-main"><strong class="delta-big">${fmtSigned(delta.avgMargin, 1)}</strong><span>avg margin / duel</span></div>
        <div class="vc-foot"><span>Wins ${fmtSigned(delta.wins, 0)}</span><span>Total diff ${fmtSigned(delta.totalDiff, 0)}</span><span><b>${result.changedOrderCount}</b> changed orders</span></div>
      </div>
    `;
  }
  const s = result.summary[kind];
  const cardClass = kind === 'x' ? 'x' : 'y';
  const perOpponent = result.perOpponent.map((item) => `${compareOpponentShort(item.opponentLabel)} ${fmtSigned(item[kind].totalDiff, 0)}`).join(' · ');
  return `
    <div class="version-card ${cardClass}">
      <div class="vc-head"><span class="vc-tag">VERSION ${kind.toUpperCase()}</span><span class="vc-name">${esc(side.label)}</span></div>
      <div class="vc-main">
        <div class="vc-record"><b>${s.wins}</b><span>W</span><b>${s.draws}</b><span>D</span><b>${s.losses}</b><span>L</span></div>
        <div class="vc-metric"><span>Avg margin</span><strong>${fmtSigned(s.avgDiff, 1)}</strong></div>
      </div>
      <div class="vc-foot"><span>Total diff ${fmtSigned(s.totalDiff, 0)}</span><span>Avg score ${s.avgScore.toFixed(1)}</span><span class="vc-opps">${esc(perOpponent)}</span></div>
    </div>
  `;
}

function renderCompareView() {
  const compare = state.compare;
  const result = compare.result;
  const s = result.summary;
  const allBots = BUILTIN_BOTS;
  const opponentOptions = (selectedId, index) => allBots
    .map((bot) => `<option value="${esc(bot.id)}" ${bot.id === selectedId ? 'selected' : ''}>${esc(botLabel(bot))}</option>`)
    .join('');

  const changedRows = result.changedOrders.map((row) => {
    const deltaClass = row.deltaDiff > 0 ? 'pos' : row.deltaDiff < 0 ? 'neg' : 'zero';
    return `
      <tr class="${row.outcomeChanged ? 'flip-row' : ''}">
        <td class="opp-cell">${esc(row.opponentLabel)}</td>
        <td class="mono seed-cell-sm">${esc(row.seed)}</td>
        <td class="order-cell"><span class="order-chip">P${row.playingNumber} · #${pad2(row.orderNumber)}</span><span class="order-meta">${row.size}u · ceil ${row.ceiling}</span></td>
        <td><span class="res-pill ${row.x.outcome}">${esc(compareShortSide(row.x))}</span></td>
        <td><span class="res-pill ${row.y.outcome}">${esc(compareShortSide(row.y))}</span></td>
        <td class="num mono ${deltaClass}">${fmtSigned(row.deltaDiff, 0)}</td>
      </tr>
    `;
  }).join('');

  const rowsHtml = changedRows || '<tr><td colspan="6" class="empty-cell">No orders changed for this pairing.</td></tr>';
  const status = state.dev.status;
  const statusHtml = status
    ? `<div class="dev-status ${status.type}" data-import-status>${esc(status.text)}</div>`
    : '<div class="dev-status info" data-import-status>SHA-256 verified · export round-trips into Replay.</div>';

  return `
    <section class="view compare-view">
      <div class="view-head compare-head">
        <div class="head-copy">
          <div class="eyebrow">VERSION LAB · SAME TASKS</div>
          <h1>Version comparison</h1>
          <div class="sub">Version X and Y each face the same 3 opponents on the same 3 seeds. Each duel is 30 orders played twice, seats swapped.</div>
        </div>
        <div class="head-actions">
          <span class="source-badge"><span class="source-dot"></span>${result.totalDuels} duels · ${result.changedOrderCount} changed orders</span>
          <button class="btn small ghost" type="button" id="compare-open-dev">Developer page →</button>
        </div>
      </div>
      <div class="compare-toolbar">
        <label class="compact-field"><span>VERSION X</span><select id="compare-x" aria-label="Version X">${optionsHtml(allBots, compare.xId)}</select></label>
        <span class="versus">VS</span>
        <label class="compact-field"><span>VERSION Y</span><select id="compare-y" aria-label="Version Y">${optionsHtml(allBots, compare.yId)}</select></label>
        <div class="toolbar-divider"></div>
        <div class="opponent-fields">
          <span class="field-label">SAME 3 OPPONENTS</span>
          <div class="opponent-selects">
            ${[0, 1, 2].map((i) => `<select id="compare-opp-${i}" aria-label="Opponent ${i + 1}">${opponentOptions(compare.opponentIds[i], i)}</select>`).join('')}
          </div>
        </div>
        <div class="toolbar-divider"></div>
        <div class="seed-fixed">
          <span class="field-label">SAME 3 SEEDS</span>
          <div class="seed-list">${result.seeds.map((seed) => `<code>${esc(seed)}</code>`).join('')}</div>
        </div>
      </div>
      <div class="compare-summary">
        ${renderVersionCard('x', result.x, result)}
        ${renderVersionCard('delta', null, result)}
        ${renderVersionCard('y', result.y, result)}
      </div>
      <div class="compare-main">
        <section class="panel changed-panel">
          <div class="changed-head">
            <div>
              <div class="panel-title">Orders where the result changed</div>
              <div class="small-note">Compared across ${result.totalDuels} duels / ${result.totalDuels * ORDER_COUNT} orders. Changed = order winner or candidate profit differs.</div>
            </div>
            <div class="changed-tally"><b>${result.changedOrderCount}</b><span>changed</span><em>${result.changedOutcomeCount} winner flips · ${result.changedProfitOnlyCount} profit-only</em></div>
          </div>
          <div class="table-wrap compare-table-wrap">
            <table class="data-table compare-table">
              <thead>
                <tr>
                  <th>Opponent</th>
                  <th>Seed</th>
                  <th>Order</th>
                  <th>Version X · ${esc(result.x.label)}</th>
                  <th>Version Y · ${esc(result.y.label)}</th>
                  <th class="num" title="Signed change in duel margin for this order">Δ margin</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </section>
        <aside class="panel dev-rail">
          <div class="rail-head"><span class="eyebrow">DEVELOPER</span><span class="chip tiny">PURE JS · NO DYNAMIC CODE</span></div>
          <div class="rail-title">Bot interface &amp; log JSON</div>
          <pre class="code-block compact"><code>decideBid(moment) → integer | null
moment = { orderIndex, ordersLeft, size, ceiling,
           capacity, seat, cost, minValidBid, maxValidBid }</code></pre>
          <div class="rail-rule">Lowest valid bid wins · equal bids go to Seat 1 (fixed).</div>
          <div class="rail-log">
            <div class="metric-label">EXPORT FULL DUEL LOG · ARENA</div>
            <div class="rail-log-line"><code>${esc(state.arena.seed)}</code><span class="hash">${esc(state.arena.shortHash)}</span></div>
            <div class="rail-actions">
              <button class="btn small primary" type="button" id="compare-export">↓ Export log JSON</button>
              <label class="btn small" for="compare-import-file">↑ Import log JSON</label>
              <input type="file" id="compare-import-file" accept=".json,application/json" hidden>
            </div>
            <div class="rail-status" data-import-status>${status ? esc(status.text) : 'Validated with SHA-256 · round-trips into Replay.'}</div>
          </div>
          <div class="rail-facts">
            <span><b>30</b> orders</span><span><b>2</b> playings</span><span><b>60</b> steps</span><span><b>SHA-256</b> hash</span>
          </div>
          <button class="link-btn" type="button" id="compare-open-dev-2">Open full Developer page →</button>
        </aside>
      </div>
    </section>
  `;
}

function bindCompareView(root) {
  const recomputeAndRender = () => {
    recomputeCompare();
    renderCurrentView();
  };
  root.querySelector('#compare-x').addEventListener('change', (event) => {
    const oldX = state.compare.xId;
    const newX = event.target.value;
    state.compare.xId = newX;
    if (state.compare.yId === newX) state.compare.yId = oldX;
    recomputeAndRender();
  });
  root.querySelector('#compare-y').addEventListener('change', (event) => {
    const oldY = state.compare.yId;
    const newY = event.target.value;
    state.compare.yId = newY;
    if (state.compare.xId === newY) state.compare.xId = oldY;
    recomputeAndRender();
  });
  [0, 1, 2].forEach((index) => {
    root.querySelector(`#compare-opp-${index}`).addEventListener('change', (event) => {
      state.compare.opponentIds[index] = event.target.value;
      recomputeAndRender();
    });
  });
  root.querySelector('#compare-export').addEventListener('click', () => handleExport('arena'));
  root.querySelector('#compare-import-file').addEventListener('change', handleImportFile);
  root.querySelector('#compare-open-dev').addEventListener('click', () => setView('developer'));
  root.querySelector('#compare-open-dev-2').addEventListener('click', () => setView('developer'));
}

// ---------------------------------------------------------------------------
// Developer view
// ---------------------------------------------------------------------------

function renderDevStatus() {
  const status = state.dev.status;
  if (!status) {
    return '<div class="dev-status info" data-import-status>Ready. Exports are deterministic JSON; imports are fully verified before opening in Replay.</div>';
  }
  return `<div class="dev-status ${status.type}" data-import-status>${esc(status.text)}</div>`;
}

function renderDeveloperView() {
  const momentRows = BOT_INTERFACE_DOC.moment.map(([name, description]) => `<tr><td><code>${esc(name)}</code></td><td>${esc(description)}</td></tr>`).join('');
  const validityRows = BOT_INTERFACE_DOC.validity.map((rule) => `<li>${esc(rule)}</li>`).join('');
  const exportSource = state.dev.exportSource;
  const exportLog = exportSource === 'replay' ? state.replay.log : state.arena.log;
  const exportHash = exportSource === 'replay' ? state.replay.hash : state.arena.hash;
  const exportShort = shortLogHash(exportHash);

  return `
    <section class="view dev-view">
      <div class="view-head dev-head">
        <div class="head-copy">
          <div class="eyebrow">DEVELOPER · BOT INTERFACE &amp; LOG STUDIO</div>
          <h1>Build a bot, export a duel</h1>
          <div class="sub">${esc(BOT_INTERFACE_DOC.signature)} · deterministic JSON logs hashed with SHA-256 · all local, no network</div>
        </div>
        <div class="head-actions">
          <span class="source-badge"><span class="source-dot"></span>${DUEL_LOG_SCHEMA}</span>
          <button class="btn small" type="button" id="dev-go-replay">Open Replay →</button>
        </div>
      </div>
      <div class="dev-grid">
        <div class="dev-col">
          <section class="panel dev-card">
            <div class="eyebrow">BOT INTERFACE</div>
            <h2>One pure function decides every sealed bid</h2>
            <p>A bot is a plain JavaScript object with a <code>decideBid(moment)</code> method. It sees only public order facts and its own remaining capacity, and returns an integer bid or <code>null</code> to pass. No DOM, no network, no clock, and no dynamic code.</p>
            <pre class="code-block"><code>export function createMyBot() {
  return createBot({
    id: 'my-bot', name: 'My Bot', version: '1.0',
    decideBid(moment) {
      if (moment.maxValidBid === null) return null; // pass
      return moment.cost + 1; // lowest legal bid
    },
  });
}</code></pre>
            <div class="doc-grid">
              <div>
                <div class="panel-title small">moment fields</div>
                <table class="moment-table"><tbody>${momentRows}</tbody></table>
              </div>
              <div>
                <div class="panel-title small">validity rules</div>
                <ul class="rule-list">${validityRows}</ul>
              </div>
            </div>
            <div class="dev-steps">
              <div class="panel-title small">Add a bot</div>
              <ol>
                <li>Add a <code>createXBot()</code> factory in <code>game/bots/builtin-bots.js</code> and include it in <code>BUILTIN_BOTS</code>.</li>
                <li>Arena, League and Compare pick it up automatically from that list.</li>
                <li>Keep it stateless: the same moment must always return the same bid or pass. Seat 1 takes equal-bid ties.</li>
              </ol>
            </div>
          </section>
        </div>
        <div class="dev-col">
          <section class="panel dev-card">
            <div class="eyebrow">LOG STUDIO</div>
            <h2>Export &amp; import a full duel log</h2>
            <p>Exports carry a deterministic SHA-256 hash of the canonical JSON log. Imports re-validate every order, bid, capacity, score and the hash before opening the Replay screen.</p>
            <div class="studio-row">
              <label class="field grow">
                <span class="field-label">LOG TO EXPORT</span>
                <select id="dev-export-source">
                  <option value="arena" ${exportSource === 'arena' ? 'selected' : ''}>Arena duel · seed ${esc(state.arena.seed)}</option>
                  <option value="replay" ${exportSource === 'replay' ? 'selected' : ''}>Replay log · seed ${esc(state.replay.log.seed)}</option>
                </select>
              </label>
              <button class="btn primary" type="button" id="dev-export">↓ Export JSON</button>
            </div>
            <div class="studio-meta">
              <span>Selected log</span>
              <code>${esc(exportLog.seed)}</code>
              <span>·</span>
              <code>${esc(exportShort)}</code>
              <span>·</span>
              <code>${exportLog.final.scores.A}–${exportLog.final.scores.B}</code>
            </div>
            <div class="studio-divider"></div>
            <label class="file-drop" for="dev-import-file">
              <span class="file-icon">↑</span>
              <span><b>Choose a .json duel log</b><small>read locally in your browser · nothing uploaded</small></span>
              <input type="file" id="dev-import-file" accept=".json,application/json" hidden>
            </label>
            <label class="field col">
              <span class="field-label">OR PASTE EXPORTED JSON</span>
              <textarea id="dev-import-text" rows="6" spellcheck="false" placeholder="Paste a BotArena duel-log export or a raw log object here."></textarea>
            </label>
            <div class="studio-actions">
              <button class="btn primary" type="button" id="dev-import-run">Import &amp; verify →</button>
              <span class="small-note">On success, opens the verified log in Replay.</span>
            </div>
            <div id="dev-status">${renderDevStatus()}</div>
            <div class="panel-title small">Export envelope</div>
            <pre class="code-block compact"><code>{
  "format": "${DUEL_EXPORT_FORMAT}",
  "hashAlgorithm": "${HASH_ALGORITHM}",
  "logHash": "&lt;64 hex characters&gt;",
  "log": { "schema": "${DUEL_LOG_SCHEMA}", "playings": [ ... ] }
}</code></pre>
          </section>
          <section class="panel dev-card dev-cheatsheet">
            <div class="eyebrow">QUICK REFERENCE</div>
            <div class="cheat-grid">
              <div><span>Orders per duel</span><b>${ORDER_COUNT}</b></div>
              <div><span>Playings (seats swap)</span><b>${PLAYINGS_PER_DUEL}</b></div>
              <div><span>Starting capacity</span><b>${START_CAPACITY}</b></div>
              <div><span>Cost per unit</span><b>3 pts</b></div>
              <div><span>Order size</span><b>1–5 units</b></div>
              <div><span>Price ceiling</span><b>8–28 pts</b></div>
              <div><span>Tie priority</span><b>Seat 1</b></div>
              <div><span>Log schema</span><b>${DUEL_LOG_SCHEMA}</b></div>
            </div>
          </section>
        </div>
      </div>
    </section>
  `;
}

function bindDeveloperView(root) {
  const sourceSelect = root.querySelector('#dev-export-source');
  sourceSelect.addEventListener('change', () => {
    state.dev.exportSource = sourceSelect.value;
    renderCurrentView();
  });
  root.querySelector('#dev-export').addEventListener('click', () => handleExport(sourceSelect.value));
  root.querySelector('#dev-import-file').addEventListener('change', handleImportFile);
  root.querySelector('#dev-import-run').addEventListener('click', () => {
    const textarea = root.querySelector('#dev-import-text');
    handleImportJsonText(textarea.value);
  });
  root.querySelector('#dev-go-replay').addEventListener('click', () => setView('replay'));
}

// ---------------------------------------------------------------------------
// Export / import actions
// ---------------------------------------------------------------------------

function getExportLog(source) {
  return source === 'replay' ? state.replay.log : state.arena.log;
}

function handleExport(source) {
  try {
    const log = getExportLog(source);
    const text = exportDuelLogJson(log);
    const shortHash = shortLogHash(log);
    const filename = `botarena-${sanitizeFilename(log.seed)}-${shortHash}.json`;
    downloadTextFile(filename, text);
    const message = `Exported ${source === 'replay' ? 'Replay' : 'Arena'} log · ${filename} · SHA-256 ${shortHash}`;
    state.dev.status = { type: 'ok', text: message };
    setInlineStatus('ok', message);
    if (state.view === 'developer' || state.view === 'compare') renderCurrentView();
  } catch (error) {
    state.dev.status = { type: 'error', text: `Export failed: ${error.message}` };
    setInlineStatus('error', state.dev.status.text);
  }
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

function setInlineStatus(type, message) {
  state.dev.status = { type, text: message };
  document.querySelectorAll('[data-import-status]').forEach((element) => {
    element.classList.remove('info', 'ok', 'error');
    element.classList.add(type);
    element.textContent = message;
  });
}

function handleImportFile(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    handleImportJsonText(String(reader.result || ''));
    input.value = '';
  };
  reader.onerror = () => {
    setInlineStatus('error', 'Could not read that file in the browser.');
  };
  reader.readAsText(file);
}

function handleImportJsonText(text) {
  try {
    const imported = importDuelLogJson(text);
    state.replay = buildReplayState(imported.log, {
      step: REPLAY_TOTAL_STEPS,
      source: 'Imported log · SHA-256 verified',
      sourceKind: 'imported',
      hash: imported.hash,
      shortHash: imported.shortHash,
    });
    state.dev.status = {
      type: 'ok',
      text: `Hash verified: ${imported.hash}. Imported log is open in Replay.`,
    };
    setView('replay');
  } catch (error) {
    setInlineStatus('error', `Import rejected: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Query scenes and boot
// ---------------------------------------------------------------------------

function applySceneFromQuery() {
  const params = new URLSearchParams(window.location.search);
  const shot = params.get('shot');
  const viewParam = params.get('view');
  const seedParam = params.get('seed');
  const aParam = params.get('a');
  const bParam = params.get('b');
  const stepParam = params.get('step');

  const parsedStep = parseStepParam(stepParam, null);

  if (shot === 'arena') {
    state.view = 'arena';
    const a = findBuiltinBot(aParam) ? aParam : DEFAULT_BOT_A;
    const b = distinctSecondBot(a, bParam);
    const seed = seedParam || DEFAULT_SEED;
    const targetStep = parsedStep === null ? DEFAULT_ARENA_SHOT_STEP : parsedStep;
    state.arena = { ...buildArenaState(a, b, seed), step: clamp(targetStep, 0, REPLAY_TOTAL_STEPS) };
    state.arena.playing = false;
  } else if (shot === 'replay') {
    state.view = 'replay';
    const a = findBuiltinBot(aParam) ? aParam : DEFAULT_BOT_A;
    const b = distinctSecondBot(a, bParam);
    const seed = seedParam || DEFAULT_SEED;
    const log = runDuel({ seed, botA: requireBuiltinBot(a), botB: requireBuiltinBot(b) });
    state.replay = buildReplayState(log, {
      step: parsedStep === null ? DEFAULT_REPLAY_SHOT_STEP : parsedStep,
      source: 'From seed + engine',
      sourceKind: 'seed',
    });
  } else if (shot === 'leaderboard') {
    state.view = 'leaderboard';
  } else if (shot === 'compare' || shot === 'developer') {
    state.view = shot;
  } else if (viewParam && NAV_ITEMS.some((item) => item.id === viewParam)) {
    state.view = viewParam;
    if (viewParam === 'replay' && (seedParam || aParam || bParam)) {
      const a = findBuiltinBot(aParam) ? aParam : DEFAULT_BOT_A;
      const b = distinctSecondBot(a, bParam);
      const seed = seedParam || DEFAULT_SEED;
      const log = runDuel({ seed, botA: requireBuiltinBot(a), botB: requireBuiltinBot(b) });
      state.replay = buildReplayState(log, {
        step: parsedStep === null ? REPLAY_TOTAL_STEPS : parsedStep,
        source: 'From seed + engine',
        sourceKind: 'seed',
      });
    } else if (viewParam === 'arena' && (seedParam || aParam || bParam)) {
      const a = findBuiltinBot(aParam) ? aParam : DEFAULT_BOT_A;
      const b = distinctSecondBot(a, bParam);
      const seed = seedParam || DEFAULT_SEED;
      state.arena = { ...buildArenaState(a, b, seed), step: parsedStep === null ? 0 : clamp(parsedStep, 0, REPLAY_TOTAL_STEPS) };
    }
  }
  window.__BOTARENA_SCENE__ = { shot: shot || null, view: state.view };
}

function getDebugInfo() {
  const root = document.getElementById('view-root');
  const compare = state.compare;
  const result = compare.result;
  const replayFrame = getReplayFrame(state.replay.log, state.replay.step);
  return {
    view: state.view,
    arena: {
      seed: state.arena.seed,
      botAId: state.arena.botAId,
      botBId: state.arena.botBId,
      step: state.arena.step,
      totalSteps: REPLAY_TOTAL_STEPS,
      hash: state.arena.hash,
      shortHash: state.arena.shortHash,
      playing: state.arena.playing,
    },
    replay: {
      seed: state.replay.log.seed,
      step: state.replay.step,
      totalSteps: REPLAY_TOTAL_STEPS,
      hash: state.replay.hash,
      shortHash: state.replay.shortHash,
      source: state.replay.source,
      sourceKind: state.replay.sourceKind,
      playingNumber: replayFrame.playingNumber,
      orderIndex: replayFrame.orderIndex,
      entrants: [state.replay.log.entrants.A.id, state.replay.log.entrants.B.id],
    },
    league: {
      rows: state.tournament.rows.map((row) => ({
        rank: row.rank,
        label: row.label,
        played: row.played,
        wins: row.wins,
        draws: row.draws,
        losses: row.losses,
        points: row.points,
        avgScore: row.avgScore,
        avgMargin: row.avgMargin,
      })),
      matches: state.tournament.totalMatches,
      fingerprint: state.tournament.shortFingerprint,
    },
    compare: {
      xId: compare.xId,
      yId: compare.yId,
      opponentIds: [...compare.opponentIds],
      seeds: result.seeds,
      deltaAvgMargin: result.summary.delta.avgMargin,
      changedOrderCount: result.changedOrderCount,
      changedOutcomeCount: result.changedOutcomeCount,
      changedProfitOnlyCount: result.changedProfitOnlyCount,
      x: result.summary.x,
      y: result.summary.y,
    },
    dev: { exportSource: state.dev.exportSource, status: state.dev.status },
    layout: {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      viewClientHeight: root.clientHeight,
      viewScrollHeight: root.scrollHeight,
      viewOverflowY: root.scrollHeight > root.clientHeight + 1,
      bodyOverflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    },
  };
}

export function initBotArenaApp() {
  initState();
  const app = document.getElementById('app');
  app.innerHTML = renderShell();
  bindShell();
  applySceneFromQuery();
  syncPlaybackTimer();
  renderCurrentView();
  window.__BOTARENA_DEBUG__ = getDebugInfo;
  window.__BOTARENA_READY__ = true;
  document.documentElement.dataset.ready = '1';
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initBotArenaApp, { once: true });
} else {
  initBotArenaApp();
}
