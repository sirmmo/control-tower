// The living view: the airport from above, drawn in code from its bundle (OpenStreetMap: no
// third-party tiles). The field and the land around it faintly, grass, aprons, taxiways with
// their centrelines and edge lines, runways with their markings (threshold bars, designators,
// centreline, touchdown zone, aiming points), holding position markings and stop bars, stands with
// their lead-in lines and numbers, terminals and piers, hangars, the tower; at night the runway,
// approach and taxiway lights and the floodlit aprons. On it, the aircraft of the shift at their
// real size, in their airline's colours, gliding between the simulation's seconds: nav lights,
// strobes and beacons, the tug pushing back, the follow-me car, de-icing rigs, fire trucks,
// the runway inspection car, buses at remote stands, passengers at the gates; arrivals on final from
// the edge, departures climbing out; day and night from the clock; fog, rain and snow.
//
//   const view = createAirportView(canvas, net, { livery(ac) -> colours, label(ac) -> text, font })
//   view.draw(st, ui)    ui: { selected, route (steps to show), frac (0..1 of the next second),
//                              light (1 day .. 0 night), fog (0..1), rain (0..1), snow (0..1), t (ms) }
//   view.fit(), zoomAt(f, x, y), pan(dx, dy), hit(x, y, st) -> { kind, id }, centreOn(x, y, z), resize()
//
// Rendering never touches the shift's state. The static picture is drawn once into offscreen
// canvases for the view and reused while the player pans and zooms; it is redrawn at the new
// scale once a gesture settles. Detail follows the zoom.
import { CATEGORIES, silhouette } from './aircraft.js';
import { pointAt } from './movement.js';
import { stepEnd } from './network.js';

const C = {
  land: '#c4c8ad', land2: '#bcc1a3', field: '#a8bd8b', grass: '#a2b884', water: '#97bccb', road: '#e2ddcf', roadCase: '#b9b29f',
  apron: '#cfcfc9', apronEdge: '#b4b4ad', paved: '#b9bab4', twy: '#8a8d8e', twyEdge: '#6f7273', tl: '#c3c3bd', rwy: '#55595c', rwyEdge: '#45484a',
  white: '#f3f3ee', yellow: '#f0c232', yellowDim: 'rgba(240,194,50,0.75)', red: '#e0352b', shoulder: '#9fa39a',
  terminal: '#e9e4d8', terminalEdge: '#a89f8c', terminalTop: '#f4f0e6', hangar: '#c8ccd1', hangarEdge: '#8e959c', bldg: '#d5cfc2', bldgEdge: '#aaa292',
  shadow: 'rgba(40,40,30,0.22)', glass: '#8fb4c9', label: '#2f3438',
};
const SKY = [[1, [255, 255, 255]], [0.62, [252, 226, 196]], [0.3, [160, 150, 182]], [0, [62, 74, 120]]];
/** The multiply colour of the light level (1 day .. 0 night). */
export function sky(light) {
  for (let i = 1; i < SKY.length; i++) {
    const [l0, c0] = SKY[i - 1]; const [l1, c1] = SKY[i];
    if (light >= l1) { const t = (light - l1) / (l0 - l1); return c0.map((v, k) => Math.round(c1[k] + (v - c1[k]) * t)); }
  }
  return SKY[SKY.length - 1][1];
}

/** A colour a little darker (k < 1) or lighter. */
const shade = (hex, k) => { const n = parseInt(hex.slice(1), 16); const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(v * k)))); return `rgb(${c[0]},${c[1]},${c[2]})`; };
const flatPts = (f) => { const o = []; for (let i = 0; i + 1 < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };
const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0; return h; };

export function createAirportView(canvas, net, opts = {}) {
  const b = net.bundle;
  const sc = b.scene || {};
  const R0 = net.runways[0];
  const ang = Math.atan2(R0.u[1], R0.u[0]);
  const ca = Math.cos(ang); const sa = Math.sin(ang);
  const font = opts.font || 'ui-sans-serif, system-ui, sans-serif';
  const r = { canvas, net, cam: { u: 0, v: 0, z: 1 }, orient: 0, dpr: 1 };
  const toAxis = (x, y) => [x * ca + y * sa, -x * sa + y * ca];
  const fromAxis = (u, v) => [u * ca - v * sa, u * sa + v * ca];
  const matrix = (cam, W, H, orient) => {
    const z = cam.z;
    if (orient === 0) return [z * ca, z * sa, z * sa, -z * ca, W / 2 - z * cam.u, H / 2 + z * cam.v];
    return [z * sa, -z * ca, -z * ca, -z * sa, W / 2 + z * cam.v, H / 2 + z * cam.u];
  };
  r.matrix = () => matrix(r.cam, canvas.width, canvas.height, r.orient);
  r.toScreen = (x, y, m = r.matrix()) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  r.toWorld = (X, Y) => {
    const [a, bb, c, d, e, f] = r.matrix(); const det = a * d - bb * c;
    const x = X - e; const y = Y - f;
    return [(d * x - c * y) / det, (-bb * x + a * y) / det];
  };
  r.resize = () => {
    // A small screen draws at 1.5 pixels a pixel at most (sharp enough, and much cheaper).
    const dpr = Math.min(canvas.clientWidth < 600 ? 1.5 : 2, window.devicePixelRatio || 1);
    const W = Math.round(canvas.clientWidth * dpr); const H = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; r.dirty = true; }
    r.dpr = dpr;
    const o = H > W * 1.15 ? 1 : 0;
    if (o !== r.orient) { r.orient = o; r.dirty = true; }
  };
  // The frame: the movement area (stands, runways), a margin around.
  const bounds = (() => {
    let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
    const add = (x, y) => { const [u, v] = toAxis(x, y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); };
    for (const R of net.runways) { add(...R.p0); add(...R.p1); }
    for (const s of net.stands) add(s.x, s.y);
    return [u0, v0, u1, v1];
  })();
  r.fit = (pad = 16) => {
    r.resize();
    const [u0, v0, u1, v1] = bounds;
    const W = canvas.width; const H = canvas.height; const p = pad * r.dpr;
    const [w, h] = r.orient === 0 ? [u1 - u0, v1 - v0] : [v1 - v0, u1 - u0];
    const z = Math.min((W - 2 * p) / Math.max(1, w), (H - 2 * p) / Math.max(1, h));
    r.cam = { u: (u0 + u1) / 2, v: (v0 + v1) / 2, z: Math.max(0.01, z) };
    r.minZ = r.cam.z * 0.5;
    r.touched = performance.now();
  };
  /** The aprons and the runway nearest them, closer than the whole field. */
  r.fitApron = (pad = 12) => {
    r.fit(pad);
    if (!net.stands.length) return;
    let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
    const add = (x, y) => { const [u, v] = toAxis(x, y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); };
    for (const s of net.stands) if (s.contact || net.stands.length < 60) add(s.x, s.y);
    if (!Number.isFinite(u0)) for (const s of net.stands) add(s.x, s.y);
    const sx = net.stands.reduce((a, s) => a + s.x, 0) / net.stands.length; const sy = net.stands.reduce((a, s) => a + s.y, 0) / net.stands.length;
    const R = [...net.runways].sort((a, b) => Math.hypot((a.p0[0] + a.p1[0]) / 2 - sx, (a.p0[1] + a.p1[1]) / 2 - sy) - Math.hypot((b.p0[0] + b.p1[0]) / 2 - sx, (b.p0[1] + b.p1[1]) / 2 - sy))[0];
    const [ru, rv] = toAxis((R.p0[0] + R.p1[0]) / 2, (R.p0[1] + R.p1[1]) / 2);
    v0 = Math.min(v0, rv); v1 = Math.max(v1, rv);
    u0 = Math.min(u0, ru - 600); u1 = Math.max(u1, ru + 600);
    const W = canvas.width; const H = canvas.height; const p = pad * r.dpr;
    const [w, h] = r.orient === 0 ? [u1 - u0 + 200, v1 - v0 + 160] : [v1 - v0 + 160, u1 - u0 + 200];
    const z = Math.min((W - 2 * p) / w, (H - 2 * p) / h);
    if (z > r.cam.z) r.cam = { u: (u0 + u1) / 2, v: (v0 + v1) / 2, z: Math.min(z, 3 * r.dpr) };
  };
  r.zoomAt = (f, cssX, cssY) => {
    const X = cssX * r.dpr; const Y = cssY * r.dpr;
    const [wx, wy] = r.toWorld(X, Y);
    r.cam.z = Math.max(r.minZ || 0.01, Math.min(12 * r.dpr, r.cam.z * f));
    const [nx, ny] = r.toWorld(X, Y);
    const [du, dv] = toAxis(wx - nx, wy - ny);
    r.cam.u += du; r.cam.v += dv;
    r.touched = performance.now();
  };
  r.pan = (dx, dy) => {
    const X = dx * r.dpr; const Y = dy * r.dpr;
    if (r.orient === 0) { r.cam.u -= X / r.cam.z; r.cam.v += Y / r.cam.z; } else { r.cam.v += X / r.cam.z; r.cam.u += Y / r.cam.z; }
    r.touched = performance.now();
  };
  r.centreOn = (x, y, z) => { const [u, v] = toAxis(x, y); r.cam.u = u; r.cam.v = v; if (z) r.cam.z = Math.max(r.cam.z, z * r.dpr); r.touched = performance.now(); };
  r.scale = () => r.cam.z / r.dpr;   // CSS pixels per metre

  // ---- The scene, prepared once ------------------------------------------------------------------
  const bbOf = (pts) => { let u0 = Infinity; let v0 = Infinity; let u1 = -Infinity; let v1 = -Infinity; for (const [x, y] of pts) { const [u, v] = toAxis(x, y); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; } return [u0, v0, u1, v1]; };
  const items = (list) => (list || []).map((f) => { const pts = flatPts(f.p || f); return { ...((f.p ? f : {})), pts, bb: bbOf(pts) }; }).filter((o) => o.pts.length > 1);
  const S = {
    field: items(sc.field), aprons: items(sc.aprons), paved: items(sc.paved), grass: items(sc.grass), water: items(sc.water),
    roads: items(sc.roads), buildings: items(sc.buildings), stopways: items(sc.stopways),
  };
  for (const o of S.buildings) {
    // A building's height (metres): its tag, its levels, or its kind.
    o.h = o.h || (o.l ? o.l * 3.6 : o.k === 'terminal' ? 16 : o.k === 'hangar' ? 20 : o.k === 'tower' ? 40 : 8);
  }
  const edges = [...net.E.values()].map((e) => ({ e, bb: bbOf(e.pts) }));
  const hits = (bb, vb, m = 0) => bb[2] >= vb[0] - m && bb[0] <= vb[2] + m && bb[3] >= vb[1] - m && bb[1] <= vb[3] + m;
  const viewBox = (m, w, h) => {
    const [a, bb, c, d, e, f] = m; const det = a * d - bb * c;
    const inv = (X, Y) => { const x = X - e; const y = Y - f; return [(d * x - c * y) / det, (-bb * x + a * y) / det]; };
    const cs = [inv(0, 0), inv(w, 0), inv(0, h), inv(w, h)].map(([x, y]) => toAxis(x, y));
    return [Math.min(...cs.map((p) => p[0])), Math.min(...cs.map((p) => p[1])), Math.max(...cs.map((p) => p[0])), Math.max(...cs.map((p) => p[1]))];
  };
  const path = (ctx, pts, close) => { ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]); if (close) ctx.closePath(); };
  // Runway rectangles and their ends.
  const rwys = net.runways.map((R) => {
    const n = [-R.u[1], R.u[0]]; const w = R.width / 2;
    const corners = [[R.p0[0] + n[0] * w, R.p0[1] + n[1] * w], [R.p1[0] + n[0] * w, R.p1[1] + n[1] * w], [R.p1[0] - n[0] * w, R.p1[1] - n[1] * w], [R.p0[0] - n[0] * w, R.p0[1] - n[1] * w]];
    return { R, n, w, corners, bb: bbOf(corners) };
  });

  // ---- Static layers -----------------------------------------------------------------------------
  const layers = { ground: null, lights: null, cam: null };
  const off = () => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas'));
  function renderLayers(withLights) {
    const W = canvas.width; const H = canvas.height;
    const M = Math.round(Math.max(W, H) * 0.35);
    const cw = W + 2 * M; const ch = H + 2 * M;
    for (const k of ['ground', 'lights']) {
      if (!layers[k]) layers[k] = off();
      if (layers[k].width !== cw || layers[k].height !== ch) { layers[k].width = cw; layers[k].height = ch; }
    }
    const cam = { ...r.cam };
    const m = matrix(cam, cw, ch, r.orient);
    layers.cam = { cam, orient: r.orient, cw, ch, m, lights: withLights };
    const zc = cam.z / r.dpr;
    drawGround(layers.ground.getContext('2d'), m, zc, cw, ch);
    if (withLights) drawLights(layers.lights.getContext('2d'), m, zc, cw, ch);
    r.dirty = false;
  }
  function placeLayers() {
    const L = layers.cam;
    if (!L || L.orient !== r.orient) return null;
    const k = r.cam.z / L.cam.z;
    const [a, bb, c, d, e, f] = L.m; const det = a * d - bb * c;
    const wx = (d * -e - c * -f) / det; const wy = (-bb * -e + a * -f) / det;
    const [X, Y] = r.toScreen(wx, wy);
    return { X, Y, k, w: L.cw * k, h: L.ch * k };
  }
  const needLayers = (withLights) => {
    const p = placeLayers();
    if (!p || r.dirty || (withLights && !layers.cam.lights)) return true;
    const W = canvas.width; const H = canvas.height;
    if (!(p.X <= 0 && p.Y <= 0 && p.X + p.w >= W && p.Y + p.h >= H)) return true;
    if (Math.abs(p.k - 1) > 0.04 && performance.now() - (r.touched || 0) > 160) return true;
    return false;
  };

  function drawGround(ctx, m, zc, w, h) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = C.land; ctx.fillRect(0, 0, w, h);
    ctx.setTransform(...m);
    const vb = viewBox(m, w, h);
    const px = 1 / (zc * r.dpr);
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    // Fields around: faint stripes of farmland.
    ctx.globalAlpha = 0.35; ctx.fillStyle = C.land2;
    {
      const step = 140; const [u0, v0, u1, v1] = vb;
      for (let u = Math.floor(u0 / step) * step; u < u1; u += step) {
        if ((Math.floor(u / step) & 1) === 0) continue;
        const ps = [fromAxis(u, v0), fromAxis(u + step * 0.55, v0), fromAxis(u + step * 0.55, v1), fromAxis(u, v1)];
        ctx.beginPath(); path(ctx, ps, true); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    for (const o of S.water) if (hits(o.bb, vb)) { ctx.fillStyle = C.water; ctx.beginPath(); path(ctx, o.pts, true); ctx.fill(); }
    // Roads, faintly.
    for (const pass of [0, 1]) {
      for (const o of S.roads) {
        if (!hits(o.bb, vb, 30)) continue;
        ctx.strokeStyle = pass ? C.road : C.roadCase;
        ctx.lineWidth = (o.c >= 3 ? 14 : o.c === 2 ? 10 : 7) + (pass ? 0 : 3 * px);
        ctx.beginPath(); path(ctx, o.pts); ctx.stroke();
      }
    }
    // The field.
    for (const o of S.field) { ctx.fillStyle = C.field; ctx.beginPath(); path(ctx, o.pts, true); ctx.fill(); }
    ctx.fillStyle = C.grass;
    for (const o of S.grass) if (hits(o.bb, vb)) { ctx.beginPath(); path(ctx, o.pts, true); ctx.fill(); }
    // Grass mowing stripes near the runways.
    ctx.globalAlpha = 0.05; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 18;
    for (const { R, n } of rwys) for (const k of [-1, 1]) for (let d = 70; d < 150; d += 40) {
      ctx.beginPath(); ctx.moveTo(R.p0[0] + n[0] * d * k, R.p0[1] + n[1] * d * k); ctx.lineTo(R.p1[0] + n[0] * d * k, R.p1[1] + n[1] * d * k); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // Aprons and paved areas.
    for (const o of S.aprons) if (hits(o.bb, vb)) { ctx.fillStyle = C.apron; ctx.strokeStyle = C.apronEdge; ctx.lineWidth = Math.max(px, 0.6); ctx.beginPath(); path(ctx, o.pts, true); ctx.fill(); ctx.stroke(); }
    for (const o of S.paved) if (hits(o.bb, vb)) { ctx.fillStyle = C.paved; ctx.beginPath(); path(ctx, o.pts, true); ctx.fill(); }
    // Concrete slabs on the aprons, when close.
    if (zc > 1.2) {
      ctx.strokeStyle = 'rgba(120,120,112,0.18)'; ctx.lineWidth = px;
      for (const o of S.aprons) {
        if (!hits(o.bb, vb)) continue;
        ctx.save(); ctx.beginPath(); path(ctx, o.pts, true); ctx.clip();
        const [u0, v0, u1, v1] = o.bb;
        ctx.beginPath();
        for (let u = Math.floor(u0 / 7.5) * 7.5; u < u1; u += 7.5) { const a = fromAxis(u, v0); const c = fromAxis(u, v1); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); }
        for (let v = Math.floor(v0 / 7.5) * 7.5; v < v1; v += 7.5) { const a = fromAxis(u0, v); const c = fromAxis(u1, v); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); }
        ctx.stroke(); ctx.restore();
      }
    }
    // Stopways and blast pads.
    for (const o of S.stopways) {
      if (!hits(o.bb, vb, 60)) continue;
      ctx.strokeStyle = C.rwy; ctx.lineWidth = o.w || 45; ctx.lineCap = 'butt'; ctx.beginPath(); path(ctx, o.pts); ctx.stroke(); ctx.lineCap = 'round';
    }
    // Taxiways: shoulders, pavement, then (closer) edge lines.
    const tw = (e) => (e.kind === 'twy' ? 23 : e.kind === 'tl' ? 18 : e.kind === 'lead' ? 0 : 0);
    ctx.strokeStyle = C.shoulder;
    for (const { e, bb } of edges) { if (e.kind !== 'twy' || !hits(bb, vb, 30)) continue; ctx.lineWidth = tw(e) + 12; ctx.beginPath(); path(ctx, e.pts); ctx.stroke(); }
    for (const { e, bb } of edges) {
      if ((e.kind !== 'twy' && e.kind !== 'tl') || !hits(bb, vb, 30)) continue;
      ctx.strokeStyle = e.kind === 'twy' ? C.twy : C.tl; ctx.lineWidth = tw(e);
      ctx.beginPath(); path(ctx, e.pts); ctx.stroke();
    }
    // Runways.
    for (const { R, corners, bb, n, w: hw } of rwys) {
      if (!hits(bb, vb, 100)) continue;
      ctx.fillStyle = C.rwy; ctx.beginPath(); path(ctx, corners, true); ctx.fill();
      // Rubber deposits in the touchdown zones.
      ctx.globalAlpha = 0.25; ctx.fillStyle = '#2f3133';
      for (const k of [0, 1]) {
        const D = R.dirs[k]; const s0 = D.thr + 200; const s1 = D.thr + 900;
        const a = [D.p[0] + D.u[0] * s0, D.p[1] + D.u[1] * s0]; const c = [D.p[0] + D.u[0] * s1, D.p[1] + D.u[1] * s1];
        ctx.beginPath(); path(ctx, [[a[0] + n[0] * 6, a[1] + n[1] * 6], [c[0] + n[0] * 6, c[1] + n[1] * 6], [c[0] - n[0] * 6, c[1] - n[1] * 6], [a[0] - n[0] * 6, a[1] - n[1] * 6]], true); ctx.fill();
      }
      ctx.globalAlpha = 1;
      markings(ctx, R, n, hw, zc, px);
    }
    // Taxiway centrelines.
    if (zc > 0.12) {
      ctx.strokeStyle = C.yellow; ctx.lineWidth = Math.max(0.3, Math.min(0.9, 1.6 * px)) * (zc < 0.4 ? 2.4 : 1);
      if (zc < 0.4) ctx.globalAlpha = 0.6;
      ctx.beginPath();
      for (const { e, bb } of edges) { if (e.kind === 'rwy' || !hits(bb, vb, 10)) continue; path(ctx, e.pts); }
      ctx.stroke(); ctx.globalAlpha = 1;
    }
    // Edge lines, close.
    if (zc > 1.1) {
      ctx.strokeStyle = C.yellowDim; ctx.lineWidth = 0.25;
      for (const { e, bb } of edges) {
        if (e.kind !== 'twy' || !hits(bb, vb, 10)) continue;
        for (const k of [-1, 1]) {
          const pts = offsetLine(e.pts, k * 11);
          ctx.beginPath(); path(ctx, pts); ctx.stroke();
        }
      }
    }
    // Holding position markings: two solid and two dashed lines across the taxiway.
    for (const h of net.holds) {
      const v = net.V.get(h.v);
      const [u, vv] = toAxis(v.x, v.y);
      if (u < vb[0] - 40 || u > vb[2] + 40 || vv < vb[1] - 40 || vv > vb[3] + 40) continue;
      const e = net.E.get(h.outer[0]); const dir = e.a === h.v ? e.outA : e.outB;
      const nn = [-dir[1], dir[0]];
      ctx.strokeStyle = C.yellow; ctx.lineWidth = 0.45; ctx.lineCap = 'butt';
      for (const [d, dash] of [[-0.6, false], [-1.5, false], [0.9, true], [1.8, true]]) {
        ctx.setLineDash(dash ? [1.6, 1.2] : []);
        const c0 = [v.x + dir[0] * d, v.y + dir[1] * d];
        ctx.beginPath(); ctx.moveTo(c0[0] - nn[0] * 11, c0[1] - nn[1] * 11); ctx.lineTo(c0[0] + nn[0] * 11, c0[1] + nn[1] * 11); ctx.stroke();
      }
      ctx.setLineDash([]); ctx.lineCap = 'round';
    }
    // Stands: lead-in lines, stop bars, numbers.
    for (const s of net.stands) {
      const [u, vv] = toAxis(s.x, s.y);
      if (u < vb[0] - 100 || u > vb[2] + 100 || vv < vb[1] - 100 || vv > vb[3] + 100) continue;
      ctx.strokeStyle = C.yellow; ctx.lineWidth = Math.max(0.3, 1.2 * px);
      ctx.beginPath(); for (const id of s.lead) path(ctx, net.E.get(id).pts); ctx.stroke();
      const hd = s.hdg * Math.PI / 180; const fx = Math.sin(hd); const fy = Math.cos(hd);
      ctx.lineWidth = 0.6;
      ctx.beginPath(); ctx.moveTo(s.x - fy * 3, s.y + fx * 3); ctx.lineTo(s.x + fy * 3, s.y - fx * 3); ctx.stroke();
      // The stand's box (where its aircraft parks), faint.
      if (zc > 0.5) {
        const CODE = { A: 15, B: 24, C: 36, D: 52, E: 65, F: 80 }[s.code] || 36;
        ctx.strokeStyle = 'rgba(240,194,50,0.35)'; ctx.lineWidth = 0.3; ctx.setLineDash([2, 2]);
        const L = CODE * 1.05;
        const c0 = [s.x - fx * L / 2, s.y - fy * L / 2];
        ctx.beginPath(); path(ctx, [[c0[0] - fx * L / 2 + fy * CODE / 2, c0[1] - fy * L / 2 - fx * CODE / 2], [c0[0] + fx * L / 2 + fy * CODE / 2, c0[1] + fy * L / 2 - fx * CODE / 2], [c0[0] + fx * L / 2 - fy * CODE / 2, c0[1] + fy * L / 2 + fx * CODE / 2], [c0[0] - fx * L / 2 - fy * CODE / 2, c0[1] - fy * L / 2 + fx * CODE / 2]], true); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    // Buildings: shadows, walls (a little height), roofs.
    const sun = [0.5, -0.8];
    ctx.fillStyle = C.shadow;
    for (const o of S.buildings) {
      if (!hits(o.bb, vb, 60) || o.outline) continue;
      const k = Math.min(30, o.h) * 0.45;
      ctx.beginPath(); path(ctx, o.pts.map(([x, y]) => [x + sun[0] * k, y + sun[1] * k]), true); ctx.fill();
    }
    for (const o of S.buildings) {
      if (!hits(o.bb, vb, 20)) continue;
      const [fill, edge] = o.k === 'terminal' ? [C.terminal, C.terminalEdge] : o.k === 'hangar' ? [C.hangar, C.hangarEdge] : [C.bldg, C.bldgEdge];
      ctx.fillStyle = fill; ctx.strokeStyle = edge; ctx.lineWidth = Math.max(px, 0.5);
      ctx.beginPath(); path(ctx, o.pts, true);
      if (o.outline) { ctx.globalAlpha = 0.5; ctx.fill(); ctx.globalAlpha = 1; } else ctx.fill();
      ctx.stroke();
      if (o.k === 'terminal' && zc > 0.25 && !o.outline) {
        // A lighter roof inset and skylights.
        ctx.strokeStyle = C.terminalTop; ctx.lineWidth = 3; ctx.globalAlpha = 0.8;
        ctx.save(); ctx.beginPath(); path(ctx, o.pts, true); ctx.clip();
        ctx.beginPath(); path(ctx, o.pts, true); ctx.stroke();
        ctx.restore(); ctx.globalAlpha = 1;
      }
      if (o.k === 'hangar' && zc > 0.3) {
        // Roof ribs along the long side.
        ctx.save(); ctx.beginPath(); path(ctx, o.pts, true); ctx.clip();
        ctx.strokeStyle = 'rgba(90,100,110,0.25)'; ctx.lineWidth = 0.8;
        const [u0, v0, u1, v1] = o.bb; const along = (u1 - u0) > (v1 - v0);
        ctx.beginPath();
        if (along) for (let u = u0; u < u1; u += 6) { const a = fromAxis(u, v0); const c = fromAxis(u, v1); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); }
        else for (let v = v0; v < v1; v += 6) { const a = fromAxis(u0, v); const c = fromAxis(u1, v); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); }
        ctx.stroke(); ctx.restore();
      }
    }
    // The tower.
    for (const [x, y] of sc.towers || []) {
      ctx.fillStyle = C.shadow; ctx.beginPath(); ctx.ellipse(x + 14, y - 22, 7, 7, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#d9d6cf'; ctx.strokeStyle = '#7d8289'; ctx.lineWidth = 0.8;
      ctx.beginPath(); ctx.arc(x, y, 7.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = C.glass; ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#e8e6e0'; ctx.beginPath(); ctx.arc(x, y, 2.6, 0, Math.PI * 2); ctx.fill();
    }
    // Windsocks.
    for (const [x, y] of sc.windsocks || []) { ctx.fillStyle = '#ef6a21'; ctx.beginPath(); ctx.arc(x, y, 1.6, 0, Math.PI * 2); ctx.fill(); }
    // Labels: stand numbers, taxiway letters, runway designators (in screen space).
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const toS = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const dpr = r.dpr;
    if (zc > 0.55) {
      ctx.font = `700 ${Math.round(Math.min(13, 4 + zc * 3) * dpr)}px ${font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (const s of net.stands) {
        const hd = s.hdg * Math.PI / 180;
        const [X, Y] = toS(s.x + Math.sin(hd) * 6, s.y + Math.cos(hd) * 6);
        if (X < -30 || Y < -30 || X > w + 30 || Y > h + 30) continue;
        const tw2 = ctx.measureText(s.ref).width + 4 * dpr;
        ctx.fillStyle = '#1f2326'; ctx.fillRect(X - tw2 / 2, Y - 7 * dpr, tw2, 14 * dpr);
        ctx.fillStyle = C.yellow; ctx.fillText(s.ref, X, Y + 0.5);
      }
    }
    if (zc > 0.28) {
      // Taxiway letters, once per long stretch: yellow on black, as the signs are.
      ctx.font = `700 ${Math.round(11 * dpr)}px ${font}`;
      const placed = [];
      for (const { e } of edges) {
        if (e.kind !== 'twy' || !e.ref || e.len < 90) continue;
        const p = e.pts[Math.floor(e.pts.length / 2)];
        const [X, Y] = toS(p[0], p[1]);
        if (X < 0 || Y < 0 || X > w || Y > h) continue;
        if (placed.some(([a, c, ref]) => Math.hypot(a - X, c - Y) < 220 * dpr && ref === e.ref)) continue;
        if (placed.some(([a, c]) => Math.abs(a - X) < 22 * dpr && Math.abs(c - Y) < 14 * dpr)) continue;
        placed.push([X, Y, e.ref]);
        const tw2 = ctx.measureText(e.ref).width + 6 * dpr;
        ctx.fillStyle = '#111'; ctx.fillRect(X - tw2 / 2, Y - 8 * dpr, tw2, 16 * dpr);
        ctx.fillStyle = C.yellow; ctx.fillText(e.ref, X, Y + 0.5);
      }
    }
    // Terminal names.
    if (zc > 0.18) {
      ctx.font = `600 ${Math.round(12 * dpr)}px ${font}`;
      for (const o of S.buildings) {
        if (o.k !== 'terminal' || !o.n || o.bb[2] - o.bb[0] < 60) continue;
        const [u, v] = [(o.bb[0] + o.bb[2]) / 2, (o.bb[1] + o.bb[3]) / 2];
        const [X, Y] = toS(...fromAxis(u, v));
        if (X < 0 || Y < 0 || X > w || Y > h) continue;
        ctx.fillStyle = 'rgba(60,58,50,0.75)'; ctx.fillText(o.n.length > 28 ? `${o.n.slice(0, 27)}…` : o.n, X, Y);
      }
    }
  }

  function markings(ctx, R, n, hw, zc, px) {
    ctx.strokeStyle = C.white; ctx.fillStyle = C.white; ctx.lineCap = 'butt';
    // Edge lines.
    ctx.lineWidth = 0.9;
    for (const k of [-1, 1]) { ctx.beginPath(); ctx.moveTo(R.p0[0] + n[0] * (hw - 1.5) * k, R.p0[1] + n[1] * (hw - 1.5) * k); ctx.lineTo(R.p1[0] + n[0] * (hw - 1.5) * k, R.p1[1] + n[1] * (hw - 1.5) * k); ctx.stroke(); }
    // Centreline: 30 m stripes, 20 m gaps.
    ctx.lineWidth = 0.9; ctx.setLineDash([30, 20]);
    ctx.beginPath(); ctx.moveTo(R.p0[0] + R.u[0] * (R.thr[0] + 60), R.p0[1] + R.u[1] * (R.thr[0] + 60)); ctx.lineTo(R.p1[0] - R.u[0] * (R.thr[1] + 60), R.p1[1] - R.u[1] * (R.thr[1] + 60)); ctx.stroke();
    ctx.setLineDash([]);
    for (const k of [0, 1]) {
      const D = R.dirs[k];
      const at = (s, off) => [D.p[0] + D.u[0] * s + n[0] * off, D.p[1] + D.u[1] * s + n[1] * off];
      const rect = (s0, s1, o0, o1) => { ctx.beginPath(); path(ctx, [at(s0, o0), at(s1, o0), at(s1, o1), at(s0, o1)], true); ctx.fill(); };
      const t0 = D.thr;
      // Displaced threshold: arrows on the part before it.
      if (t0 > 30) {
        ctx.lineWidth = 0.9;
        for (let s = 20; s < t0 - 20; s += 60) { ctx.beginPath(); ctx.moveTo(...at(s, 0)); ctx.lineTo(...at(s + 25, 0)); ctx.stroke(); ctx.beginPath(); ctx.moveTo(...at(s + 25 - 6, 2)); ctx.lineTo(...at(s + 25, 0)); ctx.lineTo(...at(s + 25 - 6, -2)); ctx.stroke(); }
        rect(t0 - 0.9, t0, -hw + 1, hw - 1);
      }
      // Threshold bars ("piano keys").
      const bars = hw >= 22 ? 8 : 6;
      const bw = 1.8; const span = (hw - 3) / bars;
      for (let i = 0; i < bars; i++) for (const side of [-1, 1]) { const o = (i + 0.5) * span + 1.5; rect(t0 + 6, t0 + 36, side * (o - bw / 2), side * (o + bw / 2)); }
      // Designator.
      if (zc > 0.08) drawDesignator(ctx, D, at, t0 + 50);
      // Touchdown zone and aiming point.
      for (const s of [150, 300, 450, 600, 750, 900]) {
        if (s + t0 > R.len / 2 - 50) break;
        const w2 = s <= 150 ? 3 : s <= 450 ? 2 : 1;
        for (const side of [-1, 1]) for (let j = 0; j < w2; j++) { const o = 6 + j * 3; rect(t0 + s, t0 + s + 22, side * o, side * (o + 1.8)); }
      }
      if (R.len > 1200) for (const side of [-1, 1]) rect(t0 + 300, t0 + 360, side * 6, side * 15);
    }
    void zc; void px;
  }

  // Runway numbers, drawn as strokes (no font: the same everywhere), 9 m tall.
  const DIG = {
    0: [[0, 0, 1, 0], [1, 0, 1, 2], [1, 2, 0, 2], [0, 2, 0, 0]], 1: [[0.5, 0, 0.5, 2]], 2: [[0, 2, 1, 2], [1, 2, 1, 1], [1, 1, 0, 1], [0, 1, 0, 0], [0, 0, 1, 0]],
    3: [[0, 2, 1, 2], [1, 2, 1, 0], [1, 0, 0, 0], [0, 1, 1, 1]], 4: [[0, 2, 0, 1], [0, 1, 1, 1], [1, 2, 1, 0]], 5: [[1, 2, 0, 2], [0, 2, 0, 1], [0, 1, 1, 1], [1, 1, 1, 0], [1, 0, 0, 0]],
    6: [[1, 2, 0, 2], [0, 2, 0, 0], [0, 0, 1, 0], [1, 0, 1, 1], [1, 1, 0, 1]], 7: [[0, 2, 1, 2], [1, 2, 0.3, 0]], 8: [[0, 0, 1, 0], [1, 0, 1, 2], [1, 2, 0, 2], [0, 2, 0, 0], [0, 1, 1, 1]],
    9: [[1, 1, 0, 1], [0, 1, 0, 2], [0, 2, 1, 2], [1, 2, 1, 0], [1, 0, 0, 0]], L: [[0, 2, 0, 0], [0, 0, 1, 0]], R: [[0, 0, 0, 2], [0, 2, 1, 2], [1, 2, 1, 1], [1, 1, 0, 1], [0.4, 1, 1, 0]], C: [[1, 2, 0, 2], [0, 2, 0, 0], [0, 0, 1, 0]],
  };
  function drawDesignator(ctx, D, at, s0) {
    // Seen by a pilot landing: the digits read along the direction of landing.
    const num = D.des.replace(/[LRC]/, ''); const side = D.des.replace(/\d/g, '');
    const cw = 6; const chh = 9; const gap = 2.5;
    ctx.lineWidth = 1.4; ctx.lineCap = 'butt'; ctx.strokeStyle = C.white;
    const glyph = (g, sBase, oCentre) => {
      for (const [x0, y0, x1, y1] of DIG[g] || []) {
        const p = at(sBase + y0 * chh / 2, oCentre + (0.5 - x0) * cw); const q = at(sBase + y1 * chh / 2, oCentre + (0.5 - x1) * cw);
        ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
      }
    };
    const digits = num.split('');
    const total = digits.length * cw + (digits.length - 1) * gap;
    digits.forEach((dg, i) => glyph(dg, s0 + (side ? chh + 4 : 0), total / 2 - cw / 2 - i * (cw + gap)));
    if (side) glyph(side, s0, 0);
  }

  function offsetLine(pts, d) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]; const c = pts[Math.min(pts.length - 1, i + 1)];
      const dx = c[0] - a[0]; const dy = c[1] - a[1]; const l = Math.hypot(dx, dy) || 1;
      out.push([pts[i][0] - dy / l * d, pts[i][1] + dx / l * d]);
    }
    return out;
  }

  // ---- Lights (night) ----------------------------------------------------------------------------
  const glowSprite = (() => {
    const make = (rgb) => {
      const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(32, 32) : Object.assign(document.createElement('canvas'), { width: 32, height: 32 });
      const g = c.getContext('2d'); const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
      gr.addColorStop(0, `rgba(${rgb},1)`); gr.addColorStop(0.25, `rgba(${rgb},0.65)`); gr.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = gr; g.fillRect(0, 0, 32, 32); return c;
    };
    return { white: make('255,246,220'), green: make('90,255,140'), red: make('255,70,50'), blue: make('80,140,255'), amber: make('255,190,90'), flood: make('255,220,160') };
  })();
  function drawLights(ctx, m, zc, w, h) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const toS = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    const k = Math.max(0.5, Math.min(2.2, zc * 1.4)) * r.dpr;
    const dot = (sprite, x, y, R2 = 3) => { const [X, Y] = toS(x, y); if (X < -20 || Y < -20 || X > w + 20 || Y > h + 20) return; const s = R2 * k; ctx.drawImage(sprite, X - s, Y - s, 2 * s, 2 * s); };
    ctx.globalCompositeOperation = 'lighter';
    // Apron floodlights.
    for (const o of S.aprons) {
      const [u0, v0, u1, v1] = o.bb;
      ctx.globalAlpha = 0.45;
      for (let u = u0 + 40; u < u1; u += 90) for (let v = v0 + 40; v < v1; v += 90) { const [x, y] = fromAxis(u, v); dot(glowSprite.flood, x, y, 22); }
      ctx.globalAlpha = 1;
    }
    for (const { R, n, w: hw } of rwys) {
      // Edge lights every 60 m, centreline every 30 m.
      for (let s = 0; s <= R.len; s += 60) for (const kk of [-1, 1]) dot(glowSprite.white, R.p0[0] + R.u[0] * s + n[0] * (hw + 1) * kk, R.p0[1] + R.u[1] * s + n[1] * (hw + 1) * kk, 2.6);
      for (let s = 30; s < R.len; s += 30) dot(glowSprite.white, R.p0[0] + R.u[0] * s, R.p0[1] + R.u[1] * s, 1.6);
      for (const kk of [0, 1]) {
        const D = R.dirs[kk];
        // Threshold (green) and runway end (red) bars.
        for (let o = -hw; o <= hw; o += 4) {
          dot(glowSprite.green, D.p[0] + D.u[0] * D.thr + n[0] * o, D.p[1] + D.u[1] * D.thr + n[1] * o, 2.2);
          dot(glowSprite.red, D.p[0] - D.u[0] * 1 + n[0] * o, D.p[1] - D.u[1] * 1 + n[1] * o, 1.8);
        }
        // Approach lights: a line of white bars out 900 m, crossbars every 150 m.
        for (let s = 30; s <= 900; s += 30) {
          const x = D.p[0] + D.u[0] * (D.thr - s); const y = D.p[1] + D.u[1] * (D.thr - s);
          dot(glowSprite.white, x, y, 2.4);
          if (s % 150 === 0) for (let o = -15; o <= 15; o += 3) dot(glowSprite.white, x + n[0] * o, y + n[1] * o, 1.6);
        }
      }
    }
    // Taxiway centreline (green) and edge (blue, at junctions) lights.
    for (const { e } of edges) {
      if (e.kind === 'rwy' || e.kind === 'lead') continue;
      for (let s = 15; s < e.len; s += 30) { const i = Math.min(e.pts.length - 1, Math.floor((s / e.len) * (e.pts.length - 1))); const p = e.pts[i]; void p; }
      const step = 30; let acc = 0;
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1]; const c = e.pts[i]; const l = Math.hypot(c[0] - a[0], c[1] - a[1]);
        for (let s = (step - acc % step) % step; s < l; s += step) { const t = s / l; dot(e.zones.length ? glowSprite.amber : glowSprite.green, a[0] + (c[0] - a[0]) * t, a[1] + (c[1] - a[1]) * t, 1.3); }
        acc += l;
      }
    }
    for (const v of net.V.values()) if (v.junction) dot(glowSprite.blue, v.x, v.y, 2.2);
    // Terminals' windows.
    for (const o of S.buildings) {
      if (o.k !== 'terminal' || o.outline) continue;
      const n = Math.min(14, Math.round((o.bb[2] - o.bb[0]) * (o.bb[3] - o.bb[1]) / 1500));
      const hh = hashStr(String(o.pts[0][0]));
      for (let i = 0; i < n; i++) {
        const u = o.bb[0] + ((hh * (i + 3)) % 997) / 997 * (o.bb[2] - o.bb[0]);
        const v = o.bb[1] + ((hh * (i + 7)) % 991) / 991 * (o.bb[3] - o.bb[1]);
        const [x, y] = fromAxis(u, v); ctx.globalAlpha = 0.35; dot(glowSprite.amber, x, y, 4); ctx.globalAlpha = 1;
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  // ---- Aircraft ----------------------------------------------------------------------------------
  const shapes = new Map();
  const shapeOf = (cat) => {
    if (shapes.has(cat)) return shapes.get(cat);
    const Cc = CATEGORIES[cat]; const sh = silhouette(Cc);
    const P = (pts) => { const p = new Path2D(); p.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0], pts[i][1]); p.closePath(); return p; };
    const fus = P(sh.fus); const wings = new Path2D(); for (const w of sh.wings) wings.addPath(P(w)); const tail = new Path2D(); for (const t of sh.tail) tail.addPath(P(t));
    const all = new Path2D(); all.addPath(wings); all.addPath(tail); all.addPath(fus);
    const eng = new Path2D(); for (const e of sh.engines) { eng.rect(e.x - e.len / 2, e.y - e.wid / 2, e.len, e.wid); }
    const o = { sh, fus, wings, tail, all, eng, C: Cc };
    shapes.set(cat, o);
    return o;
  };
  const smooth = new Map();
  // How far behind its true position an aircraft is drawn: what it moved in the last second, less the share of the next second gone.
  function lagOf(a, st, frac) {
    let m = smooth.get(a.id);
    const key = `${a.state}|${a.path?.length ? a.path[0].e : ''}`;
    if (!m || m.t > st.t || m.key !== key) { m = { s: a.s, off: a.off || 0, t: st.t, moved: 0, key }; smooth.set(a.id, m); return 0; }
    if (m.t !== st.t) {
      const now = a.s + (a.off || 0); const then = m.s + m.off;
      m.moved = Math.max(0, Math.min(100, now - then)) / Math.max(1, st.t - m.t);
      m.s = a.s; m.off = a.off || 0; m.t = st.t;
    }
    return m.moved * Math.max(0, 1 - frac);
  }
  /** Where an aircraft is drawn: { x, y, hx, hy (unit heading of the nose), alt }. */
  function poseOf(a, st, frac) {
    if (a.state === 'circuit' || a.state === 'stack') return null;
    if (a.air) {
      if (a.state === 'final') {
        const R = net.rwyById.get(a.rwy); const D = R.dirs[a.dirK];
        const Cc = CATEGORIES[a.cat];
        const d = a.air.d + Cc.vapp * (1 - frac);
        const thr = [D.p[0] + D.u[0] * D.thr, D.p[1] + D.u[1] * D.thr];
        return { x: thr[0] - D.u[0] * d, y: thr[1] - D.u[1] * d, hx: D.u[0], hy: D.u[1], alt: Math.max(0, d * 0.0524) };
      }
      if (a.air.x !== undefined) {
        const s = a.air.s - a.air.v * (1 - frac);
        return { x: a.air.x + a.air.ux * s, y: a.air.y + a.air.uy * s, hx: a.air.ux, hy: a.air.uy, alt: Math.max(0, a.air.alt - a.air.climb * (1 - frac)) };
      }
      return null;
    }
    if (!a.path?.length) return null;
    const lag = a.state === 'roll' || a.state === 'landing' ? a.v * (1 - frac) : lagOf(a, st, frac);
    const s = a.s - lag;
    const p = pointAt(net, a, s).p; const q = pointAt(net, a, s - a.L * 0.9).p;
    let hx = p[0] - q[0]; let hy = p[1] - q[1]; const l = Math.hypot(hx, hy) || 1; hx /= l; hy /= l;
    if (a.rev) { hx = -hx; hy = -hy; }
    // The centre of the aircraft: half its length back from its nose (the leading point is the tail when pushed).
    const nose = a.rev ? q : p;
    const cx = nose[0] - hx * a.L / 2; const cy = nose[1] - hy * a.L / 2;
    let alt = 0;
    if (a.state === 'roll') { const Cc = CATEGORIES[a.cat]; alt = Math.max(0, (a.v - Cc.vr + 3) * 1.5); }
    return { x: cx, y: cy, hx, hy, alt, nose };
  }
  r.poseOf = poseOf;

  function drawAircraft(ctx, m, a, pose, ui, light, tms) {
    const o = shapeOf(a.cat);
    const lv = (opts.livery && opts.livery(a)) || { body: '#f4f4f2', tail: '#3d6fb6', stripe: '#3d6fb6', engine: '#d8dade', wing: '#cfd3d8', belly: '#e7e8ea' };
    // Zoomed out, an aircraft is drawn a little larger than life (at least about 18 pixels long), so it can be seen and tapped.
    const minPx = 18 * r.dpr; const realPx = o.C.len * r.cam.z;
    const sc2 = (1 + pose.alt / 900) * Math.min(2.6, Math.max(1, minPx / realPx));
    const ang2 = Math.atan2(pose.hy, pose.hx);
    // Shadow (off along the sun with height).
    const sh = 1.8 + pose.alt * 0.55;
    ctx.save();
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.translate(pose.x + sh * 0.5, pose.y - sh * 0.8);
    ctx.rotate(ang2);
    ctx.scale(sc2 / (1 + pose.alt / 900), sc2 / (1 + pose.alt / 900));
    ctx.fillStyle = pose.alt > 5 ? 'rgba(30,30,25,0.16)' : 'rgba(25,25,20,0.34)';
    ctx.fill(o.all);
    ctx.restore();
    ctx.save();
    ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]);
    ctx.translate(pose.x, pose.y);
    ctx.rotate(ang2);
    ctx.scale(sc2, sc2);
    // Small on screen: the silhouette and the tail's colour only.
    if (realPx * sc2 < 34 * r.dpr && ui.selected !== a.id) {
      ctx.strokeStyle = 'rgba(35,40,46,0.7)'; ctx.lineWidth = (1.4 * r.dpr) / (r.cam.z * sc2); ctx.stroke(o.all);
      ctx.fillStyle = shade(lv.wing || '#cfd3d8', 0.82); ctx.fill(o.all);
      ctx.fillStyle = lv.body || '#f4f4f2'; ctx.fill(o.fus);
      ctx.fillStyle = lv.tail; ctx.fillRect(-o.C.len / 2, -o.sh.fw / 2, o.C.len * 0.28, o.sh.fw);
      if (light < 0.999) { const [cr, cg, cb] = sky(Math.min(1, light + (a.air ? 0.15 : 0.38))); ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = `rgb(${cr},${cg},${cb})`; ctx.fill(o.all); ctx.globalCompositeOperation = 'source-over'; }
      ctx.restore();
      lights(a, pose, o, sc2, light, tms, m);
      return;
    }
    // An outline a screen pixel wide, so the aircraft stands out of the concrete.
    ctx.strokeStyle = 'rgba(35,40,46,0.75)'; ctx.lineWidth = (1.6 * r.dpr) / (r.cam.z * sc2); ctx.lineJoin = 'round';
    ctx.stroke(o.all);
    ctx.fillStyle = shade(lv.wing || '#cfd3d8', 0.82); ctx.fill(o.wings);
    ctx.fillStyle = shade(lv.tailplane || lv.wing || '#cfd3d8', 0.82); ctx.fill(o.tail);
    ctx.fillStyle = lv.engine || '#d8dade'; ctx.fill(o.eng);
    ctx.fillStyle = lv.body || '#f4f4f2'; ctx.fill(o.fus);
    // The airline's colours from above: the fin along the rear fuselage, a cheatline, the nose.
    const L = o.C.len; const fw = o.sh.fw;
    ctx.save(); ctx.clip(o.fus);
    if (lv.crown) { ctx.fillStyle = lv.crown; ctx.fillRect(-L / 2, -fw * 0.22, L, fw * 0.44); }
    ctx.fillStyle = lv.stripe || lv.tail; ctx.fillRect(-L / 2, fw * 0.32, L, fw * 0.18); ctx.fillRect(-L / 2, -fw * 0.5, L, fw * 0.18);
    ctx.fillStyle = lv.tail; ctx.fillRect(-L / 2, -fw * 0.5, L * (lv.tailLen ?? 0.3), fw);
    if (lv.nose) { ctx.fillStyle = lv.nose; ctx.fillRect(L / 2 - fw * 1.1, -fw, fw * 1.2, fw * 2); }
    ctx.restore();
    // The fin itself, a thin wedge on top.
    ctx.fillStyle = lv.tail; ctx.beginPath(); ctx.moveTo(-L / 2 + 0.3, 0); ctx.lineTo(-L / 2 + L * 0.2, fw * 0.12); ctx.lineTo(-L / 2 + L * 0.2, -fw * 0.12); ctx.closePath(); ctx.fill();
    if (lv.accent) { ctx.fillStyle = lv.accent; ctx.beginPath(); ctx.arc(-L / 2 + L * 0.11, 0, fw * 0.22, 0, Math.PI * 2); ctx.fill(); }
    // Engines' accents and the wingtips.
    if (lv.engineAccent) { ctx.fillStyle = lv.engineAccent; for (const e of o.sh.engines) ctx.fillRect(e.x + e.len / 2 - e.len * 0.25, e.y - e.wid / 2, e.len * 0.25, e.wid); }
    // Cockpit windows.
    ctx.fillStyle = '#26323a'; ctx.beginPath(); ctx.moveTo(L / 2 - fw * 0.25, 0); ctx.lineTo(L / 2 - fw * 0.85, fw * 0.32); ctx.lineTo(L / 2 - fw * 0.85, -fw * 0.32); ctx.closePath(); ctx.fill();
    // The fuselage's outline over the wings.
    ctx.strokeStyle = 'rgba(35,40,46,0.55)'; ctx.lineWidth = (1.1 * r.dpr) / (r.cam.z * sc2); ctx.stroke(o.fus);
    // At night, a lighter shade of the sky over the aircraft (floodlit, it stands out of the dark).
    if (light < 0.999) {
      const [cr, cg, cb] = sky(Math.min(1, light + (a.air ? 0.15 : 0.38)));
      ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = `rgb(${cr},${cg},${cb})`; ctx.fill(o.all); ctx.globalCompositeOperation = 'source-over';
    }
    // Selected: a ring.
    if (ui.selected === a.id) { ctx.strokeStyle = '#ffcf33'; ctx.lineWidth = Math.max(0.8, 2 / r.scale()); ctx.beginPath(); ctx.arc(0, 0, Math.max(o.C.span, L) * 0.62, 0, Math.PI * 2); ctx.stroke(); }
    ctx.restore();
    lights(a, pose, o, sc2, light, tms, m);
  }

  function lights(a, pose, o, sc2, light, tms, m) {
    const L = o.C.len;
    // Lights: nav (red left, green right, white tail), beacon and strobes (screen space glows).
    const engines = !['static', 'parked'].includes(a.state) && !(a.state === 'ready');
    const night = 1 - light;
    if (night > 0.15 || pose.alt > 0) {
      const tip = o.sh.wingTip; const toW = (fx, fy) => [pose.x + (pose.hx * fx - pose.hy * fy) * sc2, pose.y + (pose.hy * fx + pose.hx * fy) * sc2];
      const S2 = (x, y) => r.toScreen(x, y, m);
      const k2 = Math.max(0.8, Math.min(2.4, r.scale() * 0.9)) * r.dpr;
      const glow = (sp, x, y, rr) => { const [X, Y] = S2(x, y); glows.push([sp, X - rr * k2, Y - rr * k2, 2 * rr * k2]); };
      if (engines || a.state === 'push') {
        glow(glowSprite.red, ...toW(tip[0], tip[1]), 3); glow(glowSprite.green, ...toW(tip[0], -tip[1]), 3); glow(glowSprite.white, ...toW(-L / 2, 0), 2.5);
        if (Math.floor(tms / 600 + hashStr(a.id) % 7) % 2 === 0) glow(glowSprite.red, ...toW(0, 0), 4);
        if (['roll', 'lineup', 'lined', 'final', 'airborne', 'goaround', 'landing'].includes(a.state) && Math.floor(tms / 120) % 9 === 0) { glow(glowSprite.white, ...toW(tip[0], tip[1]), 5); glow(glowSprite.white, ...toW(tip[0], -tip[1]), 5); }
        if (['roll', 'final', 'landing', 'lined', 'airborne', 'goaround'].includes(a.state)) { const [x, y] = toW(L / 2 + 14, 0); glow(glowSprite.flood, x, y, 14); }
      } else if (night > 0.3) { glow(glowSprite.white, ...toW(-L / 2, 0), 1.5); }
    }
    }

  // Vehicles: a box with a cab, in world metres.
  function vehicle(ctx, m, x, y, hx, hy, len, wid, col, cab = '#334') {
    ctx.save(); ctx.setTransform(m[0], m[1], m[2], m[3], m[4], m[5]); ctx.translate(x, y); ctx.rotate(Math.atan2(hy, hx));
    ctx.fillStyle = 'rgba(30,30,25,0.25)'; ctx.fillRect(-len / 2 + 0.4, -wid / 2 - 0.5, len, wid);
    ctx.fillStyle = col; ctx.fillRect(-len / 2, -wid / 2, len, wid);
    ctx.fillStyle = cab; ctx.fillRect(len / 2 - len * 0.28, -wid / 2 + 0.2, len * 0.22, wid - 0.4);
    if (r.light < 0.999) { const [cr, cg, cb] = sky(Math.min(1, r.light + 0.38)); ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = `rgb(${cr},${cg},${cb})`; ctx.fillRect(-len / 2, -wid / 2, len, wid); ctx.globalCompositeOperation = 'source-over'; }
    ctx.restore();
  }

  // ---- Drawing -----------------------------------------------------------------------------------
  // Only the part of a cached layer that is on screen.
  function blit(ctx, img, p, W, H) {
    const k = p.k;
    const sx = Math.max(0, -p.X / k); const sy = Math.max(0, -p.Y / k);
    const sw = Math.min(img.width - sx, W / k - Math.max(0, p.X / k) + 1); const sh = Math.min(img.height - sy, H / k - Math.max(0, p.Y / k) + 1);
    if (sw <= 0 || sh <= 0) return;
    ctx.drawImage(img, sx, sy, sw, sh, Math.max(0, p.X), Math.max(0, p.Y), sw * k, sh * k);
  }
  let glows = [];
  r.draw = (st, ui = {}) => {
    r.resize();
    glows = [];
    const ctx = canvas.getContext('2d');
    const W = canvas.width; const H = canvas.height;
    const light = ui.light ?? 1;
    const night = light < 0.55;
    if (needLayers(night)) renderLayers(night);
    const p = placeLayers();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.fillStyle = C.land; ctx.fillRect(0, 0, W, H);
    blit(ctx, layers.ground, p, W, H);
    // Night: the sky's colour over the ground, then its lights.
    if (light < 0.999) {
      const [cr, cg, cb] = sky(light);
      ctx.globalCompositeOperation = 'multiply'; ctx.fillStyle = `rgb(${cr},${cg},${cb})`; ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'source-over';
      if (night && layers.lights && layers.cam?.lights) {
        ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = Math.min(1, (0.55 - light) * 3);
        blit(ctx, layers.lights, p, W, H);
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      }
    }
    const m = r.matrix();
    r.light = light;
    const tms = ui.t ?? performance.now();
    const frac = ui.frac ?? 1;
    if (st) {
      // Stop bars at the holding points of runways in use: red unless cleared through.
      const lit = new Set();
      for (const a of st.ac) for (const z of Object.keys(a.clr || {})) lit.add(z);
      ctx.setTransform(...m);
      for (const h of net.holds) {
        const rw = st.rw[h.rwy];
        if (!rw || rw.use === 'off') continue;
        const v = net.V.get(h.v); const e = net.E.get(h.outer[0]); const dir = e.a === h.v ? e.outA : e.outB; const nn = [-dir[1], dir[0]];
        const green = st.ac.some((a) => a.clr?.[h.rwy] && a.path?.some((x) => x.e === h.inner[0] || x.e === h.outer[0]));
        ctx.strokeStyle = green ? '#3fe07a' : '#ff3b2e'; ctx.lineWidth = Math.max(0.8, 1.6 / r.scale()); ctx.globalAlpha = night || st.lvp ? 1 : 0.7;
        ctx.beginPath(); ctx.moveTo(v.x - nn[0] * 12 - dir[0] * 3, v.y - nn[1] * 12 - dir[1] * 3); ctx.lineTo(v.x + nn[0] * 12 - dir[0] * 3, v.y + nn[1] * 12 - dir[1] * 3); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      // Closed taxiways: crosses.
      for (const [eid] of Object.entries(st.closed?.e || {})) {
        const e = net.E.get(Number(eid)); if (!e) continue;
        const mid = e.pts[Math.floor(e.pts.length / 2)];
        ctx.strokeStyle = '#ff9a1f'; ctx.lineWidth = 2.2;
        ctx.beginPath(); ctx.moveTo(mid[0] - 6, mid[1] - 6); ctx.lineTo(mid[0] + 6, mid[1] + 6); ctx.moveTo(mid[0] - 6, mid[1] + 6); ctx.lineTo(mid[0] + 6, mid[1] - 6); ctx.stroke();
      }
      // The selected aircraft's route, glowing.
      const sel = ui.selected ? st.ac.find((a) => a.id === ui.selected) : null;
      const showRoute = (steps, from, col) => {
        ctx.strokeStyle = col; ctx.lineWidth = Math.max(3, 5 / r.scale()); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        ctx.beginPath(); let first = true;
        for (const s of steps) { const e = net.E.get(s.e); const pts = s.d === 1 ? e.pts : [...e.pts].reverse(); for (const q of pts) { if (first) { ctx.moveTo(q[0], q[1]); first = false; } else ctx.lineTo(q[0], q[1]); } }
        ctx.stroke(); void from;
      };
      if (sel?.path?.length) {
        const i0 = Math.max(0, sel.path.findIndex((_, i) => sel.cum[i] + net.E.get(sel.path[i].e).len > sel.s));
        const ahead = sel.path.slice(i0).filter((_, i) => sel.cum[i0 + i] < sel.endS);
        showRoute(ahead, sel, 'rgba(255,207,51,0.55)');
      }
      if (ui.route) showRoute(ui.route, null, 'rgba(120,200,255,0.6)');
      // Ground vehicles on the runway: an inspection car, fire trucks.
      for (const R of net.runways) {
        const rw = st.rw[R.id];
        if (rw?.closed && rw.inspect) {
          const s = ((st.t - rw.inspect.t0) * 14) % (R.len * 2); const d = s < R.len ? s : 2 * R.len - s;
          const x = R.p0[0] + R.u[0] * d; const y = R.p0[1] + R.u[1] * d;
          vehicle(ctx, m, x + -R.u[1] * 8, y + R.u[0] * 8, s < R.len ? R.u[0] : -R.u[0], s < R.len ? R.u[1] : -R.u[1], 5, 2.2, '#f5d01b');
          if (Math.floor(tms / 300) % 2) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); const [X, Y] = r.toScreen(x + -R.u[1] * 8, y + R.u[0] * 8, m); ctx.globalCompositeOperation = 'lighter'; ctx.drawImage(glowSprite.amber, X - 10 * r.dpr, Y - 10 * r.dpr, 20 * r.dpr, 20 * r.dpr); ctx.restore(); }
        }
      }
      // Aircraft: on the ground first, then in the air; the parked ones once their stand is on screen.
      const vb = viewBox(m, W, H);
      const order = [...st.ac].sort((a, c) => (a.air ? 1 : 0) - (c.air ? 1 : 0));
      for (const a of order) {
        const pose = poseOf(a, st, frac);
        if (!pose) continue;
        const [u, v] = toAxis(pose.x, pose.y);
        if (u < vb[0] - 120 || u > vb[2] + 120 || v < vb[1] - 120 || v > vb[3] + 120) continue;
        // Jet bridges reach parked aircraft at contact stands.
        if ((a.state === 'parked' || a.state === 'ready' || a.state === 'static') && a.stand) {
          const s = net.standByRef.get(a.stand);
          if (s?.contact && s.gx !== undefined) {
            const Cc = CATEGORIES[a.cat];
            const door = [pose.x + pose.hx * Cc.len * 0.32 - pose.hy * (Cc.span > 50 ? 3.2 : 2.2), pose.y + pose.hy * Cc.len * 0.32 + pose.hx * (Cc.span > 50 ? 3.2 : 2.2)];
            const dx = door[0] - s.gx; const dy = door[1] - s.gy; const l = Math.hypot(dx, dy);
            if (l < 70) {
              ctx.save(); ctx.setTransform(...m);
              ctx.strokeStyle = 'rgba(40,40,30,0.25)'; ctx.lineWidth = 4; ctx.lineCap = 'butt'; ctx.beginPath(); ctx.moveTo(s.gx + 1, s.gy - 1.5); ctx.lineTo(door[0] + 1, door[1] - 1.5); ctx.stroke();
              ctx.strokeStyle = '#b9bdc2'; ctx.lineWidth = 3.4; ctx.beginPath(); ctx.moveTo(s.gx, s.gy); ctx.lineTo(door[0], door[1]); ctx.stroke();
              ctx.strokeStyle = '#8e949b'; ctx.lineWidth = 0.4; ctx.beginPath(); ctx.moveTo(s.gx, s.gy); ctx.lineTo(door[0], door[1]); ctx.stroke();
              ctx.fillStyle = '#6d737a'; ctx.fillRect(door[0] - 1.6, door[1] - 1.6, 3.2, 3.2);
              ctx.restore();
            }
          } else if (s && (a.state === 'ready' || (a.state === 'parked' && a.readyT && st.t > a.readyT - 1800))) {
            // A bus beside a remote stand while it boards.
            { const Cc = CATEGORIES[a.cat]; const off = Cc.span * 0.32 + 3; const fwd = Cc.len * 0.32;
              vehicle(ctx, m, pose.x + pose.hy * off + pose.hx * fwd, pose.y - pose.hx * off + pose.hy * fwd, pose.hx, pose.hy, 12, 2.6, '#4f86c6', '#24384f'); }
          }
        }
        // De-icing rigs.
        if (a.deicing && a.deicing > st.t) {
          for (const k of [-1, 1]) {
            const x = pose.x - pose.hy * k * 12; const y = pose.y + pose.hx * k * 12;
            vehicle(ctx, m, x, y, pose.hx, pose.hy, 8, 2.8, '#f07b1e');
            ctx.save(); ctx.setTransform(...m); ctx.fillStyle = 'rgba(255,170,60,0.25)'; ctx.beginPath(); ctx.arc(pose.x - pose.hy * k * 6, pose.y + pose.hx * k * 6, 7, 0, Math.PI * 2); ctx.fill(); ctx.restore();
          }
        }
        drawAircraft(ctx, m, a, pose, ui, light, tms);
        // The tug at the nose while pushing.
        if (a.state === 'push' && st.t >= (a.pushAt ?? 0) - 40) vehicle(ctx, m, pose.nose[0] + pose.hx * 3, pose.nose[1] + pose.hy * 3, -pose.hx, -pose.hy, 6, 2.6, '#e8c21f', '#3a3a3a');
        // A follow-me car ahead of arrivals going to remote stands.
        if (a.state === 'taxi-in' && a.to && !net.standByRef.get(a.to)?.contact && a.path?.length) {
          const q = pointAt(net, a, Math.min(a.endS, a.s + 45 - (1 - frac) * a.v)).p; const q2 = pointAt(net, a, Math.min(a.endS, a.s + 50)).p;
          const l = Math.hypot(q2[0] - q[0], q2[1] - q[1]) || 1;
          vehicle(ctx, m, q[0], q[1], (q2[0] - q[0]) / l, (q2[1] - q[1]) / l, 4.6, 1.9, '#f4d21c', '#1d1d1d');
        }
        // Fire trucks round an emergency stopped on the runway.
        if (a.state === 'stopped') for (let k = 0; k < 3; k++) { const an = k * 2.1 + 0.4; vehicle(ctx, m, pose.x + Math.cos(an) * 30, pose.y + Math.sin(an) * 30, -Math.cos(an), -Math.sin(an), 9, 3, '#d9281c'); }
      }
      // Passengers at the gates where a departure is boarding (a few dots, cheaply).
      if (r.scale() > 0.9) {
        ctx.save(); ctx.setTransform(...m); ctx.fillStyle = 'rgba(60,60,70,0.7)';
        for (const a of st.ac) {
          if (!(a.state === 'parked' || a.state === 'ready') || !a.stand) continue;
          const s = net.standByRef.get(a.stand); if (!s?.contact || s.gx === undefined) continue;
          const n = a.state === 'ready' ? 3 : 9; const hh = hashStr(a.id);
          for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.arc(s.gx + ((hh >> i) % 9) - 4, s.gy + ((hh >> (i + 3)) % 9) - 4, 0.35, 0, Math.PI * 2); ctx.fill(); }
        }
        ctx.restore();
      }
    }
    // The aircraft's lights, over the night.
    if (glows.length) {
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalCompositeOperation = 'lighter';
      for (const [sp, x, y, d] of glows) ctx.drawImage(sp, x, y, d, d);
      ctx.globalCompositeOperation = 'source-over';
    }
    if (st) {
      // Labels: callsigns of the moving aircraft.
      if (opts.label) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.font = `600 ${Math.round(11 * r.dpr)}px ${font}`; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        const far = r.scale() < 0.22;
        for (const a of st.ac) {
          if (a.state === 'static' || (a.state === 'parked' && ui.selected !== a.id)) continue;
          // From far away: only the selected one, and those on final.
          if (far && ui.selected !== a.id && a.state !== 'final') continue;
          const pose = poseOf(a, st, frac); if (!pose) continue;
          const [X, Y] = r.toScreen(pose.x, pose.y, m);
          if (X < -50 || Y < -20 || X > W + 50 || Y > H + 20) continue;
          const txt = opts.label(a);
          const off = Math.max(10, CATEGORIES[a.cat].span * 0.4 * r.cam.z);
          const tw = ctx.measureText(txt).width;
          ctx.fillStyle = a.id === ui.selected ? 'rgba(255,207,51,0.92)' : 'rgba(20,26,30,0.72)';
          ctx.fillRect(X + off - 3 * r.dpr, Y - 8 * r.dpr, tw + 6 * r.dpr, 16 * r.dpr);
          ctx.fillStyle = a.id === ui.selected ? '#111' : '#f1f1ea'; ctx.fillText(txt, X + off, Y + 0.5);
        }
      }
        }
    // Weather.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const fog = ui.fog || 0;
    if (fog > 0) {
      const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.08, W / 2, H / 2, Math.max(W, H) * 0.65);
      const fc = light > 0.5 ? '226,228,226' : '60,66,80';
      g.addColorStop(0, `rgba(${fc},${0.25 * fog})`); g.addColorStop(1, `rgba(${fc},${0.92 * fog})`);
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    if (ui.rain > 0 || ui.snow > 0) {
      const n = Math.round(160 * Math.max(ui.rain || 0, ui.snow || 0));
      ctx.strokeStyle = ui.snow ? 'rgba(255,255,255,0.85)' : 'rgba(200,210,225,0.45)'; ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = r.dpr;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const h1 = hashStr(`p${i}`);
        const sp = ui.snow ? 0.03 : 0.9;
        const x = ((h1 % 1000) / 1000 * W + tms * sp * 0.2) % W; const y = (((h1 >> 10) % 1000) / 1000 * H + tms * sp) % H;
        if (ui.snow) { ctx.moveTo(x + 1.2 * r.dpr, y); ctx.arc(x, y, 1.2 * r.dpr, 0, Math.PI * 2); } else { ctx.moveTo(x, y); ctx.lineTo(x - 3 * r.dpr, y + 12 * r.dpr); }
      }
      if (ui.snow) ctx.fill(); else ctx.stroke();
    }
    // Credit.
    ctx.font = `${Math.round(10 * r.dpr)}px ${font}`; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = light > 0.5 ? 'rgba(40,40,40,0.65)' : 'rgba(230,230,230,0.6)';
    ctx.fillText(opts.credit || '© OpenStreetMap contributors', W - 6 * r.dpr, H - 6 * r.dpr);
  };

  // ---- Hit testing -------------------------------------------------------------------------------
  r.hit = (cssX, cssY, st) => {
    const [wx, wy] = r.toWorld(cssX * r.dpr, cssY * r.dpr);
    const tol = 14 / r.scale();
    let best = null;
    const consider = (kind, id, d, lim) => { if (d < lim && (!best || d < best.d)) best = { kind, id, d }; };
    if (st) for (const a of st.ac) {
      const pose = poseOf(a, st, 1); if (!pose) continue;
      const Cc = CATEGORIES[a.cat];
      consider('aircraft', a.id, Math.hypot(pose.x - wx, pose.y - wy) * 0.8, Math.max(Cc.len * 0.6, tol));
    }
    if (best) return best;
    for (const s of net.stands) consider('stand', s.ref, Math.hypot(s.x - wx, s.y - wy), Math.max(18, tol));
    for (const h of net.holds) { const v = net.V.get(h.v); consider('hold', h.v, Math.hypot(v.x - wx, v.y - wy), Math.max(16, tol)); }
    if (best) return best;
    for (const e of net.E.values()) {
      if (e.kind === 'lead') continue;
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1]; const c = e.pts[i]; const dx = c[0] - a[0]; const dy = c[1] - a[1]; const l2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((wx - a[0]) * dx + (wy - a[1]) * dy) / l2));
        consider(e.kind === 'rwy' ? 'runway' : 'edge', e.kind === 'rwy' ? e.rwy : e.id, Math.hypot(a[0] + dx * t - wx, a[1] + dy * t - wy), Math.max(14, tol));
      }
    }
    return best;
  };
  r.vpos = (vid) => { const v = net.V.get(vid); return v ? [v.x, v.y] : null; };
  void stepEnd;
  return r;
}
