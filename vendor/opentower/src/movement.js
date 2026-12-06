// Aircraft on the ground: where they are, what they hold, how they move. The airport's
// counterpart of an interlocking and a train's run, in one second steps.
//
// An aircraft on the ground has a path (steps along edges, {e, d}) with the distance of each step's
// start (`cum`), and its leading point at `s` metres along it: the nose, or the tail while it is
// pushed back (`rev`). Its body is the `L` metres behind the leading point. It may move up to its
// route's end (`endS`) and only onto what it has reserved (`claimS`): it reserves the next block
// and the junction it starts from together, when no other aircraft holds them or a block in
// conflict with them, and when it is cleared for every runway zone the block is in. What lies
// wholly behind its tail is released.
//
// Stopping short: at a block it could not reserve, its nose stays `gap` metres back (30 m: the
// aircraft ahead's tail, or the junction's other traffic); at a holding point it stops on the line.
import { turnAt, stepEnd, stepStart, stepPoint } from './network.js';
import { TAXI, turnSpeed } from './aircraft.js';

export const GAP = 30;

/** Puts a path on an aircraft (keeping what it holds): leading point at `s`. */
export function setPath(a, net, steps, s, endS) {
  a.path = steps; a.cum = [];
  let c = 0;
  for (const st of steps) { a.cum.push(c); c += net.E.get(st.e).len; }
  a.pathLen = c;
  a.off = 0;
  a.s = s;
  a.endS = Math.min(endS ?? c, c);
  a.claimS = Math.max(a.s, a.claimS ?? 0);
}

/** The index of the step holding distance `x` along the path. */
export function stepAt(a, x) {
  let lo = 0; let hi = a.path.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a.cum[m] <= x) lo = m; else hi = m - 1; }
  return lo;
}

/** The position (point and direction of travel) at `x` metres along an aircraft's path. */
export function pointAt(net, a, x) {
  const xs = Math.max(0, Math.min(a.pathLen, x));
  const i = stepAt(a, xs);
  return stepPoint(net, a.path[i], xs - a.cum[i]);
}

/** Who holds an edge or a vertex. */
export const holderE = (st, eid) => st.claims.e[eid] ?? null;
export const holderV = (st, vid) => st.claims.v[vid] ?? null;

/**
 * Can aircraft `a` reserve step `i` of its path (its edge, and the junction it starts from)?
 * Returns null when it can, or the reason it cannot: 'held' (another aircraft), 'conflict',
 * 'closed', 'zone:<runway>' (no clearance for that runway).
 */
export function claimable(net, st, a, i) {
  const step = a.path[i];
  const e = net.E.get(step.e);
  const h = holderE(st, e.id);
  if (h !== null && h !== a.id) return 'held';
  if (st.closed.e[e.id] && !(a.clr && a.clr.closedOk)) return 'closed';
  for (const z of e.zones) if (!a.clr?.[z]) return `zone:${z}`;
  if (e.kind === 'rwy' && e.rwy && !a.clr?.[e.rwy]) return `zone:${e.rwy}`;
  const v0 = stepStart(net, step);
  if (net.V.get(v0).junction) { const hv = holderV(st, v0); if (hv !== null && hv !== a.id) return 'held'; }
  // A block in conflict with one another holds: unless that one is itself waiting for this
  // aircraft (each would wait for ever; one passes the other, slowly, wingtips watched).
  for (const c of e.conflicts) { const hc = holderE(st, c); if (hc !== null && hc !== a.id && waitingOn(net, st, hc) !== a.id) return 'conflict'; }
  return null;
}

/** Whom an aircraft (by id) is waiting for: the holder of the block it could not reserve. */
function waitingOn(net, st, id) {
  const b = st.ac.find((x) => x.id === id);
  if (!b || !b.blocked || b.blocked.startsWith('zone:') || !b.path?.length || b.v > 0.3) return null;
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

function take(net, st, a, i) {
  const step = a.path[i];
  st.claims.e[step.e] = a.id;
  const v0 = stepStart(net, step);
  if (net.V.get(v0).junction) st.claims.v[v0] = a.id;
}

/** Reserves, by force, everything under an aircraft's body (when it appears: at a stand, on landing). */
export function claimBody(net, st, a, opts = {}) {
  const tail = opts.parked ? a.s - 1 : a.s - a.L;
  for (let i = 0; i < a.path.length; i++) {
    const s0 = a.cum[i]; const s1 = s0 + net.E.get(a.path[i].e).len;
    if (s1 < tail - 0.01 || s0 > a.s + 0.01) continue;
    st.claims.e[a.path[i].e] = a.id;
    const v1 = stepEnd(net, a.path[i]);
    if (opts.parked) continue;
    if (s1 <= a.s && net.V.get(v1).junction) st.claims.v[v1] = a.id;
    const v0 = stepStart(net, a.path[i]);
    if (s0 >= tail && net.V.get(v0).junction) st.claims.v[v0] = a.id;
  }
  a.claimS = Math.max(a.claimS ?? 0, a.cum[stepAt(a, a.s)] + net.E.get(a.path[stepAt(a, a.s)].e).len);
}

/** Lets go of whatever an aircraft holds that is not on its path any more (after a new route). */
export function pruneClaims(net, st, a) {
  const es = new Set(a.path.map((x) => x.e));
  const vs = new Set(a.path.flatMap((x) => [stepStart(net, x), stepEnd(net, x)]));
  for (const k of Object.keys(st.claims.e)) if (st.claims.e[k] === a.id && !es.has(Number(k))) delete st.claims.e[k];
  for (const k of Object.keys(st.claims.v)) if (st.claims.v[k] === a.id && !vs.has(Number(k))) delete st.claims.v[k];
}

/** Lets go of everything an aircraft holds. */
export function releaseAll(st, a) {
  for (const k of Object.keys(st.claims.e)) if (st.claims.e[k] === a.id) delete st.claims.e[k];
  for (const k of Object.keys(st.claims.v)) if (st.claims.v[k] === a.id) delete st.claims.v[k];
}

/** Releases what lies wholly behind the tail (with a few metres to spare), and forgets old steps. */
export function releaseBehind(net, st, a) {
  const tail = a.s - a.L - 6;
  let drop = 0;
  for (let i = 0; i < a.path.length; i++) {
    const len = net.E.get(a.path[i].e).len;
    if (a.cum[i] + len > tail) break;
    const eid = a.path[i].e;
    // The same edge further on in the path (a loop) stays held.
    if (!a.path.slice(i + 1).some((x) => x.e === eid) && st.claims.e[eid] === a.id) delete st.claims.e[eid];
    const v1 = stepEnd(net, a.path[i]);
    if (st.claims.v[v1] === a.id && !a.path.slice(i + 1).some((x) => stepStart(net, x) === v1 && a.cum[a.path.indexOf(x)] > tail)) delete st.claims.v[v1];
    const v0 = stepStart(net, a.path[i]);
    if (st.claims.v[v0] === a.id) delete st.claims.v[v0];
    drop = i + 1;
  }
  // Forget steps well behind, keeping one.
  if (drop > 2) {
    const k = drop - 1;
    const off = a.cum[k];
    a.path = a.path.slice(k); a.cum = a.cum.slice(k).map((c) => c - off);
    a.s -= off; a.endS -= off; a.claimS -= off; a.pathLen -= off; a.off = (a.off || 0) + off;
    if (a.marks) for (const m of Object.keys(a.marks)) a.marks[m] -= off;
  }
}

/** Extends what an aircraft holds ahead, up to `need` metres along its path. Returns the reason it stopped short, or null. */
export function extendClaims(net, st, a, need) {
  const lim = Math.min(need, a.endS + 0.01);
  let why = null;
  while (a.claimS < lim) {
    const i = stepAt(a, a.claimS + 0.001);
    if (a.cum[i] + net.E.get(a.path[i].e).len <= a.claimS + 0.001 && i === a.path.length - 1) break;
    const r = claimable(net, st, a, i);
    if (r) { why = r; break; }
    take(net, st, a, i);
    a.claimS = a.cum[i] + net.E.get(a.path[i].e).len;
  }
  a.blocked = why;
  return why;
}

/**
 * The furthest point the leading point may reach: the route's end, or short of the first block it
 * could not reserve (on the holding line for a runway zone, `GAP` metres short otherwise).
 */
export function authority(a) {
  if (a.claimS >= a.endS - 0.01) return a.endS;
  const m = a.blocked?.startsWith('zone:') ? 1 : GAP;
  return Math.max(a.s, Math.min(a.endS, a.claimS - m));
}

/**
 * One second of motion on the ground. `opts`: { vmax (cap), acc, brake, speedK (a factor on taxi
 * speeds: fog, snow) }. Returns { moved, arrived (reached endS) }.
 */
export function step(net, st, a, opts = {}) {
  const brake = opts.brake ?? TAXI.brake; const acc = opts.acc ?? TAXI.acc;
  const k = opts.speedK ?? 1;
  const look = a.v * a.v / (2 * brake) + 60;
  extendClaims(net, st, a, a.s + look);
  const auth = authority(a);
  // The speed allowed: each edge's limit and each turn ahead, reachable braking from here.
  const i0 = stepAt(a, a.s);
  let target = (opts.vmax ?? Infinity);
  if (!opts.noEdgeLimit) target = Math.min(target, net.E.get(a.path[i0].e).vmax * k);
  if (a.rev) target = Math.min(target, TAXI.push);
  for (let i = i0; i < a.path.length - 1 && a.cum[i + 1] < a.s + look + 40; i++) {
    const dx = Math.max(0, a.cum[i + 1] - a.s);
    let lim = opts.noEdgeLimit ? Infinity : net.E.get(a.path[i + 1].e).vmax * k;
    if (!a.rev && !opts.noTurns) lim = Math.min(lim, turnSpeed(turnAt(net, a.path[i], a.path[i + 1]), opts.cat));
    target = Math.min(target, Math.sqrt(lim * lim + 2 * brake * dx));
  }
  const toStop = Math.max(0, auth - a.s);
  target = Math.min(target, Math.sqrt(2 * brake * toStop));
  if (toStop < 0.3) target = 0;
  const v0 = a.v;
  let v1 = v0 < target ? Math.min(target, v0 + acc) : Math.max(target, v0 - Math.max(brake, Math.min(TAXI.hard, v0 - target)));
  if (v1 < 0.05 && target === 0) v1 = 0;
  let ds = (v0 + v1) / 2;
  if (a.s + ds > auth) ds = Math.max(0, auth - a.s);
  a.s += ds; a.v = v1;
  if (a.s >= auth - 0.05 && auth - a.s < 0.3 && target === 0) a.v = 0;
  releaseBehind(net, st, a);
  return { moved: ds > 0.01, arrived: a.s >= a.endS - 0.3 && a.v === 0 };
}

/** The edges under an aircraft's body (with the leading point's step). */
export function bodyEdges(net, a) {
  const out = [];
  const tail = a.s - a.L;
  for (let i = 0; i < a.path.length; i++) {
    const s0 = a.cum[i]; const s1 = s0 + net.E.get(a.path[i].e).len;
    if (s1 < tail || s0 > a.s) continue;
    out.push(a.path[i].e);
  }
  return out;
}
