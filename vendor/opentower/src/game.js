// Loading a game folder, the way Lilienstern, OpenColumns, OpenCurator, OpenRogue and
// OpenSignalbox load one:
//
//   game.toml      the game: [sim] (the movement model's numbers), [score], stars,
//                  [[airline]] (fictional brands: code, telephony, livery), [[place]] (where
//                  flights go: area, names), [[airport]] (bundles and their day profiles),
//                  [[day]] (shifts: an airport, hours, wind, runways, flags, star thresholds),
//                  [[level]] (the career: days in order); `include` adds files of the same kind
//   params.toml    its numbers, used as $name in the TOML and the scripts
//   profiles/*.toml  an airport's traffic: hourly movements, airlines and fleets, places, waves
//   *.gbx          GlassBox rules on the piers (places) and the landside
//   *.sbx          event scripts (src/script.js): wind shifts, fog, snow, closures, emergencies
//   i18n/<lang>.toml  the texts
//
// loadGame(read, opts) takes a function that reads a file of the folder by name (from disk in
// Node, by fetch in a browser) and gives back the game, checked: errors name their file.
import { parseToml } from './toml.js';
import { readParams, applyParams, substitute } from './params.js';
import { Rules, compile } from './glassbox.js';
import { compileScript } from './script.js';
import { SIM_DEFAULTS, SCORE_DEFAULTS } from './sim.js';
import { CATEGORIES } from './aircraft.js';

export class GameError extends Error {
  constructor(errors) {
    super(errors.length === 1 ? errors[0] : `${errors.length} problems:\n  ${errors.join('\n  ')}`);
    this.errors = errors;
  }
}

const list = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const camel = (k) => k.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const camelObj = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [camel(k), v]));
export const timeSecs = (x, d) => {
  if (x === undefined) return d;
  if (typeof x === 'number') return Math.round(x * 60);
  const m = /^(\d+):(\d\d)$/.exec(String(x));
  if (!m) throw new Error(`not a time: ${JSON.stringify(x)}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60;
};

/** Reads a game folder. `read(name)` gives a file's text (or a promise of it). */
export async function loadGame(read, opts = {}) {
  const errors = [];
  let params = {};
  try { params = readParams(await read('params.toml'), 'params.toml'); } catch (e) {
    if (!/ENOENT|404/.test(String(e.message))) throw e;
  }
  params = applyParams(params, opts.params || {});
  const docs = [];
  const readToml = async (file) => {
    const text = substitute(params, file, await read(file));
    const { value } = parseToml(text, file);
    docs.push({ file, value });
    for (const inc of list(value.include)) if (inc) await readToml(inc);
  };
  await readToml('game.toml');
  const root = docs[0].value;
  const all = (key) => docs.flatMap((d) => list(d.value[key]).map((x) => ({ x, file: d.file })));
  const table = (key) => Object.assign({}, ...docs.filter((d) => isObj(d.value[key])).map((d) => d.value[key]));

  const G = {
    id: root.id || 'game', name: root.name || 'Untitled', version: root.version || '0.0.0', params,
    languages: list(root.languages || ['en']), language: root.default_language || list(root.languages || ['en'])[0],
    announce: list(root.announce_languages || root.languages || ['en']),
    ...SIM_DEFAULTS, ...camelObj(table('sim')),
  };
  G.score = { ...SCORE_DEFAULTS, ...camelObj(table('score')) };
  G.stars = list(table('score').stars).length ? list(table('score').stars) : [0, 100, 200];
  G.airlines = {};
  for (const { x, file } of all('airline')) {
    if (!x.code || !/^[A-Z]{3}$/.test(x.code)) { errors.push(`${file}: an [[airline]] needs a three-letter code`); continue; }
    G.airlines[x.code] = { ...camelObj(x), code: x.code, name: x.name || x.code, telephony: x.telephony || x.name || x.code };
  }
  G.places = {};
  for (const { x, file } of all('place')) {
    if (!x.id) { errors.push(`${file}: a [[place]] needs an id`); continue; }
    G.places[x.id] = { ...camelObj(x), id: x.id, area: x.area || 'S', names: x.names || {} };
  }
  G.airports = [];
  for (const { x, file } of all('airport')) {
    if (!x.id) { errors.push(`${file}: an [[airport]] needs an id`); continue; }
    const s = { ...camelObj(x), id: x.id };
    if (typeof x.profile === 'string') {
      try {
        const { value } = parseToml(substitute(params, x.profile, await read(x.profile)), x.profile);
        s.profile = readProfile(value, x.profile, G, errors);
      } catch (e) { errors.push(e.message); }
    }
    G.airports.push(s);
  }
  G.days = [];
  for (const { x, file } of all('day')) {
    if (!x.id || !x.airport) { errors.push(`${file}: a [[day]] needs an id and an airport`); continue; }
    if (!G.airports.some((s) => s.id === x.airport)) errors.push(`${file}: day ${x.id}: no airport ${x.airport}`);
    try {
      const start = timeSecs(x.start, 7 * 3600);
      const d = { ...camelObj(x), id: x.id, start, end: x.end ? timeSecs(x.end) : start + (x.hours ?? 1) * 3600, flags: x.flags || {}, stars: x.stars || null };
      if (x.runways) d.runways = x.runways;
      if (x.slots) d.slots = camelObj(x.slots);
      G.days.push(d);
    } catch (e) { errors.push(`${file}: day ${x.id}: ${e.message}`); }
  }
  G.levels = all('level').map(({ x }) => camelObj(x));
  for (const L of G.levels) for (const d of list(L.days)) if (!G.days.some((y) => y.id === d)) errors.push(`level ${L.id}: no day ${d}`);

  // Scripts: GlassBox rules (passengers on the piers) and events.
  G.gb = new Rules();
  G.gb.declareUnit('pier', 'pier');
  G.gb.declareUnit('landside', 'landside');
  for (const m of all('map')) G.gb.declareMap(m.x.id, camelObj(m.x));
  G.events = [];
  for (const file of list(root.scripts)) {
    try {
      const text = substitute(params, file, await read(file));
      compile(G.gb, file, text, ['event']);
      G.events.push(...compileScript(file, text));
    } catch (e) { errors.push(e.message); }
  }
  const names = new Set();
  for (const ev of G.events) { if (names.has(ev.name)) errors.push(`${ev.file}:${ev.line}: event ${ev.name} is declared twice`); names.add(ev.name); }
  G.byHook = new Map();
  for (const ev of G.events) if (ev.on !== 'clock') { const l = G.byHook.get(ev.on) || []; l.push(ev); G.byHook.set(ev.on, l); }

  // Texts (the announcements' languages too).
  G.texts = {};
  for (const lang of [...new Set([...G.languages, ...G.announce])]) {
    try {
      const { value } = parseToml(await read(`i18n/${lang}.toml`), `i18n/${lang}.toml`);
      G.texts[lang] = flatten(value);
    } catch (e) { if (!/ENOENT|404/.test(String(e.message))) errors.push(e.message); G.texts[lang] = {}; }
  }
  if (errors.length) throw new GameError(errors);
  return G;
}

/** An airport's traffic profile (see schedule.js), from its TOML. */
export function readProfile(v, file, G = { airlines: {}, places: {} }, errors = []) {
  const p = {
    arr: list(v.arr).map(Number), dep: list(v.dep).map(Number), fill: v.fill ?? 0.3,
    curfew: v.curfew ? list(v.curfew).map((x) => timeSecs(x)) : null,
    airlines: list(v.airline).map((a) => ({ code: a.code, w: a.w ?? 1, fleet: a.fleet || { NB180: 1 }, only: a.only })),
    places: list(v.place).map((x) => (typeof x === 'string' ? { id: x, w: 1 } : { ...x, w: x.w ?? 1 })),
    waves: list(v.wave).map((w) => ({ at: timeSecs(w.at), kind: w.kind, n: w.n, spread: (w.spread ?? 20) * 60, airline: w.airline })),
    hubConn: v.hub_conn ? camelObj(v.hub_conn) : null,
    rigs: v.rigs ?? 2,
  };
  if (p.arr.length !== 24 || p.dep.length !== 24) errors.push(`${file}: arr and dep need 24 hourly figures each`);
  for (const a of p.airlines) {
    if (G.airlines && Object.keys(G.airlines).length && !G.airlines[a.code]) errors.push(`${file}: no airline ${a.code}`);
    for (const c of Object.keys(a.fleet)) if (!CATEGORIES[c]) errors.push(`${file}: airline ${a.code}: no aircraft category ${c} (${Object.keys(CATEGORIES).join(', ')})`);
  }
  for (const x of p.places) {
    const P = G.places?.[x.id];
    if (G.places && Object.keys(G.places).length && !P) errors.push(`${file}: no place ${x.id}`);
    if (P) { x.area = x.area || P.area; x.long = x.long ?? P.long; }
  }
  return p;
}

function flatten(o, pre = '', out = {}) {
  for (const [k, v] of Object.entries(o)) {
    const key = pre ? `${pre}.${k}` : k;
    if (isObj(v)) flatten(v, key, out); else out[key] = v;
  }
  return out;
}
