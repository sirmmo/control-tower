// The career: levels in order, days with stars, profiles that name real airlines and places; and the
// bot through every day, with no loss of separation and nobody stuck for long.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { game, bundle } from './load.mjs';

test('levels, days and stars', async () => {
  const { G } = await game();
  assert.equal(G.levels.length, 9);
  assert.deepEqual(G.levels.map((L) => L.airport), ['bari', 'bologna', 'linate', 'brussels', 'berlin', 'malpensa', 'fiumicino', 'frankfurt', 'paris-cdg']);
  for (const d of G.days) {
    assert.ok(d.stars && d.stars[0] < d.stars[1] && d.stars[1] < d.stars[2], `${d.id}: stars ${d.stars}`);
    assert.ok(d.end - d.start >= 3600, `${d.id}: an hour at least`);
    assert.ok(/^\d{8}$/.test(d.date), `${d.id}: a date`);
  }
  const flags = new Set(G.days.flatMap((d) => Object.keys(d.flags)));
  for (const f of ['fog', 'wind_shift', 'snow', 'closure', 'emergency', 'birdstrike', 'slots', 'inspection']) assert.ok(flags.has(f), `a day with ${f}`);
});

test('profiles: airlines with fleets, places, waves at the hubs, curfews where there are', async () => {
  const { G } = await game();
  for (const ap of G.airports) {
    const p = ap.profile;
    assert.equal(p.arr.length, 24); assert.equal(p.dep.length, 24);
    for (const a of p.airlines) assert.ok(G.airlines[a.code], `${ap.id}: airline ${a.code}`);
    for (const x of p.places) assert.ok(G.places[x.id], `${ap.id}: place ${x.id}`);
  }
  const hub = (id) => G.airports.find((a) => a.id === id).profile;
  for (const id of ['frankfurt', 'paris-cdg', 'fiumicino', 'brussels']) assert.ok(hub(id).waves.length >= 4, `${id}: waves`);
  for (const id of ['linate', 'frankfurt', 'berlin']) assert.ok(hub(id).curfew, `${id}: a night ban`);
});

test('the bot plays every day of the career', async () => {
  const { G, E } = await game();
  for (const d of G.days) {
    const ap = G.airports.find((a) => a.id === d.airport);
    const net = E.airport(bundle(ap));
    const st = E.newShift(net, { seed: 'test', day: d, profile: ap.profile });
    st.auto = { ground: true, tower: true, approach: true };
    E.run(net, st, d.end - d.start + 1);
    assert.ok(st.end, `${d.id}: ended`);
    assert.equal(st.stats.serious, 0, `${d.id}: a serious loss of separation`);
    assert.ok(st.stats.stuck <= 2, `${d.id}: ${st.stats.stuck} stuck`);
    assert.ok(st.stats.deps + st.stats.arrs >= 6, `${d.id}: ${st.stats.deps + st.stats.arrs} movements`);
  }
});

test('the disturbances happen on their days', async () => {
  const { G, E } = await game();
  const play = (id, secs) => {
    const d = G.days.find((x) => x.id === id); const ap = G.airports.find((a) => a.id === d.airport);
    const net = E.airport(bundle(ap));
    const st = E.newShift(net, { seed: 'dist', day: d, profile: ap.profile });
    st.auto = { ground: true, tower: true, approach: true };
    E.run(net, st, secs);
    return st;
  };
  assert.equal(play('bologna-nebbia', 60).lvp, true);
  assert.ok(play('bari-vento', 1300).log.some((l) => l.k === 'wind'));
  assert.equal(play('bruxelles-neve', 60).winter, true);
  assert.ok(play('linate-chiusura', 1000).stats.emergencies >= 1);
  assert.ok(play('fiumicino-emergenza', 1600).log.some((l) => l.k === 'runway-closed' && l.a.why === 'bird'));
  assert.ok(play('berlino-slot', 60).fl.some((f) => f.ctot));
});
