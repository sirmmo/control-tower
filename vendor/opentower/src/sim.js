// A shift in the tower: the day's flights, the aircraft on the ground and in the air, the
// runways, the clock, the events, the score. Pure and seeded: the state is JSON, every random draw
// comes from the generator kept in it, the player's commands are a list with the second they were
// given, and a save (seed, day, commands) replays to the same fingerprint.
//
//   const st = newShift(G, net, { seed, day, flights })
//   command(G, net, st, { t: 'taxi', id, to })      // see applyCommand for them all
//   run(G, net, st, seconds)                        // the clock, one second at a time
//
// An arrival: stack (holding, waiting to be released to final) -> final (spaced behind the one
// ahead) -> landing (cleared to land, the runway clear at the decision point, else a go-around) ->
// vacating (by the first exit it can stop for) -> vacated (clear of the runway, waiting) -> taxi
// in -> parked; then its next flight, after the turnaround. A departure: parked -> ready (boarded,
// asking for pushback) -> push -> pushed -> taxi -> holding (short of its runway) -> lineup ->
// lined -> roll -> airborne.
import { seedFrom, rand, randInt } from './rng.js';
import { CATEGORIES, departureGap, arrivalGap, fits } from './aircraft.js';
import { findPath, stepEnd, stepStart, windOn, pathLen, turnAt } from './network.js';
import { setPath, step as moveStep, extendClaims, claimBody, releaseAll, releaseBehind, stepAt, bodyEdges, pointAt, pruneClaims, GAP } from './movement.js';
import { decide } from './bot.js';

export const VERSION = 1;
const r2 = (x) => Math.round(x * 100) / 100;

export const SIM_DEFAULTS = {
  final: 14000,          // metres of final approach after release
  protect: 50,           // seconds: no runway entry once an arrival is this close to the threshold
  decision: 10,          // seconds before the threshold: the runway must be clear, else a go-around
  goAround: 420,         // seconds from a go-around back into the stack
  depBase: 60,           // seconds between departures on a runway (the radar minimum)
  arrBase: 3,            // nautical miles between arrivals (the radar minimum)
  tailwind: 7,           // knots: the most tailwind a take-off or a landing accepts
  pushDelay: 45,         // seconds from the pushback clearance to the tug moving
  ready: 180,            // seconds before the departure time a departure asks for pushback
  turnK: 1,              // a factor on turnaround times
  hot: 1500,             // seconds a de-icing holds (holdover time)
  deiceMin: 480,         // seconds of de-icing for a narrowbody (more for widebodies)
  emergencyStop: 420,    // seconds an emergency stops on the runway before it vacates
  graceWait: 60,         // seconds of waiting per flight that cost nothing
  lvpGap: 1.4,           // arrival spacing factor in low visibility
  lvpSpeed: 0.65,        // taxi speed factor in low visibility
  botEvery: 4,           // seconds between the autopilot's looks
  goAroundChance: 0.004, // the chance an arrival goes around anyway (unstable, windshear)
};
export const SCORE_DEFAULTS = {
  perMinute: 1, stack: 1.5, gate: 0.4, emissions: 0.15, punctual: 3, connKept: 10, connMissed: -15, contact: 2,
  goAround: -20, infringe: -60, serious: -300, slot: -25, deice: -15, emergency: 40, wrongArea: -30,
};

/** A new shift. opts: { seed, day (from the game), flights (generated: schedule.js), parked: [{ref, cat, airline}] }. */
export function newShift(G, net, opts = {}) {
  const day = opts.day || {};
  const seed = String(opts.seed ?? Date.now());
  const t0 = day.start ?? 7 * 3600; const t1 = day.end ?? t0 + 2 * 3600;
  const st = {
    v: VERSION, game: G.id, airport: net.id, day: day.id || null, seed, rng: seedFrom(`${seed}|${net.id}|${day.id || ''}`),
    t: t0, t0, t1, fl: [], ac: [], claims: { e: {}, v: {} }, closed: { e: {}, refs: {} }, rw: {}, stand: {}, res: {},
    wind: { dir: day.wind?.[0] ?? 0, kt: day.wind?.[1] ?? 0 }, lvp: !!day.flags?.fog, winter: !!day.flags?.snow, nextId: 1,
    log: [], nlog: 0, cmds: [], ev: {}, vars: {}, flags: { ...(day.flags || {}) }, stars: day.stars || null,
    mods: { speed: 1, delay: day.delayFactor ?? 1 }, auto: { ground: false, tower: false, approach: false }, end: null,
    score: { total: 0, parts: {} },
    stats: { flights: 0, deps: 0, arrs: 0, onTime: 0, goArounds: 0, gaOwn: 0, infringements: 0, serious: 0, connKept: 0, connMissed: 0, contact: 0, remote: 0,
      wait: 0, stack: 0, gate: 0, taxi: 0, refused: 0, slotsMissed: 0, maxStack: 0, stuck: 0, emergencies: 0, deiced: 0 },
  };
  // Runways: their direction and use, from the day (or the wind).
  for (const R of net.runways) {
    const cfg = (day.runways || {})[R.id] || {};
    let k = cfg.dir !== undefined ? R.des.indexOf(cfg.dir) : -1;
    if (k < 0) k = windOn(R.dirs[0], st.wind).head >= windOn(R.dirs[1], st.wind).head ? 0 : 1;
    st.rw[R.id] = { dir: k, use: cfg.use || (net.runways.length === 1 ? 'mixed' : R === net.runways[0] ? 'mixed' : 'mixed'), closed: null, lastRoll: null, lastThr: null, inspect: null };
  }
  // With no word from the day, a runway that crosses a longer one is not used.
  if (!day.runways) for (const R of net.runways) if ((R.dep || []).some((id) => net.rwyById.get(id).len > R.len)) st.rw[R.id].use = 'off';
  if (day.runwayUse) for (const [id, use] of Object.entries(day.runwayUse)) if (st.rw[id]) st.rw[id].use = use;
  // Flights.
  st.fl = (opts.flights || []).map((f) => ({ ...f, conn: (f.conn || []).map((c) => ({ ...c })), state: 'planned' }));
  for (const f of st.fl) {
    const C = CATEGORIES[f.cat];
    if (f.kind === 'arr') {
      const tf = G.final / C.vapp;
      f.entryT = Math.round(f.sta - 300 - tf + (f.delay0 || 0));
    }
  }
  // Aircraft already at their stands: departures of the first hours whose arrival came before,
  // and aircraft parked for the day (they fill stands, as at any airport).
  const placeDeps = st.fl.filter((f) => f.kind === 'dep' && !f.prev && f.std >= t0 - 600).sort((a, b) => a.std - b.std);
  for (const f of placeDeps) placeParked(G, net, st, f);
  for (const p of opts.parked || []) placeStatic(G, net, st, p);
  // Runway closures given by the day.
  st.closedRefs = [];
  if (st.lvp) setLvp(G, net, st, true, day);
  for (const ev of G.events) st.ev[ev.name] = { n: 0, next: ev.at !== null ? (ev.atRel ? t0 + ev.at : ev.at) : ev.every ? t0 + ev.every + (ev.jitter ? randInt(st, ev.jitter + 1) : 0) : null };
  fire(G, net, st, 'start');
  return st;
}

// ---------------------------------------------------------------------------------------------
// Aircraft at stands

const catOf = (a) => CATEGORIES[a.cat];
export const flOf = (st, id) => st.fl.find((f) => f.id === id);
export const acOf = (st, id) => st.ac.find((a) => a.id === id);

function newAircraft(st, f, extra = {}) {
  const C = CATEGORIES[f.cat];
  return {
    id: `a${st.nextId++}`, fl: f.id, cs: f.cs, cat: f.cat, airline: f.airline, L: C.len, state: 'parked', path: [], cum: [], s: 0, v: 0, endS: 0, claimS: 0, pathLen: 0,
    rev: false, clr: {}, stand: null, to: null, waitT: 0, stackT: 0, gateT: 0, taxiT: 0, air: null, readyT: null, onBlockT: null, offBlockT: null, deiced: null, deicing: null, wait: false, prio: 0, ...extra,
  };
}

/** The stand an aircraft is best put on: free, big enough, in its area, contact first (or `ref`). */
export function standFor(G, net, st, f, opts = {}) {
  const C = CATEGORIES[f.cat];
  const ok = (s) => fits(C.code, s.code) && standFree(net, st, s, opts.self) && areaOk(s, f) && !(opts.exclude || []).includes(s.ref);
  const cands = net.stands.filter(ok);
  if (!cands.length) return null;
  const score = (s) => {
    let k = 0;
    if (s.contact && !C.cargo) k -= 100; else if (C.cargo && !s.contact) k -= 30;
    if (s.contact && C.cargo) k += 60;
    // Smaller stands for smaller aircraft (keep the big ones for the big ones).
    k += (['A', 'B', 'C', 'D', 'E', 'F'].indexOf(s.code) - ['A', 'B', 'C', 'D', 'E', 'F'].indexOf(C.code)) * 12;
    if (f.pier && s.pier === f.pier) k -= 25;
    k += opts.jitter ? rand(st) * opts.jitter : 0;
    return k;
  };
  return cands.sort((a, b) => score(a) - score(b) || a.i - b.i)[0];
}
export const areaOk = (s, f) => s.area === 'any' || !f.area || s.area === f.area;
export function standFree(net, st, s, self = null) {
  const occ = (ref) => { const x = st.stand[ref] ?? st.res[ref]; return x !== undefined && x !== self; };
  if (occ(s.ref)) return false;
  for (const r of s.excl || []) if (occ(r)) return false;
  // Its lead-in not under another aircraft.
  for (const eid of s.lead) { const h = st.claims.e[eid]; if (h !== undefined && h !== self) return false; }
  return true;
}

function parkAt(G, net, st, a, s) {
  const steps = s.leadSteps.map((x) => ({ ...x }));
  setPath(a, net, steps, s.leadLen, s.leadLen);
  a.claimS = s.leadLen;
  a.stand = s.ref; a.v = 0; a.rev = false;
  st.stand[s.ref] = a.id;
  delete st.res[s.ref];
  // A parked aircraft holds its lead-in only (its tail never fouls the taxilane's junction).
  claimBody(net, st, a, { parked: true });
}

function placeParked(G, net, st, f) {
  const s = standFor(G, net, st, f, { jitter: 30 });
  if (!s) { f.state = 'cancelled'; log(st, 'no-stand', { cs: f.cs }); return null; }
  const a = newAircraft(st, f);
  parkAt(G, net, st, a, s);
  a.readyT = Math.max(st.t0 + 120, f.std - G.ready - randInt(st, 120));
  a.onBlockT = st.t0 - 3600;
  f.state = 'boarding'; f.ac = a.id; f.stand = s.ref; f.gate = s.gate || null;
  st.ac.push(a);
  return a;
}

function placeStatic(G, net, st, p) {
  const f = { id: `p${st.nextId}`, cs: p.cs || '', cat: p.cat, airline: p.airline, area: p.area || null };
  // Aircraft parked for the day stand on remote stands first (the contact ones are for the flights).
  let s = p.ref ? net.standByRef.get(p.ref) : null;
  if (!s) {
    const C = CATEGORIES[f.cat];
    const free = net.stands.filter((x) => fits(C.code, x.code) && standFree(net, st, x));
    free.sort((x, y) => (x.contact - y.contact) || (['A', 'B', 'C', 'D', 'E', 'F'].indexOf(x.code) - ['A', 'B', 'C', 'D', 'E', 'F'].indexOf(y.code)) || (rand(st) - 0.5));
    s = free[0] || null;
  }
  if (!s || !standFree(net, st, s) || !fits(CATEGORIES[f.cat].code, s.code)) return null;
  const a = newAircraft(st, f, { state: 'static', fl: null });
  parkAt(G, net, st, a, s);
  st.ac.push(a);
  return a;
}

// ---------------------------------------------------------------------------------------------
// The clock

/** Runs the shift for `seconds` (one-second steps), or until it ends. */
export function run(G, net, st, seconds) {
  const until = Math.min(st.t1, st.t + seconds);
  while (st.t < until && !st.end) step(G, net, st);
  if (st.t >= st.t1 && !st.end) finish(G, net, st);
  return st;
}

/** One second. */
export function step(G, net, st) {
  st.t += 1;
  const t = st.t;
  for (const ev of G.events) {
    const e = st.ev[ev.name];
    if (e.next !== null && t >= e.next) {
      if (ev.every) e.next += ev.every + (ev.jitter ? randInt(st, ev.jitter + 1) - ev.jitter / 2 : 0); else e.next = null;
      runEvent(G, net, st, ev, {});
    }
  }
  if ((t - st.t0) % 60 === 0) fire(G, net, st, 'minute');
  // Closures that end.
  for (const [eid, until] of Object.entries(st.closed.e)) if (until !== true && t >= until) { delete st.closed.e[eid]; }
  for (const [ref, x] of Object.entries(st.closed.refs)) if (x.until !== true && t >= x.until) { delete st.closed.refs[ref]; log(st, 'reopened', { ref }); }
  for (const R of net.runways) { const rw = st.rw[R.id]; if (rw.closed && rw.closed !== true && t >= rw.closed) { rw.closed = null; rw.inspect = null; log(st, 'runway-open', { rwy: R.id }); } }
  // Arrivals entering the stack.
  for (const f of st.fl) {
    if (f.kind !== 'arr' || f.state !== 'planned' || f.entryT > t) continue;
    const a = newAircraft(st, f, { state: 'stack', air: { since: t } });
    a.prio = f.emerg ? 2 : 0;
    f.state = 'stack'; f.ac = a.id;
    st.ac.push(a);
    fire(G, net, st, 'stack', { ac: a });
  }
  // The autopilot, for the positions it holds.
  if ((st.auto.ground || st.auto.tower || st.auto.approach) && t % (G.botEvery || 4) === 0) {
    for (const c of decide(G, net, st, st.auto)) {
      const r = applyCommand(G, net, st, c, true);
      if (!r.ok) {
        // The bot leaves an aircraft alone a little after a clearance it was refused.
        const x = c.id ? acOf(st, c.id) : null;
        if (x && c.t !== 'release' && c.t !== 'land') x.botNext = t + (c.t === 'takeoff' || c.t === 'cross' || c.t === 'lineup' ? 8 : 24);
        if (globalThis.OT_DEBUG) globalThis.OT_DEBUG(st, c, r);
      }
    }
  }
  // Aircraft.
  for (const a of [...st.ac]) tick(G, net, st, a);
  st.stats.maxStack = Math.max(st.stats.maxStack, st.ac.filter((a) => a.state === 'stack').length);
}

function tick(G, net, st, a) {
  const C = catOf(a);
  const f = a.fl ? flOf(st, a.fl) : null;
  const t = st.t;
  const speedK = (st.lvp ? G.lvpSpeed : 1) * st.mods.speed;
  switch (a.state) {
    case 'static': return;
    case 'parked': {
      if (a.deicing && t >= a.deicing) { a.deicing = null; a.deiced = t; log(st, 'deiced', { cs: a.cs }); }
      if (f && f.kind === 'dep' && a.readyT !== null && t >= a.readyT && !a.deicing) { a.state = 'ready'; f.state = 'ready'; log(st, 'ready', { cs: a.cs, stand: a.stand }); fire(G, net, st, 'ready', { ac: a }); }
      return;
    }
    case 'ready': {
      if (a.deicing && t >= a.deicing) { a.deicing = null; a.deiced = t; log(st, 'deiced', { cs: a.cs }); }
      // Waiting at the gate for pushback: a delay (unless the slot is later).
      if (!(f.ctot && t < f.ctot - 1500)) { a.gateT++; }
      return;
    }
    case 'push': {
      if (t < a.pushAt) return;
      const r = moveStep(net, st, a, { speedK: 1 });
      a.taxiT++;
      if (r.arrived) {
        // Pushed: the nose where the tail was, facing the way out.
        const keep = a.pushNext;
        a.rev = false;
        releaseAll(st, a);
        setPath(a, net, keep.steps, keep.s, keep.s);
        a.claimS = keep.s;
        claimBody(net, st, a);
        a.state = 'pushed'; f.state = 'pushed';
        log(st, 'pushed', { cs: a.cs });
        // A taxi route given before the push completed.
        if (a.pendingTaxi) { const p = a.pendingTaxi; a.pendingTaxi = null; applyCommand(G, net, st, p, true); }
      }
      return;
    }
    case 'pushed': case 'vacated': case 'holding': case 'lined':
      a.waitT++; a.taxiT++;
      if (a.state === 'vacated' || a.state === 'pushed') return;
      return;
    case 'taxi': case 'taxi-in': case 'lineup': case 'vacating': {
      const r = moveStep(net, st, a, { speedK, cat: C });
      a.taxiT++;
      if (!r.moved && a.v === 0 && !r.arrived) { a.waitT++; a.stopT = (a.stopT || 0) + 1; } else a.stopT = 0;
      // Out of a runway zone it was cleared to cross: the clearance is used up.
      for (const z of Object.keys(a.clr)) {
        if (a.clr[z] !== 'cross') continue;
        const body = bodyEdges(net, a);
        const inZ = body.some((id) => net.E.get(id).zones.includes(z) || net.E.get(id).rwy === z);
        if (!inZ && a.s - a.L > (a.marks?.[`in:${z}`] ?? Infinity)) { delete a.clr[z]; log(st, 'crossed', { cs: a.cs, rwy: z }); }
      }
      if (a.state === 'vacating') {
        const R = net.rwyById.get(a.rwy);
        const body = bodyEdges(net, a);
        if (!body.some((id) => net.E.get(id).zones.includes(R.id) || net.E.get(id).rwy === R.id)) {
          if (a.clr[R.id]) { a.clr = {}; log(st, 'vacated', { cs: a.cs, rwy: R.id }); fire(G, net, st, 'vacated', { ac: a }); }
          if (a.pendingTaxi) {
            // Cleared to its stand already: on it goes (or on to the end of the exit, if it cannot yet).
            const p = a.pendingTaxi; a.pendingTaxi = null;
            a.state = 'vacated';
            if (applyCommand(G, net, st, p, true).ok) return;
            a.state = 'vacating';
          }
          if (r.arrived || a.s >= a.endS - 1) { a.state = 'vacated'; f.state = 'vacated'; }
        }
        return;
      }
      if (!r.arrived) return;
      if (a.state === 'taxi-in') return arriveStand(G, net, st, a, f);
      if (a.state === 'lineup') {
        a.state = 'lined'; f.state = 'lined';
        if (a.rolling) startRoll(G, net, st, a, f);
        return;
      }
      if (a.state === 'taxi') {
        const v = stepEnd(net, a.path[stepAt(a, a.s - 0.01)]);
        const h = net.holdByV.get(v);
        // At a holding point of a runway: holding for departure (or for a crossing, if its route went on).
        if (h && a.s >= a.endS - 0.5) {
          a.state = 'holding'; f.state = 'holding'; a.holdAt = h.v; a.rwy = h.rwy;
          log(st, 'holding', { cs: a.cs, rwy: h.rwy, at: h.twy || '' });
        }
      }
      return;
    }
    case 'roll': {
      // The take-off roll: full thrust to the rotation speed, then airborne.
      a.v = Math.min(a.v + C.toAcc, C.vr + 1);
      a.s = Math.min(a.s + a.v, a.pathLen);
      releaseBehind(net, st, a);
      if (a.v >= C.vr || a.s >= a.pathLen - 1) airborne(G, net, st, a, f);
      return;
    }
    case 'landing': {
      // The landing roll: braking to the exit's speed by the exit it chose.
      const b = a.emerg ? 2.6 : 2.0;
      const ex = a.exit;
      const exS = ex ? a.marks.exit : a.pathLen - 5;
      let target = ex ? ex.speed : 8;
      if (ex) { const d = exS - a.s; target = Math.min(a.v, Math.sqrt(ex.speed * ex.speed + 2 * b * Math.max(0, d))); }
      a.v = Math.max(Math.min(target, a.v), a.v - b * 1.4, 0);
      if (a.v < (ex ? ex.speed : 6) && a.s < exS) a.v = Math.max(a.v, Math.min(ex ? ex.speed : 6, a.v + 0.5));
      a.s = Math.min(a.s + a.v, exS);
      releaseBehind(net, st, a);
      if (a.emerg && !a.emergDone && a.v <= 12) { a.v = 0; a.state = 'stopped'; a.stopUntil = t + G.emergencyStop; log(st, 'emergency-stopped', { cs: a.cs, rwy: a.rwy }); return; }
      if (ex && a.s >= exS - 0.5) beginVacate(G, net, st, a, f);
      else if (!ex && a.s >= a.pathLen - 6) { a.v = 0; beginVacate(G, net, st, a, f); }
      return;
    }
    case 'stopped': {
      if (t >= a.stopUntil) { a.emergDone = true; a.state = 'landing'; a.v = 4; setExit(G, net, st, a, true); }
      return;
    }
    case 'stack': {
      a.stackT++;
      if (a.prio > 0 && f.emerg) a.emergT = (a.emergT || 0) + 1;
      return;
    }
    case 'final': return finalTick(G, net, st, a, f);
    case 'airborne': case 'goaround': {
      a.air.s += a.air.v; a.air.v = Math.min(a.air.v + 1.2, 110); a.air.alt += a.air.climb;
      if (a.state === 'airborne' && t - a.air.t0 > 100) { st.ac = st.ac.filter((x) => x !== a); return; }
      if (a.state === 'goaround' && t - a.air.t0 > 100) { a.state = 'circuit'; }
      return;
    }
    case 'circuit': {
      if (t - a.air.t0 >= G.goAround) { a.state = 'stack'; a.air = { since: t }; a.prio = Math.max(a.prio, 1); f.state = 'stack'; delete a.clr[a.rwy]; a.rwy = null; }
      return;
    }
    default:
  }
}

// ---------------------------------------------------------------------------------------------
// The runways

/** Aircraft on (or cleared onto) a runway's zone, other than `except`. */
export function runwayUsers(net, st, R, except = null) {
  const out = [];
  for (const a of st.ac) {
    if (a === except || a.id === except) continue;
    if (['roll', 'landing', 'lineup', 'lined', 'stopped'].includes(a.state) && a.rwy === R.id) { out.push(a); continue; }
    if (a.state === 'vacating' && a.rwy === R.id) { out.push(a); continue; }
    if (a.clr?.[R.id] === 'cross' || a.clr?.[R.id] === 'lineup') { out.push(a); continue; }
  }
  // Anything holding a block of the zone.
  for (const eid of R.zoneEdges) { const h = st.claims.e[eid]; if (h !== undefined && h !== (except?.id ?? except)) { const a = acOf(st, h); if (a && !out.includes(a)) out.push(a); } }
  return out;
}
/**
 * Is a runway taken? Returns the reason, or null. A runway that crosses it counts when it is in
 * use and an aircraft is taking off, landing or lined up on it (one out of use counts only through
 * the blocks taken where they meet, which are in this runway's zone too).
 */
export function runwayBusy(net, st, R, except = null) {
  if (st.rw[R.id].closed) return 'runway-closed';
  if (runwayUsers(net, st, R, except).length) return 'runway-occupied';
  for (const id of R.dep || []) {
    if (st.rw[id].use === 'off') continue;
    if (st.ac.some((a) => a !== except && a.id !== except && a.rwy === id && ['roll', 'landing', 'lineup', 'lined', 'stopped'].includes(a.state))) return 'crossing-runway-occupied';
  }
  return null;
}
/** Arrivals on final for a runway, nearest first, with their seconds to the threshold. */
export function finals(net, st, R) {
  return st.ac.filter((a) => a.state === 'final' && a.rwy === R.id).map((a) => ({ a, eta: a.air.d / catOf(a).vapp })).sort((x, y) => x.eta - y.eta);
}
function protectT(G, st) { return G.protect * (st.lvp ? 1.6 : 1); }
/** Is there an arrival inside the protection window of a runway (or of one that crosses it)? */
export function protectedNow(G, net, st, R, extra = 0) {
  for (const S of [R, ...(R.dep || []).filter((id) => st.rw[id].use !== 'off').map((id) => net.rwyById.get(id))]) {
    const f = finals(net, st, S)[0];
    if (f && f.eta < protectT(G, st) + extra) return f;
  }
  return null;
}
export const activeDir = (net, st, R) => R.dirs[st.rw[R.id].dir];
export function tailwindOn(net, st, R) { const w = windOn(activeDir(net, st, R), st.wind); return -w.head; }

/**
 * The gaps (seconds at the threshold) an arrival released now would have: behind the arrival ahead
 * of it, and ahead of the one behind it (a faster aircraft released after a slower one overtakes
 * it in time); and the gaps each needs. { gap, need, leader, back, needBack, follower, ok }.
 */
export function releaseGap(G, net, st, a, R) {
  const C = catOf(a);
  const k = st.lvp ? G.lvpGap : 1;
  const eta = G.final / C.vapp;
  const fs = finals(net, st, R);
  let lead = fs.filter((x) => x.eta <= eta).pop();
  const back = fs.find((x) => x.eta > eta) || null;
  let gap = Infinity; let need = 0; let leader = null;
  if (lead) { gap = Math.round(eta - lead.eta); need = Math.round(arrivalGap(catOf(lead.a), C, G.arrBase) * k); leader = lead.a.cs; } else {
    const last = st.rw[R.id].lastThr;
    if (last) { gap = Math.round(st.t + eta - last.t); need = Math.round(arrivalGap(CATEGORIES[last.cat], C, G.arrBase) * k); leader = last.cs; }
  }
  let gapBack = Infinity; let needBack = 0;
  if (back) { gapBack = Math.round(back.eta - eta); needBack = Math.round(arrivalGap(C, catOf(back.a), G.arrBase) * k); }
  void lead;
  return { gap, need, leader, back: gapBack, needBack, follower: back?.a.cs || null, ok: gap >= need && gapBack >= needBack };
}

function finalTick(G, net, st, a, f) {
  const C = catOf(a);
  const R = net.rwyById.get(a.rwy);
  const D = R.dirs[a.dirK];
  a.air.d -= C.vapp;
  const eta = a.air.d / C.vapp;
  // The decision point: cleared, the runway clear, the wind acceptable; else around again.
  if (!a.decided && eta <= G.decision) {
    a.decided = true;
    const tail = -windOn(D, st.wind).head;
    let why = null;
    if (st.rw[R.id].dir !== a.dirK || st.rw[R.id].closed) why = 'runway-changed';
    else if (!a.clr[R.id]) why = 'no-clearance';
    else if (runwayBusy(net, st, R, a)) why = 'occupied';
    else if (tail > G.tailwind + 3) why = 'tailwind';
    else if (!f.emerg && rand(st) < G.goAroundChance * (st.flags.gusts ? 6 : 1) * (st.lvp ? 2 : 1)) why = 'unstable';
    if (why) return goAround(G, net, st, a, f, why);
  }
  if (a.air.d <= 0) touchdown(G, net, st, a, f, R, D);
}

function goAround(G, net, st, a, f, why) {
  const R = net.rwyById.get(a.rwy);
  const D = R.dirs[a.dirK];
  a.state = 'goaround'; f.state = 'goaround';
  // Climbing out along the runway, from where it was.
  a.air = { x: D.p[0] - D.u[0] * a.air.d, y: D.p[1] - D.u[1] * a.air.d, ux: D.u[0], uy: D.u[1], s: 0, v: catOf(a).vapp, alt: Math.max(15, a.air.d * 0.052), climb: 6, t0: st.t };
  a.decided = false;
  delete a.clr[R.id];
  st.stats.goArounds++;
  const own = ['no-clearance', 'occupied', 'runway-changed', 'tailwind'].includes(why);
  if (own) { st.stats.gaOwn++; addScore(G, st, 'goAround', G.score.goAround); }
  log(st, 'go-around', { cs: a.cs, rwy: D.des, why });
  fire(G, net, st, 'goaround', { ac: a });
}

function touchdown(G, net, st, a, f, R, D) {
  const C = catOf(a);
  // Spacing behind the arrival before: the wake (or radar) minimum at the threshold.
  const last = st.rw[R.id].lastThr;
  if (last) {
    const need = arrivalGap(CATEGORIES[last.cat], C, G.arrBase) * (st.lvp ? G.lvpGap : 1);
    const gap = st.t - last.t;
    if (gap < need - 8) infringe(G, net, st, gap < need * 0.6 ? 'serious' : 'minor', 'spacing', [last.cs, a.cs], { gap, need: Math.round(need) });
  }
  st.rw[R.id].lastThr = { t: st.t, cat: a.cat, cs: a.cs };
  // On the runway: the path from the threshold end, the nose over the landing threshold.
  const steps = D.steps.map((s) => ({ ...s }));
  a.state = 'landing'; f.state = 'landing';
  a.rwy = R.id; a.clr[R.id] = 'land';
  for (const id of R.dep || []) a.clr[id] = 'via';
  a.claimS = 0;
  setPath(a, net, steps, Math.min(D.thr + 5, R.len - 50), R.len);
  a.v = C.vapp;
  a.air = null;
  a.emerg = !!f.emerg;
  claimBody(net, st, a);
  setExit(G, net, st, a, false);
  f.landed = st.t;
  st.stats.arrs++;
  log(st, 'landed', { cs: a.cs, rwy: D.des });
  if (f.emerg) { const mins = (st.t - f.declared) / 60; if (mins < 20) addScore(G, st, 'emergency', G.score.emergency); log(st, 'emergency-landed', { cs: a.cs, mins: Math.round(mins) }); }
  fire(G, net, st, 'land', { ac: a });
}

/**
 * The exit a landing aircraft takes: the first ahead it can slow down for (rapid exits at 15 m/s,
 * others at 8), whose way off the runway is free.
 */
function setExit(G, net, st, a, slow) {
  // Let go of an exit chosen before.
  if (a.exit?.out) for (const x of a.exit.out.steps) { if (st.claims.e[x.e] === a.id) delete st.claims.e[x.e]; const v = stepStart(net, x); if (st.claims.v[v] === a.id) delete st.claims.v[v]; }
  a.exit = chooseExit(G, net, st, a, slow);
  a.marks = { ...(a.marks || {}), exit: a.exit ? a.exit.s : a.pathLen - 5 };
  // The way off the runway is kept for it from the moment it chooses it.
  if (a.exit?.out) for (const x of a.exit.out.steps) { if (st.claims.e[x.e] === undefined) st.claims.e[x.e] = a.id; const v = stepStart(net, x); if (net.V.get(v).junction && st.claims.v[v] === undefined) st.claims.v[v] = a.id; }
}
function chooseExit(G, net, st, a, slow) {
  const R = net.rwyById.get(a.rwy);
  const D = activeDirFor(R, a);
  const b = 1.8;
  const C = catOf(a);
  const off = a.off || 0;
  for (const ex of D.exits) {
    if (ex.at > R.len - 30) continue;
    const s = ex.at - off;
    if (s < a.s + 20) continue;
    const speed = ex.rapid && !slow ? 15 : 8;
    const need = (a.v * a.v - speed * speed) / (2 * b);
    if (s - a.s < need) continue;
    if (!vacatePath(G, net, st, a, R, ex, false, true)) continue;
    // The exit it takes: now the way beyond it, towards its stand.
    const out = vacatePath(G, net, st, a, R, ex);
    if (!out) continue;
    return { ...ex, s, speed, out };
  }
  // The far end, then: whatever leaves there.
  const last = D.exits[D.exits.length - 1];
  if (last) { const out = vacatePath(G, net, st, a, R, last, true); if (out) return { ...last, s: last.at - off, speed: 6, out }; }
  return null;
}
const activeDirFor = (R, a) => R.dirs[a.dirK ?? 0];

/** From a runway exit to clear of the zone: the steps, and where the tail is past the holding point. */
function vacatePath(G, net, st, a, R, ex, force = false, quick = false) {
  const others = force ? new Map() : routesAhead(net, st, a);
  const steps = []; let at = ex.v; let e = net.E.get(ex.e);
  let s = { e: e.id, d: e.a === at ? 1 : -1 };
  let len = 0; let past = null;
  const C = catOf(a);
  for (let k = 0; k < 30; k++) {
    if (st.closed.e[s.e]) return null;
    const h = st.claims.e[s.e];
    if (h !== undefined && h !== a.id && !force) return null;
    if (!force) {
      if (others.has(s.e)) return null;
      for (const c of net.E.get(s.e).conflicts) if (others.has(c)) return null;
      for (const c of net.E.get(s.e).conflicts) { const hc = st.claims.e[c]; if (hc !== undefined && hc !== a.id) return null; }
      const v0 = stepStart(net, s);
      if (net.V.get(v0).junction && st.claims.v[v0] !== undefined && st.claims.v[v0] !== a.id) return null;
    }
    steps.push(s);
    len += net.E.get(s.e).len;
    at = stepEnd(net, s);
    const V = net.V.get(at);
    if (past === null && V.hold === R.id) past = len;
    if (past === null && !net.E.get(s.e).zones.includes(R.id) && net.E.get(s.e).kind !== 'rwy') past = len - net.E.get(s.e).len;
    if (past !== null && len >= past + C.len + 12) break;
    // On: the straightest way that is not a runway, a lead-in, or back into the zone.
    let best = null;
    for (const eid of V.edges) {
      if (eid === s.e) continue;
      const n = net.E.get(eid);
      if (n.kind === 'rwy' || n.kind === 'lead') continue;
      const ns = { e: eid, d: n.a === at ? 1 : -1 };
      const turn = turnAt(net, s, ns);
      if (turn > 100) continue;
      if (past !== null && n.zones.includes(R.id)) continue;
      const k2 = turn + (n.zones.length && past !== null ? 500 : 0) + (st.claims.e[eid] !== undefined ? 200 : 0);
      if (!best || k2 < best.k) best = { k: k2, s: ns };
    }
    if (!best) break;
    s = best.s;
  }
  if (past === null) return null;
  // With a stand to go to: beyond the holding point, the first part of the way there instead.
  if (a.to && !force && !quick) {
    const sd = net.standByRef.get(a.to);
    const iPast = (() => { let l = 0; for (let i = 0; i < steps.length; i++) { l += net.E.get(steps[i].e).len; if (l >= past - 0.01) return i; } return steps.length - 1; })();
    const head = steps.slice(0, iPast + 1);
    const forbid = taxiForbid(net, st, a, sd);
    const way = findPath(net, head[head.length - 1], sd.v, { closed: new Set(Object.keys(st.closed.e).map(Number)), allowLead: new Set(sd.lead), forbid: (e, d) => e.zones.includes(R.id) || e.rwy === R.id || forbid(e, d) });
    if (way) {
      const more = []; let l = past;
      for (const x of way) { if (l >= past + C.len + 12) break; if (net.E.get(x.e).kind === 'lead') break; if (st.claims.e[x.e] !== undefined && st.claims.e[x.e] !== a.id) break; more.push(x); l += net.E.get(x.e).len; }
      if (l >= past + C.len + 12) return { steps: [...head, ...more], clearAt: past + C.len + 10 };
    }
  }
  return { steps, clearAt: past + C.len + 10 };
}

function beginVacate(G, net, st, a, f) {
  const ex = a.exit || chooseExit(G, net, st, a, true);
  if (!ex) { a.v = 0; a.state = 'landing'; a.exit = null; return; }
  // The runway behind it, then the exit's way.
  const i = stepAt(a, a.s - 0.01);
  const keep = a.path.slice(0, i + 1);
  // Cut the runway at the exit's vertex.
  const steps = [...keep, ...ex.out.steps];
  const base = a.cum[i] + net.E.get(a.path[i].e).len;
  const sNow = a.s;
  setPath(a, net, steps, sNow, base + ex.out.clearAt);
  a.claimS = base;
  pruneClaims(net, st, a);
  a.state = 'vacating'; f.state = 'vacating';
  a.exitRef = ex.ref || '';
  a.v = Math.min(a.v, ex.speed);
  extendClaims(net, st, a, a.endS);
}

function startRoll(G, net, st, a, f) {
  const R = net.rwyById.get(a.rwy);
  const C = catOf(a);
  const rw = st.rw[R.id];
  // Wake turbulence and the departure minimum behind the last take-off.
  if (rw.lastRoll) {
    const need = departureGap(CATEGORIES[rw.lastRoll.cat], C, G.depBase);
    const gap = st.t - rw.lastRoll.t;
    if (gap < need - 5) infringe(G, net, st, gap < need * 0.5 ? 'serious' : 'minor', 'wake', [rw.lastRoll.cs, a.cs], { gap, need });
  }
  rw.lastRoll = { t: st.t, cat: a.cat, cs: a.cs };
  a.state = 'roll'; f.state = 'roll';
  a.endS = a.pathLen;
  a.v = Math.max(a.v, 2);
  f.rollT = st.t;
  // The slot.
  if (f.ctot && st.t > f.ctot + 600 && !f.slotMissed) { f.slotMissed = true; st.stats.slotsMissed++; addScore(G, st, 'slot', G.score.slot); log(st, 'slot-missed', { cs: a.cs }); }
  log(st, 'takeoff', { cs: a.cs, rwy: R.dirs[a.dirK].des });
}

function airborne(G, net, st, a, f) {
  const p = pointAt(net, a, a.s);
  releaseAll(st, a);
  a.clr = {};
  a.state = 'airborne'; f.state = 'departed';
  a.air = { x: p.p[0], y: p.p[1], ux: p.dir[0], uy: p.dir[1], s: 0, v: a.v, alt: 0, climb: 8, t0: st.t };
  a.path = []; a.cum = []; a.s = 0;
  f.airborne = st.t;
  st.stats.deps++;
  done(G, net, st, a, f);
  fire(G, net, st, 'takeoff', { ac: a });
}

function arriveStand(G, net, st, a, f) {
  const s = net.standByRef.get(a.to);
  a.stand = s.ref; st.stand[s.ref] = a.id; delete st.res[s.ref];
  a.state = 'parked'; a.v = 0; a.onBlockT = st.t;
  releaseAll(st, a);
  parkAt(G, net, st, a, s);
  f.onBlock = st.t; f.state = 'onblock'; f.stand = s.ref;
  if (s.contact) { st.stats.contact++; addScore(G, st, 'contact', G.score.contact); } else st.stats.remote++;
  log(st, 'on-block', { cs: a.cs, stand: s.ref });
  done(G, net, st, a, f);
  fire(G, net, st, 'park', { ac: a });
  // Its next flight, after the turnaround.
  const n = f.next ? flOf(st, f.next) : null;
  if (n && n.state === 'planned') {
    a.fl = n.id; a.cs = n.cs; a.waitT = 0; a.stackT = 0; a.gateT = 0; a.taxiT = 0; a.clr = {}; a.deiced = null;
    a.readyT = Math.max(st.t + catOf(a).turn * 60 * G.turnK, n.std - G.ready);
    n.state = 'boarding'; n.ac = a.id; n.stand = s.ref; n.gate = s.gate || null;
  } else { a.state = 'static'; a.fl = null; }
}

// ---------------------------------------------------------------------------------------------
// Scoring

function done(G, net, st, a, f) {
  const wait = Math.max(0, a.waitT - (G.graceWait ?? 60));
  st.stats.wait += a.waitT; st.stats.stack += a.stackT; st.stats.gate += a.gateT; st.stats.taxi += a.taxiT;
  addScore(G, st, 'delay', -(wait / 60) * G.score.perMinute);
  addScore(G, st, 'holding', -(a.stackT / 60) * G.score.stack);
  addScore(G, st, 'gate', -(a.gateT / 60) * G.score.gate);
  addScore(G, st, 'emissions', -(a.taxiT / 60) * G.score.emissions);
  st.stats.flights++;
  // On time: off-block within 15 minutes of the departure time; on-block within 15 of the arrival time.
  const late = f.kind === 'dep' ? (f.offBlock ?? st.t) - f.std : (f.onBlock ?? st.t) - f.sta;
  const own = f.kind === 'dep' ? late : late - Math.max(0, f.delay0 || 0);
  if (own <= 15 * 60) { st.stats.onTime++; addScore(G, st, 'punctual', G.score.punctual); }
  f.state = f.kind === 'dep' ? 'departed' : 'onblock';
  f.done = { wait: a.waitT, stack: a.stackT, gate: a.gateT, taxi: a.taxiT, late: Math.round(late / 60) };
}

function infringe(G, net, st, sev, kind, who, a = {}) {
  st.stats.infringements++;
  if (sev === 'serious') st.stats.serious++;
  addScore(G, st, sev === 'serious' ? 'serious' : 'infringe', sev === 'serious' ? G.score.serious : G.score.infringe);
  log(st, `infringement.${kind}`, { sev, a: who[0], b: who[1], ...a });
  fire(G, net, st, 'infringement', { kind, serious: sev === 'serious' ? 1 : 0 });
  if (sev === 'serious' && !G.noSafetyEnd) finish(G, net, st, 'safety');
}

function finish(G, net, st, reason = null) {
  if (st.end) return;
  // What is still waiting counts too.
  for (const a of st.ac) {
    if (a.state === 'static') continue;
    const w = Math.max(0, a.waitT - (G.graceWait ?? 60));
    addScore(G, st, 'delay', -(w / 60) * G.score.perMinute);
    addScore(G, st, 'holding', -(a.stackT / 60) * G.score.stack);
    addScore(G, st, 'gate', -(a.gateT / 60) * G.score.gate);
    st.stats.wait += a.waitT; st.stats.stack += a.stackT; st.stats.gate += a.gateT;
    if (a.stopT > 600) st.stats.stuck++;
  }
  // Arrivals that never reached the stack in time are not the tower's.
  fire(G, net, st, 'end');
  st.score.total = Math.round(st.score.total);
  for (const k of Object.keys(st.score.parts)) st.score.parts[k] = Math.round(st.score.parts[k]);
  const s = st.score.total;
  const th = st.stars || G.stars || [0, 100, 200];
  st.end = { score: s, stars: reason === 'safety' ? 0 : s >= th[2] ? 3 : s >= th[1] ? 2 : s >= th[0] ? 1 : 0, t: st.t, reason };
}

function addScore(G, st, part, n) {
  if (!n) return;
  st.score.total += n;
  st.score.parts[part] = (st.score.parts[part] || 0) + n;
}

export function log(st, k, a = {}) {
  st.log.push({ t: st.t, k, a });
  st.nlog = (st.nlog || 0) + 1;
  if (st.log.length > 400) st.log.splice(0, st.log.length - 400);
}

// ---------------------------------------------------------------------------------------------
// Commands

/** Applies a player's command (logged, for replays). Returns { ok, why, ... }. */
export function command(G, net, st, cmd) {
  if (st.end) return { ok: false, why: 'ended' };
  const r = applyCommand(G, net, st, cmd, false);
  // Every command is kept, refused or not (a refusal is in the log and the stats too).
  st.cmds.push({ t: st.t, c: cmd });
  if (!r.ok) { st.stats.refused++; log(st, 'refused', { cmd: cmd.t, cs: acOf(st, cmd.id)?.cs || '', why: r.why }); }
  return r;
}

const NO = (why, x = {}) => ({ ok: false, why, ...x });

export function applyCommand(G, net, st, cmd0, bot) {
  const cmd = bot ? { ...cmd0, _bot: true } : cmd0;
  const a = cmd.id ? acOf(st, cmd.id) : null;
  if (cmd.id && !a) return NO('no-aircraft');
  const f = a?.fl ? flOf(st, a.fl) : null;
  switch (cmd.t) {
    case 'stand': return cmdStand(G, net, st, a, f, cmd.ref);
    case 'push': return cmdPush(G, net, st, a, f, cmd);
    case 'taxi': return cmdTaxi(G, net, st, a, f, cmd);
    case 'lineup': return cmdLineup(G, net, st, a, f, false);
    case 'takeoff': return cmdLineup(G, net, st, a, f, true);
    case 'cross': return cmdCross(G, net, st, a, f);
    case 'land': {
      if (a.state !== 'final') return NO('not-on-final');
      const R = net.rwyById.get(a.rwy);
      a.clr[R.id] = 'land';
      log(st, 'cleared-land', { cs: a.cs, rwy: R.dirs[a.dirK].des });
      return { ok: true };
    }
    case 'release': return cmdRelease(G, net, st, a, f, cmd.rwy);
    case 'goaround': {
      if (a.state !== 'final') return NO('not-on-final');
      goAround(G, net, st, a, f, 'atc');
      return { ok: true };
    }
    case 'hold': {
      if (!['taxi', 'taxi-in'].includes(a.state)) return NO('not-taxiing');
      // Stop at the next block it does not yet hold.
      a.endS = Math.max(a.s, Math.min(a.endS, a.claimS));
      a.held = true;
      return { ok: true };
    }
    case 'deice': {
      if (!['parked', 'ready'].includes(a.state) || !f || f.kind !== 'dep') return NO('not-at-stand');
      if (a.deicing) return NO('busy');
      const busy = st.ac.filter((x) => x.deicing && x.deicing > st.t).length;
      if (busy >= (st.rigs ?? 2)) return NO('no-rig');
      const C = catOf(a);
      a.deicing = st.t + Math.round(G.deiceMin * (C.span > 50 ? 1.7 : C.span < 30 ? 0.7 : 1));
      st.stats.deiced++;
      log(st, 'deicing', { cs: a.cs });
      return { ok: true };
    }
    case 'wait': { if (!a) return NO('no-aircraft'); a.wait = !!cmd.on; return { ok: true }; }
    case 'rwydir': {
      const R = net.rwyById.get(cmd.rwy);
      if (!R) return NO('no-runway');
      const k = typeof cmd.dir === 'string' ? R.des.indexOf(cmd.dir) : cmd.dir;
      if (k !== 0 && k !== 1) return NO('no-runway');
      if (st.rw[R.id].dir === k) return { ok: true };
      if (finals(net, st, R).length) return NO('arrivals-on-final');
      if (runwayUsers(net, st, R).length) return NO('runway-occupied');
      st.rw[R.id].dir = k;
      st.rw[R.id].lastRoll = null; st.rw[R.id].lastThr = null;
      log(st, 'runway-direction', { rwy: R.id, des: R.des[k] });
      fire(G, net, st, 'rwychange', {});
      return { ok: true };
    }
    case 'rwyuse': {
      const R = net.rwyById.get(cmd.rwy);
      if (!R || !['mixed', 'arr', 'dep', 'off'].includes(cmd.use)) return NO('no-runway');
      st.rw[R.id].use = cmd.use;
      log(st, 'runway-use', { rwy: R.id, use: cmd.use });
      return { ok: true };
    }
    case 'auto': { const on = !!cmd.on; st.auto = { ground: on, tower: on, approach: on }; return { ok: true }; }
    case 'positions': { st.auto = { ground: !!cmd.ground, tower: !!cmd.tower, approach: !!cmd.approach }; return { ok: true }; }
    default: return NO('unknown-command');
  }
}

function cmdStand(G, net, st, a, f, ref) {
  if (!f || f.kind !== 'arr') return NO('not-an-arrival');
  if (['parked', 'static'].includes(a.state)) return NO('parked');
  const s = net.standByRef.get(ref);
  if (!s) return NO('no-stand');
  const C = catOf(a);
  if (!fits(C.code, s.code)) return NO('stand-too-small');
  if (!areaOk(s, f)) return NO('wrong-area');
  const holder = st.res[s.ref];
  if (holder !== undefined && holder !== a.id) return NO('stand-reserved');
  for (const r of s.excl || []) if (st.res[r] !== undefined && st.res[r] !== a.id) return NO('stand-reserved');
  if (a.to && st.res[a.to] === a.id) delete st.res[a.to];
  st.res[s.ref] = a.id; a.to = s.ref; f.stand = s.ref;
  return { ok: true, occupied: st.stand[s.ref] !== undefined };
}

/**
 * Where a pushback goes: the tail back along the lead-in to the taxilane, then along the taxilane
 * (the straightest way) until the whole aircraft is out on it, leaving the nose at the junction
 * facing the other way. Of the ways the tail may go, the one that leaves the nose facing `face`
 * (an edge), or from which there is a route to `to` (a vertex), shortest first. Where the taxilane
 * ends at the stand, the aircraft is turned onto it instead, nose out.
 */
export function pushPlan(net, st, a, face = null, to = null) {
  const s = net.standByRef.get(a.stand);
  if (!s) return null;
  const J = s.entry;
  const lead = [...s.leadSteps].reverse().map((x) => ({ e: x.e, d: -x.d }));
  const C = CATEGORIES[a.cat];
  const leadLen = lead.reduce((x, y) => x + net.E.get(y.e).len, 0);
  const cands = [];
  for (const eid of net.V.get(J).edges) {
    if (s.lead.includes(eid)) continue;
    const e = net.E.get(eid);
    if (e.kind === 'lead' || e.kind === 'rwy') continue;
    cands.push({ n: { e: eid, d: e.a === J ? 1 : -1 }, e });
  }
  if (!cands.length) return null;
  const closed = new Set(Object.keys(st.closed.e).map(Number));
  const plans = [];
  for (const c of cands) {
    // The tail onto c, on along the straightest way.
    const push = [c.n]; let T = c.e.len;
    while (T < C.len + 10 && push.length < 8) {
      const last2 = push[push.length - 1]; const v = stepEnd(net, last2);
      let best = null;
      for (const eid of net.V.get(v).edges) {
        if (eid === last2.e) continue;
        const e = net.E.get(eid);
        if (e.kind === 'lead' || e.kind === 'rwy' || e.zones.length) continue;
        const n = { e: eid, d: e.a === v ? 1 : -1 };
        const tt = turnAt(net, last2, n);
        if (tt < 70 && (!best || tt < best.tt)) best = { n, tt };
      }
      if (!best) break;
      push.push(best.n); T += net.E.get(best.n.e).len;
    }
    const pushLen = Math.min(C.len + 8, T - 2);
    const back = [...push].reverse().map((x) => ({ e: x.e, d: -x.d }));
    const plan = { steps: [...lead, ...push], end: leadLen + pushLen, after: { steps: back, s: T - Math.max(0, pushLen - C.len) }, J, edge: c.e.id, edges: push.map((x) => x.e) };
    let k = 0;
    if (face !== null) k = c.e.id === face ? 1e6 : 0;
    if (to !== null) { const way = findPath(net, back[back.length - 1], to, { closed, allowRwy: false }); if (!way) k += 1e7; else k += pathLen(net, way); }
    plans.push({ plan, k });
  }
  plans.sort((x, y) => x.k - y.k);
  if (plans[0].k < 1e6 || to === null) return plans[0].plan;
  // No way out facing the junction: turned onto the taxilane, nose out (a stand at its end).
  for (const c of cands) {
    const out = { e: c.n.e, d: c.n.d };
    const ok = to === null || findPath(net, out, to, { closed, allowRwy: false });
    if (!ok && cands.length > 1) continue;
    const len = Math.min(c.e.len, C.len + 4);
    return { steps: [...lead], end: leadLen, after: { steps: [out], s: len }, J, edge: c.e.id, edges: [c.e.id], pivot: true };
  }
  return plans[0].plan;
}

function cmdPush(G, net, st, a, f, cmd) {
  if (!f || f.kind !== 'dep') return NO('not-a-departure');
  if (a.state === 'parked') return NO(a.deicing ? 'deicing' : 'not-ready');
  if (a.state !== 'ready') return NO('not-at-stand');
  if (a.deicing && a.deicing > st.t) return NO('deicing');
  const plan = pushPlan(net, st, a, cmd.face ?? null, cmd.then?.to !== undefined ? Number(cmd.then.to) : null);
  if (!plan) return NO('no-pushback');
  // What it will need: the lead-in, the junction, the taxilane behind; free, and on no one's route.
  const need = [...new Set([...plan.steps.map((s) => s.e), ...plan.edges])];
  for (const eid of need) {
    const h = st.claims.e[eid];
    if (h !== undefined && h !== a.id) return NO('blocked', { by: acOf(st, h)?.cs });
    if (st.closed.e[eid]) return NO('closed');
    for (const c of net.E.get(eid).conflicts) { const hc = st.claims.e[c]; if (hc !== undefined && hc !== a.id && !need.includes(c)) return NO('blocked', { by: acOf(st, hc)?.cs }); }
  }
  const hv = st.claims.v[plan.J];
  if (hv !== undefined && hv !== a.id) return NO('blocked', { by: acOf(st, hv)?.cs });
  for (const b of st.ac) {
    if (b === a || !b.path.length || !['taxi', 'taxi-in', 'push'].includes(b.state)) continue;
    const ahead = b.path.slice(stepAt(b, b.s - 0.01)).filter((x, i, arr) => i < arr.length && b.cum[b.path.indexOf(x)] < b.endS);
    if (ahead.some((x) => plan.edges.includes(x.e))) return NO('route-conflict', { by: b.cs });
  }
  // The push: the tail leads.
  releaseAll(st, a);
  a.rev = true;
  const C = catOf(a);
  setPath(a, net, plan.steps, C.len, plan.end);
  a.claimS = 0;
  // Reserve all of it now.
  for (const s0 of plan.steps) st.claims.e[s0.e] = a.id;
  st.claims.v[plan.J] = a.id;
  a.claimS = a.pathLen;
  a.pushNext = plan.after;
  a.pushAt = st.t + (G.pushDelay ?? 45);
  a.state = 'push'; f.state = 'push';
  a.offBlockT = st.t; f.offBlock = st.t;
  delete st.stand[a.stand];
  a.stand = null;
  log(st, 'push', { cs: a.cs });
  fire(G, net, st, 'push', { ac: a });
  if (cmd.then) {
    a.pendingTaxi = { ...cmd.then, id: a.id, t: 'taxi' };
    // Its route out, kept for it from now: the others plan round it.
    const toV = cmd.then.to !== undefined ? Number(cmd.then.to) : null;
    if (toV !== null && net.V.has(toV)) {
      const after = plan.after.steps[plan.after.steps.length - 1];
      const hz = net.holdByV.get(toV)?.rwy;
      const forbid = taxiForbid(net, st, a);
      const way = findPath(net, after, toV, { closed: new Set(Object.keys(st.closed.e).map(Number)), forbid: (e, d) => (hz && (e.zones.includes(hz) || e.rwy === hz)) || forbid(e, d) });
      if (way) a.planned = way;
    }
  }
  return { ok: true };
}

/** Blocks another aircraft will run along, the way it will run (its route ahead). */
function routesAhead(net, st, except) {
  const out = new Map();
  for (const b of st.ac) {
    if (b === except || !b.path?.length) continue;
    // A route it is cleared for but has not started (after its pushback, after its landing roll).
    if (b.planned) for (const x of b.planned) if (!out.has(x.e)) out.set(x.e, { d: x.d, who: b });
    // A landing aircraft: its way off the runway.
    if (b.state === 'landing' && b.exit?.out) { for (const x of b.exit.out.steps) out.set(x.e, { d: x.d, who: b }); continue; }
    if (!['taxi', 'taxi-in', 'push', 'pushed', 'vacating', 'lineup'].includes(b.state)) continue;
    const i0 = stepAt(b, Math.max(0, b.s - 0.01));
    for (let i = i0; i < b.path.length && b.cum[i] < b.endS - 0.5; i++) out.set(b.path[i].e, { d: b.path[i].d, who: b });
  }
  return out;
}
/** Whom an aircraft is waiting for: the holder of the first block it could not reserve. */
export function waitsFor(net, st, b) {
  if (!b.blocked || b.blocked.startsWith('zone:') || !b.path?.length) return null;
  const i = stepAt(b, Math.min(b.pathLen - 0.01, b.claimS + 0.01));
  const step = b.path[i];
  if (!step) return null;
  const h = st.claims.e[step.e];
  if (h !== undefined && h !== b.id) return h;
  const v0 = stepStart(net, step);
  if (st.claims.v[v0] !== undefined && st.claims.v[v0] !== b.id) return st.claims.v[v0];
  for (const c of net.E.get(step.e).conflicts) { const hc = st.claims.e[c]; if (hc !== undefined && hc !== b.id) return hc; }
  return null;
}

/** Blocks under aircraft that will not move without a new clearance. */
function staticBodies(net, st, except) {
  const out = new Map();
  for (const b of st.ac) {
    if (b === except || !b.path?.length) continue;
    const moving = ['taxi', 'taxi-in', 'push', 'vacating', 'lineup', 'roll', 'landing'].includes(b.state) && b.s < b.endS - 1;
    if (moving) continue;
    for (const e of bodyEdges(net, b)) out.set(e, b);
  }
  return out;
}

/**
 * The rule taxi routes follow: never onto a block under another aircraft (unless following it the
 * way it goes), never head on along another aircraft's route (unless that aircraft is waiting for
 * this one: it will not move into the way before this one has gone by).
 */
export function taxiForbid(net, st, a, stand = null) {
  const ahead = routesAhead(net, st, a);
  const under = new Map();   // edge -> { d (the way the aircraft on it heads; 0 if it will not move), who }
  for (const b of st.ac) {
    if (b === a || !b.path?.length) continue;
    const moving = ['taxi', 'taxi-in', 'push', 'vacating', 'lineup', 'roll', 'landing'].includes(b.state) && b.s < b.endS - 1;
    const tail = b.s - b.L;
    for (let i = 0; i < b.path.length; i++) {
      const s0 = b.cum[i]; const s1 = s0 + net.E.get(b.path[i].e).len;
      if (s1 < tail || s0 > b.s) continue;
      under.set(b.path[i].e, { d: moving && !b.rev ? b.path[i].d : 0, who: b });
    }
  }
  const vec = (eid, d) => { const e = net.E.get(eid); const p = e.pts[0]; const q = e.pts[e.pts.length - 1]; const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(q[0] - p[0]) / l * d, (q[1] - p[1]) / l * d]; };
  return (e, d) => {
    const u = under.get(e.id);
    if (u) {
      if (stand && stand.lead.includes(e.id) && u.who === a) return false;
      if (u.d === 0 || u.d !== d) return true;
    }
    const r = ahead.get(e.id);
    if (r && r.d !== d && waitsFor(net, st, r.who) !== a.id) return true;
    // Blocks in conflict with this one: an aircraft parked on one, or a route along one the other way.
    if (e.conflicts.length) {
      const v = vec(e.id, d);
      for (const c of e.conflicts) {
        const uc = under.get(c);
        if (uc && uc.d === 0 && uc.who !== a) return true;
        const rc = ahead.get(c);
        if (rc && rc.who !== a) { const w = vec(c, rc.d); if (v[0] * w[0] + v[1] * w[1] < -0.3 && waitsFor(net, st, rc.who) !== a.id) return true; }
      }
    }
    return false;
  };
}

/** The route from where an aircraft is to a vertex (or a stand), checked: { steps } or { why }. */
export function planTaxi(G, net, st, a, toV, opts = {}) {
  const i0 = stepAt(a, Math.max(0, a.s - 0.01));
  const cur = a.path[i0];
  if (!cur) return { why: 'no-position' };
  const closed = new Set(Object.keys(st.closed.e).map(Number));
  const allowLead = new Set(opts.stand ? opts.stand.lead : []);
  const forbid = taxiForbid(net, st, a, opts.stand);
  // To a holding point: never through that runway's own zone.
  const hz = net.holdByV.get(toV)?.rwy;
  const forbid2 = hz ? (e, d) => e.zones.includes(hz) || e.rwy === hz || forbid(e, d) : forbid;
  const steps = findPath(net, cur, toV, { closed, allowLead, forbid: forbid2, via: opts.via, allowRwy: true, cost: opts.cost });
  if (!steps) {
    if (opts.quick) return { why: 'route-blocked' };
    // Without the other routes, is there a way at all? Then it is only blocked for now.
    const any = findPath(net, cur, toV, { closed, allowLead, via: opts.via });
    return { why: any ? 'route-blocked' : 'no-route' };
  }
  return { steps, i0 };
}

function cmdTaxi(G, net, st, a, f, cmd) {
  if (a.state === 'push') { a.pendingTaxi = { ...cmd }; return { ok: true, pending: true }; }
  // An arrival still on the runway: cleared to its stand for when it is off.
  if ((a.state === 'landing' || a.state === 'vacating') && f.kind === 'arr') {
    const ref = cmd.stand || a.to;
    if (!ref) return NO('no-destination');
    if (ref !== a.to) { const r = cmdStand(G, net, st, a, f, ref); if (!r.ok) return r; }
    a.pendingTaxi = { ...cmd, stand: ref, t: 'taxi', id: a.id };
    const sd = net.standByRef.get(ref);
    const from = a.state === 'vacating' ? a.path[a.path.length - 1] : a.exit?.out?.steps[a.exit.out.steps.length - 1];
    if (from) {
      const way = findPath(net, from, sd.v, { closed: new Set(Object.keys(st.closed.e).map(Number)), allowLead: new Set(sd.lead), forbid: taxiForbid(net, st, a, sd) });
      if (way) a.planned = way;
    }
    log(st, 'taxi', { cs: a.cs, to: ref });
    return { ok: true, pending: true };
  }
  if (a.state === 'ready' && f?.kind === 'dep') return NO('push-first');
  const okStates = ['pushed', 'vacated', 'taxi', 'taxi-in', 'holding'];
  if (!okStates.includes(a.state)) return NO('cannot-taxi');
  if (a.state === 'holding' && Object.values(a.clr).includes('lineup')) return NO('cleared-lineup');
  const arr = f.kind === 'arr';
  let toV; let stand = null;
  if (cmd.stand || (arr && !cmd.to && a.to)) {
    if (!arr) return NO('not-an-arrival');
    const ref = cmd.stand || a.to;
    if (ref !== a.to) { const r = cmdStand(G, net, st, a, f, ref); if (!r.ok) return r; }
    stand = net.standByRef.get(ref);
    if (!standFree(net, st, stand, a.id)) return NO('stand-occupied');
    toV = stand.v;
  } else if (cmd.to !== undefined) {
    toV = Number(cmd.to);
    if (!net.V.has(toV)) return NO('no-such-place');
    if (arr && net.V.get(toV).stand) { return cmdTaxi(G, net, st, a, f, { ...cmd, stand: net.V.get(toV).stand, to: undefined }); }
  } else return NO('no-destination');
  let cost;
  if (cmd.avoid && a.path.length) {
    // Round whatever holds it up.
    const ib = stepAt(a, Math.min(a.pathLen - 0.01, a.claimS + 0.01));
    const blocked = a.path[ib]?.e;
    if (blocked !== undefined) cost = (e) => (e.id === blocked || net.E.get(blocked).conflicts.includes(e.id) ? 900 : 0);
  }
  const plan = planTaxi(G, net, st, a, toV, { stand, via: cmd.via, cost, quick: !!cmd._bot });
  if (!plan.steps) return NO(plan.why);
  // The new path: what is under the body and the current step, then the route.
  const i0 = plan.i0;
  const iT = stepAt(a, Math.max(0, a.s - a.L - 0.01));
  const keep = a.path.slice(iT, i0 + 1);
  const off = a.cum[iT];
  const s = a.s - off;
  // Release what it held ahead of the current step on the old path.
  for (let i = i0 + 1; i < a.path.length; i++) { const e = a.path[i].e; if (st.claims.e[e] === a.id && !keep.some((x) => x.e === e)) delete st.claims.e[e]; const v = stepStart(net, a.path[i]); if (st.claims.v[v] === a.id) delete st.claims.v[v]; }
  const steps = [...keep, ...plan.steps];
  setPath(a, net, steps, s, Infinity);
  let endS = a.pathLen;
  if (stand) endS = a.pathLen;
  a.endS = endS;
  a.claimS = a.cum[keep.length - 1] + net.E.get(keep[keep.length - 1].e).len;
  pruneClaims(net, st, a);
  a.planned = null;
  a.held = false;
  a.marks = {};
  // Where it enters each runway zone (for the crossing clearances).
  for (let i = keep.length; i < steps.length; i++) for (const z of net.E.get(steps[i].e).zones) if (a.marks[`in:${z}`] === undefined) a.marks[`in:${z}`] = a.cum[i];
  const wasHolding = a.state === 'holding';
  a.state = arr ? 'taxi-in' : 'taxi';
  f.state = arr ? 'taxi-in' : 'taxi';
  if (wasHolding) { delete a.holdAt; }
  a.dest = toV;
  log(st, 'taxi', { cs: a.cs, to: stand ? stand.ref : placeName(net, toV, st) });
  return { ok: true, len: Math.round(pathLen(net, plan.steps)) };
}

/** A name for a place: a holding point by its taxiway and runway, a stand by its ref. */
export function placeName(net, v, st = null) {
  const V = net.V.get(v);
  if (V.stand) return V.stand;
  const h = net.holdByV.get(v);
  if (h) return `${h.twy || '?'} ${st ? net.rwyById.get(h.rwy).dirs[st.rw[h.rwy].dir].des : h.rwy}`;
  return String(v);
}

function cmdLineup(G, net, st, a, f, takeoff) {
  if (!f || f.kind !== 'dep') return NO('not-a-departure');
  if (a.state === 'lined' && takeoff) {
    const R = net.rwyById.get(a.rwy);
    const why = takeoffCheck(G, net, st, a, f, R, true);
    if (why) return NO(why);
    startRoll(G, net, st, a, f);
    return { ok: true };
  }
  if (a.state !== 'holding') return NO('not-holding');
  const h = net.holdByV.get(a.holdAt);
  const R = net.rwyById.get(h.rwy);
  const k = st.rw[R.id].dir;
  const D = R.dirs[k];
  const rw = st.rw[R.id];
  if (rw.use === 'arr' || rw.use === 'off') return NO('runway-not-for-departures');
  if (h.path === null) return NO('no-entry');
  if (h.entry[k].tora < catOf(a).tod) return NO('runway-too-short');
  const busy = runwayBusy(net, st, R, a);
  if (busy) return NO(busy);
  const fin = protectedNow(G, net, st, R, takeoff ? 30 : 50);
  if (fin) return NO('arrival-close', { by: fin.a.cs, eta: Math.round(fin.eta) });
  if (takeoff) { const why = takeoffCheck(G, net, st, a, f, R, false); if (why) return NO(why); }
  // The path: from the holding point to the runway, then along it the way it takes off.
  const join = h.joins;
  const pos = D.pos.get(join);
  const rsteps = [];
  let acc = 0;
  for (const s0 of D.steps) { const e = net.E.get(s0.e); if (acc >= pos - 0.01) rsteps.push({ ...s0 }); acc += e.len; }
  const iT = stepAt(a, Math.max(0, a.s - a.L - 0.01));
  const i0 = stepAt(a, a.s - 0.01);
  const keep = a.path.slice(iT, i0 + 1);
  const off = a.cum[iT];
  const steps = [...keep, ...h.path.map((x) => ({ ...x })), ...rsteps];
  setPath(a, net, steps, a.s - off, Infinity);
  const zl = h.path.reduce((x, y) => x + net.E.get(y.e).len, 0);
  const base = a.cum[keep.length - 1] + net.E.get(keep[keep.length - 1].e).len;
  a.endS = Math.min(a.pathLen, base + zl + catOf(a).len + 10);
  a.claimS = base;
  pruneClaims(net, st, a);
  a.rwy = R.id; a.dirK = k;
  a.clr[R.id] = 'lineup';
  for (const id of R.dep || []) a.clr[id] = 'via';
  a.rolling = takeoff;
  a.state = 'lineup'; f.state = 'lineup';
  log(st, takeoff ? 'cleared-takeoff' : 'lineup', { cs: a.cs, rwy: D.des });
  return { ok: true };
}

function takeoffCheck(G, net, st, a, f, R, lined) {
  const k = st.rw[R.id].dir;
  const D = R.dirs[k];
  if (lined && a.dirK !== k) return 'runway-changed';
  if (-windOn(D, st.wind).head > G.tailwind) return 'tailwind';
  if (lined) { const busy = runwayBusy(net, st, R, a); if (busy) return busy; }
  if (lined && protectedNow(G, net, st, R, 5)) return 'arrival-close';
  if (f.ctot && st.t < f.ctot - 300) return 'slot-early';
  if (st.winter && (!a.deiced || st.t - a.deiced > G.hot)) return 'needs-deicing';
  return null;
}

function cmdCross(G, net, st, a, f) {
  if (!['taxi', 'taxi-in'].includes(a.state)) return NO('not-taxiing');
  const z = a.blocked?.startsWith('zone:') ? a.blocked.slice(5) : null;
  if (!z) return NO('not-holding-short');
  const R = net.rwyById.get(z);
  if (st.rw[R.id].closed && st.rw[R.id].closed !== true) return NO('runway-closed');
  const off = st.rw[R.id].use === 'off' && !st.rw[R.id].closed;
  if (!off && runwayUsers(net, st, R, a).length) return NO('runway-occupied');
  const fin = off ? null : finals(net, st, R)[0];
  if (fin && fin.eta < protectT(G, st) + 30) return NO('arrival-close', { by: fin.a.cs, eta: Math.round(fin.eta) });
  a.clr[R.id] = 'cross';
  for (const id of R.dep || []) if (a.marks?.[`in:${id}`] !== undefined) a.clr[id] = 'cross';
  log(st, 'cross', { cs: a.cs, rwy: R.id });
  return { ok: true };
}

function cmdRelease(G, net, st, a, f, rwy) {
  if (a.state !== 'stack') return NO('not-in-stack');
  const R = rwy ? net.rwyById.get(rwy) : arrivalRunway(net, st, a);
  if (!R) return NO('no-arrival-runway');
  const rw = st.rw[R.id];
  if (rw.closed) return NO('runway-closed');
  if (rw.use === 'dep' || rw.use === 'off') return NO('runway-not-for-arrivals');
  const k = rw.dir; const D = R.dirs[k];
  if (-windOn(D, st.wind).head > G.tailwind) return NO('tailwind');
  if (R.len - D.thr < catOf(a).ldr) return NO('runway-too-short');
  const g = releaseGap(G, net, st, a, R);
  a.state = 'final'; f.state = 'final';
  a.rwy = R.id; a.dirK = k; a.decided = false;
  a.air = { d: G.final, since: st.t };
  log(st, 'released', { cs: a.cs, rwy: D.des, gap: g.gap === Infinity ? null : g.gap, need: g.need, back: g.back === Infinity ? null : g.back });
  return { ok: true, gap: g.gap, need: g.need, back: g.back, needBack: g.needBack };
}

/** The arrival runway with the fewest arrivals on final (of those open to arrivals). */
export function arrivalRunway(net, st, a) {
  const C = a ? catOf(a) : null;
  const cands = net.runways.filter((R) => { const rw = st.rw[R.id]; return !rw.closed && (rw.use === 'mixed' || rw.use === 'arr') && (!C || R.len - R.dirs[rw.dir].thr >= C.ldr); });
  cands.sort((x, y) => finals(net, st, x).length - finals(net, st, y).length || (st.rw[y.id].use === 'arr') - (st.rw[x.id].use === 'arr'));
  return cands[0] || null;
}
/** The departure runways (open to departures). */
export const departureRunways = (net, st) => net.runways.filter((R) => { const rw = st.rw[R.id]; return !rw.closed && (rw.use === 'mixed' || rw.use === 'dep'); });

// ---------------------------------------------------------------------------------------------
// Low visibility, closures

/** Low-visibility procedures: slower taxiing, wider spacing, the taxiways the day closes. */
export function setLvp(G, net, st, on, day = {}) {
  st.lvp = on;
  if (on) {
    const refs = day.lvpClosed || [];
    for (const ref of refs) closeTaxiway(net, st, ref, true, 'lvp');
  } else {
    for (const [ref, x] of Object.entries(st.closed.refs)) if (x.why === 'lvp') reopenTaxiway(net, st, ref);
  }
}
/** Closes a taxiway by its ref (until a time, or `true`); refuses one that would cut stands off. */
export function closeTaxiway(net, st, ref, until, why = 'works') {
  const ids = [...net.E.values()].filter((e) => e.ref === ref && e.kind !== 'rwy' && e.kind !== 'lead').map((e) => e.id);
  if (!ids.length) return false;
  for (const id of ids) st.closed.e[id] = until;
  st.closed.refs[ref] = { until, why };
  return true;
}
export function reopenTaxiway(net, st, ref) {
  for (const e of net.E.values()) if (e.ref === ref && st.closed.e[e.id] !== undefined) delete st.closed.e[e.id];
  delete st.closed.refs[ref];
}
/** A taxiway that can close without leaving any stand or runway unreachable (random among them). */
export function closableTaxiway(net, st) {
  const refs = [...new Set([...net.E.values()].filter((e) => e.kind === 'twy' && e.ref && !e.zones.length).map((e) => e.ref))].sort();
  const ok = [];
  for (const ref of refs) {
    if (st.closed.refs[ref]) continue;
    const closed = new Set([...net.E.values()].filter((e) => e.ref === ref || st.closed.e[e.id] !== undefined).map((e) => e.id));
    if (reachableAll(net, closed)) ok.push(ref);
  }
  return ok;
}
function reachableAll(net, closed) {
  const start = net.runways[0].ends[0];
  const seen = new Set([start]); const q = [start];
  while (q.length) { const v = q.pop(); for (const eid of net.V.get(v).edges) { if (closed.has(eid)) continue; const e = net.E.get(eid); const u = e.a === v ? e.b : e.a; if (!seen.has(u)) { seen.add(u); q.push(u); } } }
  return net.stands.every((s) => seen.has(s.v)) && net.runways.every((R) => R.ends.every((v) => seen.has(v)));
}

// ---------------------------------------------------------------------------------------------
// Events

function fire(G, net, st, hook, ctx = {}) {
  for (const ev of G.byHook.get(hook) || []) runEvent(G, net, st, ev, ctx);
}

function runEvent(G, net, st, ev, ctx) {
  const e = st.ev[ev.name];
  if (ev.once && e.n > 0) return;
  if (ev.after && !(st.ev[ev.after]?.n > 0)) return;
  for (const s of ev.steps) {
    if (s.t === 'if' && !s.c.every((c) => test(G, net, st, c, ctx))) return;
    if (s.t === 'chance' && !(rand(st) < s.p)) return;
  }
  e.n++;
  for (const s of ev.steps) if (s.t === 'do') effect(G, net, st, s.e, ctx, ev);
}

function quantity(G, net, st, q, ctx) {
  const a = ctx.ac;
  switch (q) {
    case 'time': return st.t;
    case 'elapsed': return (st.t - st.t0) / 60;
    case 'ac.cat': return a?.cat;
    case 'ac.wake': return a ? catOf(a).wake : undefined;
    case 'ac.airline': return a?.airline;
    case 'stack': return st.ac.filter((x) => x.state === 'stack').length;
    case 'ground': return st.ac.filter((x) => ['taxi', 'taxi-in', 'push', 'pushed', 'holding', 'vacated'].includes(x.state)).length;
    case 'score': return st.score.total;
    case 'wind.dir': return st.wind.dir;
    case 'wind.kt': return st.wind.kt;
    case 'lvp': return st.lvp ? 1 : 0;
    case 'airport': return net.id;
    default:
      if (q.startsWith('var.')) return st.vars[q.slice(4)] ?? 0;
      if (q.startsWith('day.')) return st.flags[q.slice(4)] ?? 0;
      if (q.startsWith('ctx.')) return ctx[q.slice(4)] ?? 0;
      if (q.startsWith('stats.')) return st.stats[q.slice(6)] ?? 0;
      return undefined;
  }
}

function test(G, net, st, c, ctx) {
  const a = quantity(G, net, st, c.q, ctx); const b = c.v;
  switch (c.cmp) {
    case 'is': return String(a) === String(b);
    case 'isNot': return String(a) !== String(b);
    case 'atLeast': return Number(a) >= Number(b);
    case 'atMost': return Number(a) <= Number(b);
    case 'greater': return Number(a) > Number(b);
    case 'less': return Number(a) < Number(b);
    default: return false;
  }
}

function effect(G, net, st, e, ctx, ev) {
  switch (e.t) {
    case 'delay':
      for (const f of st.fl) if (f.kind === 'arr' && f.state === 'planned' && (!e.cat || CATEGORIES[f.cat].wake === e.cat || f.cat === e.cat)) { f.delay0 = (f.delay0 || 0) + e.n * 60; f.entryT += e.n * 60; }
      log(st, 'delays', { n: e.n });
      break;
    case 'wind':
      st.wind = e.turn !== undefined ? { dir: (st.wind.dir + e.turn + 360) % 360, kt: e.kt ?? st.wind.kt } : { dir: e.dir, kt: e.kt };
      log(st, 'wind', { dir: st.wind.dir, kt: st.wind.kt });
      break;
    case 'lvp': setLvp(G, net, st, e.on, G.days.find((d) => d.id === st.day) || {}); log(st, e.on ? 'lvp-on' : 'lvp-off', {}); break;
    case 'snow': st.winter = e.on; st.rigs = e.rigs ?? st.rigs ?? 2; break;
    case 'close': {
      if (e.what === 'taxiway') {
        const pool = e.which === 'random' ? closableTaxiway(net, st) : [e.which];
        if (!pool.length) break;
        const ref = pool[randInt(st, pool.length)];
        if (closeTaxiway(net, st, ref, st.t + e.mins * 60, 'works')) log(st, 'taxiway-closed', { ref, mins: e.mins });
      } else {
        const R = e.which === 'active' || e.which === 'random' ? (departureRunways(net, st)[0] || net.runways[0]) : net.rwyById.get(e.which);
        if (!R) break;
        st.rw[R.id].closed = st.t + e.mins * 60;
        st.rw[R.id].inspect = { t0: st.t, kind: e.why || 'inspection' };
        // Arrivals on final to it go around.
        for (const x of finals(net, st, R)) goAround(G, net, st, x.a, flOf(st, x.a.fl), 'runway-closed');
        log(st, 'runway-closed', { rwy: R.id, mins: e.mins, why: e.why || 'inspection' });
      }
      break;
    }
    case 'emergency': {
      // The next arrival not yet released declares an emergency: a priority landing.
      const pool = st.fl.filter((f) => f.kind === 'arr' && (f.state === 'planned' || f.state === 'stack')).sort((a, b) => (a.entryT ?? 0) - (b.entryT ?? 0));
      const f = pool[0];
      if (!f) break;
      f.emerg = true; f.declared = st.t;
      if (f.state === 'planned') { f.delay0 = (f.delay0 || 0) - Math.max(0, f.entryT - st.t); f.entryT = st.t; }
      const a = f.ac ? acOf(st, f.ac) : null;
      if (a) a.prio = 2;
      st.stats.emergencies++;
      log(st, 'emergency', { cs: f.cs });
      break;
    }
    case 'speed': st.mods.speed = e.f; break;
    case 'slots': {
      const pool = st.fl.filter((f) => f.kind === 'dep' && !f.ctot && f.std > st.t + 600);
      for (const f of pool) if (rand(st) < e.share) f.ctot = f.std + 60 * (e.min + randInt(st, Math.max(1, e.max - e.min)));
      log(st, 'slots', { n: pool.filter((f) => f.ctot).length });
      break;
    }
    case 'cancel': {
      const pool = st.fl.filter((f) => f.state === 'planned' && (!e.kind || f.kind === e.kind));
      const n = Math.round(pool.length * (e.share ?? 0));
      for (let i = 0; i < n && pool.length; i++) { const f = pool.splice(randInt(st, pool.length), 1)[0]; f.state = 'cancelled'; }
      break;
    }
    case 'message': log(st, `msg.${e.key}`, { arg: e.arg, ev: ev.name }); break;
    case 'score': addScore(G, st, e.why, e.n); break;
    case 'var': st.vars[e.name] = e.op === 'set' ? e.n : (st.vars[e.name] || 0) + e.n; break;
    case 'end': if (!st.end) finish(G, net, st); break;
    default: break;
  }
}

// ---------------------------------------------------------------------------------------------
// Saves and replays

export function save(st) {
  return { game: st.game, v: st.v, airport: st.airport, day: st.day, seed: st.seed, t: st.t, cmds: st.cmds.slice() };
}

/** Replays a save: the same shift, the same commands at the same seconds. */
export function load(G, net, data, opts) {
  const st = newShift(G, net, { ...opts, seed: data.seed });
  for (const { t, c } of data.cmds) {
    if (t > st.t) run(G, net, st, t - st.t);
    command(G, net, st, c);
  }
  if (data.t > st.t) run(G, net, st, data.t - st.t);
  return st;
}

export { GAP, r2 };
