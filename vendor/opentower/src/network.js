// An airport bundle at run time: the graph with its blocks and conflicts, the runways in both
// directions with their exits and entries, the stands, and the pathfinder taxi routes come from.
//
// Blocks are the bundle's edges (taxi ways are cut at 220 m at most, so aircraft can follow one
// another); junctions are the vertices where three ways or more meet. An aircraft reserves the
// blocks and junctions ahead of it before it moves onto them (sim.js): two aircraft never hold
// the same block or junction, nor two blocks in conflict, the pairs whose centrelines come closer
// than a wingspan's clearance without meeting at a junction (a fillet, a parallel taxilane).
//
// The runway's zone (the edges between it and its holding points, the bundle's `z`) is entered
// only with a clearance for that runway: line up, take off, land, cross.
import { length, along, dist, bearing, angleDiff, nearestOnSegment } from './geo.js';
import { TAXI } from './aircraft.js';

export const DEFAULT_NET = { conflict: 22, rwyPenalty: 4, crossPenalty: 900, turnMax: 125 };

export function makeNetwork(bundle, opts = {}) {
  const o = { ...DEFAULT_NET, ...opts };
  const V = new Map(); const E = new Map();
  bundle.V.forEach(([x, y], id) => V.set(id, { id, x, y, edges: [], hold: null, stand: null }));
  bundle.E.forEach((e, id) => {
    const pts = []; for (let i = 0; i + 1 < e.p.length; i += 2) pts.push([e.p[i], e.p[i + 1]]);
    const len = Math.max(0.5, length(pts));
    const x = { id, a: e.a, b: e.b, pts, len, kind: e.k, ref: e.r || '', rwy: e.rw || null, zones: e.z || [], vmax: TAXI[e.k] ?? TAXI.twy, conflicts: [], width: e.w || null };
    E.set(id, x);
    V.get(e.a).edges.push(id); V.get(e.b).edges.push(id);
  });
  for (const v of V.values()) v.junction = v.edges.length >= 3;
  for (const h of bundle.holds) { const v = V.get(h.v); if (v) { v.hold = h.r; v.holdOsm = h.osm; v.holdRef = h.ref; } }
  const net = { bundle, id: bundle.id, V, E, o };

  // Directions of an edge at each end (unit vectors pointing into the edge).
  for (const e of E.values()) {
    const span = Math.min(12, e.len / 2);
    const a = along(e.pts, span).p; const b = along(e.pts, e.len - span).p;
    const u = (p, q) => { const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; };
    e.outA = u(e.pts[0], a);                      // leaving a, into the edge
    e.outB = u(e.pts[e.pts.length - 1], b);      // leaving b, into the edge
  }

  // Conflicts: blocks whose centrelines pass closer than o.conflict metres without a shared vertex.
  {
    const CELL = 50; const grid = new Map();
    for (const e of E.values()) {
      if (e.kind === 'rwy') continue;
      const seen = new Set();
      for (const [x, y] of densePts(e.pts, 10)) { const k = `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`; if (seen.has(k)) continue; seen.add(k); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(e.id); }
    }
    const viaShort = (a, b) => [a.a, a.b].some((v) => V.get(v).edges.some((gid) => { const g = E.get(gid); if (gid === a.id || g.len > 70) return false; const w = g.a === v ? g.b : g.a; return w === b.a || w === b.b; }));
    const pairs = new Set();
    for (const ids of grid.values()) {
      for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
        const a = Math.min(ids[i], ids[j]); const b = Math.max(ids[i], ids[j]);
        if (a === b) continue;
        pairs.add(a * 1e6 + b);
      }
    }
    // Also the neighbouring cells.
    for (const [k, ids] of grid) {
      const [cx, cy] = k.split(',').map(Number);
      for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
        for (const f of grid.get(`${cx + dx},${cy + dy}`) || []) for (const e of ids) { const a = Math.min(e, f); const b = Math.max(e, f); if (a !== b) pairs.add(a * 1e6 + b); }
      }
    }
    for (const key of pairs) {
      const a = E.get(Math.floor(key / 1e6)); const b = E.get(key % 1e6);
      if (a.a === b.a || a.a === b.b || a.b === b.a || a.b === b.b) continue;
      // Lead-ins take no part: a parked aircraft sits at the stand's end of its lead-in.
      if (a.kind === 'lead' || b.kind === 'lead') continue;
      // Blocks that meet through a short block between them are one junction's area.
      if (viaShort(a, b) || viaShort(b, a)) continue;
      if (minDist(a.pts, b.pts) < o.conflict) { a.conflicts.push(b.id); b.conflicts.push(a.id); }
    }
  }

  // Runways, in both directions.
  net.runways = bundle.runways.map((R0, ri) => {
    const R = { ...R0, i: ri, zoneEdges: [...E.values()].filter((e) => e.zones.includes(R0.id)).map((e) => e.id) };
    const chainSteps = [];
    let at = R.ends[0];
    for (const id of R.chain) { const e = E.get(id); const d = e.a === at ? 1 : -1; chainSteps.push({ e: id, d }); at = d === 1 ? e.b : e.a; }
    const a = V.get(R.ends[0]); const b = V.get(R.ends[1]);
    R.p0 = [a.x, a.y]; R.p1 = [b.x, b.y];
    R.u = [(b.x - a.x) / R.len, (b.y - a.y) / R.len];
    R.dirs = [0, 1].map((k) => {
      const steps = k === 0 ? chainSteps.map((s) => ({ ...s })) : [...chainSteps].reverse().map((s) => ({ e: s.e, d: -s.d }));
      const thrEnd = k === 0 ? R.p0 : R.p1;
      const u = k === 0 ? R.u : [-R.u[0], -R.u[1]];
      // Distance along the runway (from this direction's end) of each runway vertex.
      const pos = new Map(); let s = 0; let v = R.ends[k];
      pos.set(v, 0);
      for (const st of steps) { const e = E.get(st.e); s += e.len; v = st.d === 1 ? e.b : e.a; pos.set(v, s); }
      const D = { k, des: R.des[k], hdg: R.hdg[k], thr: R.thr[k], end: R.ends[k], far: R.ends[1 - k], p: thrEnd, u, steps, pos };
      // Exits for a landing this way: the taxi ways leaving the runway ahead, not turning back
      // more than 120 degrees; rapid exits (an angle of 50 degrees or less) at speed.
      D.exits = [];
      for (const [vid, d] of pos) {
        if (d < R.thr[k] + 450) continue;
        for (const eid of V.get(vid).edges) {
          const e = E.get(eid);
          if (e.kind === 'rwy') continue;
          // The exit's direction over its first 80 metres (a fillet starts along the runway).
          const far = along(e.a === vid ? e.pts : [...e.pts].reverse(), Math.min(80, e.len)).p;
          const vv = V.get(vid); const l = Math.hypot(far[0] - vv.x, far[1] - vv.y) || 1;
          const out = [(far[0] - vv.x) / l, (far[1] - vv.y) / l];
          const ang = Math.acos(Math.max(-1, Math.min(1, out[0] * u[0] + out[1] * u[1]))) * 180 / Math.PI;
          if (ang > 120) continue;
          D.exits.push({ v: vid, e: eid, at: d, angle: Math.round(ang), rapid: ang <= 50, ref: e.ref });
        }
      }
      D.exits.sort((x, y) => x.at - y.at);
      return D;
    });
    return R;
  });
  net.rwyById = new Map(net.runways.map((R) => [R.id, R]));
  // Runways that cross (or come within each other's zones) depend on each other.
  for (const R of net.runways) R.dep = net.runways.filter((S) => S !== R && (S.zoneEdges.some((id) => E.get(id).zones.includes(R.id) && E.get(id).kind === 'rwy') || R.zoneEdges.some((id) => E.get(id).kind === 'rwy' && E.get(id).rwy === S.id))).map((S) => S.id);

  // Holding points: which runway, their inner (zone) edge, and for departures, the way in.
  net.holds = [];
  for (const v of V.values()) {
    if (v.hold === null) continue;
    const R = net.rwyById.get(v.hold);
    if (!R) { v.hold = null; continue; }
    const inner = v.edges.filter((id) => E.get(id).zones.includes(R.id));
    const outer = v.edges.filter((id) => !E.get(id).zones.includes(R.id));
    if (!inner.length || !outer.length) { v.hold = null; continue; }
    // The way from the hold to the runway inside the zone (BFS), and where it meets the runway.
    const path = zonePath(net, R, v.id);
    const h = { v: v.id, rwy: R.id, inner, outer, osm: !!v.holdOsm, ref: v.holdRef || '', path: path?.steps || null, joins: path?.joins ?? null };
    if (h.joins !== null) {
      h.twy = E.get(inner[0]).ref || E.get(outer[0]).ref || '';
      h.at = [0, 1].map((k) => R.dirs[k].pos.get(h.joins));
      // Entry for a take-off in direction k: the runway left ahead, and the angle of the turn.
      h.entry = [0, 1].map((k) => {
        const D = R.dirs[k];
        const last = h.path[h.path.length - 1]; const le = E.get(last.e);
        const arrive = last.d === 1 ? le.outB : le.outA;   // pointing back into the edge from the runway
        const turn = Math.acos(Math.max(-1, Math.min(1, -arrive[0] * D.u[0] + -arrive[1] * D.u[1]))) * 180 / Math.PI;
        return { tora: Math.round(R.len - D.pos.get(h.joins)), turn: Math.round(turn) };
      });
    }
    net.holds.push(h);
  }
  net.holdByV = new Map(net.holds.map((h) => [h.v, h]));

  // Stands.
  net.stands = bundle.stands.map((s, i) => ({ ...s, i }));
  net.standByRef = new Map(net.stands.map((s) => [s.ref, s]));
  for (const s of net.stands) {
    V.get(s.v).stand = s.ref;
    s.entry = (() => { const e = E.get(s.lead[0]); return [e.a, e.b].find((v) => !s.lead.slice(1).some((id) => [E.get(id).a, E.get(id).b].includes(v)) && v !== s.v) ?? e.a; })();
    s.leadSteps = []; let at = s.entry;
    for (const id of s.lead) { const e = E.get(id); const d = e.a === at ? 1 : -1; s.leadSteps.push({ e: id, d }); at = d === 1 ? e.b : e.a; }
    s.leadLen = s.lead.reduce((a, id) => a + E.get(id).len, 0);
    s.excl = s.excl || [];
  }
  net.taxiKm = [...E.values()].filter((e) => e.kind !== 'rwy').reduce((a, e) => a + e.len, 0) / 1000;
  return net;
}

function densePts(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]; const b = pts[i]; const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}
function minDist(p, q) {
  let best = Infinity;
  const dp = densePts(p, 6);
  for (const x of dp) for (let j = 1; j < q.length; j++) { const d = nearestOnSegment(x, q[j - 1], q[j]).d; if (d < best) best = d; }
  return best;
}

/** From a holding point into the zone to the runway: { steps, joins (runway vertex) }. */
function zonePath(net, R, hv) {
  const { V, E } = net;
  const onRunway = new Set(R.chain.flatMap((id) => [E.get(id).a, E.get(id).b]));
  const prev = new Map([[hv, null]]); const q = [hv];
  while (q.length) {
    const v = q.shift();
    if (onRunway.has(v) && v !== hv) {
      const steps = []; let x = v;
      while (prev.get(x)) { const { from, e } = prev.get(x); const ed = E.get(e); steps.unshift({ e, d: ed.a === from ? 1 : -1 }); x = from; }
      return { steps, joins: v };
    }
    for (const eid of V.get(v).edges) {
      const e = E.get(eid);
      if (!e.zones.includes(R.id) || e.kind === 'rwy') continue;
      const u = e.a === v ? e.b : e.a;
      if (prev.has(u)) continue;
      prev.set(u, { from: v, e: eid });
      q.push(u);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Paths

/** The point at `s` metres along a step ({e, d}), and the unit direction of travel there. */
export function stepPoint(net, step, s) {
  const e = net.E.get(step.e);
  const at = step.d === 1 ? s : e.len - s;
  const { p, i } = along(e.pts, Math.max(0, Math.min(e.len, at)));
  const a = e.pts[i]; const b = e.pts[Math.min(e.pts.length - 1, i + 1)];
  let dx = b[0] - a[0]; let dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
  return { p, dir: step.d === 1 ? [dx, dy] : [-dx, -dy] };
}
/** The vertex at the end of a step. */
export const stepEnd = (net, step) => { const e = net.E.get(step.e); return step.d === 1 ? e.b : e.a; };
export const stepStart = (net, step) => { const e = net.E.get(step.e); return step.d === 1 ? e.a : e.b; };

/** The turn (degrees) from arriving by step s1 to leaving by step s2 at their shared vertex. */
export function turnAt(net, s1, s2) {
  const e1 = net.E.get(s1.e); const e2 = net.E.get(s2.e);
  const inn = s1.d === 1 ? e1.outB : e1.outA;    // points back into e1 from its end: arrival is its opposite
  const out = s2.d === 1 ? e2.outA : e2.outB;
  const c = -inn[0] * out[0] + -inn[1] * out[1];
  return Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI;
}

/**
 * The shortest route (by time) from a step (the aircraft's current one) to a vertex, never turning
 * back more than o.turnMax degrees at a vertex, through open blocks only.
 *   opts: { closed: Set(edge), avoid: Set(edge) (heavy cost), forbid(edge, d) -> bool,
 *           allowLead: Set(edge) (lead-ins that may be used), allowRwy (runway edges allowed),
 *           via: [vertex ids] }
 * Returns [{e, d}] (not including the current step), or null.
 */
export function findPath(net, from, to, opts = {}) {
  const goals = [to].flat();
  const via = opts.via || [];
  let cur = from; const out = [];
  for (const target of [...via, ...goals.slice(0, 1)]) {
    const leg = dijkstra(net, cur, target === goals[0] && goals.length > 1 ? goals : [target], opts);
    if (!leg) return null;
    out.push(...leg);
    if (leg.length) cur = leg[leg.length - 1];
  }
  return out;
}

function dijkstra(net, from, goals, opts) {
  const { E, V, o } = net;
  const goalSet = new Set(goals);
  const startV = stepEnd(net, from);
  if (goalSet.has(startV)) return [];
  // Directed edges as numbers: 2e (a to b) and 2e+1 (b to a).
  const key = (e, d) => e * 2 + (d === 1 ? 0 : 1);
  const best = new Map(); const prev = new Map();
  const heap = new Heap();
  const k0 = key(from.e, from.d);
  best.set(k0, 0); heap.push(0, k0);
  while (heap.size) {
    const [d, k] = heap.pop();
    if (d > best.get(k)) continue;
    const eid = k >> 1; const dir = k & 1 ? -1 : 1;
    const ed = E.get(eid);
    const v = dir === 1 ? ed.b : ed.a;
    if (k !== k0 && goalSet.has(v)) {
      const path = []; let x = k;
      while (x !== undefined && x !== k0) { path.unshift({ e: x >> 1, d: x & 1 ? -1 : 1 }); x = prev.get(x); }
      return path;
    }
    const sIn = { e: eid, d: dir };
    const zv = V.get(v);
    for (const nid of zv.edges) {
      if (nid === eid) continue;
      const e = E.get(nid);
      const nd = e.a === v ? 1 : -1;
      if (opts.closed?.has(nid)) continue;
      if (e.kind === 'lead' && !(opts.allowLead?.has(nid))) continue;
      if (e.kind === 'rwy' && opts.allowRwy === false) continue;
      if (opts.forbid?.(e, nd)) continue;
      // Into a stand's lead-in an aircraft may turn more sharply (slowly, at the end of its taxi).
      if (turnAt(net, sIn, { e: nid, d: nd }) > (e.kind === 'lead' ? (ed.kind === 'lead' ? 178 : 160) : o.turnMax)) continue;
      let c = e.len / Math.max(1, e.vmax);
      if (e.kind === 'rwy') c *= o.rwyPenalty;
      if (opts.avoid?.has(nid)) c += 600;
      if (opts.cost) c += opts.cost(e, nd);
      // Passing a holding point into a runway's zone: a crossing (or a runway backtrack).
      if (zv.hold !== null && e.zones.includes(zv.hold) && !ed.zones.includes(zv.hold) && !opts.toRunway) c += o.crossPenalty;
      const nk = key(nid, nd);
      const nc = d + c;
      if (nc < (best.get(nk) ?? Infinity)) { best.set(nk, nc); prev.set(nk, k); heap.push(nc, nk); }
    }
  }
  return null;
}

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(k, v) { const a = this.a; a.push([k, v]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
  pop() {
    const a = this.a; const top = a[0]; const last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1; const r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } }
    return top;
  }
}

/** The length of a list of steps. */
export const pathLen = (net, steps) => steps.reduce((a, s) => a + net.E.get(s.e).len, 0);

/** Bearing (degrees) of a runway direction, and the wind's components on it (knots): { head, cross }. */
export function windOn(D, wind) {
  if (!wind || !wind.kt) return { head: 0, cross: 0 };
  const a = (wind.dir - D.hdg) * Math.PI / 180;
  return { head: Math.round(wind.kt * Math.cos(a) * 10) / 10, cross: Math.round(Math.abs(wind.kt * Math.sin(a)) * 10) / 10 };
}
export { bearing, angleDiff };
