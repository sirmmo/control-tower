// A day of flights, generated. Real schedules are not open data (airlines' and OAG's timetables
// are proprietary; ADS-B archives are for research), so a day is drawn from a profile a game
// writes from public, citable descriptions of the airport: its hourly movements, its airlines'
// shares (fictional brands standing in for them), their fleets as generic categories, the places
// they fly to (Schengen or not), the hub's waves, the night curfew.
//
//   const { flights, parked } = generateDay(profile, { seed, t0, t1, airlines, density, ... })
//
// profile: {
//   arr: [24], dep: [24]          movements per hour (local time), a busy day
//   airlines: [{ code, w, fleet: { NB180: 5, ... }, hub?, long? }]   who flies, how much, with what
//   places: [{ id, area: 'S'|'N', w, long?, airlines?: [codes] }]   where to (and from)
//   waves: [{ at: secs, kind: 'arr'|'dep', n, spread: secs, airline? }]   a hub's banks
//   curfew: [from, to] secs       no movements in between
//   hubConn: { airline, share }   transfer passengers between a hub's flights
//   fill: 0.3                     the share of stands with aircraft parked for the day
// }
// opts: { seed, t0, t1, density (x rates), delay: { onTime, mean } (inbound delays), slots: { share, min, max } }
import { seedFrom, rand, randInt, weighted } from './rng.js';
import { CATEGORIES } from './aircraft.js';

const H = 3600;

/** Poisson draw. */
function poisson(R, lam) {
  if (lam <= 0) return 0;
  if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * normal(R)));
  const L = Math.exp(-lam); let k = 0; let p = 1;
  do { k++; p *= rand(R); } while (p > L);
  return k - 1;
}
function normal(R) { const u = Math.max(1e-9, rand(R)); const v = rand(R); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

const inCurfew = (cf, t) => {
  if (!cf) return false;
  const [a, b] = cf; const x = ((t % 86400) + 86400) % 86400;
  return a < b ? x >= a && x < b : x >= a || x < b;
};

/** The rate (per hour) at a time, interpolated between the hours' figures. */
function rateAt(rates, t) {
  const h = (((t / H) % 24) + 24) % 24;
  const i = Math.floor(h); const f = h - i;
  return rates[i] * (1 - f) + rates[(i + 1) % 24] * f;
}

export function generateDay(profile, opts = {}) {
  const R = { rng: seedFrom(`day|${opts.seed ?? 1}`) };
  const t0 = opts.t0 ?? 7 * H; const t1 = opts.t1 ?? t0 + 2 * H;
  const dens = opts.density ?? 1;
  const airlines = profile.airlines.filter((a) => a.w > 0);
  const places = profile.places;
  const out = [];
  const SLOT = 300;
  const counters = new Map();
  const numFor = (code) => {
    if (!counters.has(code)) counters.set(code, 100 + (seedFrom(`${code}|${opts.seed}`) % 7000));
    const n = counters.get(code); counters.set(code, n + 2 + randInt(R, 6) * 2);
    return n;
  };
  const pickAirline = (only, kind) => {
    const pool = only ? airlines.filter((a) => a.code === only) : airlines.filter((a) => !kind || !(a.only && a.only !== kind));
    return pool[weighted(R, pool.map((a) => a.w))] || airlines[0];
  };
  const pickCat = (al) => { const ks = Object.keys(al.fleet); return ks[weighted(R, ks.map((k) => al.fleet[k]))]; };
  const pickPlace = (al, cat) => {
    const C = CATEGORIES[cat];
    const long = C.span > 50;
    let pool = places.filter((p) => (!p.airlines || p.airlines.includes(al.code)) && (long ? p.long : !p.long));
    if (!pool.length) pool = places.filter((p) => (long ? p.long : !p.long));
    if (!pool.length) pool = places;
    return pool[weighted(R, pool.map((p) => p.w ?? 1))];
  };
  const make = (kind, t, onlyAirline) => {
    if (inCurfew(profile.curfew, t)) return null;
    const al = pickAirline(onlyAirline, kind);
    const cat = pickCat(al);
    const pl = pickPlace(al, cat);
    const num = numFor(al.code);
    const f = { id: '', kind, cs: `${al.code}${num}`, num, airline: al.code, cat, place: pl.id, area: pl.area || 'S' };
    if (kind === 'arr') f.sta = Math.round(t); else f.std = Math.round(t);
    return f;
  };
  // The ordinary flow, in five-minute slots.
  const a0 = t0 + 240; const a1 = t1 + 900;   // arrivals due on block in the shift (and a little after)
  const d0 = t0 + 120; const d1 = t1 + 600;
  for (let t = Math.min(a0, d0); t < Math.max(a1, d1); t += SLOT) {
    if (t >= a0 && t < a1) for (let k = poisson(R, (rateAt(profile.arr, t) * dens * SLOT) / H); k > 0; k--) { const f = make('arr', t + randInt(R, SLOT)); if (f) out.push(f); }
    if (t >= d0 && t < d1) for (let k = poisson(R, (rateAt(profile.dep, t) * dens * SLOT) / H); k > 0; k--) { const f = make('dep', t + randInt(R, SLOT)); if (f) out.push(f); }
  }
  // A hub's waves: a bank of arrivals, then a bank of departures.
  for (const w of profile.waves || []) {
    const n = Math.round(w.n * dens);
    for (let i = 0; i < n; i++) {
      const t = w.at + normal(R) * (w.spread ?? 1200) / 2;
      const inside = w.kind === 'arr' ? t >= a0 && t < a1 : t >= d0 && t < d1;
      if (!inside) continue;
      const f = make(w.kind, t, w.airline);
      if (f) out.push(f);
    }
  }
  out.sort((a, b) => (a.sta ?? a.std) - (b.sta ?? b.std));
  out.forEach((f, i) => { f.id = `f${i + 1}`; });
  // Rotations: an arrival and a later departure of the same airline and aircraft are one aircraft.
  const deps = out.filter((f) => f.kind === 'dep');
  for (const A of out.filter((f) => f.kind === 'arr')) {
    const turn = CATEGORIES[A.cat].turn * 60;
    const D = deps.find((d) => !d.prev && d.airline === A.airline && d.cat === A.cat && d.std >= A.sta + turn && d.std <= A.sta + turn + 100 * 60);
    if (D) { A.next = D.id; D.prev = A.id; }
  }
  // Inbound delays: most arrivals near their time, some late.
  const dl = opts.delay || { onTime: 0.68, mean: 11 };
  for (const f of out) {
    if (f.kind !== 'arr') continue;
    const late = rand(R) < dl.onTime ? randInt(R, 9) - 4 : Math.round(-Math.log(Math.max(1e-6, rand(R))) * dl.mean) + 4;
    f.delay0 = Math.round(late * 60 * (opts.delayFactor ?? 1));
  }
  // Slots (CTOTs): a share of the departures given a take-off time later than their own.
  if (opts.slots?.share) {
    for (const f of deps) if (rand(R) < opts.slots.share) f.ctot = f.std + 60 * (opts.slots.min + randInt(R, Math.max(1, opts.slots.max - opts.slots.min)));
  }
  // Transfers at a hub: departures of the hub's airline wait for passengers from its arrivals.
  if (profile.hubConn) {
    const hub = profile.hubConn.airline;
    for (const D of deps) {
      if (D.airline !== hub || rand(R) > (profile.hubConn.share ?? 0.5)) continue;
      const feeders = out.filter((A) => A.kind === 'arr' && A.airline === hub && A.sta <= D.std - 40 * 60 && A.sta >= D.std - 150 * 60 && A.id !== D.prev);
      for (let k = 0; k < 2 && feeders.length; k++) {
        const A = feeders.splice(randInt(R, feeders.length), 1)[0];
        (D.conn ||= []).push({ from: A.id, pax: 4 + randInt(R, 30), mct: 45 * 60 });
      }
    }
  }
  // Aircraft parked for the day (overnight, long turnarounds, maintenance): a share of the stands.
  const parked = [];
  const n = Math.round((profile.fill ?? 0.15) * (opts.stands ?? 40));
  for (let i = 0; i < n; i++) {
    const al = pickAirline(null);
    parked.push({ cat: pickCat(al), airline: al.code });
  }
  return { flights: out, parked };
}

/** A profile for an airport no game describes (the sandbox): from its runways and stands. */
export function autoProfile(net, airlines) {
  const stands = net.stands.length;
  const long = net.runways[0]?.len || 2000;
  const big = net.stands.filter((s) => 'EF'.includes(s.code)).length;
  const peak = Math.max(4, Math.min(40, Math.round(stands * 0.3)));
  const shape = [0.1, 0.05, 0.05, 0.05, 0.1, 0.3, 0.8, 1, 0.95, 0.85, 0.8, 0.8, 0.85, 0.85, 0.8, 0.8, 0.85, 0.95, 1, 0.95, 0.8, 0.6, 0.35, 0.2];
  const arr = shape.map((k, h) => Math.round(peak * k * (h < 9 ? 0.7 : 1) * 10) / 20);
  const dep = shape.map((k, h) => Math.round(peak * k * (h < 9 ? 1.3 : 1) * 10) / 20);
  const fleet = long >= 2500 && big > 2 ? { NB180: 6, NB150: 3, NB220: 2, RJ100: 2, WB300: 1 } : long >= 1800 ? { NB180: 5, NB150: 3, RJ100: 3, TP70: 2 } : { TP70: 5, RJ100: 2, TP9: 2 };
  return {
    arr, dep, fill: 0.25,
    airlines: airlines.map((a, i) => ({ code: a.code, w: i < 4 ? 4 - i : 1, fleet })),
    places: [{ id: 'domestic', area: 'S', w: 3 }, { id: 'europe', area: 'S', w: 3 }, { id: 'abroad', area: 'N', w: 1 }, { id: 'far', area: 'N', w: 1, long: true }],
  };
}
