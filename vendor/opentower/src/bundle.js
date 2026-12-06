// An airport as a bundle: the movement area from OpenStreetMap turned into what the engine runs
// on and the living view draws, in metres around the aerodrome, small enough to ship.
//
//   const b = buildAirport(overpassJson, { icao: 'LIPE', name: 'Bologna', areas: [...] })
//
// What it does, in order:
//   1. the aerodrome and its outline (the field); a local projection in metres;
//   2. the graph: runway centrelines, taxiways, taxilanes and stand lead-in lines, split where
//      they meet; gaps closed (a taxiway's end a few metres short of another, a taxiway that
//      crosses another or a runway without a shared node), islands dropped;
//   3. the runways: designators from `ref` ("12/30") matched to their ends by bearing (or made
//      from the bearing), widths, displaced thresholds (aeroway=threshold);
//   4. holding points: where every taxi way crosses the runway's protected distance (90 m from
//      the centreline, 75 m on short runways, less where a parallel taxiway runs close), or at
//      the aeroway=holding_position OSM has near there; the protected zone between them and the
//      runway is found by walking out from the runway;
//   5. stands: parking_position lines (the lead-in, ending at the stop point) or nodes (joined to
//      the nearest taxilane); their size from the spacing to their neighbours; contact stands
//      (a gate or a jet bridge beside them), their pier, and their Schengen area (spec.areas);
//   6. blocks: taxi ways cut into pieces of at most 220 m, the units aircraft reserve;
//   7. the scene for the living view: the field, grass, aprons, runways' shoulders, terminals,
//      piers, hangars, the tower, windsocks, roads, water; simplified and rounded;
//   8. a report on the data's quality, graded A to D.
//
// OSM data is (c) OpenStreetMap contributors, ODbL 1.0: a bundle is a derived database.
import { parseOsm, metres, refs } from './osm.js';
import { projection, dist, length, along, nearestOnSegment, nearestOnLine, bearing, angleDiff, simplify, area, centroid, orientedBox, segCross, inPolygon } from './geo.js';
import { codeOf } from './aircraft.js';

export const BUNDLE_VERSION = 1;
export const BLOCK = 220;
const r1 = (v) => Math.round(v * 10) / 10;

/** Builds an airport bundle from an Overpass answer (see osm.js airportQuery). */
export function buildAirport(json, spec = {}) {
  const osm = parseOsm(json);
  const notes = [];
  const N = (id) => osm.nodes.get(id);

  // 1. The aerodrome ---------------------------------------------------------------------------
  let ad = null;
  for (const coll of [osm.relations, osm.ways, osm.nodes]) {
    for (const e of coll.values()) {
      if (e.tags.aeroway !== 'aerodrome') continue;
      if (spec.icao && e.tags.icao && e.tags.icao !== spec.icao) continue;
      if (!ad || (e.tags.icao && !ad.tags.icao)) ad = e;
    }
  }
  const tags = ad?.tags || {};
  const rwWays = [...osm.ways.values()].filter((w) => w.tags.aeroway === 'runway' && live(w.tags));
  const allRwNodes = rwWays.flatMap((w) => w.nodes).map(N).filter(Boolean);
  let lat0 = spec.lat; let lon0 = spec.lon;
  if (allRwNodes.length) {
    lat0 = allRwNodes.reduce((s, n) => s + n.lat, 0) / allRwNodes.length;
    lon0 = allRwNodes.reduce((s, n) => s + n.lon, 0) / allRwNodes.length;
  }
  if (lat0 === undefined) throw new Error('no runway in the data, and no centre given');
  const proj = projection(lat0, lon0);
  const P = (id) => { const n = N(id); return n ? proj.fwd(n.lat, n.lon) : null; };
  const wayPts = (w) => w.nodes.map(P).filter(Boolean);
  const field = ad ? ringsOf(osm, ad).map((r) => r.map(P).filter(Boolean)).filter((r) => r.length > 3) : [];

  // 2. The graph ---------------------------------------------------------------------------------
  const G = { V: new Map(), E: new Map(), nv: -1, ne: 0 };
  const isClosed = (w) => w.nodes.length > 3 && w.nodes[0] === w.nodes[w.nodes.length - 1];
  const graphWays = [];
  const rwAreas = [];
  for (const w of osm.ways.values()) {
    const a = w.tags.aeroway;
    if (!live(w.tags)) continue;
    if (a === 'runway') {
      if (isClosed(w) && w.tags.area !== 'no') rwAreas.push(w); else graphWays.push({ w, kind: 'rwy' });
    } else if (a === 'taxiway' || a === 'taxilane') {
      if (isClosed(w) && w.tags.area === 'yes') continue;
      graphWays.push({ w, kind: a === 'taxilane' ? 'tl' : 'twy' });
    } else if (a === 'parking_position' && !(isClosed(w) && w.tags.area === 'yes')) {
      graphWays.push({ w, kind: 'lead' });
    }
  }
  // Runways mapped only as areas: a centreline along the area's long axis.
  for (const w of rwAreas) {
    const ref = normRef(w.tags.ref);
    if (graphWays.some((g) => g.kind === 'rwy' && normRef(g.w.tags.ref) === ref && ref)) continue;
    const pts = wayPts(w);
    const ob = orientedBox(pts);
    if (ob.len < 400) continue;
    const a = [ob.c[0] - ob.u[0] * ob.len / 2, ob.c[1] - ob.u[1] * ob.len / 2]; const b = [ob.c[0] + ob.u[0] * ob.len / 2, ob.c[1] + ob.u[1] * ob.len / 2];
    graphWays.push({ w: { id: w.id, nodes: [], tags: { ...w.tags, width: w.tags.width || String(Math.round(ob.wid)) } }, kind: 'rwy', pts: [a, b] });
    notes.push(`runway ${ref || w.id} is mapped as an area only: its centreline is its long axis`);
  }
  const uses = new Map();
  for (const g of graphWays) g.w.nodes.forEach((n) => uses.set(n, (uses.get(n) || 0) + 1));
  const vOf = new Map();   // osm node -> vertex id
  const vertex = (x, y, extra = {}) => { const id = G.nv--; G.V.set(id, { id, x, y, ...extra }); return id; };
  const addEdge = (a, b, pts, kind, ref, way, extra = {}) => {
    if (a === b && pts.length < 3) return null;
    const id = G.ne++;
    G.E.set(id, { id, a, b, pts, kind, ref: ref || '', way, ...extra });
    return id;
  };
  for (const g of graphWays) {
    const { w, kind } = g;
    const ref = kind === 'rwy' ? normRef(w.tags.ref) : (w.tags.ref || '').trim();
    if (g.pts) { const a = vertex(...g.pts[0]); const b = vertex(...g.pts[1]); addEdge(a, b, g.pts, kind, ref, w.id, { width: metres(w.tags.width) }); continue; }
    const nodes = w.nodes.filter((n, i) => i === 0 || n !== w.nodes[i - 1]).filter((n) => N(n));
    if (nodes.length < 2) continue;
    let cur = [P(nodes[0])]; let start = nodes[0];
    const vid = (n) => { if (!vOf.has(n)) { const [x, y] = P(n); vOf.set(n, vertex(x, y, { osm: n, tag: N(n).tags.aeroway, ref: N(n).tags.ref })); } return vOf.get(n); };
    for (let i = 1; i < nodes.length; i++) {
      const n = nodes[i];
      cur.push(P(n));
      const t = N(n).tags.aeroway;
      if (i === nodes.length - 1 || uses.get(n) > 1 || t === 'holding_position' || (t === 'parking_position' && kind !== 'lead')) {
        addEdge(vid(start), vid(n), cur, kind, ref, w.id, { width: metres(w.tags.width) });
        cur = [P(n)]; start = n;
      }
    }
  }
  const repairs = { snapped: 0, crossings: 0 };
  // Gaps: an end of a taxi way a few metres from another way (or a runway's edge) is joined to it.
  const deg = () => { const d = new Map(); for (const e of G.E.values()) { d.set(e.a, (d.get(e.a) || 0) + 1); d.set(e.b, (d.get(e.b) || 0) + 1); } return d; };
  {
    const d = deg();
    const grid = gridOf(G);
    const splits = new Map(); const alias = new Map(); const extra = [];
    const rwWidth = (e) => e.width || 45;
    for (const e of [...G.E.values()]) {
      if (e.kind === 'rwy') continue;
      for (const end of [e.a, e.b]) {
        if (d.get(end) !== 1) continue;
        const v = G.V.get(end);
        // A lead-in's stand end stays a dead end: only the end nearer the taxi network is joined.
        if (e.kind === 'lead') {
          const other = G.V.get(end === e.a ? e.b : e.a);
          const dn = (p) => nearestIn(grid, G, [p.x, p.y], 80, (f) => f.kind !== 'lead' && f.id !== e.id)?.d ?? Infinity;
          if (d.get(other.id) !== 1 || dn(v) > dn(other)) continue;
        }
        const tolFor = (f) => (f.kind === 'rwy' ? rwWidth(f) / 2 + 20 : e.kind === 'lead' ? 35 : 14);
        const best = nearestIn(grid, G, [v.x, v.y], 80, (f) => f.id !== e.id && !(e.kind === 'lead' && f.kind === 'lead'), tolFor);
        if (!best) continue;
        const f = G.E.get(best.e);
        if (alias.has(end) || [...alias.values()].includes(end)) continue;
        const near = [f.a, f.b].find((u) => { const q = G.V.get(u); return Math.hypot(q.x - best.p[0], q.y - best.p[1]) < 3; });
        if (near !== undefined && alias.has(near)) continue;
        const w = near ?? vertex(best.p[0], best.p[1]);
        if (near === undefined) pushSplit(splits, f.id, best.at, w);
        if (best.d < 1.5) alias.set(end, w); else extra.push([end, w, e.kind, e.ref, e.way]);
        repairs.snapped++;
      }
    }
    applySplits(G, splits, alias);
    for (const [a, b, kind, ref, way] of extra) { const pa = G.V.get(a); const pb = G.V.get(b); if (pa && pb) addEdge(a, b, [[pa.x, pa.y], [pb.x, pb.y]], kind, ref, way); }
  }
  // Crossings with no shared node: joined where they cross.
  {
    const grid = gridOf(G);
    const splits = new Map(); const done = new Set();
    for (const e of G.E.values()) {
      for (const [f, hit] of crossingsOf(grid, G, e)) {
        if (e.kind === 'lead' && f.kind === 'lead') continue;
        const key = e.id < f.id ? `${e.id}|${f.id}|${Math.round(hit.p[0])}|${Math.round(hit.p[1])}` : `${f.id}|${e.id}|${Math.round(hit.p[0])}|${Math.round(hit.p[1])}`;
        if (done.has(key)) continue;
        done.add(key);
        const near = [e.a, e.b, f.a, f.b].find((u) => { const q = G.V.get(u); return Math.hypot(q.x - hit.p[0], q.y - hit.p[1]) < 2.5; });
        const w = near ?? vertex(hit.p[0], hit.p[1]);
        if (![e.a, e.b].includes(w)) pushSplit(splits, e.id, hit.se, w);
        if (![f.a, f.b].includes(w)) pushSplit(splits, f.id, hit.sf, w);
        repairs.crossings++;
      }
    }
    applySplits(G, splits, new Map());
  }
  collapseShort(G, 1);

  // Islands: only the part joined to the runways is kept.
  const comp = components(G);
  const rwComps = new Map();
  for (const e of G.E.values()) if (e.kind === 'rwy') rwComps.set(comp.get(e.a), (rwComps.get(comp.get(e.a)) || 0) + 1);
  const taxiLen = new Map();
  for (const e of G.E.values()) if (e.kind !== 'rwy') { const c = comp.get(e.a); taxiLen.set(c, (taxiLen.get(c) || 0) + length(e.pts)); }
  const mainComp = [...rwComps.keys()].sort((a, b) => (taxiLen.get(b) || 0) - (taxiLen.get(a) || 0))[0];
  const keepComp = new Set([...rwComps.keys()].filter((c) => c === mainComp || (taxiLen.get(c) || 0) > 1500));
  let totalTaxi = 0; let keptTaxi = 0;
  for (const e of [...G.E.values()]) {
    const l = e.kind === 'rwy' ? 0 : length(e.pts);
    totalTaxi += l;
    if (keepComp.has(comp.get(e.a))) keptTaxi += l; else G.E.delete(e.id);
  }
  dropUnused(G);
  if (totalTaxi && keptTaxi / totalTaxi < 0.97) notes.push(`${Math.round(100 - (100 * keptTaxi) / totalTaxi)}% of the taxi ways are not joined to the runways and were left out`);

  // 3. Runways -----------------------------------------------------------------------------------
  // Runway pieces that meet end to end in a line are one runway (OSM maps displaced thresholds
  // as runway=displaced_threshold ways of their own); crossing runways stay apart.
  const rwE = [...G.E.values()].filter((e) => e.kind === 'rwy');
  const dirOf = (e) => { const a = e.pts[0]; const b = e.pts[e.pts.length - 1]; const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };
  const par = new Map(rwE.map((e) => [e.id, e.id]));
  const find = (x) => { while (par.get(x) !== x) x = par.get(x); return x; };
  for (const e of rwE) for (const f of rwE) {
    if (f.id <= e.id || ![f.a, f.b].some((v) => v === e.a || v === e.b)) continue;
    const u = dirOf(e); const w = dirOf(f);
    if (Math.abs(u[0] * w[0] + u[1] * w[1]) > 0.97) par.set(find(f.id), find(e.id));
  }
  const byRef = new Map();
  for (const e of rwE) {
    e.disp = osm.ways.get(e.way)?.tags.runway === 'displaced_threshold';
    const k = find(e.id);
    if (!byRef.has(k)) byRef.set(k, []);
    byRef.get(k).push(e);
  }
  const runways = [];
  const thresholds = [...osm.nodes.values()].filter((n) => n.tags.aeroway === 'threshold').map((n) => ({ p: proj.fwd(n.lat, n.lon), ref: n.tags.ref }));
  for (const edges of byRef.values()) {
    const refsSeen = edges.filter((e) => e.ref && !e.disp).map((e) => e.ref);
    const ref0 = refsSeen.sort((a, b) => refsSeen.filter((x) => x === b).length - refsSeen.filter((x) => x === a).length)[0] || edges.find((e) => e.ref)?.ref || `way${edges[0].way}`;
    const pts = edges.flatMap((e) => e.pts);
    const ob = orientedBox(pts);
    if (ob.len < 300) { notes.push(`runway ${ref0} is ${Math.round(ob.len)} m long: left out`); for (const e of edges) e.kind = 'twy'; continue; }
    const proj1 = (x, y) => (x - ob.c[0]) * ob.u[0] + (y - ob.c[1]) * ob.u[1];
    const vs = [...new Set(edges.flatMap((e) => [e.a, e.b]))].map((id) => G.V.get(id));
    vs.sort((a, b) => proj1(a.x, a.y) - proj1(b.x, b.y));
    let end0 = vs[0]; let end1 = vs[vs.length - 1];
    // Order the chain from end0 to end1.
    const chain = []; let at = end0.id; const left = new Set(edges.map((e) => e.id));
    while (left.size) {
      const id = [...left].find((k) => { const e = G.E.get(k); return e.a === at || e.b === at; });
      if (id === undefined) break;
      left.delete(id); const e = G.E.get(id); chain.push(id); at = e.a === at ? e.b : e.a;
    }
    if (left.size || at !== end1.id) { notes.push(`runway ${ref0}: its centreline is broken; joined end to end`); }
    const brg = bearing([end0.x, end0.y], [end1.x, end1.y]);
    let des = parseDesignators(ref0);
    if (!des) {
      const n = Math.round(brg / 10) || 36; const m = ((n + 17) % 36) + 1;
      des = [String(n).padStart(2, '0'), String(m).padStart(2, '0')];
      notes.push(`runway ${ref0} has no usable ref: designators ${des.join('/')} from its bearing`);
    }
    const hd = (d) => Number(d.replace(/[LRC]/, '')) * 10;
    // des[0] is the end aircraft land on when they fly the direction des[0] says.
    if (angleDiff(brg, hd(des[0])) > angleDiff(brg, hd(des[1]))) des = [des[1], des[0]];
    const R0ends = (a, b) => [a.id, b.id];
    const len = dist([end0.x, end0.y], [end1.x, end1.y]);
    const width = edges.find((e) => e.width)?.width || (len >= 2400 ? 45 : 30);
    // Displaced thresholds: an aeroway=threshold node on the centreline near an end.
    const thr = [0, 0];
    for (const t of thresholds) {
      const n = nearestOnSegment(t.p, [end0.x, end0.y], [end1.x, end1.y]);
      if (n.d > width) continue;
      const s = n.t * len;
      if (s > 15 && s < 1200 && (!t.ref || des[0].startsWith(t.ref.replace(/^0/, '').padStart(2, '0').slice(0, 2)) || s < len / 2)) thr[0] = Math.max(thr[0], r1(s));
      else if (len - s > 15 && len - s < 1200) thr[1] = Math.max(thr[1], r1(len - s));
    }
    // Displaced thresholds mapped as runway pieces: their length from each end.
    for (const [k, from] of [[0, 0], [1, 1]]) {
      let at = R0ends(end0, end1)[from]; let s = 0; let guard = 0;
      while (guard++ < 10) {
        const e = edges.find((x) => x.disp && (x.a === at || x.b === at) && !x.used);
        if (!e) break;
        e.used = true; s += length(e.pts); at = e.a === at ? e.b : e.a;
      }
      if (s > 15) thr[k] = Math.max(thr[k], r1(s));
    }
    runways.push({ id: `${des[0]}/${des[1]}`, des, ends: [end0.id, end1.id], chain, len: r1(len), width, surface: osmTagOfWay(osm, edges[0].way, 'surface') || '', thr, hdg: [r1(brg), r1((brg + 180) % 360)] });
    for (const e of edges) e.rwy = `${des[0]}/${des[1]}`;
  }
  runways.sort((a, b) => b.len - a.len);
  if (!runways.length) throw new Error('no runway joined to the taxi ways');

  // 4. Holding points and the protected zones ----------------------------------------------------
  const holdsOsm = [...G.V.values()].filter((v) => v.tag === 'holding_position');
  const rwSeg = (R) => { const a = G.V.get(R.ends[0]); const b = G.V.get(R.ends[1]); return [[a.x, a.y], [b.x, b.y]]; };
  const parallelGap = (R) => {
    const [a, b] = rwSeg(R); const u = [(b[0] - a[0]) / R.len, (b[1] - a[1]) / R.len];
    let best = Infinity;
    for (const e of G.E.values()) {
      if (e.kind === 'rwy' || e.kind === 'lead') continue;
      for (let i = 1; i < e.pts.length; i++) {
        const p = e.pts[i - 1]; const q = e.pts[i]; const l = dist(p, q);
        if (l < 60) continue;
        const c = Math.abs(((q[0] - p[0]) * u[0] + (q[1] - p[1]) * u[1]) / l);
        if (c < 0.98) continue;
        const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        const n = nearestOnSegment(m, a, b);
        if (n.t <= 0.02 || n.t >= 0.98 || n.d < 40) continue;
        best = Math.min(best, n.d);
      }
    }
    return best;
  };
  for (const R of runways) {
    let h = spec.hold?.[R.id] ?? (R.len >= 1800 ? 90 : 75);
    const gap = parallelGap(R);
    if (gap < h + 30) { const nh = Math.max(35, Math.round(gap * 0.55)); notes.push(`runway ${R.id}: a parallel taxiway runs ${Math.round(gap)} m from it: holding points at ${nh} m`); h = nh; }
    R.hold = h;
  }
  const holdV = new Map();   // vertex id -> runway id
  for (const R of runways) {
    const [a, b] = rwSeg(R);
    const dR = (p) => nearestOnSegment(p, a, b).d;
    const splits = new Map();
    for (const e of [...G.E.values()]) {
      if (e.kind === 'rwy' && e.rwy === R.id) continue;
      if (e.kind === 'rwy') continue;
      // Fine samples along the way, to find where it crosses the protected distance.
      const samples = densify(e.pts, 6);
      for (let i = 1; i < samples.length; i++) {
        const [p0, s0] = samples[i - 1]; const [p1, s1] = samples[i];
        const d0 = dR(p0) - R.hold; const d1 = dR(p1) - R.hold;
        if ((d0 > 0) === (d1 > 0)) continue;
        const k = d0 / (d0 - d1);
        const s = s0 + (s1 - s0) * k;
        const p = along(e.pts, s).p;
        // An OSM holding position near the crossing takes its place.
        const o = holdsOsm.find((v) => Math.hypot(v.x - p[0], v.y - p[1]) < 50 && dR([v.x, v.y]) > 30 && dR([v.x, v.y]) < R.hold * 2.6);
        if (o) { holdV.set(o.id, R.id); o.osmHold = true; continue; }
        const end = [e.a, e.b].find((u) => { const q = G.V.get(u); return Math.hypot(q.x - p[0], q.y - p[1]) < 4; });
        if (end !== undefined) { holdV.set(end, R.id); continue; }
        const w = vertex(p[0], p[1]);
        holdV.set(w, R.id);
        pushSplit(splits, e.id, s, w);
      }
    }
    applySplits(G, splits, new Map());
  }
  // The zones: from each runway out to its holding points (never further than 1.7 times the
  // protected distance from the centreline).
  const adj = adjacency(G);
  for (const R of runways) {
    const [a, b] = rwSeg(R);
    const far = (e) => { const m = along(e.pts, length(e.pts) / 2).p; return nearestOnSegment(m, a, b).d > R.hold * 1.7; };
    const seen = new Set(); const q = [...R.ends];
    const zone = new Set();
    const vseen = new Set(q);
    while (q.length) {
      const v = q.shift();
      if (holdV.get(v) === R.id && !R.ends.includes(v)) continue;
      for (const eid of adj.get(v) || []) {
        if (seen.has(eid)) continue;
        seen.add(eid);
        const e = G.E.get(eid);
        if (e.kind !== 'rwy' && far(e)) continue;
        if (e.kind === 'rwy' && e.rwy !== R.id) {
          // Another runway crossing this one: its part near this one is in this zone too.
          if (far(e)) continue;
        }
        zone.add(eid);
        const u = e.a === v ? e.b : e.a;
        if (!vseen.has(u)) { vseen.add(u); q.push(u); }
      }
    }
    for (const eid of zone) { const e = G.E.get(eid); e.zones = [...new Set([...(e.zones || []), R.id])]; }
    R.holds = [...holdV].filter(([, r]) => r === R.id).map(([v]) => v).filter((v) => G.V.has(v));
  }
  // Holding points with no zone on either side (a stray crossing) are dropped.
  for (const [v, rid] of [...holdV]) {
    const es = adj.get(v) || [];
    const inZ = es.some((id) => G.E.get(id)?.zones?.includes(rid)); const outZ = es.some((id) => !G.E.get(id)?.zones?.includes(rid));
    if (!inZ || !outZ) holdV.delete(v);
  }
  for (const R of runways) R.holds = R.holds.filter((v) => holdV.get(v) === R.id);

  // 5. Stands ------------------------------------------------------------------------------------
  const aprons = [];
  for (const w of osm.ways.values()) if (w.tags.aeroway === 'apron' && isClosed(w)) aprons.push({ ring: wayPts(w), tags: w.tags });
  for (const r of osm.relations.values()) if (r.tags.aeroway === 'apron') for (const ring of ringsOf(osm, r)) aprons.push({ ring: ring.map(P).filter(Boolean), tags: r.tags });
  // Taxilanes: OSM's, and taxiways that run on an apron.
  for (const e of G.E.values()) {
    if (e.kind !== 'twy') continue;
    const m = along(e.pts, length(e.pts) / 2).p;
    if (aprons.some((A) => inPolygon(m, A.ring))) e.kind = 'tl';
  }
  const stands = [];
  const gateP = [...osm.nodes.values()].filter((n) => n.tags.aeroway === 'gate').map((n) => proj.fwd(n.lat, n.lon));
  const leadsOf = () => { const m = new Map(); for (const e of G.E.values()) if (e.kind === 'lead') { if (!m.has(e.way)) m.set(e.way, []); m.get(e.way).push(e.id); } return m; };
  const endsOf = (eids) => { const vs = new Set(); for (const id of eids) { const e = G.E.get(id); vs.add(e.a); vs.add(e.b); } return [...vs].filter((v) => eids.filter((id) => { const e = G.E.get(id); return e.a === v || e.b === v; }).length === 1); };
  // Pull-through lines (a lead-in from one taxi way to another): the aircraft stops along it,
  // towards the gate (or the terminal); the part beyond the stop point is left out of the graph.
  {
    const dg0 = deg(); const splits = new Map(); const cuts = [];
    for (const [way, eids] of leadsOf()) {
      const ends = endsOf(eids);
      if (ends.length !== 2 || ends.some((v) => dg0.get(v) === 1)) continue;
      const [p, q] = ends.map((v) => G.V.get(v));
      const gd = (v) => Math.min(1e9, ...gateP.map((g) => Math.hypot(g[0] - v.x, g[1] - v.y)));
      const entry = gd(p) >= gd(q) ? p.id : q.id;
      const chain = orderChain(G, eids, entry);
      if (!chain) continue;
      const L = chain.reduce((a, id) => a + length(G.E.get(id).pts), 0);
      const sStop = L > 70 ? L - Math.min(25, L * 0.3) : L * 0.7;
      let acc = 0; let at = entry;
      for (const id of chain) {
        const e = G.E.get(id); const l = length(e.pts);
        if (acc + l >= sStop) {
          const local = e.a === at ? sStop - acc : l - (sStop - acc);
          const pt = along(e.pts, local).p;
          const w = vertex(pt[0], pt[1]);
          pushSplit(splits, id, local, w);
          cuts.push({ way, entry, stop: w });
          break;
        }
        acc += l; at = e.a === at ? e.b : e.a;
      }
    }
    applySplits(G, splits, new Map());
    const lw = leadsOf();
    for (const c of cuts) {
      const eids = lw.get(c.way) || [];
      const chain = orderChain(G, eids, c.entry);
      if (!chain) continue;
      let at = c.entry; let past = false;
      for (const id of chain) {
        const e = G.E.get(id);
        if (past) G.E.delete(id);
        at = e.a === at ? e.b : e.a;
        if (at === c.stop) past = true;
      }
    }
  }
  const leadWays = leadsOf();
  const dg = deg();
  for (const [way, eids] of leadWays) {
    const w = osm.ways.get(way);
    const vs = new Set(); for (const id of eids) { const e = G.E.get(id); vs.add(e.a); vs.add(e.b); }
    // The stop point: the end of the lead-in that leads nowhere else.
    const ends = [...vs].filter((v) => eids.filter((id) => { const e = G.E.get(id); return e.a === v || e.b === v; }).length === 1);
    let stop = ends.find((v) => dg.get(v) === 1);
    const entry = ends.find((v) => v !== stop && dg.get(v) > 1);
    if (stop === undefined || entry === undefined) { if (stop === undefined) notes.push(`stand ${w?.tags.ref || way}: its lead-in is not a dead end, left out`); else notes.push(`stand ${w?.tags.ref || way}: its lead-in does not reach a taxilane, left out`); for (const id of eids) G.E.delete(id); continue; }
    const lead = orderChain(G, eids, entry);
    if (!lead) { for (const id of eids) G.E.delete(id); continue; }
    stands.push({ ref: (w?.tags.ref || w?.tags.name || '').trim(), v: stop, lead, osm: `way/${way}` });
  }
  // Stands mapped as nodes: a lead-in drawn from the nearest taxilane.
  {
    const grid = gridOf(G);
    const splits = new Map(); const extra = [];
    for (const n of osm.nodes.values()) {
      if (n.tags.aeroway !== 'parking_position' || !live(n.tags)) continue;
      if (vOf.has(n.id) && G.V.has(vOf.get(n.id))) {
        const v = vOf.get(n.id);
        // On a lead-in line already (its stop point), or on a taxilane: then a stand there.
        if (stands.some((s) => s.v === v)) { const s = stands.find((x) => x.v === v); if (!s.ref) s.ref = (n.tags.ref || '').trim(); continue; }
      }
      const p = proj.fwd(n.lat, n.lon);
      if (stands.some((s) => { const q = G.V.get(s.v); return Math.hypot(q.x - p[0], q.y - p[1]) < 12; })) continue;
      const best = nearestIn(grid, G, p, 160, (f) => f.kind === 'tl' || f.kind === 'twy', () => 160);
      if (!best || best.d < 8) continue;
      const f = G.E.get(best.e);
      const near = [f.a, f.b].find((u) => { const q = G.V.get(u); return Math.hypot(q.x - best.p[0], q.y - best.p[1]) < 6; });
      const w = near ?? vertex(best.p[0], best.p[1]);
      if (near === undefined) pushSplit(splits, f.id, best.at, w);
      const s = vertex(p[0], p[1]);
      extra.push({ ref: (n.tags.ref || n.tags.name || '').trim(), s, w, osm: `node/${n.id}` });
    }
    applySplits(G, splits, new Map());
    for (const x of extra) {
      const a = G.V.get(x.w); const b = G.V.get(x.s);
      const id = addEdge(x.w, x.s, [[a.x, a.y], [b.x, b.y]], 'lead', x.ref, null);
      stands.push({ ref: x.ref, v: x.s, lead: [id], osm: x.osm, made: true });
    }
  }
  // A lead-in that branches off another stand's lead-in (alternative stop points on one line):
  // extended back along the other to the taxilane.
  {
    const adjL = adjacency(G);
    const taxiAt = (v) => (adjL.get(v) || []).some((id) => G.E.get(id)?.kind !== 'lead');
    for (const st0 of stands) {
      const first = G.E.get(st0.lead[0]); if (!first) continue;
      const entry = [first.a, first.b].find((v) => v !== st0.v && !st0.lead.slice(1).some((id) => { const e = G.E.get(id); return e.a === v || e.b === v; })) ?? first.a;
      if (taxiAt(entry)) continue;
      const prev = new Map([[entry, null]]); const q = [entry]; let found = null;
      while (q.length && found === null) {
        const v = q.shift();
        for (const id of adjL.get(v) || []) {
          const e = G.E.get(id);
          if (!e || e.kind !== 'lead' || st0.lead.includes(id)) continue;
          const u = e.a === v ? e.b : e.a;
          if (prev.has(u)) continue;
          prev.set(u, { from: v, e: id });
          if (taxiAt(u)) { found = u; break; }
          q.push(u);
        }
      }
      if (found === null) continue;
      const back = []; let x = found;
      while (prev.get(x)) { const { from, e } = prev.get(x); back.push(e); x = from; }
      st0.lead = [...back, ...st0.lead];
    }
  }
  // Contact stands OSM lacks: a gate with no stand in front of it gets one, nose to the gate, its
  // lead-in straight from the nearest taxilane (some airports map their gates and not their stands).
  {
    const grid = gridOf(G);
    const splits = new Map(); const extra = [];
    const gatesAll = [...osm.nodes.values()].filter((n) => n.tags.aeroway === 'gate' && live(n.tags)).map((n) => ({ ref: (n.tags.ref || n.tags.name || '').trim(), p: proj.fwd(n.lat, n.lon) }));
    const made = [];
    const standPos = () => stands.map((x) => { const v = G.V.get(x.v); return v ? [v.x, v.y] : [Infinity, Infinity]; });
    const have = standPos();
    let inferred = 0;
    for (const g of gatesAll) {
      if (have.some((q) => Math.hypot(q[0] - g.p[0], q[1] - g.p[1]) < 80)) continue;
      if (made.some((q) => Math.hypot(q[0] - g.p[0], q[1] - g.p[1]) < 30)) continue;
      const best = nearestIn(grid, G, g.p, 170, (f) => (f.kind === 'tl' || f.kind === 'twy') && !f.zones?.length, () => 170);
      if (!best || best.d < 55) continue;
      const u = [(best.p[0] - g.p[0]) / best.d, (best.p[1] - g.p[1]) / best.d];
      const sp = [g.p[0] + u[0] * 10, g.p[1] + u[1] * 10];
      const f = G.E.get(best.e);
      const near = [f.a, f.b].find((x) => { const q = G.V.get(x); return Math.hypot(q.x - best.p[0], q.y - best.p[1]) < 8; });
      const w = near ?? vertex(best.p[0], best.p[1]);
      if (near === undefined) pushSplit(splits, f.id, best.at, w);
      const sv = vertex(sp[0], sp[1]);
      extra.push({ ref: g.ref, s: sv, w });
      made.push(g.p);
      inferred++;
    }
    applySplits(G, splits, new Map());
    for (const x of extra) {
      const a = G.V.get(x.w); const b = G.V.get(x.s);
      const id = addEdge(x.w, x.s, [[a.x, a.y], [b.x, b.y]], 'lead', x.ref, null);
      stands.push({ ref: x.ref.split('/')[0], v: x.s, lead: [id], osm: 'gate', made: true });
    }
    if (inferred) notes.push(`${inferred} contact stands inferred from gates OSM maps without stands`);
  }
  // Stands that do not reach the runways, or share a stop point, are left out.
  {
    const cmp = components(G);
    const rc = new Set(runways.map((R) => cmp.get(R.ends[0])));
    for (let i = stands.length - 1; i >= 0; i--) {
      const s = stands[i];
      if (!rc.has(cmp.get(s.v))) { stands.splice(i, 1); continue; }
    }
  }
  // Refs: OSM's, made unique; stands without one get the nearest gate's or a number.
  const gates = [...osm.nodes.values()].filter((n) => n.tags.aeroway === 'gate' && live(n.tags)).map((n) => ({ ref: (n.tags.ref || n.tags.name || '').trim(), p: proj.fwd(n.lat, n.lon) }));
  const bridges = [...osm.ways.values()].filter((w) => w.tags.aeroway === 'jet_bridge').map((w) => wayPts(w)).filter((p) => p.length > 1);
  const pos = (s) => { const v = G.V.get(s.v); return [v.x, v.y]; };
  const noseDir = (s) => {
    const e = G.E.get(s.lead[s.lead.length - 1]); const p = e.b === s.v ? e.pts : [...e.pts].reverse();
    const a = along(p, Math.max(0, length(p) - 12)).p; const b = p[p.length - 1];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  for (const s of stands) {
    const p = pos(s); const u = noseDir(s);
    s.x = r1(p[0]); s.y = r1(p[1]); s.hdg = r1(bearing([0, 0], u));
    s.leadLen = r1(s.lead.reduce((a, id) => a + length(G.E.get(id).pts), 0));
    // A gate beside the stand (towards its nose), or a jet bridge reaching it: a contact stand.
    let best = null;
    for (const g of gates) {
      const d = Math.hypot(g.p[0] - p[0], g.p[1] - p[1]);
      const ahead = (g.p[0] - p[0]) * u[0] + (g.p[1] - p[1]) * u[1];
      if (d < 85 && ahead > -25 && (!best || d < best.d)) best = { g, d };
    }
    const bridge = bridges.find((b) => [b[0], b[b.length - 1]].some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 45));
    s.contact = !!(best && best.d < 70) || !!bridge;
    if (best && (best.d < 70 || bridge)) { s.gate = best.g.ref; s.gx = r1(best.g.p[0]); s.gy = r1(best.g.p[1]); }
    else if (bridge) { const q = Math.hypot(bridge[0][0] - p[0], bridge[0][1] - p[1]) < Math.hypot(bridge[bridge.length - 1][0] - p[0], bridge[bridge.length - 1][1] - p[1]) ? bridge[bridge.length - 1] : bridge[0]; s.gx = r1(q[0]); s.gy = r1(q[1]); }
  }
  // Unique refs.
  {
    const seen = new Map();
    stands.forEach((s, i) => { if (!s.ref) s.ref = s.gate ? `G${s.gate}` : `S${i + 1}`; });
    for (const s of stands) { const n = (seen.get(s.ref) || 0) + 1; seen.set(s.ref, n); if (n > 1) s.ref = `${s.ref}.${n}`; }
  }
  // Size: from the distance to the nearest other stand (a wingspan and its clearance), within the
  // limits of the runways; stands on top of each other (alternatives, MARS) exclude each other.
  const longest = runways[0].len;
  for (const s of stands) {
    let nn = Infinity;
    s.excl = [];
    for (const t of stands) {
      if (t === s) continue;
      const d = Math.hypot(t.x - s.x, t.y - s.y);
      if (d < 24) s.excl.push(t.ref); else nn = Math.min(nn, d);
    }
    let span = nn === Infinity ? 70 : nn - 6;
    const ov = (spec.sizes || []).find((o) => new RegExp(o.match).test(s.ref));
    if (ov) span = { A: 14, B: 23, C: 35.5, D: 51, E: 64.5, F: 79.5 }[ov.code] ?? span;
    // A lead-in shorter than the aircraft would leave its tail on the taxilane.
    if (s.leadLen && s.leadLen < 75) span = Math.min(span, s.leadLen < 40 ? 35.5 : s.leadLen < 52 ? 51 : 64.5);
    let code = codeOf(Math.min(span, 79.9));
    if (code === 'F' && (longest < 3000 || nn < 86)) code = 'E';
    if (code === 'A') code = 'B';
    s.code = code;
  }
  // Pier, terminal and area (Schengen or not).
  const buildings = [];
  for (const w of osm.ways.values()) if (w.tags.building && isClosed(w)) buildings.push({ ring: wayPts(w), tags: w.tags });
  for (const r of osm.relations.values()) if (r.tags.building) for (const ring of ringsOf(osm, r)) buildings.push({ ring: ring.map(P).filter(Boolean), tags: r.tags });
  const terminals = [];
  for (const w of osm.ways.values()) if ((w.tags.aeroway === 'terminal' || w.tags.building === 'terminal') && isClosed(w)) terminals.push({ ring: wayPts(w), name: w.tags.name || w.tags.ref || '' });
  for (const r of osm.relations.values()) if (r.tags.aeroway === 'terminal' || r.tags.building === 'terminal') for (const ring of ringsOf(osm, r)) terminals.push({ ring: ring.map(P).filter(Boolean), name: r.tags.name || r.tags.ref || '' });
  for (const s of stands) {
    const key = s.gate || s.ref;
    const m = /^([A-Za-z]+)/.exec(key);
    s.pier = m ? m[1].toUpperCase() : '';
    let tn = null; let td = 140;
    for (const T of terminals) { if (!T.name) continue; for (const q of T.ring) { const d = Math.hypot(q[0] - s.x, q[1] - s.y); if (d < td) { td = d; tn = T.name; } } }
    s.terminal = tn || '';
    const text = `${s.pier}|${s.gate || ''}|${s.ref}|${s.terminal}`;
    const rule = (spec.areas || []).find((a) => new RegExp(a.match, 'i').test(text) && (a.contact === undefined || a.contact === s.contact));
    s.area = rule ? rule.area : 'any';
    if (!s.contact && (spec.remoteAny ?? true) && (!rule || rule.contact === undefined)) s.area = 'any';
  }

  // 6. Blocks: taxi ways cut into pieces of at most BLOCK metres -------------------------------
  {
    const splits = new Map();
    for (const e of [...G.E.values()]) {
      if (e.kind === 'rwy' || e.kind === 'lead') continue;
      const l = length(e.pts);
      if (l <= BLOCK) continue;
      const n = Math.ceil(l / BLOCK);
      for (let i = 1; i < n; i++) { const p = along(e.pts, (l * i) / n).p; pushSplit(splits, e.id, (l * i) / n, vertex(p[0], p[1])); }
    }
    applySplits(G, splits, new Map(), true);
  }
  // Runway chains again (the holds and blocks did not cut runways, but the crossings may have).
  for (const R of runways) {
    const eids = [...G.E.values()].filter((e) => e.kind === 'rwy' && e.rwy === R.id).map((e) => e.id);
    R.chain = orderChain(G, eids, R.ends[0]) || R.chain;
  }

  // Renumber: vertices 0..n-1, edges 0..m-1 (any edge left without a vertex is dropped).
  for (const e of [...G.E.values()]) if (!G.V.has(e.a) || !G.V.has(e.b)) G.E.delete(e.id);
  dropUnused(G);
  const vmap = new Map(); const V = [];
  for (const v of G.V.values()) { vmap.set(v.id, V.length); V.push(v); }
  const emap = new Map(); const E = [];
  for (const e of G.E.values()) { emap.set(e.id, E.length); E.push(e); }
  const outV = V.map((v) => [r1(v.x), r1(v.y)]);
  const outE = E.map((e) => {
    const pts = simplify(e.pts, 0.4);
    const o = { a: vmap.get(e.a), b: vmap.get(e.b), k: e.kind, p: pts.flatMap((q) => [r1(q[0]), r1(q[1])]) };
    if (e.ref) o.r = e.ref;
    if (e.rwy) o.rw = e.rwy;
    if (e.zones?.length) o.z = e.zones;
    if (e.width) o.w = e.width;
    return o;
  });
  for (const R of runways) { R.ends = R.ends.map((v) => vmap.get(v)); R.chain = R.chain.map((id) => emap.get(id)).filter((x) => x !== undefined); R.holds = R.holds.map((v) => vmap.get(v)).filter((x) => x !== undefined); }
  const holds = [...holdV].filter(([v]) => vmap.has(v)).map(([v, r]) => ({ v: vmap.get(v), r, osm: !!G.V.get(v)?.osmHold, ref: G.V.get(v)?.osmHold ? G.V.get(v).ref || '' : '' }));
  const outStands = stands.filter((s) => vmap.has(s.v) && s.lead.every((id) => emap.has(id))).map((s) => ({
    ref: s.ref, v: vmap.get(s.v), lead: s.lead.map((id) => emap.get(id)), x: s.x, y: s.y, hdg: s.hdg, code: s.code, contact: s.contact,
    ...(s.gate ? { gate: s.gate } : {}), ...(s.gx !== undefined ? { gx: s.gx, gy: s.gy } : {}), pier: s.pier, terminal: s.terminal, area: s.area, ...(s.excl.length ? { excl: s.excl } : {}),
  }));

  // 7. The scene ---------------------------------------------------------------------------------
  const scene = makeScene({ osm, P, wayPts, field, aprons, buildings, terminals, runways, V: outV, E: outE, spec });

  // 8. Quality -----------------------------------------------------------------------------------
  const q = {
    runways: runways.length, stands: outStands.length, contact: outStands.filter((s) => s.contact).length, gates: gates.length,
    holds: holds.length, holdsOsm: holds.filter((h) => h.osm).length, taxiKm: Math.round(outE.filter((e) => e.k !== 'rwy').reduce((a, e) => a + flatLen(e.p), 0) / 100) / 10,
    snapped: repairs.snapped, crossings: repairs.crossings, connected: totalTaxi ? Math.round((1000 * keptTaxi) / totalTaxi) / 10 : 0,
    standsRef: outStands.filter((s) => !/^S\d+$|^G/.test(s.ref)).length, notes,
  };
  const need = Math.max(8, runways.reduce((a, R) => a + R.len, 0) / 400);
  let grade = 'A';
  if (q.stands < need || q.connected < 92 || q.standsRef < q.stands * 0.8) grade = 'B';
  if (q.stands < need / 2 || q.connected < 80 || (q.gates > 0 && q.contact === 0)) grade = 'C';
  if (q.stands < 3 || !runways.length) grade = 'D';
  q.grade = grade;
  return {
    v: BUNDLE_VERSION, id: spec.id || (tags.icao || '').toLowerCase(), name: spec.name || tags.name || tags.icao, icao: tags.icao || spec.icao || '', iata: tags.iata || spec.iata || '',
    city: spec.city || '', country: spec.country || '', centre: [Math.round(lat0 * 1e6) / 1e6, Math.round(lon0 * 1e6) / 1e6], elev: Number(tags.ele) || 0,
    osm: { timestamp: osm.timestamp }, V: outV, E: outE, runways, holds, stands: outStands, gates: gates.map((g) => ({ ref: g.ref, x: r1(g.p[0]), y: r1(g.p[1]) })), scene, quality: q,
  };
}

// ---------------------------------------------------------------------------------------------
// Helpers

const live = (t) => !t.disused && !t['disused:aeroway'] && t.construction === undefined && t.operational_status !== 'closed' && t.abandoned !== 'yes' && t.lifecycle !== 'construction';
const isTower = (t) => t.aeroway === 'control_tower' || ((t.aeroway === 'tower' || t.man_made === 'tower') && (t.service === 'aircraft_control' || /^(aircraft_control|airport_control|control|observation)$/.test(t['tower:type'] || '')));
const flatLen = (f) => { let s = 0; for (let i = 2; i + 1 < f.length; i += 2) s += Math.hypot(f[i] - f[i - 2], f[i + 1] - f[i - 1]); return s; };
function osmTagOfWay(osm, id, k) { return osm.ways.get(id)?.tags[k]; }

/** "RWY 12/30" -> "12/30"; "07L / 25R" -> "07L/25R". */
export function normRef(ref) {
  if (!ref) return '';
  return String(ref).trim().toUpperCase().replace(/^RWY\s*/, '').replace(/\s+/g, '').split(';')[0];
}
/** The two designators of a runway ref, or null. */
export function parseDesignators(ref) {
  const m = /^(\d{1,2})([LRC]?)(?:\/(\d{1,2})([LRC]?))?$/.exec(normRef(ref));
  if (!m) return null;
  const pad = (n) => String(Number(n)).padStart(2, '0');
  const a = Number(m[1]);
  if (!(a >= 1 && a <= 36)) return null;
  const swap = { L: 'R', R: 'L', C: 'C', '': '' };
  const b = m[3] ? Number(m[3]) : ((a + 17) % 36) + 1;
  return [`${pad(a)}${m[2]}`, `${pad(b)}${m[3] ? m[4] : swap[m[2]]}`];
}

/** The rings of a way or a multipolygon relation, as lists of node ids. */
function ringsOf(osm, el) {
  if (el.nodes) return el.nodes.length > 3 ? [el.nodes] : [];
  if (!el.members) return [];
  const parts = el.members.filter((m) => m.type === 'way' && (m.role === 'outer' || m.role === '')).map((m) => osm.ways.get(m.ref)?.nodes).filter((n) => n && n.length > 1).map((n) => n.slice());
  const rings = [];
  while (parts.length) {
    let cur = parts.shift();
    let guard = 0;
    while (cur[0] !== cur[cur.length - 1] && guard++ < 1000) {
      const end = cur[cur.length - 1];
      const i = parts.findIndex((p) => p[0] === end || p[p.length - 1] === end);
      if (i < 0) break;
      const p = parts.splice(i, 1)[0];
      cur = cur.concat((p[0] === end ? p : p.reverse()).slice(1));
    }
    if (cur.length > 3) rings.push(cur);
  }
  return rings;
}

function pushSplit(splits, eid, s, v) {
  if (!splits.has(eid)) splits.set(eid, []);
  splits.get(eid).push({ s, v });
}

/** Cuts edges at the requested distances (new vertices), then renames aliased vertices. */
function applySplits(G, splits, alias, keepRefs = false) {
  void keepRefs;
  for (const [eid, list] of splits) {
    const e = G.E.get(eid);
    if (!e) continue;
    const L = length(e.pts);
    list.sort((a, b) => a.s - b.s);
    let prevS = 0; let prevV = e.a; let rest = e.pts;
    const cuts = [];
    for (const c of list) {
      if (c.s < 0.5 || c.s > L - 0.5 || c.v === prevV || c.v === e.b) continue;
      if (cuts.length && c.s - cuts[cuts.length - 1].s < 0.5) continue;
      cuts.push(c);
    }
    if (!cuts.length) continue;
    G.E.delete(eid);
    for (const c of cuts) {
      const d = c.s - prevS;
      const { p, i } = along(rest, d);
      const first = [...rest.slice(0, i + 1), p];
      const v = G.V.get(c.v);
      first[first.length - 1] = [v.x, v.y];
      addRaw(G, e, prevV, c.v, first);
      rest = [[v.x, v.y], ...rest.slice(i + 1)];
      prevS = c.s; prevV = c.v;
    }
    addRaw(G, e, prevV, e.b, rest);
  }
  if (alias.size) {
    const res = (v) => { let k = v; let n = 0; while (alias.has(k) && n++ < 20) k = alias.get(k); return k; };
    for (const e of G.E.values()) {
      const a = res(e.a); const b = res(e.b);
      if (a !== e.a) { const v = G.V.get(a); e.pts = [[v.x, v.y], ...e.pts.slice(1)]; e.a = a; }
      if (b !== e.b) { const v = G.V.get(b); e.pts = [...e.pts.slice(0, -1), [v.x, v.y]]; e.b = b; }
    }
    for (const v of alias.keys()) G.V.delete(v);
  }
}
function addRaw(G, e, a, b, pts) {
  if (a === b) return;
  const id = G.ne++;
  G.E.set(id, { ...e, id, a, b, pts });
}

/** Edges shorter than `min` metres are collapsed into their first vertex. */
function collapseShort(G, min) {
  for (const e of [...G.E.values()]) {
    if (!G.E.has(e.id) || length(e.pts) >= min || e.a === e.b) continue;
    G.E.delete(e.id);
    const keep = e.a; const gone = e.b;
    const v = G.V.get(keep);
    for (const f of G.E.values()) {
      if (f.a === gone) { f.a = keep; f.pts = [[v.x, v.y], ...f.pts.slice(1)]; }
      if (f.b === gone) { f.b = keep; f.pts = [...f.pts.slice(0, -1), [v.x, v.y]]; }
    }
    const gv = G.V.get(gone);
    if (gv && gv.tag && !v.tag) { v.tag = gv.tag; v.ref = gv.ref; v.osm = gv.osm; }
    G.V.delete(gone);
  }
  for (const e of [...G.E.values()]) if (e.a === e.b) G.E.delete(e.id);
}

function dropUnused(G) {
  const used = new Set();
  for (const e of G.E.values()) { used.add(e.a); used.add(e.b); }
  for (const id of [...G.V.keys()]) if (!used.has(id)) G.V.delete(id);
}

function adjacency(G) {
  const adj = new Map();
  for (const e of G.E.values()) for (const v of [e.a, e.b]) { if (!adj.has(v)) adj.set(v, []); adj.get(v).push(e.id); }
  return adj;
}

function components(G) {
  const adj = adjacency(G);
  const comp = new Map(); let c = 0;
  for (const v of G.V.keys()) {
    if (comp.has(v) || !adj.has(v)) continue;
    const q = [v]; comp.set(v, c);
    while (q.length) {
      const x = q.pop();
      for (const eid of adj.get(x) || []) { const e = G.E.get(eid); const u = e.a === x ? e.b : e.a; if (!comp.has(u)) { comp.set(u, c); q.push(u); } }
    }
    c++;
  }
  return comp;
}

/** Edge ids in order along a chain starting at vertex `from` (null when they do not chain). */
function orderChain(G, eids, from) {
  const left = new Set(eids); const out = []; let at = from;
  while (left.size) {
    const id = [...left].find((k) => { const e = G.E.get(k); return e && (e.a === at || e.b === at); });
    if (id === undefined) return null;
    left.delete(id); out.push(id);
    const e = G.E.get(id); at = e.a === at ? e.b : e.a;
  }
  return out;
}

/** A polyline sampled every `step` metres: [[point, distance]]. */
function densify(pts, step) {
  const out = [[pts[0], 0]]; let s = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]; const b = pts[i]; const l = dist(a, b);
    const n = Math.max(1, Math.ceil(l / step));
    for (let k = 1; k <= n; k++) out.push([[a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n], s + (l * k) / n]);
    s += l;
  }
  return out;
}

const CELL = 40;
function gridOf(G) {
  const grid = new Map();
  for (const e of G.E.values()) {
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1]; const b = e.pts[i];
      const x0 = Math.floor(Math.min(a[0], b[0]) / CELL); const x1 = Math.floor(Math.max(a[0], b[0]) / CELL);
      const y0 = Math.floor(Math.min(a[1], b[1]) / CELL); const y1 = Math.floor(Math.max(a[1], b[1]) / CELL);
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) { const k = `${x},${y}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([e.id, i]); }
    }
  }
  return grid;
}
/** The nearest point of an edge passing `ok` within `r` metres (and its own tolerance tol(edge)). */
function nearestIn(grid, G, p, r, ok, tol) {
  let best = null;
  const cx = Math.floor(p[0] / CELL); const cy = Math.floor(p[1] / CELL); const n = Math.ceil(r / CELL);
  const seen = new Set();
  for (let x = cx - n; x <= cx + n; x++) {
    for (let y = cy - n; y <= cy + n; y++) {
      for (const [eid, i] of grid.get(`${x},${y}`) || []) {
        const key = `${eid}|${i}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const e = G.E.get(eid);
        if (!e || !ok(e)) continue;
        if (i >= e.pts.length) continue;
        const nn = nearestOnSegment(p, e.pts[i - 1], e.pts[i]);
        const lim = tol ? tol(e) : r;
        if (nn.d > lim || (best && nn.d >= best.d)) continue;
        let s = 0; for (let k = 1; k < i; k++) s += dist(e.pts[k - 1], e.pts[k]);
        best = { e: eid, p: nn.p, d: nn.d, at: s + dist(e.pts[i - 1], e.pts[i]) * nn.t };
      }
    }
  }
  return best;
}
/** Where edge e crosses other edges (not at a shared vertex): [[edge, { p, se, sf }]]. */
function crossingsOf(grid, G, e) {
  const out = [];
  let se0 = 0;
  for (let i = 1; i < e.pts.length; i++) {
    const a = e.pts[i - 1]; const b = e.pts[i]; const la = dist(a, b);
    const cells = new Set();
    const x0 = Math.floor(Math.min(a[0], b[0]) / CELL); const x1 = Math.floor(Math.max(a[0], b[0]) / CELL);
    const y0 = Math.floor(Math.min(a[1], b[1]) / CELL); const y1 = Math.floor(Math.max(a[1], b[1]) / CELL);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) cells.add(`${x},${y}`);
    const seen = new Set();
    for (const k of cells) {
      for (const [fid, j] of grid.get(k) || []) {
        if (fid <= e.id) continue;
        const key = `${fid}|${j}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const f = G.E.get(fid);
        if (!f || j >= f.pts.length) continue;
        if (f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b) {
          // Sharing a vertex: a crossing elsewhere along them still counts (rare); near the vertex it does not.
        }
        const c = segCross(a, b, f.pts[j - 1], f.pts[j]);
        if (!c) continue;
        const shared = [e.a, e.b].filter((v) => v === f.a || v === f.b).map((v) => G.V.get(v));
        if (shared.some((v) => Math.hypot(v.x - c.p[0], v.y - c.p[1]) < 3)) continue;
        let sf = 0; for (let k = 1; k < j; k++) sf += dist(f.pts[k - 1], f.pts[k]);
        out.push([f, { p: c.p, se: se0 + la * c.t, sf: sf + dist(f.pts[j - 1], f.pts[j]) * c.u }]);
      }
    }
    se0 += la;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The scene for the living view

function makeScene({ osm, P, wayPts, field, aprons, buildings, terminals, runways, V, spec }) {
  void P;
  const flat = (ring, tol = 0.8) => simplify(ring, tol).flatMap((q) => [r1(q[0]), r1(q[1])]);
  // The frame: the field, or the movement area with a margin.
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const [x, y] of V) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  const M = 900;
  const inFrame = (ring) => ring.some(([x, y]) => x > x0 - M && x < x1 + M && y > y0 - M && y < y1 + M);
  const sc = { frame: [r1(x0), r1(y0), r1(x1), r1(y1)], field: field.filter(inFrame).map((r) => flat(r, 2)) };
  sc.aprons = aprons.filter((a) => a.ring.length > 3 && inFrame(a.ring)).map((a) => flat(a.ring, 0.8));
  const isClosed = (w) => w.nodes.length > 3 && w.nodes[0] === w.nodes[w.nodes.length - 1];
  // Paved areas: taxiway areas, stopways, blast pads, runway areas (drawn under the lines).
  sc.paved = []; sc.stopways = [];
  for (const w of osm.ways.values()) {
    const a = w.tags.aeroway;
    if (!isClosed(w)) {
      if (a === 'stopway' || a === 'blast_pad') { const pts = wayPts(w); if (pts.length > 1) sc.stopways.push({ p: flat(pts, 0.5), w: metres(w.tags.width) || 45 }); }
      continue;
    }
    if ((a === 'taxiway' && w.tags.area === 'yes') || a === 'stopway' || a === 'blast_pad' || (a === 'runway')) sc.paved.push(flat(wayPts(w), 0.6));
  }
  // Grass and water.
  sc.grass = []; sc.water = [];
  for (const w of osm.ways.values()) {
    if (!isClosed(w)) continue;
    if (w.tags.landuse === 'grass' || w.tags.landuse === 'meadow') { const r = wayPts(w); if (inFrame(r) && Math.abs(area(r)) > 400) sc.grass.push(flat(r, 2)); }
    if (w.tags.natural === 'water') { const r = wayPts(w); if (inFrame(r)) sc.water.push(flat(r, 2)); }
  }
  // Buildings: terminals and piers, hangars, the rest; the biggest first, at most `spec.maxBuildings`.
  const tset = new Set(terminals.map((t) => t.ring));
  void tset;
  const bl = [];
  for (const b of buildings) {
    if (b.ring.length < 4 || !inFrame(b.ring)) continue;
    const A = Math.abs(area(b.ring));
    if (A < 30) continue;
    const t = b.tags;
    const kind = t.aeroway === 'terminal' || t.building === 'terminal' || /terminal|pier|molo|satellite|concourse|aerostazione|aérogare|aerogare|flugsteig/i.test(t.name || '') ? 'terminal'
      : t.aeroway === 'hangar' || t.building === 'hangar' ? 'hangar'
        : isTower(t) ? 'tower' : 'other';
    bl.push({ A, o: { p: flat(b.ring, kind === 'terminal' ? 0.5 : 0.8), k: kind, ...(t.name ? { n: t.name } : {}), ...(t['building:levels'] ? { l: Number(t['building:levels']) || undefined } : {}), ...(t.height ? { h: metres(t.height) || undefined } : {}) } });
  }
  for (const T of terminals) if (!bl.some((b) => b.o.k === 'terminal' && b.o.n === T.name && T.name)) {
    if (T.ring.length > 3 && inFrame(T.ring)) bl.push({ A: Math.abs(area(T.ring)), o: { p: flat(T.ring, 0.5), k: 'terminal', ...(T.name ? { n: T.name } : {}), outline: true } });
  }
  bl.sort((a, b) => (b.o.k === 'terminal') - (a.o.k === 'terminal') || b.A - a.A);
  sc.buildings = bl.slice(0, spec.maxBuildings ?? 1600).map((b) => b.o);
  // Points: the tower, windsocks, navigation aids.
  sc.towers = []; sc.windsocks = []; sc.navaids = [];
  for (const n of osm.nodes.values()) {
    const t = n.tags;
    if (isTower(t)) sc.towers.push([r1(P(n.id)[0]), r1(P(n.id)[1])]);
    else if (t.aeroway === 'windsock') sc.windsocks.push([r1(P(n.id)[0]), r1(P(n.id)[1])]);
    // Approach lights and PAPIs (OSM sometimes maps every runway and taxiway light: those the view draws itself).
    else if (t.aeroway === 'navigationaid' && /^(als|papi|vasi)$/.test(t.navigationaid || '')) sc.navaids.push([r1(P(n.id)[0]), r1(P(n.id)[1]), t.navigationaid === 'als' ? 1 : 2]);
  }
  for (const w of osm.ways.values()) {
    const t = w.tags;
    if (isTower(t) && w.nodes.length > 2) { const c = centroid(wayPts(w)); sc.towers.push([r1(c[0]), r1(c[1])]); }
  }
  for (const b of sc.buildings) if (b.k === 'tower' && sc.towers.length < 3) { const pts = []; for (let i = 0; i + 1 < b.p.length; i += 2) pts.push([b.p[i], b.p[i + 1]]); const c = centroid(pts); sc.towers.push([r1(c[0]), r1(c[1])]); }
  // Roads.
  sc.roads = [];
  for (const w of osm.ways.values()) {
    const h = w.tags.highway;
    if (!h) continue;
    const pts = wayPts(w);
    if (pts.length < 2 || !inFrame(pts)) continue;
    const c = { motorway: 4, trunk: 3, primary: 3, motorway_link: 2, trunk_link: 2, secondary: 2, tertiary: 1 }[h] ?? 1;
    sc.roads.push({ p: flat(pts, 2), c, ...(w.tags.tunnel ? { t: 1 } : {}) });
  }
  void runways;
  return sc;
}
