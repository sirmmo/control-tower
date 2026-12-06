// The simulator: the controller bot plays a game's days (or any airport), and reports.
//   node tools/simulate.mjs <game folder> [--runs N] [--days a,b] [--set name=value,...] [--positions ground,tower,approach]
//   node tools/simulate.mjs --airport bundle.json [--hours 7-9] [--runs N]       (any airport, an automatic day)
// Per day: the score and its stars, the flights handled, the average wait on the ground for the
// controller, the stack's holding, go-arounds, infringements, aircraft stuck for ten minutes,
// the time it took; and over the runs, the mean and spread, and star thresholds to suggest.
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { loadGame, createEngine } from '../src/index.js';
import { SIM_DEFAULTS, SCORE_DEFAULTS } from '../src/sim.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const runs = Number(opt('runs', 3));
const set = Object.fromEntries((opt('set', '') || '').split(',').filter(Boolean).map((kv) => { const [k, v] = kv.split('='); return [k, Number.isFinite(Number(v)) ? Number(v) : v]; }));
const posArg = opt('positions', 'ground,tower,approach').split(',');
const pos = { ground: posArg.includes('ground'), tower: posArg.includes('tower'), approach: posArg.includes('approach') };
const folder = args[0] && !args[0].startsWith('--') ? resolve(args[0]) : null;

let G; let days; const bundles = new Map();
if (folder) {
  G = await loadGame((n) => readFileSync(join(folder, n), 'utf8'), { params: set });
  const only = opt('days', '') ? opt('days').split(',') : null;
  days = G.days.filter((d) => !only || only.includes(d.id));
} else {
  const file = opt('airport');
  if (!file) { console.error('usage: simulate.mjs <game folder> | --airport bundle.json'); process.exit(2); }
  G = { id: 'sim', ...SIM_DEFAULTS, score: { ...SCORE_DEFAULTS }, stars: [0, 50, 100], events: [], byHook: new Map(), days: [], airports: [], airlines: { AAA: { code: 'AAA' }, BBB: { code: 'BBB' }, CCC: { code: 'CCC' } }, texts: {}, language: 'en' };
  const [h0, h1] = opt('hours', '7-9').split('-').map(Number);
  const b = JSON.parse(readFileSync(file, 'utf8'));
  bundles.set(b.id, b);
  G.airports.push({ id: b.id });
  days = [{ id: `${b.id}-auto`, airport: b.id, start: h0 * 3600, end: h1 * 3600, flags: {} }];
}
const E = createEngine(G);
const bundleOf = (A) => { if (!bundles.has(A.id)) bundles.set(A.id, JSON.parse(readFileSync(join(folder, A.bundle), 'utf8'))); return bundles.get(A.id); };
const pad = (s, n) => String(s).padEnd(n);
console.log(pad('day', 22), pad('score', 12), 'stars  flights  wait/fl  stack/fl  go-ar  infr  stuck  maxstack  time');
for (const day of days) {
  const A = G.airports.find((a) => a.id === day.airport);
  const net = E.airport(bundleOf(A));
  const scores = [];
  for (let i = 0; i < runs; i++) {
    const t0 = Date.now();
    const st = E.newShift(net, { seed: `sim-${i}`, day, profile: A.profile });
    st.auto = { ...pos };
    E.run(net, st, st.t1 - st.t0 + 1);
    const s = st.stats; const n = Math.max(1, s.flights);
    scores.push(st.end.score);
    console.log(pad(i ? '' : day.id, 22), pad(`${st.end.score}${st.end.reason ? ` (${st.end.reason})` : ''}`, 12), pad('★'.repeat(st.end.stars) || '-', 6), pad(s.flights, 8), pad(`${(s.wait / 60 / n).toFixed(1)}′`, 8), pad(`${(s.stack / 60 / n).toFixed(1)}′`, 9), pad(s.goArounds, 6), pad(s.infringements, 5), pad(s.stuck, 6), pad(s.maxStack, 9), `${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
  const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
  const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / scores.length);
  console.log(pad('', 22), `mean ${mean.toFixed(0)} ± ${sd.toFixed(0)}; stars now [${(day.stars || G.stars).join(', ')}], suggested [${Math.round(mean - 2.5 * sd - 60)}, ${Math.round(mean - sd - 15)}, ${Math.round(mean + 10)}]`);
}
void dirname;
