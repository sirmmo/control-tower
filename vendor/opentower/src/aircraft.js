// Aircraft: generic categories with realistic sizes, wake turbulence categories and the numbers
// the movement model needs (taxi, take-off and landing, the final approach, turnaround times),
// the separations between them, and the top-down silhouette the living view draws.
//
// The categories are generic on purpose ("narrowbody 180"), not real types: OpenTower is not a
// flight simulator. Sizes are those of the common types of each class (span and length in metres).
//
// Wake turbulence categories (ICAO Doc 4444): L (light, up to 7 t), M (medium), H (heavy, 136 t
// and more), J (super). Aerodrome reference code letters by wingspan (ICAO Annex 14): A < 15 m,
// B < 24, C < 36, D < 52, E < 65, F < 80.

export const CATEGORIES = {
  TP9: { name: 'light twin 9', seats: 9, span: 16, len: 14, wake: 'L', code: 'B', vr: 50, vapp: 52, toAcc: 2.0, tod: 900, ldr: 800, turn: 20, engines: 2, prop: true, shape: 'twin' },
  BJ: { name: 'business jet 12', seats: 12, span: 21, len: 21, wake: 'M', code: 'B', vr: 62, vapp: 62, toAcc: 2.3, tod: 1300, ldr: 1000, turn: 30, engines: 2, rear: true, shape: 'bizjet' },
  TP70: { name: 'turboprop 70', seats: 70, span: 27, len: 27, wake: 'M', code: 'C', vr: 56, vapp: 60, toAcc: 1.9, tod: 1300, ldr: 1100, turn: 25, engines: 2, prop: true, high: true, shape: 'turboprop' },
  RJ100: { name: 'regional jet 100', seats: 100, span: 29, len: 36, wake: 'M', code: 'C', vr: 66, vapp: 68, toAcc: 2.1, tod: 1700, ldr: 1300, turn: 30, engines: 2, shape: 'jet' },
  NB150: { name: 'narrowbody 150', seats: 150, span: 34, len: 34, wake: 'M', code: 'C', vr: 70, vapp: 70, toAcc: 2.1, tod: 1900, ldr: 1400, turn: 35, engines: 2, shape: 'jet' },
  NB180: { name: 'narrowbody 180', seats: 180, span: 36, len: 38, wake: 'M', code: 'C', vr: 74, vapp: 72, toAcc: 2.0, tod: 2100, ldr: 1500, turn: 40, engines: 2, shape: 'jet' },
  NB220: { name: 'narrowbody 220', seats: 220, span: 36, len: 45, wake: 'M', code: 'C', vr: 78, vapp: 74, toAcc: 1.9, tod: 2300, ldr: 1600, turn: 45, engines: 2, shape: 'jet' },
  WB250: { name: 'widebody 250', seats: 250, span: 60, len: 58, wake: 'H', code: 'E', vr: 78, vapp: 74, toAcc: 1.7, tod: 2600, ldr: 1800, turn: 75, engines: 2, shape: 'wide' },
  WB300: { name: 'widebody 300', seats: 300, span: 65, len: 67, wake: 'H', code: 'E', vr: 80, vapp: 75, toAcc: 1.6, tod: 2800, ldr: 1900, turn: 85, engines: 2, shape: 'wide' },
  WB350: { name: 'widebody 350', seats: 350, span: 65, len: 74, wake: 'H', code: 'E', vr: 82, vapp: 76, toAcc: 1.55, tod: 3000, ldr: 2000, turn: 90, engines: 2, shape: 'wide' },
  VL500: { name: 'very large 500', seats: 500, span: 80, len: 73, wake: 'J', code: 'F', vr: 82, vapp: 72, toAcc: 1.5, tod: 3000, ldr: 2100, turn: 110, engines: 4, shape: 'quad' },
  FR747: { name: 'widebody freighter', seats: 0, span: 68, len: 71, wake: 'H', code: 'F', vr: 84, vapp: 77, toAcc: 1.45, tod: 3100, ldr: 2100, turn: 100, engines: 4, cargo: true, shape: 'quad' },
};

export const CODES = ['A', 'B', 'C', 'D', 'E', 'F'];
/** The code letter for a wingspan. */
export function codeOf(span) {
  return span < 15 ? 'A' : span < 24 ? 'B' : span < 36 ? 'C' : span < 52 ? 'D' : span < 65 ? 'E' : 'F';
}
/** Does an aircraft of code letter `a` fit a stand of code `s`? */
export const fits = (a, s) => CODES.indexOf(a) <= CODES.indexOf(s);

export const WAKES = ['L', 'M', 'H', 'J'];

/**
 * The time separation on departure (seconds) for a follower behind a leader on the same runway:
 * ICAO's wake turbulence minima (two minutes behind a heavy for a medium or light, three behind a
 * super), else the departure minimum.
 */
export function departureGap(lead, follow, base = 60) {
  const L = lead.wake; const F = follow.wake;
  if (L === 'J') return F === 'J' ? 120 : F === 'H' ? 120 : 180;
  if (L === 'H' && (F === 'M' || F === 'L')) return 120;
  if (L === 'M' && F === 'L') return 120;
  return base;
}

/** The distance separation on final (nautical miles) behind a leader: ICAO's wake minima, or the radar minimum. */
export function arrivalMiles(lead, follow, base = 3) {
  const L = lead.wake; const F = follow.wake;
  const table = { J: { J: 4, H: 6, M: 7, L: 8 }, H: { H: 4, M: 5, L: 6 }, M: { L: 5 } };
  return Math.max(base, table[L]?.[F] ?? base);
}

export const NM = 1852;
export const KT = 1852 / 3600;

/**
 * The time gap (seconds) at the threshold that the distance separation needs, measured as the
 * follower's time to fly that distance at its approach speed (closing the gap is the follower's).
 */
export function arrivalGap(lead, follow, base = 3) {
  return Math.round((arrivalMiles(lead, follow, base) * NM) / follow.vapp);
}

/** Ground speeds (m/s) by kind of way, and the turns. */
export const TAXI = { rwy: 15, twy: 13, tl: 7.5, lead: 3, push: 1.4, acc: 0.6, brake: 1.0, hard: 2.2 };
/** The speed through a turn of `deg` degrees at a vertex. */
export function turnSpeed(deg, cat) {
  const k = cat && cat.span > 50 ? 0.8 : 1;
  if (deg < 22) return Infinity;
  if (deg < 50) return 10 * k;
  if (deg < 100) return 5.5 * k;
  return 3.2 * k;
}

/**
 * A top-down silhouette in the aircraft's own frame (metres; x forward, y to the left, the nose
 * at +len/2): the fuselage, the wings, the tailplane, the engines. Shapes are generic.
 */
export function silhouette(cat) {
  const L = cat.len; const S = cat.span; const h = L / 2;
  const fw = cat.shape === 'wide' || cat.shape === 'quad' ? Math.max(5.6, S * 0.09) : cat.shape === 'bizjet' || cat.shape === 'twin' ? 2.0 : Math.max(2.8, S * 0.11);
  const fus = [[h, 0], [h - fw * 0.9, fw / 2], [-h + fw * 1.6, fw / 2], [-h, fw * 0.12], [-h, -fw * 0.12], [-h + fw * 1.6, -fw / 2], [h - fw * 0.9, -fw / 2]];
  // Wings: swept for jets, straight for propellers.
  const sweep = cat.prop ? 0.02 : cat.shape === 'bizjet' ? 0.3 : 0.45;
  const root = cat.prop ? L * 0.12 : L * 0.2; const tip = cat.prop ? L * 0.07 : L * 0.06;
  const wx = cat.prop ? L * 0.06 : cat.shape === 'bizjet' ? -L * 0.05 : L * 0.04;
  const half = S / 2;
  const wing = (s) => [[wx + root / 2, s * fw / 2], [wx + root / 2 - half * sweep, s * half], [wx + root / 2 - half * sweep - tip, s * half], [wx - root / 2, s * fw / 2]];
  const tspan = Math.max(S * 0.34, fw * 2.2) / 2; const tx = -h + L * 0.1; const troot = L * 0.11;
  const tail = (s) => [[tx + troot, s * fw * 0.3], [tx + troot * 0.3 - tspan * sweep * 0.9, s * tspan], [tx - tspan * sweep * 0.9 - troot * 0.1, s * tspan], [tx - troot * 0.2, s * fw * 0.3]];
  const engines = [];
  const eng = (along, lat, len, wid) => engines.push({ x: along, y: lat, len, wid });
  if (cat.rear) { eng(-h + L * 0.3, fw * 0.95, L * 0.16, fw * 0.55); eng(-h + L * 0.3, -fw * 0.95, L * 0.16, fw * 0.55); } else if (cat.engines === 4) {
    for (const k of [0.36, 0.66]) { eng(wx + root / 2 - half * k * sweep + 1.5, half * k, L * 0.08, fw * 0.45); eng(wx + root / 2 - half * k * sweep + 1.5, -half * k, L * 0.08, fw * 0.45); }
  } else {
    const k = cat.prop ? 0.3 : 0.34;
    const el = cat.prop ? L * 0.14 : L * 0.11; const ew = cat.prop ? fw * 0.42 : cat.shape === 'wide' ? fw * 0.55 : fw * 0.62;
    eng(wx + root / 2 - half * k * sweep + el * 0.35, half * k, el, ew); eng(wx + root / 2 - half * k * sweep + el * 0.35, -half * k, el, ew);
  }
  return { fus, wings: [wing(1), wing(-1)], tail: [tail(1), tail(-1)], engines, fw, wx, wingTip: [wx + root / 2 - half * sweep - tip / 2, half], tailX: -h };
}
