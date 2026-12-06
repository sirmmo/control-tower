// The controller bot: a decent, plain controller for the positions it is given (the player's
// autopilot, the simulator, the tests). It sees what the player sees and gives the commands a
// player could; the engine checks them the same way.
//
//   decide(G, net, st, { ground, tower, approach }) -> [commands]
//
// Approach: releases the stack to final in order (an emergency first), spaced by the wake
//   minimum and a little more, and more again on a mixed runway with departures waiting.
// Tower: clears arrivals to land; takes departures off when the runway is free, the wake time
//   behind the last one has passed and no arrival is close; lets aircraft cross.
// Ground: gives arrivals a stand, taxies them in once clear of the runway; de-ices, pushes back
//   and taxies departures to the runway's full-length holding point (by the slot, if any); sends
//   aircraft stuck behind a block another way.
import { CATEGORIES, departureGap } from './aircraft.js';
import { findPath, stepEnd, windOn, pathLen } from './network.js';
import {
  acOf, flOf, standFor, pushPlan, planTaxi, runwayBusy, protectedNow, releaseGap, arrivalRunway, departureRunways, finals, applyCommand, activeDir, taxiForbid,
  waitsFor, standFree, areaOk, runwayUsers,
} from './sim.js';
import { stepAt, pointAt } from './movement.js';
import { fits } from './aircraft.js';

const xPos = (net, a) => pointAt(net, a, a.s).p;

export function decide(G, net, st, pos = { ground: true, tower: true, approach: true }) {
  const out = [];
  const later = (a) => a.botNext !== undefined && st.t < a.botNext;
  st.later = later;
  if (pos.approach) approach(G, net, st, out);
  if (pos.tower) tower(G, net, st, out);
  if (pos.ground) ground(G, net, st, out);
  return out;
}

const cat = (a) => CATEGORIES[a.cat];

// ---------------------------------------------------------------------------------------------

function approach(G, net, st, out) {
  // Runways turned round for the wind first (once nothing is on final for them).
  windCheck(G, net, st, out);
  const stack = st.ac.filter((a) => a.state === 'stack').sort((x, y) => y.prio - x.prio || x.air.since - y.air.since || (x.id < y.id ? -1 : 1));
  if (!stack.length) return;
  // The first that has (or can have) a stand to go to; one with none waits, up to 20 minutes.
  const a = stack.find((x) => x.to || x.prio >= 2 || x.stackT > 1200 || standFor(G, net, st, flOf(st, x.fl), { self: x.id })) || null;
  if (!a) return;
  const R = arrivalRunway(net, st, a);
  if (!R) return;
  if (st.rw[R.id].closed) return;
  const D = activeDir(net, st, R);
  if (-windOn(D, st.wind).head > G.tailwind) return;
  const g = releaseGap(G, net, st, a, R);
  let need = g.need + 12;
  // A mixed runway with departures queued: room for one between arrivals.
  if (st.rw[R.id].use === 'mixed') {
    const deps = st.ac.filter((x) => (x.state === 'holding' || x.state === 'lined' || x.state === 'lineup') && x.rwy === R.id).length
      + st.ac.filter((x) => x.state === 'taxi' && x.dest !== undefined && net.holdByV.get(x.dest)?.rwy === R.id).length;
    if (deps > 0 && a.prio < 2) need = Math.max(need, G.mixedGap ?? 150);
    if (deps > 3 && a.prio < 2 && a.stackT < 600) need = Math.max(need, (G.mixedGap ?? 150) + 40);
  }
  const backOk = g.back >= g.needBack + 12;
  if ((g.gap >= need && backOk) || (a.prio >= 2 && g.gap >= g.need && g.back >= g.needBack)) out.push({ t: 'release', id: a.id, rwy: R.id });
}

function windCheck(G, net, st, out) {
  for (const R of net.runways) {
    const rw = st.rw[R.id];
    const tail = -windOn(R.dirs[rw.dir], st.wind).head;
    const other = -windOn(R.dirs[1 - rw.dir], st.wind).head;
    if (tail > G.tailwind && other < tail && !finals(net, st, R).length && !runwayBusy(net, st, R)) out.push({ t: 'rwydir', rwy: R.id, dir: 1 - rw.dir });
  }
}

// ---------------------------------------------------------------------------------------------

function tower(G, net, st, out) {
  // Landing clearances, once on final.
  for (const a of st.ac) if (a.state === 'final' && !a.clr[a.rwy] && a.air.d / cat(a).vapp < 150) out.push({ t: 'land', id: a.id });
  // Take-offs: per runway, the first in the queue that may go.
  for (const R of departureRunways(net, st)) {
    if (runwayBusy(net, st, R)) {
      // Only an aircraft already lined up may go now.
      const lined = st.ac.find((a) => a.state === 'lined' && a.rwy === R.id);
      if (lined && mayGo(G, net, st, lined, R, true)) out.push({ t: 'takeoff', id: lined.id });
      continue;
    }
    const q = st.ac.filter((a) => a.state === 'holding' && a.rwy === R.id).sort((x, y) => (x.holdSince ?? 0) - (y.holdSince ?? 0));
    for (const a of q) a.holdSince = a.holdSince ?? st.t;
    const ready = q.filter((a) => mayGo(G, net, st, a, R, false));
    // Slot first, then who came first.
    ready.sort((x, y) => (flOf(st, x.fl).ctot ?? Infinity) - (flOf(st, y.fl).ctot ?? Infinity) || x.holdSince - y.holdSince);
    if (ready.length) out.push({ t: 'takeoff', id: ready[0].id });
  }
  // Crossings.
  for (const a of st.ac) {
    if (!['taxi', 'taxi-in'].includes(a.state) || !a.blocked?.startsWith('zone:') || a.v > 0.5 || st.later(a)) continue;
    const R = net.rwyById.get(a.blocked.slice(5));
    if (!R || (st.rw[R.id].closed && st.rw[R.id].closed !== true)) continue;
    if (st.rw[R.id].use === 'off') { out.push({ t: 'cross', id: a.id }); continue; }
    if (runwayUsers(net, st, R, a).length) continue;
    const fin = finals(net, st, R)[0];
    if (fin && fin.eta < G.protect * (st.lvp ? 1.6 : 1) + 40) continue;
    // Not in front of a departure that is about to roll.
    out.push({ t: 'cross', id: a.id });
  }
}

function mayGo(G, net, st, a, R, lined) {
  const f = flOf(st, a.fl);
  const C = cat(a);
  const rw = st.rw[R.id];
  const D = R.dirs[rw.dir];
  if (-windOn(D, st.wind).head > G.tailwind) return false;
  if (rw.lastRoll && st.t - rw.lastRoll.t < departureGap(CATEGORIES[rw.lastRoll.cat], C, G.depBase) + 4) return false;
  if (protectedNow(G, net, st, R, lined ? 10 : 50)) return false;
  if (f.ctot && st.t < f.ctot - 300) return false;
  if (st.winter && (!a.deiced || st.t - a.deiced > G.hot)) return false;
  if (!lined) {
    const h = net.holdByV.get(a.holdAt);
    if (!h || h.entry[rw.dir].tora < C.tod) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------

function ground(G, net, st, out) {
  let pushes = 0;
  // Stands for arrivals on their way (one each, none given twice in one look).
  const taken = [];
  for (const a of st.ac) {
    const f = a.fl ? flOf(st, a.fl) : null;
    if (!f || f.kind !== 'arr') continue;
    if (!['stack', 'final', 'landing', 'vacating', 'vacated', 'goaround', 'circuit', 'taxi-in'].includes(a.state)) continue;
    const stale = a.to && ((a.state === 'vacated' && !standFree(net, st, net.standByRef.get(a.to), a.id) && (a.waitT || 0) > 120) || (a.state === 'taxi-in' && (a.stopT || 0) > 180));
    if (a.to && !stale) continue;
    const s = standFor(G, net, st, f, { self: a.id, exclude: [...taken, ...(a.to ? [a.to] : [])] });
    if (s) {
      taken.push(s.ref);
      out.push({ t: 'stand', id: a.id, ref: s.ref });
      // Already on its way: there instead, now.
      if (a.state === 'taxi-in') { out.push({ t: 'taxi', id: a.id, stand: s.ref }); a.stopT = 0; }
    }
  }
  // Arrivals leaving the runway (or clear of it): taxi in, once their stand is free.
  for (const a of st.ac) {
    if (!['vacated', 'vacating', 'landing'].includes(a.state) || !a.to || a.pendingTaxi || st.later(a) || !standFree(net, st, net.standByRef.get(a.to), a.id)) continue;
    if (a.state === 'landing' && a.v > 30) continue;
    out.push({ t: 'taxi', id: a.id, stand: a.to });
  }
  // Departures: de-ice, push and taxi.
  const queued = (R) => st.ac.filter((x) => ['taxi', 'holding', 'lineup', 'lined', 'push', 'pushed'].includes(x.state) && x.depRwy === R.id).length;
  const ready = st.ac.filter((a) => a.state === 'ready' && !a.wait && !st.later(a)).sort((x, y) => (x.readyT ?? 0) - (y.readyT ?? 0));
  for (const a of ready) {
    if (pushes >= 2) break;
    const f = flOf(st, a.fl);
    if (st.winter && (!a.deiced || st.t - a.deiced > G.hot - 900) && !a.deicing) { out.push({ t: 'deice', id: a.id }); continue; }
    if (a.deicing) continue;
    // Hold departures for their connections (a few minutes at most).
    if (f.conn?.length && st.t < f.std + 8 * 60 && f.conn.some((c) => { const x = flOf(st, c.from); return x && x.state !== 'cancelled' && x.onBlock === undefined && (x.sta + (x.delay0 || 0)) < f.std + 10 * 60; })) continue;
    if (a.planAt && st.t < a.planAt) continue;
    const plan = departurePlan(G, net, st, a);
    if (!plan) { a.planAt = st.t + 20; continue; }
    if (queued(plan.R) >= (G.botQueue ?? 5)) { a.planAt = st.t + 12; continue; }
    // The slot: leave the stand so as to reach the runway near it.
    if (f.ctot) { const taxi = plan.len / 8 + 240; if (st.t < f.ctot - taxi - 360) continue; }
    a.depRwy = plan.R.id;
    out.push({ t: 'push', id: a.id, then: { to: plan.hold } });
    pushes++;
  }
  // Aircraft in someone's way that cannot go where they should: anywhere out of the way.
  for (const x of st.ac) {
    if (!['vacated', 'pushed'].includes(x.state) || (x.stuckT = (x.stuckT || 0) + (G.botEvery || 4)) < 40) continue;
    if (!st.ac.some((y) => y !== x && waitsFor(net, st, y) === x.id)) continue;
    const f = flOf(st, x.fl);
    if (f.kind === 'arr') {
      const C = cat(x);
      const cands = net.stands.filter((s) => s.ref !== x.to && fits(C.code, s.code) && standFree(net, st, s, x.id) && areaOk(s, f));
      cands.sort((p, q) => Math.hypot(p.x - xPos(net, x)[0], p.y - xPos(net, x)[1]) - Math.hypot(q.x - xPos(net, x)[0], q.y - xPos(net, x)[1]));
      for (const s of cands.slice(0, 8)) {
        const plan = planTaxi(G, net, st, x, s.v, { stand: s });
        if (plan.steps) { out.push({ t: 'taxi', id: x.id, stand: s.ref }); x.stuckT = 0; break; }
      }
    } else {
      const plan = departurePlan(G, net, st, x, true);
      if (plan) { out.push({ t: 'taxi', id: x.id, to: plan.hold }); x.stuckT = 0; }
    }
  }
  // Pushed aircraft with no route yet; aircraft held up for long: another way.
  for (const a of st.ac) {
    if (st.later(a)) continue;
    if (a.state === 'pushed' && !a.pendingTaxi) {
      const plan = departurePlan(G, net, st, a);
      if (plan) { a.depRwy = plan.R.id; out.push({ t: 'taxi', id: a.id, to: plan.hold }); }
      continue;
    }
    if (a.state === 'holding') {
      // A runway turned round, or closed, under it: to a holding point it can take off from.
      const h = net.holdByV.get(a.holdAt);
      const R = net.rwyById.get(h.rwy);
      const rw = st.rw[R.id];
      if (h.entry[rw.dir].tora < cat(a).tod || rw.use === 'arr' || rw.use === 'off' || rw.closed === true) {
        const plan = departurePlan(G, net, st, a);
        if (plan && plan.hold !== h.v) { a.depRwy = plan.R.id; out.push({ t: 'taxi', id: a.id, to: plan.hold }); }
      }
      continue;
    }
    if ((a.state === 'taxi' || a.state === 'taxi-in') && (a.stopT || 0) > 90 && (a.stopT % 30 === 0 || a.stopT % 30 === 1 || a.stopT % 30 === 2 || a.stopT % 30 === 3) && a.blocked && !a.blocked.startsWith('zone:')) {
      if (a.state === 'taxi-in') out.push({ t: 'taxi', id: a.id, stand: a.to, avoid: true });
      else if (a.dest !== undefined) out.push({ t: 'taxi', id: a.id, to: a.dest, avoid: true });
    }
  }
}

/** Where a departure should go: the runway, its holding point, the route's length, and which way to face after the push. */
export function departurePlan(G, net, st, a, anyHold = false) {
  const C = cat(a);
  const rs = departureRunways(net, st).filter((R) => R.len >= C.tod && -windOn(activeDir(net, st, R), st.wind).head <= G.tailwind + 5);
  if (!rs.length) return null;
  // The start: the stand's lead-in (as if pushed), or where the aircraft is.
  let from; let face = null;
  if (a.state === 'ready') {
    const s = net.standByRef.get(a.stand);
    if (!s) return null;
    const last = s.leadSteps[0];
    from = { e: last.e, d: -last.d };   // arriving at the entry junction, tail first: any way out
  } else {
    const i0 = stepAt(a, Math.max(0, a.s - 0.01));
    from = a.path[i0];
  }
  let best = null;
  const forbid = taxiForbid(net, st, a);
  const closed = new Set(Object.keys(st.closed.e).map(Number));
  for (const R of rs) {
    const k = st.rw[R.id].dir;
    const full = net.holds.filter((h) => h.rwy === R.id && h.entry && h.entry[k].tora >= (anyHold ? C.tod : Math.max(C.tod, R.len * 0.72)));
    const pool = full.length ? full : net.holds.filter((h) => h.rwy === R.id && h.entry && h.entry[k].tora >= C.tod);
    if (!pool.length) continue;
    // One search to the nearest of them.
    const steps = findPath(net, from, pool.map((h) => h.v), { closed, allowRwy: false, forbid: (e, d) => e.zones.includes(R.id) || forbid(e, d) });
    if (!steps) continue;
    const hv = stepEnd(net, steps[steps.length - 1] || from);
    const len = pathLen(net, steps);
    const load = st.ac.filter((x) => x.depRwy === R.id && ['taxi', 'holding', 'lined', 'lineup'].includes(x.state)).length * 250;
    const k2 = len + load;
    if (!best || k2 < best.k) best = { k: k2, len, hold: hv, R, steps };
  }
  if (!best) return null;
  if (a.state === 'ready') face = best.steps[0]?.e ?? null;
  return { ...best, face };
}

export { stepEnd };
