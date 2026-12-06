// Control Tower in the browser: the screens (title, career, sandbox, briefing, the shift, its end),
// the two views (the living airport and the control panel) with their input (tap an aircraft,
// then a holding point, a stand or a taxiway; drag, pinch, wheel, keys), the strip bay and the
// aircraft's card with its clearances, the runways' settings, the announcer and the radio, saving.
// The rules are the game folder (game/) on the OpenTower engine (vendor/opentower); this file
// shows a shift and sends it the player's commands.
import { loadGame, createEngine, buildAirport, autoProfile, CATEGORIES } from '../vendor/opentower/src/index.js';
import { createAirportView } from '../vendor/opentower/src/airport.js';
import { createPanel } from '../vendor/opentower/src/panel.js';
import { overpass, airportSearchQuery, airportsAroundQuery, airportQuery, airportsFrom } from '../vendor/opentower/src/osm.js';
import { flOf, acOf, standFor, standFree, areaOk, releaseGap, runwayBusy, finals, activeDir, placeName, planTaxi, protectedNow } from '../vendor/opentower/src/sim.js';
import { departurePlan } from '../vendor/opentower/src/bot.js';
import { windOn } from '../vendor/opentower/src/network.js';
import { fits, arrivalGap, departureGap } from '../vendor/opentower/src/aircraft.js';
import { earned, trackAchievements } from './achievements.js';
import { createAnnouncer, radioLine } from './announcer.js';
import * as snd from './sound.js';
import { sunLight } from './daylight.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode, or full */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* private mode */ } },
};
const KEYS = { settings: 'ct:settings', career: 'ct:career', shift: 'ct:shift', imported: 'ct:imported' };
const params = new URLSearchParams(location.search);
const phone = () => matchMedia('(max-width: 860px)').matches;
const wide = () => matchMedia('(min-width: 1100px) and (min-height: 640px)').matches;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const hhmm = (s) => `${String(Math.floor(s / 3600) % 24).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`;
const GAME_BASE = new URL('game/', location.href);
const FONT = '"Barlow Condensed", "Arial Narrow", ui-sans-serif, sans-serif';

let E; let G; let t; let settings; let career; let index = []; let ach;
let S = null;          // the shift on screen
let speed = 5; let acc = 0; let lastFrame = 0; let seenLog = 0;
const ui = { selected: null, tab: 'dep' };
let attract = null;

// ---------------------------------------------------------------------------------------------
// Boot

async function boot() {
  window.WavedashHook?.progress(0.1);
  settings = { lang: 'it', speed: 5, announcer: true, radio: true, positions: 'all', ...store.get(KEYS.settings, {}) };
  if (params.get('lang')) settings.lang = params.get('lang');
  speed = settings.speed ?? 5;
  career = { best: {}, ...store.get(KEYS.career, {}) };
  const set = Object.fromEntries((params.get('set') || '').split(',').filter(Boolean).map((kv) => { const [k, v] = kv.split('='); return [k, Number.isFinite(Number(v)) ? Number(v) : v]; }));
  const [game, idx] = await Promise.all([
    loadGame(async (name) => { const r = await fetch(new URL(name, GAME_BASE)); if (!r.ok) throw new Error(`${name}: ${r.status} (ENOENT)`); return r.text(); }, { params: set }),
    fetch('airports/index.json').then((r) => r.json()),
  ]);
  window.WavedashHook?.progress(0.7);
  G = game; E = createEngine(G); index = idx;
  ach = trackAchievements(() => window.openachievements);
  applyLang();
  bindUi();
  $('#btn-continue').hidden = !store.get(KEYS.shift, null);
  show('title');
  window.WavedashHook?.ready();
  requestAnimationFrame(frame);
  exposeHook();
  if (!params.has('noattract')) startAttract();
  if (params.get('day')) openDay(params.get('day'), { seed: params.get('seed') || undefined, go: params.has('play') });
}

function applyLang() {
  t = E.texts(settings.lang);
  document.documentElement.lang = settings.lang;
  window.achText = (v) => {
    const k = `ach.${v.id}`;
    const title = t(`${k}.title`); const description = t(`${k}.desc`);
    return title === `${k}.title` ? null : { title, description };
  };
  const oa = window.openachievements;
  if (oa && oa.opts) { oa.opts.unlockedText = t('ui.ach_unlocked'); oa.opts.listTitle = t('ui.achievements'); }
  for (const el of $$('[data-t]')) el.textContent = t(el.dataset.t);
  $('#btn-lang').textContent = settings.lang === 'it' ? 'English' : 'Italiano';
  $('#sb-q').placeholder = t('ui.search_ph');
  $('#btn-voice').title = t('ui.announcer'); $('#btn-radio').title = t('ui.radio');
  if (S) { refreshSide(true); viewButton(); setHint(); }
  if (!$('#career').hidden) buildCareer();
  if (!$('#sandbox').hidden) buildSandbox();
}

const saveSettings = () => store.set(KEYS.settings, settings);
const saveCareer = () => store.set(KEYS.career, career);

function show(id) {
  for (const s of $$('.screen')) s.hidden = s.id !== id;
  if (id === 'career') buildCareer();
  if (id === 'sandbox') buildSandbox();
  if (id !== 'game' && S) S.paused = true;
  window.scrollTo(0, 0);
}

function bindUi() {
  $('#btn-career').onclick = () => show('career');
  $('#btn-sandbox').onclick = () => show('sandbox');
  $('#btn-continue').onclick = () => continueShift();
  $('#btn-ach').onclick = () => window.openachievements?.showList?.() ?? window.openachievements?.toggleList?.();
  $('#btn-how').onclick = () => dialog(`<h3>${esc(t('ui.how'))}</h3>${paras(t('how.text'))}<p class="note">${esc(t('ui.keys_hint'))}</p>`);
  $('#btn-credits').onclick = () => dialog(`<h3>${esc(t('ui.credits'))}</h3>${paras(t('credits.text'))}`);
  $('#btn-lang').onclick = () => { settings.lang = settings.lang === 'it' ? 'en' : 'it'; saveSettings(); applyLang(); };
  for (const b of $$('[data-go]')) b.onclick = () => show(b.dataset.go);
  $('#btn-again').onclick = () => S && openDay(S.day.id, { sandbox: S.sandbox });
  $('#btn-end-career').onclick = () => show(S?.sandbox ? 'sandbox' : 'career');
  $('#btn-save').onclick = () => downloadSave();
  $('#btn-menu').onclick = () => openMenu();
  $('#btn-view').onclick = () => toggleView();
  $('#btn-voice').onclick = () => setAnnouncer(!settings.announcer);
  $('#btn-radio').onclick = () => setRadio(!settings.radio);
  $('#btn-auto').onclick = () => S && setAuto(!S.autoAll);
  for (const b of $$('[data-speed]')) b.onclick = () => setSpeed(Number(b.dataset.speed));
  for (const b of $$('[data-tab]')) b.onclick = () => setTab(b.dataset.tab);
  for (const b of $$('[data-pos]')) b.onclick = () => { settings.positions = b.dataset.pos; saveSettings(); positionButtons(); };
  $('#z-in').onclick = () => { if (S) { const r = activeView(); r.zoomAt(1.4, r.canvas.clientWidth / 2, r.canvas.clientHeight / 2); S.moved = true; } };
  $('#z-out').onclick = () => { if (S) { const r = activeView(); r.zoomAt(1 / 1.4, r.canvas.clientWidth / 2, r.canvas.clientHeight / 2); S.moved = true; } };
  $('#z-fit').onclick = () => { if (S) { fitViews(); S.moved = false; } };
  $('#sb-search').onsubmit = (e) => { e.preventDefault(); searchAirports($('#sb-q').value.trim()); };
  bindView($('#airport'), () => S?.view);
  bindView($('#panel'), () => S?.panel);
  addEventListener('keydown', onKey);
  addEventListener('resize', () => { if (S) layoutViews(); if (!$('#career').hidden) drawCareerMap(); });
}

const paras = (s) => String(s).trim().split(/\n\s*\n/).map((p) => `<p>${esc(p)}</p>`).join('');
function dialog(html) {
  const d = $('#dlg');
  $('#dlg-body').innerHTML = html;
  for (const el of d.querySelectorAll('[data-t]')) el.textContent = t(el.dataset.t);
  d.showModal();
}

// ---------------------------------------------------------------------------------------------
// Airports, their days

const bundles = new Map();
async function bundleOf(ap) {
  if (ap.bundleData) return ap.bundleData;
  if (!bundles.has(ap.id)) bundles.set(ap.id, await fetch(new URL(ap.bundle, GAME_BASE)).then((r) => r.json()));
  return bundles.get(ap.id);
}
const airportName = (id) => index.find((s) => s.id === id)?.name || G.airports.find((s) => s.id === id)?.name || id;
const airlineName = (code) => G.airlines[code]?.name || code;
const callsign = (a) => { const al = G.airlines[a.airline]; return al ? `${al.telephony} ${String(a.cs || '').slice(3)}` : a.cs; };
const placeOf = (f, lang = settings.lang) => { const p = G.places[f?.place]; return p ? p.names?.[lang] || p.names?.en || p.id : f?.place || ''; };

function liveryOf(a) {
  const al = G.airlines[a.airline];
  return al?.livery || { body: '#f2f2ef', tail: '#7c8a96', stripe: '#7c8a96', engine: '#dcdfe2', wing: '#cfd3d8' };
}

// ---------------------------------------------------------------------------------------------
// The title: an airport played by the bot behind the logo

async function startAttract() {
  try {
    const ap = G.airports.find((s) => s.id === 'bologna') || G.airports[0];
    const net = E.airport(await bundleOf(ap));
    const day = { id: 'attract', airport: ap.id, start: 7 * 3600, end: 10 * 3600, flags: {}, wind: [300, 6], runways: { '12/30': { dir: '30', use: 'mixed' } }, density: 1.2 };
    const st = E.newShift(net, { seed: 'attract', day, profile: ap.profile });
    st.auto = { ground: true, tower: true, approach: true };
    E.run(net, st, 1100);
    const v = createAirportView($('#title-view'), net, { livery: liveryOf, font: FONT });
    v.fit(0);
    const s = net.stands.find((x) => x.contact) || net.stands[0];
    v.centreOn((s.x + net.runways[0].p0[0] * 0.2 + net.runways[0].p1[0] * 0.2) / 1.4, (s.y + net.runways[0].p0[1] * 0.2 + net.runways[0].p1[1] * 0.2) / 1.4, 0.75);
    attract = { net, st, v, acc: 0 };
  } catch (e) { console.warn('attract:', e); }
}

// ---------------------------------------------------------------------------------------------
// The career

const levelStars = (L) => L.days.reduce((s, d) => s + (career.best[d]?.stars || 0), 0);
function levelOpen(i) {
  if (params.has('unlock') || i === 0) return true;
  if (G.levels[i].days.some((d) => career.best[d])) return true;
  return levelStars(G.levels[i - 1]) >= (G.levels[i].unlock || 0) && levelOpen(i - 1);
}
function currentRank() { let rank = G.levels[0].rank; G.levels.forEach((L, i) => { if (levelOpen(i)) rank = L.rank; }); return rank; }

function buildCareer() {
  $('#rank').textContent = t(`rank.${currentRank()}`);
  const box = $('#levels');
  box.replaceChildren();
  G.levels.forEach((L, i) => {
    const open = levelOpen(i);
    const el = document.createElement('div');
    el.className = `level${open ? '' : ' locked'}`;
    const info = index.find((x) => x.id === L.airport) || {};
    const need = open ? '' : `<p>${esc(t('ui.unlock_need', { stars: L.unlock, prev: airportName(G.levels[i - 1].airport) }))}</p>`;
    el.innerHTML = `<h3>${esc(airportName(L.airport))} <span class="code">${esc(info.icao || '')} · ${esc(info.iata || '')}</span> <small>${esc(t(`rank.${L.rank}`))}</small></h3><p>${esc(t(`level.${L.id}`))}</p>${need}<div class="days"></div>`;
    for (const d of L.days) {
      const day = G.days.find((x) => x.id === d);
      const b = document.createElement('button');
      b.className = 'day'; b.disabled = !open;
      const best = career.best[d];
      const stars = '★'.repeat(best?.stars || 0) + '☆'.repeat(3 - (best?.stars || 0));
      b.innerHTML = `<span>${esc(t(`day.${d}.name`))}</span><span class="tag">${hhmm(day.start)}–${hhmm(day.end)}</span><span class="st">${stars}</span>`;
      b.onclick = () => openDay(d);
      el.querySelector('.days').append(b);
    }
    box.append(el);
  });
  drawCareerMap();
}

let europe = null;
async function drawCareerMap() {
  const c = $('#career-map');
  if (!europe) europe = await fetch('data/world/europe-50m.json').then((r) => r.json()).catch(() => ({ countries: {} }));
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(c.clientWidth * dpr); const H = Math.round(c.clientHeight * dpr);
  if (!W || !H) return;
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0a121a'; ctx.fillRect(0, 0, W, H);
  const B = { lon0: -1.5, lon1: 19.5, lat0: 39.2, lat1: 54.2 };
  const kx = Math.cos(47 * Math.PI / 180);
  const sc = Math.min(W / ((B.lon1 - B.lon0) * kx), H / (B.lat1 - B.lat0));
  const ox = (W - (B.lon1 - B.lon0) * kx * sc) / 2; const oy = (H - (B.lat1 - B.lat0) * sc) / 2;
  const P = (lon, lat) => [ox + (lon - B.lon0) * kx * sc, oy + (B.lat1 - lat) * sc];
  const homes = new Set(['Italy', 'France', 'Germany', 'Belgium']);
  for (const [name, rings] of Object.entries(europe.countries || {})) {
    ctx.fillStyle = homes.has(name) ? '#1f3346' : '#16232f'; ctx.strokeStyle = '#2f4a60'; ctx.lineWidth = dpr;
    for (const r of rings) { ctx.beginPath(); for (let i = 0; i < r.length; i += 2) { const [x, y] = P(r[i], r[i + 1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } ctx.closePath(); ctx.fill(); ctx.stroke(); }
  }
  // The career's airports, joined in order like a route map.
  const pts = G.levels.map((L, i) => { const s = index.find((x) => x.id === L.airport); return s ? { L, i, p: P(s.lon, s.lat), s } : null; }).filter(Boolean);
  ctx.strokeStyle = 'rgba(255,181,46,.7)'; ctx.lineWidth = 2 * dpr; ctx.setLineDash([7 * dpr, 6 * dpr]);
  ctx.beginPath(); pts.forEach((q, i) => (i ? ctx.lineTo(...q.p) : ctx.moveTo(...q.p))); ctx.stroke(); ctx.setLineDash([]);
  const placed = [];
  for (const q of pts) {
    const open = levelOpen(q.i);
    ctx.fillStyle = open ? '#ffb52e' : '#4a5866'; ctx.strokeStyle = '#05080c'; ctx.lineWidth = 2 * dpr;
    ctx.beginPath(); ctx.arc(q.p[0], q.p[1], 9 * dpr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#05080c'; ctx.font = `700 ${12 * dpr}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(q.i + 1), q.p[0], q.p[1] + 0.5);
    const stars = levelStars(q.L);
    const label = `${q.s.iata} ${q.s.name}${stars ? `  ${'★'.repeat(Math.min(stars, 9))}` : ''}`;
    ctx.font = `600 ${15 * dpr}px ${FONT}`;
    let ly = q.p[1];
    for (const r of placed) if (Math.abs(r[0] - q.p[0]) < 150 * dpr && Math.abs(r[1] - ly) < 18 * dpr) ly = r[1] + 18 * dpr;
    placed.push([q.p[0], ly]);
    const w = ctx.measureText(label).width;
    const left = q.p[0] + 14 * dpr + w > W - 4 * dpr;
    ctx.textAlign = left ? 'right' : 'left'; ctx.fillStyle = open ? '#f1ead6' : '#7f8f9c';
    ctx.fillText(label, left ? q.p[0] - 14 * dpr : q.p[0] + 14 * dpr, ly);
  }
  ctx.fillStyle = '#6f8191'; ctx.font = `${12 * dpr}px ${FONT}`; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
  ctx.fillText('Natural Earth · © OpenStreetMap contributors', W - 6 * dpr, H - 6 * dpr);
}

// ---------------------------------------------------------------------------------------------
// The briefing, and starting a shift

function positionButtons() {
  for (const b of $$('[data-pos]')) b.setAttribute('aria-pressed', String(b.dataset.pos === settings.positions));
  $('#pos-note').textContent = t(`pos.${settings.positions}_note`);
}
const posOf = (p) => (p === 'all' ? { ground: true, tower: true, approach: true } : { ground: p === 'ground', tower: p === 'tower', approach: p === 'approach' });

async function openDay(dayId, opts = {}) {
  const sandbox = opts.sandbox || null;
  const day = sandbox ? sandbox.day : G.days.find((d) => d.id === dayId);
  const ap = sandbox ? sandbox.airport : G.airports.find((s) => s.id === day.airport);
  const net = E.airport(await bundleOf(ap));
  const pre = { day, ap, net, sandbox };
  const name = sandbox ? ap.name : airportName(ap.id);
  $('#brief-title').textContent = sandbox ? name : t(`day.${day.id}.name`);
  $('#brief-when').textContent = `${name} · ${hhmm(day.start)}–${hhmm(day.end)}`;
  $('#brief-desc').innerHTML = paras(sandbox ? t('sandbox.brief') : t(`day.${day.id}.brief`));
  const q = net.bundle.quality;
  const rws = net.runways.map((R) => { const cfg = day.runways?.[R.id]; return cfg?.use === 'off' ? null : `${cfg?.dir || R.des[0]} (${t(`use.${cfg?.use || 'mixed'}`)})`; }).filter(Boolean);
  const facts = [
    t('brief.runways', { list: rws.join(', ') || net.runways.map((R) => R.id).join(', ') }),
    t('brief.wind', { dir: String(day.wind?.[0] ?? 0).padStart(3, '0'), kt: day.wind?.[1] ?? 0 }),
    t('brief.stands', { n: net.stands.length, contact: net.stands.filter((s) => s.contact).length }),
    t('brief.quality', { grade: q.grade, holds: q.holds, osm: q.holdsOsm }),
  ];
  for (const f of Object.keys(day.flags || {})) if (t.has(`flag.${f}`)) facts.push(t(`flag.${f}`));
  if (day.stars) facts.push(t('brief.stars', { a: day.stars[0], b: day.stars[1], c: day.stars[2] }));
  $('#brief-facts').innerHTML = facts.map((f) => `<li>${esc(f)}</li>`).join('');
  $('#brief-data').textContent = t('brief.data', { date: net.bundle.osm.timestamp?.slice(0, 10) || '' });
  $('#seed').value = opts.seed || `${day.id}-${Math.floor(Math.random() * 90000 + 10000)}`;
  $('#brief-back').onclick = () => show(sandbox ? 'sandbox' : 'career');
  $('#btn-start').onclick = () => startShift(pre, $('#seed').value.trim() || day.id);
  positionButtons();
  show('brief');
  requestAnimationFrame(() => {
    const v = createAirportView($('#brief-view'), net, { livery: liveryOf, font: FONT });
    v.fit(8); v.draw(null, { light: 1 });
  });
  if (opts.go) startShift(pre, $('#seed').value.trim());
}

async function startShift(pre, seed, saved = null) {
  const { day, ap, net, sandbox } = pre;
  const profile = ap.profile || autoProfile(net, Object.values(G.airlines).filter((a) => !/Cargo|Jet|Business/.test(a.name)).slice(0, 8));
  const opts = { day, profile };
  const st = saved ? E.load(net, saved, opts) : E.newShift(net, { seed, ...opts });
  const view = createAirportView($('#airport'), net, { livery: liveryOf, label: (a) => a.cs, font: FONT });
  const panel = createPanel($('#panel'), net, { label: (a) => a.cs, label2: (a) => panelLine(a), font: FONT, G, stackLabel: t('ui.stack') });
  S = { day, ap, net, st, view, panel, sandbox, profile, mode: settings.view || (wide() ? 'split' : 'airport'), paused: false, active: 'airport', moved: false };
  S.langs = ap.languages || (net.bundle.country === 'IT' ? ['it', 'en'] : net.bundle.country === 'FR' ? ['fr', 'en'] : net.bundle.country === 'DE' ? ['de', 'en'] : net.bundle.country === 'BE' ? ['fr', 'nl', 'en'] : ['en']);
  S.announcer = createAnnouncer({ G });
  S.announcer.prime(st);
  ui.selected = null; seenLog = st.nlog || 0;
  $('#log').replaceChildren();
  $('#card').hidden = true;
  ach.reset();
  // The positions the player holds; the rest is the bot's.
  const pos = posOf(settings.positions);
  S.pos = pos; S.autoAll = false;
  if (!saved) E.command(net, st, { t: 'positions', ground: !pos.ground, tower: !pos.tower, approach: !pos.approach });
  S.autoAll = !!(st.auto.ground && st.auto.tower && st.auto.approach);
  show('game');
  S.paused = false;
  $('#g-airport').textContent = sandbox ? ap.name : airportName(ap.id);
  $('#g-day').textContent = sandbox ? t('ui.sandbox') : t(`day.${day.id}.name`);
  $('#g-score').textContent = Math.round(st.score.total);
  if (phone() && S.mode === 'split') S.mode = 'airport';
  layoutViews(true);
  requestAnimationFrame(() => fitViews());
  setSpeed(speed);
  setTab(ui.tab || 'dep');
  setAnnouncer(settings.announcer, true);
  setRadio(settings.radio, true);
  $('#subtitle').hidden = true; $('#radio').hidden = true;
  setHint();
  refreshSide(true);
  saveShift();
}

function panelLine(a) {
  const f = a.fl ? flOf(S.st, a.fl) : null;
  const C = CATEGORIES[a.cat];
  return `${a.cat} ${C.wake} · ${t(`state.${a.state}`)}${f?.kind === 'arr' && a.to ? ` → ${a.to}` : ''}`;
}

function saveShift() {
  if (!S || S.st.end) return;
  store.set(KEYS.shift, { save: E.save(S.st), day: S.day.id, positions: settings.positions, sandbox: S.sandbox ? { airport: S.sandbox.airport.bundleData ? { ...S.sandbox.airport, bundleData: undefined } : S.sandbox.airport, day: S.sandbox.day } : null });
}

async function continueShift() {
  const saved = store.get(KEYS.shift, null);
  if (!saved) return;
  try {
    let pre;
    if (saved.sandbox) {
      const ap = { ...saved.sandbox.airport };
      if (ap.osmKey) ap.bundleData = store.get(KEYS.imported, {})[ap.osmKey]?.bundle;
      pre = { day: saved.sandbox.day, ap, net: E.airport(await bundleOf(ap)), sandbox: { airport: ap, day: saved.sandbox.day } };
    } else {
      const day = G.days.find((d) => d.id === saved.day);
      const ap = G.airports.find((s) => s.id === day.airport);
      pre = { day, ap, net: E.airport(await bundleOf(ap)) };
    }
    if (saved.positions) settings.positions = saved.positions;
    await startShift(pre, saved.save.seed, saved.save);
  } catch (e) { console.warn(e); store.del(KEYS.shift); $('#btn-continue').hidden = true; }
}

// ---------------------------------------------------------------------------------------------
// The clock

function setSpeed(s) {
  speed = s; settings.speed = s; saveSettings();
  for (const b of $$('[data-speed]')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === s));
}

let lastSave = 0; let lastSide = 0;
function frame(now) {
  const dt = Math.min(0.25, (now - (lastFrame || now)) / 1000);
  lastFrame = now;
  if (S && !S.paused && !S.st.end && speed > 0 && !$('#game').hidden) {
    acc += dt * speed;
    // No more simulation in a frame than about 12 ms of work: a slow phone runs the clock slower
    // than asked rather than stutter.
    const n = Math.min(Math.floor(acc), Math.max(1, Math.floor(12 / (S.cost || 0.2))));
    if (n > 0) {
      const t0 = performance.now();
      E.run(S.net, S.st, n);
      S.cost = 0.8 * (S.cost || 0.2) + 0.2 * ((performance.now() - t0) / n);
      acc = Math.min(acc - n, speed * 0.25);
      afterRun();
    }
  }
  if (S && !$('#game').hidden) {
    const look = { selected: ui.selected, frac: S.paused || speed === 0 ? 1 : Math.min(1, acc), light: daylight(S), fog: fogLevel(S), snow: S.st.winter ? 0.6 : 0, rain: S.st.flags?.gusts ? 0.5 : 0, t: now, route: ui.preview };
    if (S.mode !== 'panel') S.view.draw(S.st, look);
    if (S.mode !== 'airport') S.panel.draw(S.st, look);
    $('#clock').textContent = clockText(S.st.t);
    if (now - lastSide > 450) { lastSide = now; refreshSide(); }
    if (now - lastSave > 5000) { lastSave = now; saveShift(); }
  }
  if (attract && !$('#title').hidden) {
    attract.acc += dt * 6;
    const n = Math.floor(attract.acc);
    if (n) { attract.acc -= n; E.run(attract.net, attract.st, n); }
    attract.v.draw(attract.st, { light: 0.9, frac: Math.min(1, attract.acc), t: now });
    if (attract.st.end) { attract = null; startAttract(); }
  }
  requestAnimationFrame(frame);
}
const clockText = (s) => `${String(Math.floor(s / 3600) % 24).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}${phone() ? '' : `:${String(s % 60).padStart(2, '0')}`}`;

function afterRun() {
  const st = S.st;
  const fresh = (st.nlog || 0) - seenLog;
  if (fresh > 0) {
    const items = st.log.slice(-Math.min(fresh, st.log.length));
    seenLog = st.nlog;
    for (const m of items) onMessage(m);
  }
  $('#g-score').textContent = Math.round(st.score.total);
  ach.after(st);
  for (const a of S.announcer.check(st)) queueAnnouncement(a);
  if (st.end) endShift();
}

const TOAST = {
  refused: 'err', 'go-around': 'err', 'infringement.wake': 'err', 'infringement.spacing': 'err', 'slot-missed': 'err', 'no-stand': 'info',
  'msg.fog': 'info', 'msg.fog-lifts': 'info', 'msg.wind-shift': 'info', 'msg.snow': 'info', 'msg.works': 'info', 'msg.inspection': 'info', 'msg.birdstrike': 'err',
  'msg.emergency': 'err', 'msg.slots': 'info', 'msg.gusts': 'info', 'msg.first-landing': 'ok', 'msg.first-takeoff': 'ok', 'runway-open': 'ok', 'emergency-landed': 'ok',
};
function onMessage(m) {
  const text = logText(m);
  const li = document.createElement('li');
  li.innerHTML = `<b>${hhmm(m.t)}</b> ${esc(text)}`;
  if (TOAST[m.k] === 'err') li.className = 'warn';
  const log = $('#log'); log.prepend(li);
  while (log.children.length > 150) log.lastChild.remove();
  if (TOAST[m.k] && !(m.k === 'refused')) toast(text, TOAST[m.k]);
  if (settings.radio) { const line = radioLine(G, S.net, S.st, m); if (line) radio(line); }
}
function logText(m) {
  const a = { ...m.a };
  if (a.why) a.why = t(`why.${a.why}`);
  if (a.cmd) a.cmd = t(`cmd.${a.cmd}`);
  if (a.rwy && S.net.rwyById.get(a.rwy)) a.rwy = S.net.rwyById.get(a.rwy).dirs[S.st.rw[a.rwy].dir].des;
  const key = `log.${m.k}`;
  return t.has(key) ? t(key, a) : m.k;
}
let toastTimer = 0;
function toast(text, kind = 'err') {
  const el = $('#toast');
  el.textContent = text; el.className = `toast ${kind === 'ok' ? 'ok' : kind === 'info' ? 'info' : ''}`; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'err' ? 4200 : 3000);
}
let radioTimer = 0;
function radio(line) {
  const el = $('#radio'); el.textContent = line; el.hidden = false;
  clearTimeout(radioTimer); radioTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

// ---------------------------------------------------------------------------------------------
// Commands

function cmd(c, quiet = false) {
  const r = E.command(S.net, S.st, c);
  if (!r.ok && !quiet) toast(t('toast.refused', { why: t(`why.${r.why}`), by: r.by || '' }), 'err');
  afterRun(); refreshSide(true); saveShift();
  return r;
}
const mine = (part) => S.pos[part] && !S.autoAll;

/** The clearances an aircraft can be given now: [{ label, c (command), kind }], the first the next one. */
function actionsFor(a) {
  const st = S.st; const f = a.fl ? flOf(st, a.fl) : null;
  if (!f) return [];
  const out = [];
  const add = (label, c, kind = '') => out.push({ label, c, kind });
  if (f.kind === 'dep') {
    if (mine('ground') && ['parked', 'ready'].includes(a.state) && st.winter && (!a.deiced || st.t - a.deiced > G.hot - 600) && !a.deicing) add(t('act.deice'), { t: 'deice', id: a.id });
    if (mine('ground') && a.state === 'ready') {
      const p = departurePlan(G, S.net, st, a, true);
      add(t('act.push'), { t: 'push', id: a.id, then: p ? { to: p.hold } : undefined }, 'go');
      add(t(a.wait ? 'act.release_hold' : 'act.hold_gate'), { t: 'wait', id: a.id, on: !a.wait });
    }
    if (mine('ground') && a.state === 'pushed') { const p = departurePlan(G, S.net, st, a, true); if (p) add(t('act.taxi_to', { to: placeName(S.net, p.hold, st) }), { t: 'taxi', id: a.id, to: p.hold }, 'go'); }
    if (mine('ground') && ['taxi'].includes(a.state) && !a.blocked?.startsWith('zone:')) add(t('act.stop'), { t: 'hold', id: a.id });
    if (mine('tower') && a.state === 'holding') { add(t('act.takeoff'), { t: 'takeoff', id: a.id }, 'go'); add(t('act.lineup'), { t: 'lineup', id: a.id }); }
    if (mine('tower') && a.state === 'lined') add(t('act.takeoff'), { t: 'takeoff', id: a.id }, 'go');
  } else {
    if (mine('approach') && a.state === 'stack') {
      const R = arrRunwayFor(a);
      if (R) { const g = releaseGap(G, S.net, st, a, R); add(t('act.release', { rwy: activeDir(S.net, st, R).des, gap: g.gap === Infinity ? '—' : g.gap, need: g.need }), { t: 'release', id: a.id, rwy: R.id }, g.gap >= g.need && g.back >= g.needBack ? 'go' : 'warn'); }
    }
    // A stand for it: the best free one that fits, in its area (contact first).
    if (mine('ground') && !a.to && ['stack', 'final', 'landing', 'vacating', 'vacated', 'circuit', 'goaround'].includes(a.state)) {
      const s = standFor(G, S.net, st, f, { self: a.id });
      if (s) add(t('act.stand', { stand: s.ref }), { t: 'stand', id: a.id, ref: s.ref }, a.state === 'vacated' || a.state === 'vacating' ? 'go' : '');
    }
    if (mine('tower') && a.state === 'final' && !a.clr[a.rwy]) add(t('act.land', { rwy: S.net.rwyById.get(a.rwy).dirs[a.dirK].des }), { t: 'land', id: a.id }, 'go');
    if (mine('tower') && a.state === 'final') add(t('act.goaround'), { t: 'goaround', id: a.id }, 'warn');
    if (mine('ground') && ['landing', 'vacating', 'vacated'].includes(a.state) && a.to && !a.pendingTaxi) add(t('act.taxi_stand', { stand: a.to }), { t: 'taxi', id: a.id, stand: a.to }, 'go');
    if (mine('ground') && a.state === 'taxi-in') add(t('act.stop'), { t: 'hold', id: a.id });
  }
  if (a.blocked?.startsWith('zone:') && a.v < 0.5 && ['taxi', 'taxi-in'].includes(a.state) && mine('tower')) {
    const R = S.net.rwyById.get(a.blocked.slice(5));
    out.unshift({ label: t('act.cross', { rwy: R.dirs[st.rw[R.id].dir].des }), c: { t: 'cross', id: a.id }, kind: 'go' });
  }
  return out;
}
const arrRunwayFor = (a) => {
  const C = CATEGORIES[a.cat];
  const rs = S.net.runways.filter((R) => { const rw = S.st.rw[R.id]; return !rw.closed && (rw.use === 'arr' || rw.use === 'mixed') && R.len - R.dirs[rw.dir].thr >= C.ldr; });
  rs.sort((x, y) => finals(S.net, S.st, x).length - finals(S.net, S.st, y).length);
  return rs[0] || null;
};

// ---------------------------------------------------------------------------------------------
// The views: input

function bindView(c, getR) {
  const pts = new Map();
  let drag = null; let pinch = null;
  c.addEventListener('pointerdown', (e) => {
    c.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; drag = null; } else drag = { x: e.offsetX, y: e.offsetY, moved: 0 };
  });
  c.addEventListener('pointermove', (e) => {
    if (!S || !pts.has(e.pointerId)) return;
    const p = pts.get(e.pointerId);
    if (pinch && pts.size === 2) {
      p.x = e.offsetX; p.y = e.offsetY;
      const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.d > 0) { getR().zoomAt(d / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2); S.moved = true; }
      pinch.d = d; return;
    }
    if (drag) {
      const dx = e.offsetX - drag.x; const dy = e.offsetY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      if (drag.moved > 6) { getR().pan(dx, dy); S.moved = true; }
      drag.x = e.offsetX; drag.y = e.offsetY;
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (S) S.active = getR() === S.view ? 'airport' : 'panel';
    if (drag && drag.moved <= 6 && pts.size === 0) tap(e.offsetX, e.offsetY, getR());
    if (pts.size === 0) drag = null;
  };
  c.addEventListener('pointerup', up);
  c.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); drag = null; pinch = null; });
  c.addEventListener('wheel', (e) => { if (!S) return; e.preventDefault(); S.active = getR() === S.view ? 'airport' : 'panel'; getR().zoomAt(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY); S.moved = true; }, { passive: false });
}

function tap(x, y, r) {
  if (!S) return;
  const h = r.hit(x, y, S.st);
  if (!h) { if (ui.selected) select(null); return; }
  const a = ui.selected ? acOf(S.st, ui.selected) : null;
  if (h.kind === 'aircraft') { select(h.id === ui.selected ? null : h.id); return; }
  const f = a?.fl ? flOf(S.st, a.fl) : null;
  if (h.kind === 'stand') {
    if (a && f?.kind === 'arr' && mine('ground')) {
      if (['landing', 'vacating', 'vacated', 'taxi-in'].includes(a.state)) { const r2 = cmd({ t: 'taxi', id: a.id, stand: h.id }); if (r2.ok) toast(t('toast.taxi', { cs: a.cs, to: h.id }), 'ok'); } else { const r2 = cmd({ t: 'stand', id: a.id, ref: h.id }); if (r2.ok) toast(t('toast.stand', { cs: a.cs, stand: h.id }), 'ok'); }
      return;
    }
    const s = S.net.standByRef.get(h.id);
    toast(t('toast.stand_info', { ref: s.ref, code: s.code, kind: t(s.contact ? 'stand.contact' : 'stand.remote'), area: t(`area.${s.area}`), by: S.st.stand[s.ref] ? acOf(S.st, S.st.stand[s.ref])?.cs || '—' : '—' }), 'info');
    return;
  }
  if (h.kind === 'hold') {
    if (a && mine('ground') && ['pushed', 'taxi', 'holding', 'vacated', 'taxi-in'].includes(a.state)) { const r2 = cmd({ t: 'taxi', id: a.id, to: h.id }); if (r2.ok) toast(t('toast.taxi', { cs: a.cs, to: placeName(S.net, h.id, S.st) }), 'ok'); return; }
    const hd = S.net.holdByV.get(h.id);
    toast(t('toast.hold_info', { twy: hd.twy || '?', rwy: S.net.rwyById.get(hd.rwy).dirs[S.st.rw[hd.rwy].dir].des }), 'info');
    return;
  }
  if (h.kind === 'edge' && a && mine('ground') && ['taxi', 'taxi-in', 'pushed', 'vacated'].includes(a.state) && a.dest !== undefined) {
    // Via this taxiway to where it was going.
    const e = S.net.E.get(h.id);
    const r2 = cmd({ t: 'taxi', id: a.id, ...(f.kind === 'arr' ? { stand: a.to } : { to: a.dest }), via: [e.b] });
    if (r2.ok) toast(t('toast.via', { cs: a.cs, twy: e.ref || '' }), 'ok');
    return;
  }
  if (h.kind === 'runway') { setTab('rwy'); return; }
  if (ui.selected) select(null);
}

function select(id) {
  ui.selected = id;
  refreshSide(true);
  if (id) {
    const a = acOf(S.st, id);
    const f = a?.fl ? flOf(S.st, a.fl) : null;
    if (f && (ui.tab === 'dep' || ui.tab === 'arr')) setTab(f.kind);
  }
}

function setHint() {
  if (!S) return;
  const h = $('#hint');
  const a = ui.selected ? acOf(S.st, ui.selected) : null;
  if (a) { const f = flOf(S.st, a.fl); h.textContent = f?.kind === 'arr' ? t('hint.arr') : t('hint.dep'); } else h.textContent = S.st.t - S.st.t0 < 300 ? t('hint.start') : '';
}

// ---------------------------------------------------------------------------------------------
// The side: strips, the card, runways, the log

function setTab(tab) {
  ui.tab = tab;
  for (const b of $$('[data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const el of $$('.tab')) el.hidden = el.id !== `tab-${tab}`;
  refreshSide(true);
}

const DEP_BAYS = [['ready', ['ready', 'push', 'pushed']], ['taxi', ['taxi', 'holding', 'lineup', 'lined']], ['runway', ['roll', 'airborne']], ['stand', ['parked']]];
const ARR_BAYS = [['stack', ['stack', 'circuit', 'goaround']], ['final', ['final', 'landing']], ['ground', ['vacating', 'vacated', 'taxi-in']], ['inbound', ['planned']]];

function refreshSide(force = false) {
  if (!S) return;
  const st = S.st;
  const deps = st.ac.filter((a) => { const f = a.fl ? flOf(st, a.fl) : null; return f?.kind === 'dep'; });
  const arrs = st.ac.filter((a) => { const f = a.fl ? flOf(st, a.fl) : null; return f?.kind === 'arr' && a.state !== 'parked' && a.state !== 'static'; });
  $('#n-dep').textContent = deps.filter((a) => a.state !== 'parked').length || '';
  $('#n-arr').textContent = arrs.length || '';
  if (ui.tab === 'dep' || force) renderStrips($('#strips-dep'), deps, DEP_BAYS, 'dep');
  if (ui.tab === 'arr' || force) {
    // Arrivals still on their way (the next half hour), as dim strips.
    const inbound = st.fl.filter((f) => f.kind === 'arr' && f.state === 'planned' && f.entryT < st.t + 1800).slice(0, 8).map((f) => ({ id: `fl:${f.id}`, fl: f.id, cs: f.cs, cat: f.cat, airline: f.airline, state: 'planned', clr: {} }));
    renderStrips($('#strips-arr'), [...arrs, ...inbound], ARR_BAYS, 'arr');
  }
  if (ui.tab === 'rwy') renderRunways();
  card();
  setHint();
  windBox();
  $('#btn-auto').setAttribute('aria-pressed', String(!!S.autoAll));
}

function stripState(a, f) {
  const st = S.st;
  if (a.state === 'planned') return t('st.inbound', { min: Math.max(0, Math.round((f.entryT - st.t) / 60)) });
  if (a.state === 'parked') return f.kind === 'dep' ? (a.deicing ? t('st.deicing') : t('st.boarding', { min: Math.max(0, Math.round(((a.readyT ?? f.std) - st.t) / 60)) })) : t('st.parked');
  if (a.state === 'ready') return a.wait ? t('st.held_gate') : t('st.ready');
  if (a.state === 'push') return st.t < a.pushAt ? t('st.push_wait') : t('st.push');
  if ((a.state === 'taxi' || a.state === 'taxi-in') && a.v < 0.5 && a.blocked) {
    if (a.blocked.startsWith('zone:')) { const R = S.net.rwyById.get(a.blocked.slice(5)); return t('st.hold_short', { rwy: R.dirs[st.rw[R.id].dir].des }); }
    return t('st.waiting');
  }
  if (a.state === 'final') { const eta = Math.round(a.air.d / CATEGORIES[a.cat].vapp); return t(a.clr[a.rwy] ? 'st.final_cleared' : 'st.final', { rwy: S.net.rwyById.get(a.rwy).dirs[a.dirK].des, s: eta }); }
  if (a.state === 'stack') return t('st.stack', { min: Math.round(a.stackT / 60) });
  if (a.state === 'holding') { const h = S.net.holdByV.get(a.holdAt); return t('st.holding', { twy: h?.twy || '', rwy: S.net.rwyById.get(a.rwy).dirs[st.rw[a.rwy].dir].des }); }
  return t(`state.${a.state}`);
}

function renderStrips(list, acs, bays, kind) {
  const st = S.st;
  const rows = [];
  for (const [bay, states] of bays) {
    const here = acs.filter((a) => states.includes(a.state));
    if (!here.length) continue;
    here.sort((x, y) => (flOf(st, x.fl)?.[kind === 'dep' ? 'std' : 'sta'] ?? 0) - (flOf(st, y.fl)?.[kind === 'dep' ? 'std' : 'sta'] ?? 0));
    rows.push(`<li class="bay">${esc(t(`bay.${kind}.${bay}`))} · ${here.length}</li>`);
    for (const a of here.slice(0, bay === 'stand' ? 10 : 30)) {
      const f = flOf(st, a.fl);
      const C = CATEGORIES[a.cat];
      const time = kind === 'dep' ? f.std : f.sta;
      const late = kind === 'dep' ? Math.max(0, Math.round(((f.offBlock ?? Math.max(st.t, a.readyT ?? 0)) - f.std) / 60)) : Math.round((f.delay0 || 0) / 60);
      const acts = a.state === 'planned' ? [] : actionsFor(a);
      const hot = (a.state === 'ready' && !a.wait) || a.state === 'holding' || (a.state === 'final' && !a.clr[a.rwy]) || (a.blocked?.startsWith('zone:') && a.v < 0.5) || a.prio >= 2 || a.state === 'vacated';
      const where = kind === 'dep' ? (a.stand || f.stand || '') : (a.to || '');
      rows.push(`<li class="strip ${kind}${ui.selected === a.id ? ' sel' : ''}${hot ? ' hot' : ''}${a.state === 'planned' || a.state === 'parked' ? ' dim' : ''}" data-ac="${esc(a.id)}">
        <span class="tab-c"></span>
        <span><span class="l1"><span class="cs">${esc(a.cs)}</span><span class="ty">${esc(a.cat)}/${esc(C.wake)}</span><span class="pl">${esc(kind === 'dep' ? '→ ' : '← ')}${esc(placeOf(f))}</span></span>
        <span class="l2"><span>${hhmm(time)}${f.ctot ? ` · CTOT ${hhmm(f.ctot)}` : ''}</span>${late >= 5 ? `<span class="late">+${late}′</span>` : ''}<span>${esc(where)}</span><span class="st">${esc(stripState(a, f))}</span></span></span>
        ${acts[0] ? `<button class="act small ${acts[0].kind}" data-act="0">${esc(acts[0].label)}</button>` : '<span></span>'}</li>`);
    }
  }
  list.innerHTML = rows.join('') || `<li class="bay">${esc(t('ui.no_flights'))}</li>`;
  for (const li of list.querySelectorAll('[data-ac]')) {
    li.onclick = (e) => {
      const id = li.dataset.ac;
      if (id.startsWith('fl:')) return;
      if (e.target.dataset.act !== undefined) { const a = acOf(S.st, id); const x = actionsFor(a)[0]; if (x) { const r = cmd(x.c); if (r.ok) toast(t('toast.done', { what: x.label, cs: a.cs }), 'ok'); } return; }
      select(ui.selected === id ? null : id);
      centreOnAircraft(id);
    };
  }
}

function centreOnAircraft(id) {
  const a = acOf(S.st, id); if (!a) return;
  const pose = S.view.poseOf(a, S.st, 1);
  if (pose && S.mode !== 'panel') S.view.centreOn(pose.x, pose.y, 0.9);
  if (pose && S.mode !== 'airport') S.panel.centreOn(pose.x, pose.y);
  S.moved = true;
}

function card() {
  const el = $('#card');
  const a = ui.selected ? acOf(S.st, ui.selected) : null;
  if (!a || !a.fl) { el.hidden = true; if (ui.selected && !a) ui.selected = null; return; }
  const st = S.st; const f = flOf(st, a.fl);
  const C = CATEGORIES[a.cat];
  const lv = liveryOf(a);
  const lines = [];
  lines.push(`<p>${esc(airlineName(a.airline))} · ${esc(t('card.cat', { name: t(`cat.${a.cat}`), wake: C.wake, code: C.code }))}</p>`);
  lines.push(`<p>${f.kind === 'dep' ? esc(t('card.dep', { place: placeOf(f), time: hhmm(f.std) })) : esc(t('card.arr', { place: placeOf(f), time: hhmm(f.sta) }))}${f.ctot ? ` · <b>CTOT ${hhmm(f.ctot)}</b>` : ''}${f.emerg ? ` · <b style="color:var(--red)">${esc(t('card.emergency'))}</b>` : ''}</p>`);
  lines.push(`<p><b>${esc(stripState(a, f))}</b>${a.stand ? ` · ${esc(t('card.stand', { stand: a.stand }))}` : a.to ? ` · ${esc(t('card.to_stand', { stand: a.to }))}` : ''}</p>`);
  if (f.conn?.length) lines.push(`<p>${esc(t('card.conn', { list: f.conn.map((c) => { const x = flOf(st, c.from); return x ? `${x.cs}${x.onBlock !== undefined ? ' ✓' : ''} (${c.pax})` : ''; }).join(', ') }))}</p>`);
  if (st.winter && f.kind === 'dep') lines.push(`<p>${esc(a.deiced ? t('card.deiced', { min: Math.max(0, Math.round((G.hot - (st.t - a.deiced)) / 60)) }) : t('card.not_deiced'))}</p>`);
  const acts = actionsFor(a);
  // Stands to choose from, for an arrival.
  let stands = '';
  if (f.kind === 'arr' && mine('ground') && !['parked', 'static'].includes(a.state)) {
    const ok = S.net.stands.filter((s) => fits(C.code, s.code) && areaOk(s, f) && standFree(S.net, st, s, a.id) && s.ref !== a.to);
    ok.sort((x, y) => (y.contact - x.contact) || x.code.localeCompare(y.code));
    stands = `<p>${esc(t('card.stands'))}</p><div class="stands">${ok.slice(0, 10).map((s) => `<button data-stand="${esc(s.ref)}">${esc(s.ref)}${s.contact ? ' ▣' : ''}</button>`).join('')}</div>`;
  }
  el.hidden = false;
  el.innerHTML = `<h4><span class="fin" style="background:${lv.tail}"></span>${esc(a.cs)} <small style="color:var(--muted);font-size:16px">${esc(callsign(a))}</small></h4>${lines.join('')}
    <div class="acts">${acts.map((x, i) => `<button class="small ${x.kind}" data-i="${i}">${esc(x.label)}</button>`).join('')}</div>${stands}`;
  for (const b of el.querySelectorAll('[data-i]')) b.onclick = () => { const x = acts[Number(b.dataset.i)]; const r = cmd(x.c); if (r.ok) toast(t('toast.done', { what: x.label, cs: a.cs }), 'ok'); };
  for (const b of el.querySelectorAll('[data-stand]')) b.onclick = () => {
    const ref = b.dataset.stand;
    const r = ['landing', 'vacating', 'vacated', 'taxi-in'].includes(a.state) ? cmd({ t: 'taxi', id: a.id, stand: ref }) : cmd({ t: 'stand', id: a.id, ref });
    if (r.ok) toast(t('toast.stand', { cs: a.cs, stand: ref }), 'ok');
  };
}

function renderRunways() {
  const st = S.st; const box = $('#runways');
  box.innerHTML = S.net.runways.map((R) => {
    const rw = st.rw[R.id]; const D = R.dirs[rw.dir];
    const w = windOn(D, st.wind);
    const fin = finals(S.net, st, R);
    const busy = runwayBusy(S.net, st, R);
    const status = rw.closed ? t('rw.closed', { why: t(`why.${st.rw[R.id].inspect?.kind || 'inspection'}`) }) : busy ? t('rw.busy') : t('rw.free');
    return `<div class="rw"><h4>${esc(D.des)} <small>${esc(R.id)} · ${Math.round(R.len)} m</small></h4>
      <p>${esc(status)} · ${esc(t('rw.wind', { head: Math.round(w.head), cross: Math.round(w.cross) }))}${fin.length ? ` · ${esc(t('rw.finals', { n: fin.length, s: Math.round(fin[0].eta) }))}` : ''}</p>
      <div class="acts">${R.dirs.map((x) => `<button class="small" data-rw="${esc(R.id)}" data-dir="${x.k}" aria-pressed="${x.k === rw.dir}">${esc(x.des)}</button>`).join('')}
      ${['arr', 'dep', 'mixed', 'off'].map((u) => `<button class="small" data-rw="${esc(R.id)}" data-use="${u}" aria-pressed="${rw.use === u}">${esc(t(`use.${u}`))}</button>`).join('')}</div></div>`;
  }).join('') + `<p class="note small" style="padding:0 4px">${esc(t('rw.note'))}</p>`;
  for (const b of box.querySelectorAll('[data-dir]')) b.onclick = () => { const r = cmd({ t: 'rwydir', rwy: b.dataset.rw, dir: Number(b.dataset.dir) }); if (r.ok) toast(t('toast.rwy_dir', { des: S.net.rwyById.get(b.dataset.rw).des[Number(b.dataset.dir)] }), 'ok'); };
  for (const b of box.querySelectorAll('[data-use]')) b.onclick = () => cmd({ t: 'rwyuse', rwy: b.dataset.rw, use: b.dataset.use });
}

function windBox() {
  const st = S.st; const el = $('#wind');
  const tails = S.net.runways.filter((R) => st.rw[R.id].use !== 'off').some((R) => -windOn(activeDir(S.net, st, R), st.wind).head > G.tailwind);
  el.className = `wind${tails ? ' tail' : ''}`;
  el.innerHTML = `${esc(t('ui.wind'))} <b>${String(Math.round(st.wind.dir) || 360).padStart(3, '0')}°/${Math.round(st.wind.kt)} kt</b>${st.lvp ? ` · <b>LVP</b>` : ''}`;
}

// ---------------------------------------------------------------------------------------------
// The views: layout

const activeView = () => (S.mode === 'panel' || (S.mode === 'split' && S.active === 'panel') ? S.panel : S.view);
function layoutViews(force = false) {
  if (!S) return;
  if (S.mode === 'split' && !wide()) S.mode = 'airport';
  $('#views').classList.toggle('split', S.mode === 'split');
  $('#airport').hidden = S.mode === 'panel';
  $('#panel').hidden = S.mode === 'airport';
  viewButton();
  if (S.mode !== 'panel') S.view.resize();
  if (S.mode !== 'airport') S.panel.resize();
  if (force || !S.moved) fitViews();
}
function viewButton() {
  const next = S.mode === 'airport' ? 'ui.view_panel' : S.mode === 'panel' ? (wide() ? 'ui.view_split' : 'ui.view_airport') : 'ui.view_airport';
  $('#btn-view').textContent = t(next);
}
function fitViews() {
  if (!S) return;
  if (S.mode !== 'panel') S.view.fitApron(phone() ? 4 : 10);
  if (S.mode !== 'airport') S.panel.fit(phone() ? 8 : 16);
}
function toggleView() {
  if (!S) return;
  S.mode = S.mode === 'airport' ? 'panel' : S.mode === 'panel' && wide() ? 'split' : 'airport';
  S.active = S.mode === 'panel' ? 'panel' : 'airport';
  settings.view = S.mode; saveSettings();
  layoutViews(true);
  requestAnimationFrame(() => layoutViews(true));
}

// The day's light: the airport's place and the day's date (a spring day otherwise).
function daylight(s) {
  if (params.get('light')) return Number(params.get('light'));
  const [lat, lon] = s.net.bundle.centre || [45, 9];
  return sunLight(lat, lon, s.day.date || '20260415', s.st.t);
}
function fogLevel(s) {
  if (s.st.lvp) { s.fogLift = undefined; return 0.85; }
  if (!s.st.flags?.fog) return 0;
  if (s.fogLift === undefined) s.fogLift = s.st.t;
  return Math.max(0, 0.85 - (s.st.t - s.fogLift) / 400);
}

// ---------------------------------------------------------------------------------------------
// Autopilot, announcer, radio

function setAuto(on) {
  if (!S) return;
  S.autoAll = on;
  if (on) cmd({ t: 'auto', on: true }); else cmd({ t: 'positions', ground: !S.pos.ground, tower: !S.pos.tower, approach: !S.pos.approach });
}

const voiceQ = []; let voiceBusy = false; let subTimer = 0; let langTurn = 0;
function setAnnouncer(on, quiet = false) {
  settings.announcer = on; saveSettings();
  snd.setSound(on); snd.setVoice(on);
  $('#btn-voice').setAttribute('aria-pressed', String(on));
  if (!on) { voiceQ.length = 0; $('#subtitle').hidden = true; }
  if (!quiet) toast(t(on ? 'ui.announcer_on' : 'ui.announcer_off'), 'info');
}
function setRadio(on, quiet = false) {
  settings.radio = on; saveSettings();
  $('#btn-radio').setAttribute('aria-pressed', String(on));
  if (!on) $('#radio').hidden = true;
  if (!quiet) toast(t(on ? 'ui.radio_on' : 'ui.radio_off'), 'info');
}
function queueAnnouncement(a) {
  if (!settings.announcer) return;
  a.at = S.st.t;
  voiceQ.push(a);
  while (voiceQ.length > 3) voiceQ.shift();
  if (!voiceBusy) nextAnnouncement();
}
function nextAnnouncement() {
  const a = voiceQ.shift();
  if (!a || !S) { voiceBusy = false; return; }
  if (S.st.t - a.at > 300) { nextAnnouncement(); return; }
  voiceBusy = true;
  // The airport's own language (at Brussels French and Dutch in turn), then English.
  const own = S.langs.filter((l) => l !== 'en');
  const first = own.length ? own[langTurn++ % own.length] : 'en';
  const say = [first, ...(first !== 'en' && S.langs.includes('en') ? ['en'] : [])];
  const texts = say.map((l) => E.texts(l)(`announce.${a.key}`, a.args(l)));
  const local = !say.includes(settings.lang) && !phone() ? E.texts(settings.lang)(`announce.${a.key}`, a.args(settings.lang)) : '';
  const sub = $('#subtitle');
  sub.innerHTML = `${esc(texts[0])}${local ? `<span class="sub">${esc(local)}</span>` : texts[1] && settings.lang === 'en' ? '' : ''}`;
  sub.hidden = false;
  const wait = snd.chime();
  snd.announce(texts[0], wait, first);
  if (texts[1]) snd.announce(texts[1], wait + texts[0].length * 65 + 600, 'en');
  clearTimeout(subTimer);
  const len = Math.max(6000, Math.min(16000, (texts[0].length + (texts[1]?.length || 0)) * 62));
  subTimer = setTimeout(() => { sub.hidden = true; setTimeout(nextAnnouncement, 700); }, len);
}

function openMenu() {
  S.paused = true;
  dialog(`<h3>${esc(t('ui.menu'))}</h3><div class="menu" style="margin:auto">
    <button id="m-resume" class="primary">${esc(t('ui.resume'))}</button>
    <button id="m-how">${esc(t('ui.how'))}</button>
    <button id="m-end">${esc(t('ui.end_now'))}</button>
    <button id="m-quit">${esc(t('ui.quit'))}</button></div>`);
  $('#m-resume').onclick = () => { $('#dlg').close(); S.paused = false; };
  $('#dlg').onclose = () => { if (S) S.paused = false; };
  $('#m-how').onclick = () => { $('#dlg').close(); dialog(`<h3>${esc(t('ui.how'))}</h3>${paras(t('how.text'))}`); };
  $('#m-end').onclick = () => { $('#dlg').close(); E.run(S.net, S.st, S.st.t1 - S.st.t + 1); afterRun(); };
  $('#m-quit').onclick = () => { $('#dlg').close(); saveShift(); $('#btn-continue').hidden = false; show('title'); };
}

function onKey(e) {
  if ($('#game').hidden || !S || e.target.tagName === 'INPUT' || $('#dlg').open) return;
  const k = e.key;
  if (k === ' ') { e.preventDefault(); setSpeed(speed === 0 ? (settings.lastSpeed || 5) : (settings.lastSpeed = speed, 0)); }
  else if (k === '1') setSpeed(1); else if (k === '2') setSpeed(5); else if (k === '3') setSpeed(15); else if (k === '4') setSpeed(60);
  else if (k === 'm' || k === 'M') toggleView();
  else if (k === 'v' || k === 'V') setAnnouncer(!settings.announcer);
  else if (k === 'r' || k === 'R') setRadio(!settings.radio);
  else if (k === 'a' || k === 'A') setAuto(!S.autoAll);
  else if (k === 'Escape') select(null);
  else if (k === 'Enter' && ui.selected) { const a = acOf(S.st, ui.selected); const x = a && actionsFor(a)[0]; if (x) cmd(x.c); }
  else if (k === '+' || k === '=') activeView().zoomAt(1.25, activeView().canvas.clientWidth / 2, activeView().canvas.clientHeight / 2);
  else if (k === '-') activeView().zoomAt(0.8, activeView().canvas.clientWidth / 2, activeView().canvas.clientHeight / 2);
  else if (k === 'f' || k === 'F') fitViews();
  else if (k === 'd' || k === 'D') setTab('dep');
  else if (k === 'l' || k === 'L') setTab('arr');
  else if (k.startsWith('Arrow')) { const d = 60; activeView().pan(k === 'ArrowLeft' ? d : k === 'ArrowRight' ? -d : 0, k === 'ArrowUp' ? d : k === 'ArrowDown' ? -d : 0); }
}

// ---------------------------------------------------------------------------------------------
// The end of a shift

function endShift() {
  if (S.ended) return;
  S.ended = true;
  const st = S.st; const e = st.end; const day = S.day;
  store.del(KEYS.shift);
  $('#btn-continue').hidden = true;
  if (!S.sandbox) {
    const best = career.best[day.id];
    if (!best || e.stars > best.stars || (e.stars === best.stars && e.score > best.score)) career.best[day.id] = { stars: e.stars, score: e.score };
    saveCareer();
  }
  ach.ended(st, { day, sandbox: !!S.sandbox, career, levels: G.levels });
  $('#end-title').textContent = S.sandbox ? S.ap.name : t(`day.${day.id}.name`);
  $('#end-stars').innerHTML = [0, 1, 2].map((i) => `<span class="${i < e.stars ? 'on' : ''}">★</span>`).join('');
  $('#end-score').textContent = t('end.score', { score: e.score });
  $('#end-reason').textContent = e.reason === 'safety' ? t('end.safety') : '';
  const s = st.stats; const n = Math.max(1, s.flights);
  const parts = [
    [t('end.movements'), s.deps + s.arrs], [t('end.on_time'), `${Math.round((s.onTime / n) * 100)}%`], [t('end.wait'), `${(s.wait / 60 / n).toFixed(1)}′`],
    [t('end.stack'), `${Math.round(s.stack / 60)}′`], [t('end.go_arounds'), `${s.goArounds} (${s.gaOwn})`], [t('end.infringements'), s.infringements],
    [t('end.contact'), `${s.contact} / ${s.contact + s.remote}`],
    ...Object.entries(st.score.parts).map(([k, v]) => [t(`part.${k}`), v > 0 ? `+${v}` : v]),
  ];
  $('#end-parts').innerHTML = parts.map(([k, v]) => `<li><span>${esc(k)}</span><b>${esc(v)}</b></li>`).join('');
  const un = $('#end-unlock'); un.textContent = '';
  if (!S.sandbox) {
    const i = G.levels.findIndex((L) => L.days.includes(day.id));
    const next = G.levels[i + 1];
    if (i >= 0 && next && levelOpen(i + 1) && !career[`seen-${next.id}`]) {
      career[`seen-${next.id}`] = true; saveCareer();
      un.textContent = t('end.promoted', { rank: t(`rank.${next.rank}`), airport: airportName(next.airport) });
    }
  }
  const worst = st.fl.filter((f) => f.done).sort((a, b) => (b.done.wait + b.done.stack) - (a.done.wait + a.done.stack)).slice(0, 10);
  $('#end-flights').innerHTML = `<tr><th>${esc(t('end.col_flight'))}</th><th>${esc(t('end.col_place'))}</th><th>${esc(t('end.col_late'))}</th><th>${esc(t('end.col_wait'))}</th></tr>${worst.map((f) => `<tr><td>${esc(f.cs)}</td><td>${f.kind === 'dep' ? '→' : '←'} ${esc(placeOf(f))}</td><td>${f.done.late > 0 ? `+${f.done.late}′` : '—'}</td><td>${Math.round((f.done.wait + f.done.stack) / 60)}′</td></tr>`).join('')}`;
  setTimeout(() => show('end'), 700);
}

function downloadSave() {
  if (!S) return;
  const blob = new Blob([JSON.stringify({ ...E.save(S.st), fingerprint: E.fingerprint(S.st) }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `control-tower-${S.st.day || 'turno'}-${S.st.seed}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------------------------------------
// The sandbox: any bundled airport, or one imported live from OpenStreetMap

function buildSandbox() {
  const box = $('#sb-airports');
  box.replaceChildren();
  const imported = store.get(KEYS.imported, {});
  const list = [...index.map((s) => ({ ...s, kind: 'bundled' })), ...Object.values(imported).map((x) => ({ ...x.entry, kind: 'imported', key: x.key }))];
  for (const s of list) {
    const b = document.createElement('button');
    b.className = 'sb-item';
    const q = s.quality || {};
    b.innerHTML = `<span>${esc(s.name)} <small>${esc(s.icao || '')} ${esc(s.iata || '')}</small></span><span class="grade ${q.grade || 'C'}">${q.grade || '?'}</span><small>${esc(t('sb.facts', { rw: q.runways ?? '?', st: q.stands ?? '?', c: q.contact ?? 0, h: q.holds ?? '?' }))}${s.kind === 'imported' ? ` · ${esc(t('sb.imported'))}` : ''}</small>`;
    b.onclick = () => sandboxStart(s);
    box.append(b);
  }
  drawWorld();
}

async function sandboxStart(s) {
  let ap;
  if (s.kind === 'imported') {
    const x = store.get(KEYS.imported, {})[s.key];
    ap = { id: x.bundle.id, name: x.bundle.name, bundleData: x.bundle, osmKey: s.key };
  } else ap = { ...G.airports.find((g) => g.id === s.id), name: s.name };
  const start = 8 * 3600;
  const day = { id: 'sandbox', airport: ap.id, start, end: start + 3600, flags: {}, stars: null, wind: [270, 8], density: 1 };
  await openDay('sandbox', { sandbox: { airport: ap, day } });
}

let world = null; let wcam = { lon: 8, lat: 47, z: 4 };
async function drawWorld() {
  const c = $('#sb-map');
  if (!world) { world = await fetch('data/world/world-110m.json').then((r) => r.json()).catch(() => ({ rings: [] })); bindWorld(c); }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(c.clientWidth * dpr); const H = Math.round(c.clientHeight * dpr);
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0a121a'; ctx.fillRect(0, 0, W, H);
  const s = (W / 360) * wcam.z;
  const P = (lon, lat) => [W / 2 + (lon - wcam.lon) * s, H / 2 - (merc(lat) - merc(wcam.lat)) * s];
  ctx.fillStyle = '#1f3346'; ctx.strokeStyle = '#2f4a60'; ctx.lineWidth = dpr;
  for (const r of world.rings) { ctx.beginPath(); for (let i = 0; i < r.length; i += 2) { const [x, y] = P(r[i], r[i + 1]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); } ctx.closePath(); ctx.fill(); ctx.stroke(); }
  for (const st of index) { const [x, y] = P(st.lon, st.lat); ctx.fillStyle = '#ffb52e'; ctx.beginPath(); ctx.arc(x, y, 3.5 * dpr, 0, Math.PI * 2); ctx.fill(); }
  for (const st of sbFound) { const [x, y] = P(st.lon, st.lat); ctx.fillStyle = '#6cb6ff'; ctx.beginPath(); ctx.arc(x, y, 3 * dpr, 0, Math.PI * 2); ctx.fill(); }
  ctx.fillStyle = '#6f8191'; ctx.font = `${11 * dpr}px ${FONT}`; ctx.textAlign = 'right'; ctx.fillText('Natural Earth', W - 5 * dpr, H - 5 * dpr);
  c.toLatLon = (cx, cy) => { const x = cx * dpr; const y = cy * dpr; return [unmerc(merc(wcam.lat) - (y - H / 2) / s), wcam.lon + (x - W / 2) / s]; };
}
const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180 / Math.PI;
const unmerc = (y) => (Math.atan(Math.exp((y * Math.PI) / 180)) * 360) / Math.PI - 90;
function bindWorld(c) {
  let drag = null;
  c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); drag = { x: e.offsetX, y: e.offsetY, moved: 0 }; });
  c.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.offsetX - drag.x; const dy = e.offsetY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    if (drag.moved > 5) { const s = (c.clientWidth / 360) * wcam.z; wcam.lon -= dx / s; wcam.lat = unmerc(merc(wcam.lat) + dy / s); drawWorld(); }
    drag.x = e.offsetX; drag.y = e.offsetY;
  });
  c.addEventListener('pointerup', (e) => {
    if (drag && drag.moved <= 5) {
      const [lat, lon] = c.toLatLon(e.offsetX, e.offsetY);
      if (wcam.z < 30) { wcam = { lon, lat, z: Math.min(90, wcam.z * 3) }; drawWorld(); }
      if (wcam.z >= 12) airportsNear(lat, lon);
    }
    drag = null;
  });
  c.addEventListener('wheel', (e) => { e.preventDefault(); wcam.z = Math.max(1, Math.min(200, wcam.z * Math.exp(-e.deltaY * 0.002))); drawWorld(); }, { passive: false });
}

let sbFound = [];
async function searchAirports(q) {
  if (!q) return;
  status(t('sb.asking'));
  try { showFound(airportsFrom(await overpass(airportSearchQuery(q), { retries: 3, wait: 3000, onRetry: () => status(t('sb.busy')) }))); } catch (e) { status(t('sb.error', { err: e.message })); }
}
async function airportsNear(lat, lon) {
  status(t('sb.asking'));
  try { showFound(airportsFrom(await overpass(airportsAroundQuery(lat, lon, 40000), { retries: 3, wait: 3000, onRetry: () => status(t('sb.busy')) }))); } catch (e) { status(t('sb.error', { err: e.message })); }
}
const status = (s) => { $('#sb-status').textContent = s; };
function showFound(list) {
  sbFound = list;
  const box = $('#sb-results'); box.replaceChildren();
  status(list.length ? t('sb.found', { n: list.length }) : t('sb.none'));
  for (const s of list.slice(0, 25)) {
    const b = document.createElement('button');
    b.className = 'sb-item';
    b.innerHTML = `<span>${esc(s.name)} <small>${esc(s.icao)} ${esc(s.iata)}</small></span><span class="grade">?</span><small>${s.lat.toFixed(3)}, ${s.lon.toFixed(3)}</small>`;
    b.onclick = () => importAirport(s);
    box.append(b);
  }
  if (list.length) { const s = list[0]; wcam = { lon: s.lon, lat: s.lat, z: Math.max(wcam.z, 20) }; }
  drawWorld();
}
async function importAirport(s) {
  status(t('sb.importing', { name: s.name }));
  try {
    let json;
    try { json = await overpass(airportQuery(s.icao), { retries: 2, wait: 4000, onRetry: () => status(t('sb.busy')) }); } catch {
      json = await overpass(airportQuery(s.icao, { light: true }), { retries: 3, wait: 6000, onRetry: () => status(t('sb.busy')) });
    }
    const bundle = buildAirport(json, { icao: s.icao, id: `osm-${s.icao.toLowerCase()}`, name: s.name, maxBuildings: 900 });
    const q = bundle.quality;
    const entry = { id: bundle.id, name: s.name, icao: s.icao, iata: s.iata, lat: s.lat, lon: s.lon, quality: q };
    const imported = store.get(KEYS.imported, {});
    imported[bundle.id] = { key: bundle.id, entry, bundle };
    const keys = Object.keys(imported);
    while (keys.length > 3) delete imported[keys.shift()];
    store.set(KEYS.imported, imported);
    window.openachievements?.unlock?.('SANDBOX');
    status(t('sb.imported_ok', { name: s.name, grade: q.grade, st: q.stands, h: q.holds }));
    buildSandbox();
    await sandboxStart({ ...entry, kind: 'imported', key: bundle.id });
  } catch (e) { status(t('sb.import_failed', { name: s.name, err: e.message })); }
}

// ---------------------------------------------------------------------------------------------
// A hook for tests and the screenshots

function exposeHook() {
  window.__ct = {
    get engine() { return E; }, get S() { return S; }, get G() { return G; }, ui, t: () => t,
    openDay, show, setSpeed, select, setTab, toggleView, fitViews, layoutViews, centreOnAircraft, actionsFor,
    cmd: (c) => cmd(c), run: (n) => { E.run(S.net, S.st, n); afterRun(); },
    setView: (m) => { S.mode = m; layoutViews(true); }, setAuto, earned: () => earned(S.st, { day: S.day }, true),
    endNow: () => { E.run(S.net, S.st, S.st.t1 - S.st.t + 1); afterRun(); }, career: () => career, setCareer: (c) => { career = c; saveCareer(); },
    importAirport, searchAirports, announce: queueAnnouncement, daylight: () => daylight(S), tap: (x, y, which) => tap(x, y, which === 'panel' ? S.panel : S.view),
    screenOf: (id) => { const a = acOf(S.st, id); const p = S.view.poseOf(a, S.st, 1); const [X, Y] = S.view.toScreen(p.x, p.y); return [X / S.view.dpr, Y / S.view.dpr]; },
    plan: (id) => departurePlan(G, S.net, S.st, acOf(S.st, id), true), planTaxi, protectedNow, arrivalGap, departureGap, standFor,
  };
}

boot().catch((e) => {
  console.error(e);
  document.body.insertAdjacentHTML('beforeend', `<pre style="color:#f88;padding:16px;white-space:pre-wrap">${esc(e.stack || e.message)}</pre>`);
  window.WavedashHook?.ready();
});
