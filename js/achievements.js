// Control Tower's achievements: what the player's own shifts earn. achievements.json (at the
// root) lists them; the openachievements library (vendor/openachievements) keeps the progress and
// reports it (to Wavedash, when the game runs there). This module only decides what to report,
// from the shift's state after the player's commands and at its end: replays, the simulator and
// the tests earn nothing, and it never changes the shift.

/** What a shift has earned: { unlock: [ids], add: {stat: n}, set: {stat: v} }. ctx: { day, sandbox, career, levels }. */
export function earned(st, ctx = {}, ended = false) {
  const out = { unlock: [], add: {}, set: {} };
  const s = st.stats;
  if (s.emergencies && st.log.some((l) => l.k === 'emergency-landed' && l.a.mins < 20)) out.unlock.push('EMERGENZA');
  if (!ended || !st.end) return out;
  const day = ctx.day || {};
  const flags = day.flags || {};
  out.add.shifts = 1;
  out.add.movements = s.deps + s.arrs;
  out.set.best_score = st.end.score;
  if (st.end.reason !== 'safety') out.unlock.push('PRIMO_TURNO');
  if (st.end.stars >= 3) out.unlock.push('TRE_STELLE');
  if (flags.fog && st.end.stars >= 2) out.unlock.push('NEBBIA');
  if (flags.wind_shift && st.end.stars >= 2) out.unlock.push('VENTO');
  if (flags.snow && st.end.stars >= 1) out.unlock.push('NEVE');
  if (flags.slots && s.slotsMissed === 0 && st.end.stars >= 1) out.unlock.push('SLOT');
  if (s.arrs >= 12 && s.gaOwn === 0) out.unlock.push('NESSUNA_RIATTACCATA');
  if (s.deps + s.arrs >= 30 && s.infringements === 0) out.unlock.push('SEPARAZIONI');
  const manual = !st.cmds.some((c) => (c.c.t === 'auto' && c.c.on) || (c.c.t === 'positions' && (c.c.ground || c.c.tower || c.c.approach)));
  if (manual && s.flights >= 15) out.unlock.push('TUTTO_A_MANO');
  if ((st.airport === 'frankfurt' || st.airport === 'paris-cdg') && st.end.stars >= 1) out.unlock.push('HUB');
  if (st.airport === 'fiumicino' && st.end.stars >= 1) out.unlock.push('CAPO_SALA');
  if (ctx.career && ctx.levels && !ctx.sandbox) {
    const stars = (L) => L.days.reduce((a, d) => a + (ctx.career.best[d]?.stars || 0), 0);
    if (ctx.levels.length > 1 && stars(ctx.levels[0]) >= (ctx.levels[1].unlock || 0)) out.unlock.push('PROMOSSO');
  }
  return out;
}

export function trackAchievements(sink) {
  const done = new Set();
  const report = (fn) => {
    const oa = sink();
    if (!oa) return;
    try { fn(oa); } catch (e) { console.warn('achievements:', e); }
  };
  return {
    after(st) {
      for (const id of earned(st, {}, false).unlock) if (!done.has(id)) { done.add(id); report((oa) => oa.unlock(id)); }
    },
    ended(st, ctx) {
      const e = earned(st, ctx, true);
      for (const id of e.unlock) if (!done.has(id)) { done.add(id); report((oa) => oa.unlock(id)); }
      for (const [k, v] of Object.entries(e.add)) if (v) report((oa) => oa.add(k, v));
      for (const [k, v] of Object.entries(e.set)) report((oa) => oa.set(k, v));
      return e.unlock;
    },
    reset() { done.clear(); },
  };
}
