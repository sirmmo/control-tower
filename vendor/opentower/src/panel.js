// The control panel: a tidy schematic of the movement area, for setting routes and seeing
// conflicts, as a ground movement display shows it. Every block is a straight line between its two
// vertices, in the living view's orientation (the main runway across); blocks are dark when free,
// amber when an aircraft has reserved them, red under an aircraft, dashed where a route will go;
// runway zones are tinted; stop bars red or green; stands are small boxes with their numbers
// (filled when taken); aircraft are arrows with data blocks (callsign, category, state). Along the
// top, the arrival sequence: each arrival runway's final approach as a ribbon, the aircraft on it
// and the gaps between them against the spacing they need, and the holding stack.
//
//   const p = createPanel(canvas, net, { label(ac), font })
//   p.draw(st, ui)   ui: { selected, route (steps), frac, aman: true }
//   p.fit(), zoomAt, pan, hit(x, y, st) -> { kind, id }, resize(), metrics() -> { crossings, overlaps }
import { CATEGORIES, arrivalGap } from './aircraft.js';
import { pointAt } from './movement.js';
import { segCross } from './geo.js';

const K = {
  bg: '#0f161b', grid: '#16212a', free: '#3f4f59', zone: '#5d4a2a', rwy: '#26333b', rwyEdge: '#55666f', reserved: '#f2c84b', occupied: '#ff5a4a',
  route: '#7ec8ff', stand: '#5f707a', standTaken: '#9fb2bd', text: '#c9d4d9', dim: '#7c8b93', closed: '#ff9a1f', green: '#3fe07a', red: '#ff3b2e',
  dep: '#7ec8ff', arr: '#ffcf6b', ground: '#d6e2e8',
};

export function createPanel(canvas, net, opts = {}) {
  const R0 = net.runways[0];
  const ang = Math.atan2(R0.u[1], R0.u[0]);
  const ca = Math.cos(ang); const sa = Math.sin(ang);
  const font = opts.font || 'ui-sans-serif, system-ui, sans-serif';
  const r = { canvas, net, cam: { u: 0, v: 0, z: 1 }, orient: 0, dpr: 1 };
  const toAxis = (x, y) => [x * ca + y * sa, -x * sa + y * ca];
  // Straightened blocks: from vertex to vertex.
  const V = net.V;
  const seg = new Map();
  for (const e of net.E.values()) { const a = V.get(e.a); const b = V.get(e.b); seg.set(e.id, [[a.x, a.y], [b.x, b.y]]); }
  const matrix = (cam, W, H, orient) => {
    const z = cam.z;
    if (orient === 0) return [z * ca, z * sa, z * sa, -z * ca, W / 2 - z * cam.u, H / 2 + z * cam.v];
    return [z * sa, -z * ca, -z * ca, -z * sa, W / 2 + z * cam.v, H / 2 + z * cam.u];
  };
  r.matrix = () => matrix(r.cam, canvas.width, canvas.height, r.orient);
  r.toScreen = (x, y, m = r.matrix()) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  r.toWorld = (X, Y) => { const [a, b, c, d, e, f] = r.matrix(); const det = a * d - b * c; const x = X - e; const y = Y - f; return [(d * x - c * y) / det, (-b * x + a * y) / det]; };
  r.resize = () => {
    const dpr = Math.min(canvas.clientWidth < 600 ? 1.5 : 2, window.devicePixelRatio || 1);
    const W = Math.round(canvas.clientWidth * dpr); const H = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    r.dpr = dpr;
    r.orient = H > W * 1.15 ? 1 : 0;
  };
  const amanH = () => (opts.aman === false ? 0 : Math.round((r.orient ? 64 : 58) * r.dpr));
  r.fit = (pad = 14) => {
    r.resize();
    let u0 = Infinity; let u1 = -Infinity; let v0 = Infinity; let v1 = -Infinity;
    for (const v of V.values()) { const [u, w] = toAxis(v.x, v.y); u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, w); v1 = Math.max(v1, w); }
    const W = canvas.width; const H = canvas.height - amanH(); const p = pad * r.dpr;
    const [w, h] = r.orient === 0 ? [u1 - u0, v1 - v0] : [v1 - v0, u1 - u0];
    // Room for the runways' designators beyond their ends.
    const ends = 34 * r.dpr;
    const z = Math.min((W - 2 * p - (r.orient === 0 ? 2 * ends : 0)) / Math.max(1, w), (H - 2 * p - (r.orient === 1 ? 2 * ends : 0)) / Math.max(1, h));
    r.cam = { u: (u0 + u1) / 2, v: (v0 + v1) / 2, z };
    // Centre below the arrival ribbon.
    if (r.orient === 0) r.cam.v += amanH() / 2 / z; else r.cam.u += 0;
    r.minZ = z * 0.6;
  };
  r.zoomAt = (f, cssX, cssY) => {
    const X = cssX * r.dpr; const Y = cssY * r.dpr;
    const [wx, wy] = r.toWorld(X, Y);
    r.cam.z = Math.max(r.minZ || 0.01, Math.min(10 * r.dpr, r.cam.z * f));
    const [nx, ny] = r.toWorld(X, Y);
    const [du, dv] = toAxis(wx - nx, wy - ny);
    r.cam.u += du; r.cam.v += dv;
  };
  r.pan = (dx, dy) => { const X = dx * r.dpr; const Y = dy * r.dpr; if (r.orient === 0) { r.cam.u -= X / r.cam.z; r.cam.v += Y / r.cam.z; } else { r.cam.v += X / r.cam.z; r.cam.u += Y / r.cam.z; } };
  r.centreOn = (x, y, z) => { const [u, v] = toAxis(x, y); r.cam.u = u; r.cam.v = v; if (z) r.cam.z = Math.max(r.cam.z, z * r.dpr); };
  r.scale = () => r.cam.z / r.dpr;

  /** Tidiness: pairs of straightened blocks that cross away from a shared vertex, and stand labels that overlap. */
  r.metrics = () => {
    const list = [...net.E.values()].filter((e) => e.kind !== 'lead');
    let crossings = 0;
    const CELL = 120; const grid = new Map();
    for (const e of list) { const [a, b] = seg.get(e.id); const cx = Math.floor((a[0] + b[0]) / 2 / CELL); const cy = Math.floor((a[1] + b[1]) / 2 / CELL); const k = `${cx},${cy}`; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(e); }
    for (const e of list) {
      const [a, b] = seg.get(e.id);
      const cx = Math.floor((a[0] + b[0]) / 2 / CELL); const cy = Math.floor((a[1] + b[1]) / 2 / CELL);
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (const f of grid.get(`${cx + dx},${cy + dy}`) || []) {
        if (f.id <= e.id || f.a === e.a || f.a === e.b || f.b === e.a || f.b === e.b) continue;
        const [c, d] = seg.get(f.id);
        const x = segCross(a, b, c, d);
        if (x && x.t > 0.02 && x.t < 0.98 && x.u > 0.02 && x.u < 0.98) crossings++;
      }
    }
    let overlaps = 0;
    const st = net.stands;
    for (let i = 0; i < st.length; i++) for (let j = i + 1; j < st.length; j++) if (Math.hypot(st[i].x - st[j].x, st[i].y - st[j].y) < 8) overlaps++;
    return { crossings, overlaps, blocks: list.length };
  };

  // The picture that does not change from frame to frame (free blocks, runways, stands, letters),
  // drawn once for a camera and reused.
  let cache = null; let cacheKey = '';
  function staticLayer(W, H, m, dpr, z) {
    const key = `${W}|${H}|${m.map((x) => x.toFixed(3)).join(',')}`;
    if (cache && key === cacheKey) return cache;
    if (!cache) cache = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(W, H) : document.createElement('canvas');
    if (cache.width !== W || cache.height !== H) { cache.width = W; cache.height = H; }
    cacheKey = key;
    const ctx = cache.getContext('2d');
    const S = (x, y) => r.toScreen(x, y, m);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = K.bg; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = K.grid; ctx.lineWidth = 1;
    const step = 500 * z;
    if (step > 20) { const [ox, oy] = S(0, 0); ctx.beginPath(); for (let x = ((ox % step) + step) % step; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); } for (let y = ((oy % step) + step) % step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); } ctx.stroke(); }
    // Runways: bars.
    for (const R of net.runways) {
      const [a, b] = [S(...R.p0), S(...R.p1)];
      ctx.lineCap = 'butt';
      ctx.strokeStyle = K.rwyEdge; ctx.lineWidth = Math.max(8 * dpr, R.width * z) + 4 * dpr; ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
      ctx.strokeStyle = K.rwy; ctx.lineWidth = Math.max(8 * dpr, R.width * z); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
      ctx.strokeStyle = '#8796a0'; ctx.lineWidth = dpr; ctx.setLineDash([6 * dpr, 6 * dpr]); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); ctx.setLineDash([]);
    }
    const lw = Math.max(1.5, Math.min(4, z * 9));
    ctx.lineCap = 'round';
    for (const e of net.E.values()) {
      if (e.kind === 'rwy') continue;
      const w = (e.kind === 'lead' ? 0.6 : e.kind === 'tl' ? 0.8 : 1) * lw * dpr;
      const [a, b] = seg.get(e.id); const A = S(...a); const B = S(...b);
      ctx.strokeStyle = e.zones.length ? K.zone : e.kind === 'lead' ? '#2f3c44' : K.free; ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(...A); ctx.lineTo(...B); ctx.stroke();
    }
    // Taxiway letters.
    if (z > 0.18) {
      ctx.font = `600 ${Math.round(10 * dpr)}px ${font}`; ctx.fillStyle = '#9aa9b1'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const lab = [];
      for (const e of net.E.values()) {
        if (e.kind !== 'twy' || !e.ref || e.len < 120) continue;
        const [a, b] = seg.get(e.id); const M = S((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        if (M[0] < 0 || M[1] < 0 || M[0] > W || M[1] > H) continue;
        if (lab.some(([x, y, ref]) => Math.hypot(x - M[0], y - M[1]) < (ref === e.ref ? 160 : 26) * dpr)) continue;
        lab.push([M[0], M[1], e.ref]);
        ctx.fillText(e.ref, M[0], M[1] - 8 * dpr);
      }
    }
    // Stand numbers.
    if (z * 30 > 9) {
      ctx.font = `${Math.round(9 * dpr)}px ${font}`; ctx.fillStyle = K.dim;
      const placed = [];
      for (const s of net.stands) {
        const [X, Y] = S(s.x, s.y);
        if (X < -20 || Y < -20 || X > W + 20 || Y > H + 20) continue;
        const q = Math.max(2.5, Math.min(6, z * 10)) * dpr;
        if (!placed.some(([a, b]) => Math.abs(a - X) < 16 * dpr && Math.abs(b - Y) < 10 * dpr)) { placed.push([X, Y]); ctx.fillText(s.ref, X, Y + q + 7 * dpr); }
      }
    }
    return cache;
  }

  r.draw = (st, ui = {}) => {
    r.resize();
    const ctx = canvas.getContext('2d');
    const W = canvas.width; const H = canvas.height; const dpr = r.dpr;
    const m = r.matrix();
    const S = (x, y) => r.toScreen(x, y, m);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(staticLayer(W, H, m, dpr, r.cam.z), 0, 0);
    const z = r.cam.z;
    const claims = st?.claims || { e: {}, v: {} };
    const under = new Map();
    if (st) for (const a of st.ac) { if (!a.path?.length) continue; const tail = a.s - a.L; for (let i = 0; i < a.path.length; i++) { const s0 = a.cum[i]; const s1 = s0 + net.E.get(a.path[i].e).len; if (s1 >= tail && s0 <= a.s) under.set(a.path[i].e, a.id); } }
    const lw = Math.max(1.5, Math.min(4, z * 9)) ;
    // Runways: bars.
    for (const R of net.runways) {
      const [a, b] = [S(...R.p0), S(...R.p1)];
      const busy = st && st.ac.some((x) => ['roll', 'landing', 'lineup', 'lined', 'vacating', 'stopped'].includes(x.state) && x.rwy === R.id);
      const closed = st?.rw?.[R.id]?.closed;
      ctx.lineCap = 'butt';
      if (busy || closed) { ctx.strokeStyle = closed ? 'rgba(255,154,31,0.35)' : 'rgba(255,90,74,0.32)'; ctx.lineWidth = Math.max(8 * dpr, R.width * z); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); }
      // Designators at the ends, the active direction brighter, with an arrow.
      ctx.font = `700 ${Math.round(13 * dpr)}px ${font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const act = st ? st.rw[R.id]?.dir : 0;
      for (const k of [0, 1]) {
        const D = R.dirs[k]; const P = k === 0 ? a : b; const Q = k === 0 ? b : a;
        const dx = Q[0] - P[0]; const dy = Q[1] - P[1]; const l = Math.hypot(dx, dy) || 1;
        const X = P[0] - dx / l * 18 * dpr; const Y = P[1] - dy / l * 18 * dpr;
        ctx.fillStyle = st && act === k && st.rw[R.id].use !== 'off' ? '#ffffff' : K.dim;
        ctx.fillText(D.des, X, Y);
        if (st && act === k && st.rw[R.id].use !== 'off') {
          const use = st.rw[R.id].use;
          ctx.font = `600 ${Math.round(10 * dpr)}px ${font}`;
          ctx.fillStyle = use === 'arr' ? K.arr : use === 'dep' ? K.dep : K.text;
          ctx.fillText(use === 'arr' ? 'ARR' : use === 'dep' ? 'DEP' : 'MIX', X, Y + 13 * dpr);
          ctx.font = `700 ${Math.round(13 * dpr)}px ${font}`;
        }
      }
    }
    // Blocks.
    ctx.lineCap = 'round';
    const draw = (e, col, w, dash) => { const [a, b] = seg.get(e.id); const A = S(...a); const B = S(...b); ctx.strokeStyle = col; ctx.lineWidth = w; if (dash) ctx.setLineDash(dash); ctx.beginPath(); ctx.moveTo(...A); ctx.lineTo(...B); ctx.stroke(); if (dash) ctx.setLineDash([]); };
    for (const [eid, holder] of Object.entries(claims.e)) {
      const e = net.E.get(Number(eid));
      if (!e || e.kind === 'rwy') continue;
      const w = (e.kind === 'lead' ? 0.6 : e.kind === 'tl' ? 0.8 : 1) * lw * dpr;
      const who = st.ac.find((x) => x.id === holder);
      const col = who && ['parked', 'ready', 'static'].includes(who.state) ? '#56656e' : under.get(e.id) ? K.occupied : K.reserved;
      draw(e, col, w);
    }
    for (const eid of Object.keys(st?.closed?.e || {})) {
      const e = net.E.get(Number(eid)); if (!e) continue;
      { const [a, b] = seg.get(e.id); const M = S((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); ctx.strokeStyle = K.closed; ctx.lineWidth = 2 * dpr; const q = 5 * dpr; ctx.beginPath(); ctx.moveTo(M[0] - q, M[1] - q); ctx.lineTo(M[0] + q, M[1] + q); ctx.moveTo(M[0] - q, M[1] + q); ctx.lineTo(M[0] + q, M[1] - q); ctx.stroke(); }
    }
    // Junctions held.
    for (const [vid, who] of Object.entries(claims.v)) { const v = V.get(Number(vid)); const [X, Y] = S(v.x, v.y); ctx.fillStyle = under.size && [...under.values()].includes(who) ? K.occupied : K.reserved; ctx.beginPath(); ctx.arc(X, Y, 2.2 * dpr, 0, Math.PI * 2); ctx.fill(); }
    // Routes: the selected aircraft's, and the one being drawn by the player.
    const routeLine = (steps, col) => { ctx.strokeStyle = col; ctx.lineWidth = 2 * dpr; ctx.setLineDash([5 * dpr, 4 * dpr]); ctx.beginPath(); let first = true; for (const s0 of steps) { const e = net.E.get(s0.e); const [a, b] = seg.get(e.id); const [p, q] = s0.d === 1 ? [a, b] : [b, a]; const P = S(...p); const Q = S(...q); if (first) { ctx.moveTo(...P); first = false; } ctx.lineTo(...Q); } ctx.stroke(); ctx.setLineDash([]); };
    if (st && ui.selected) {
      const a = st.ac.find((x) => x.id === ui.selected);
      if (a?.path?.length) { const i0 = a.path.findIndex((_, i) => a.cum[i] + net.E.get(a.path[i].e).len > a.s); routeLine(a.path.slice(Math.max(0, i0)).filter((_, i) => a.cum[Math.max(0, i0) + i] < a.endS), K.route); }
      if (a?.planned) routeLine(a.planned, 'rgba(126,200,255,0.5)');
    }
    if (ui.route) routeLine(ui.route, '#b9f');
    // Stop bars.
    for (const h of net.holds) {
      const v = V.get(h.v); const [X, Y] = S(v.x, v.y);
      const rw = st?.rw?.[h.rwy];
      if (rw?.use === 'off') continue;
      const green = st && st.ac.some((a) => a.clr?.[h.rwy] && a.path?.some((x) => x.e === h.inner[0] || x.e === h.outer[0]));
      const e = net.E.get(h.outer[0]); const [a, b] = seg.get(e.id); const A = S(...a); const B = S(...b);
      const dx = B[0] - A[0]; const dy = B[1] - A[1]; const l = Math.hypot(dx, dy) || 1; const nx = -dy / l; const ny = dx / l;
      ctx.strokeStyle = green ? K.green : K.red; ctx.lineWidth = 2.5 * dpr; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.moveTo(X - nx * 6 * dpr, Y - ny * 6 * dpr); ctx.lineTo(X + nx * 6 * dpr, Y + ny * 6 * dpr); ctx.stroke();
      ctx.lineCap = 'round';
      if (ui.selected && z > 0.25 && h.twy) { ctx.font = `${Math.round(9 * dpr)}px ${font}`; ctx.fillStyle = K.dim; ctx.textAlign = 'left'; ctx.fillText(h.twy, X + 7 * dpr, Y - 6 * dpr); }
    }
    // Stands.
    ctx.font = `${Math.round(9 * dpr)}px ${font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const s of net.stands) {
      const [X, Y] = S(s.x, s.y);
      if (X < -20 || Y < -20 || X > W + 20 || Y > H + 20) continue;
      const taken = st && (st.stand[s.ref] !== undefined);
      const res = st && st.res[s.ref] !== undefined;
      const q = Math.max(2.5, Math.min(6, z * 10)) * dpr;
      ctx.strokeStyle = res ? K.arr : s.contact ? '#8fb6c9' : K.stand; ctx.lineWidth = dpr;
      if (taken) { ctx.fillStyle = K.standTaken; ctx.fillRect(X - q, Y - q, 2 * q, 2 * q); } else ctx.strokeRect(X - q, Y - q, 2 * q, 2 * q);
    }
    // Aircraft: arrows and data blocks.
    if (st) {
      const frac = ui.frac ?? 1;
      ctx.font = `600 ${Math.round(10.5 * dpr)}px ${font}`; ctx.textAlign = 'left';
      const blocks = [];
      for (const a of st.ac) {
        if (!a.path?.length || a.state === 'static') continue;
        const s = a.state === 'roll' || a.state === 'landing' ? a.s - a.v * (1 - frac) : a.s;
        const p = pointAt(net, a, s);
        let [X, Y] = S(...p.p);
        const D = S(p.p[0] + p.dir[0] * 10, p.p[1] + p.dir[1] * 10); let dx = D[0] - X; let dy = D[1] - Y; const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
        if (a.rev) { dx = -dx; dy = -dy; const q2 = pointAt(net, a, s - a.L).p; [X, Y] = S(...q2); }
        const f = st.fl.find((x) => x.id === a.fl);
        const col = a.state === 'parked' || a.state === 'ready' ? '#90a4ae' : f?.kind === 'arr' ? K.arr : K.dep;
        const q = 6 * dpr;
        ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(X + dx * q * 1.4, Y + dy * q * 1.4); ctx.lineTo(X - dx * q + dy * q * 0.7, Y - dy * q - dx * q * 0.7); ctx.lineTo(X - dx * q - dy * q * 0.7, Y - dy * q + dx * q * 0.7); ctx.closePath(); ctx.fill();
        if (ui.selected === a.id) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5 * dpr; ctx.beginPath(); ctx.arc(X, Y, 10 * dpr, 0, Math.PI * 2); ctx.stroke(); }
        if (a.state === 'parked' && ui.selected !== a.id) continue;
        const t1 = opts.label ? opts.label(a) : a.cs;
        const t2 = opts.label2 ? opts.label2(a) : `${a.cat} ${a.state}`;
        let bx = X + 9 * dpr; let by = Y - 16 * dpr;
        for (let k = 0; k < 6 && blocks.some(([x0, y0]) => Math.abs(x0 - bx) < 70 * dpr && Math.abs(y0 - by) < 24 * dpr); k++) by -= 24 * dpr;
        blocks.push([bx, by]);
        const tw = Math.max(ctx.measureText(t1).width, ctx.measureText(t2).width) + 6 * dpr;
        ctx.fillStyle = ui.selected === a.id ? 'rgba(255,207,51,0.92)' : 'rgba(10,16,20,0.78)'; ctx.fillRect(bx - 3 * dpr, by - 7 * dpr, tw, 23 * dpr);
        ctx.strokeStyle = col; ctx.lineWidth = dpr; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(bx - 3 * dpr, by + 4 * dpr); ctx.stroke();
        ctx.fillStyle = ui.selected === a.id ? '#111' : col; ctx.fillText(t1, bx, by + 1 * dpr);
        ctx.fillStyle = ui.selected === a.id ? '#222' : K.dim; ctx.font = `${Math.round(9 * dpr)}px ${font}`; ctx.fillText(t2, bx, by + 11 * dpr);
        ctx.font = `600 ${Math.round(10.5 * dpr)}px ${font}`;
        void bx;
      }
      if (ui.aman !== false) aman(ctx, st, W, dpr);
    }
  };

  // The arrival sequence: per arrival runway, the final as a ribbon (threshold at the left), the
  // arrivals on it, the gaps against what they need; the holding stack at the right.
  function aman(ctx, st, W, dpr) {
    const G = opts.G || {};
    const fin = G.final || 14000;
    const rws = net.runways.filter((R) => st.rw[R.id].use === 'arr' || st.rw[R.id].use === 'mixed');
    const h = amanH();
    ctx.fillStyle = 'rgba(8,12,15,0.92)'; ctx.fillRect(0, 0, W, h);
    const rowH = Math.max(14 * dpr, (h - 14 * dpr) / Math.max(1, rws.length));
    const x0 = 46 * dpr; const stackW = 130 * dpr; const x1 = W - stackW - 10 * dpr;
    ctx.font = `600 ${Math.round(10 * dpr)}px ${font}`; ctx.textBaseline = 'middle';
    rws.forEach((R, i) => {
      const D = R.dirs[st.rw[R.id].dir];
      const y = 10 * dpr + rowH * (i + 0.5);
      ctx.fillStyle = '#ffffff'; ctx.textAlign = 'right'; ctx.fillText(D.des, x0 - 8 * dpr, y);
      ctx.strokeStyle = '#3b4a53'; ctx.lineWidth = 2 * dpr; ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      // Miles.
      ctx.fillStyle = '#56656e';
      for (let nm = 0; nm <= fin / 1852; nm += 2) { const x = x0 + (nm * 1852 / fin) * (x1 - x0); ctx.fillRect(x - 0.5 * dpr, y - 4 * dpr, dpr, 8 * dpr); }
      const list = st.ac.filter((a) => a.state === 'final' && a.rwy === R.id).sort((a, b) => a.air.d / CATEGORIES[a.cat].vapp - b.air.d / CATEGORIES[b.cat].vapp);
      let prev = null;
      for (const a of list) {
        const Cc = CATEGORIES[a.cat];
        const x = x0 + Math.max(0, Math.min(1, a.air.d / fin)) * (x1 - x0);
        const eta = a.air.d / Cc.vapp;
        if (prev) {
          const gap = eta - prev.eta; const need = arrivalGap(CATEGORIES[prev.a.cat], Cc, G.arrBase || 3) * (st.lvp ? (G.lvpGap || 1.4) : 1);
          ctx.fillStyle = gap < need - 8 ? K.red : gap < need + 20 ? K.reserved : '#78909c'; ctx.textAlign = 'center';
          ctx.font = `${Math.round(9 * dpr)}px ${font}`; ctx.fillText(`${Math.round(gap)}s`, (x + prev.x) / 2, y - 8 * dpr);
          ctx.font = `600 ${Math.round(10 * dpr)}px ${font}`;
        }
        ctx.fillStyle = a.clr[R.id] ? K.green : K.arr;
        ctx.beginPath(); ctx.moveTo(x - 5 * dpr, y); ctx.lineTo(x + 4 * dpr, y - 4 * dpr); ctx.lineTo(x + 4 * dpr, y + 4 * dpr); ctx.closePath(); ctx.fill();
        ctx.textAlign = 'center'; ctx.fillText(opts.label ? opts.label(a) : a.cs, x, y + 10 * dpr);
        prev = { eta, x, a };
      }
    });
    // The stack.
    const stack = st.ac.filter((a) => a.state === 'stack' || a.state === 'circuit' || a.state === 'goaround');
    ctx.textAlign = 'left'; ctx.fillStyle = '#8796a0';
    ctx.fillText(`${opts.stackLabel || 'STACK'} ${stack.length}`, x1 + 14 * dpr, 12 * dpr);
    stack.slice(0, Math.floor((h - 20 * dpr) / (12 * dpr))).forEach((a, i) => {
      ctx.fillStyle = a.prio >= 2 ? K.red : a.state === 'stack' ? K.arr : K.dim;
      ctx.font = `${Math.round(9.5 * dpr)}px ${font}`;
      ctx.fillText(`${opts.label ? opts.label(a) : a.cs} ${Math.round((a.stackT || 0) / 60)}′`, x1 + 14 * dpr, 25 * dpr + i * 11 * dpr);
    });
  }

  r.hit = (cssX, cssY, st) => {
    const X = cssX * r.dpr; const Y = cssY * r.dpr;
    if (Y < amanH() && st) {
      // A tap on the ribbon: the arrival nearest it, or the stack's first.
      const W = canvas.width; const x0 = 46 * r.dpr; const x1 = W - 130 * r.dpr - 10 * r.dpr;
      if (X > x1) { const a = st.ac.find((x) => x.state === 'stack'); return a ? { kind: 'aircraft', id: a.id } : null; }
      const fin = opts.G?.final || 14000;
      let best = null;
      for (const a of st.ac) if (a.state === 'final') { const x = x0 + Math.max(0, Math.min(1, a.air.d / fin)) * (x1 - x0); const d = Math.abs(x - X); if (d < 20 * r.dpr && (!best || d < best.d)) best = { kind: 'aircraft', id: a.id, d }; }
      return best;
    }
    const [wx, wy] = r.toWorld(X, Y);
    const tol = 12 / r.scale();
    let best = null;
    const consider = (kind, id, d, lim) => { if (d < lim && (!best || d < best.d)) best = { kind, id, d }; };
    if (st) for (const a of st.ac) { if (!a.path?.length || a.state === 'static') continue; const p = pointAt(net, a, a.s).p; consider('aircraft', a.id, Math.hypot(p[0] - wx, p[1] - wy), Math.max(tol, 30)); }
    if (best) return best;
    for (const s of net.stands) consider('stand', s.ref, Math.hypot(s.x - wx, s.y - wy), Math.max(tol, 14));
    for (const h of net.holds) { const v = V.get(h.v); consider('hold', h.v, Math.hypot(v.x - wx, v.y - wy), Math.max(tol, 14)); }
    if (best) return best;
    for (const e of net.E.values()) {
      if (e.kind === 'lead') continue;
      const [a, b] = seg.get(e.id); const dx = b[0] - a[0]; const dy = b[1] - a[1]; const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((wx - a[0]) * dx + (wy - a[1]) * dy) / l2));
      consider(e.kind === 'rwy' ? 'runway' : 'edge', e.kind === 'rwy' ? e.rwy : e.id, Math.hypot(a[0] + dx * t - wx, a[1] + dy * t - wy), Math.max(tol, 10));
    }
    return best;
  };
  return r;
}
