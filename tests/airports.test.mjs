// The airports: every bundle loads into a network, matches its definition, and serves its days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { game, bundle, root } from './load.mjs';

test('every airport of the game has its bundle, and the index lists them all', async () => {
  const { G, E } = await game();
  const index = JSON.parse(readFileSync(`${root}airports/index.json`, 'utf8'));
  assert.equal(G.airports.length, 9);
  for (const ap of G.airports) {
    const b = bundle(ap);
    const net = E.airport(b);
    const entry = index.find((x) => x.id === ap.id);
    assert.ok(entry, `${ap.id} in the index`);
    assert.equal(b.icao, entry.icao);
    assert.ok(net.runways.length >= 1 && net.holds.length >= 4 && net.stands.length >= 30, `${ap.id}: runways, holding points, stands`);
    assert.ok(['A', 'B'].includes(b.quality.grade), `${ap.id}: grade ${b.quality.grade}`);
    assert.ok(JSON.stringify(b).length < 700 * 1024, `${ap.id}: small enough`);
  }
});

test('the days use runways their airports have, in directions they have', async () => {
  const { G, E } = await game();
  for (const d of G.days) {
    const ap = G.airports.find((a) => a.id === d.airport);
    const net = E.airport(bundle(ap));
    for (const [id, cfg] of Object.entries(d.runways || {})) {
      const R = net.rwyById.get(id);
      assert.ok(R, `${d.id}: runway ${id}`);
      assert.ok(!cfg.dir || R.des.includes(cfg.dir), `${d.id}: ${id} has no ${cfg.dir}`);
    }
    // Something lands and something takes off.
    const uses = Object.values(d.runways || {}).map((c) => c.use || 'mixed');
    assert.ok(uses.some((u) => u === 'arr' || u === 'mixed') && uses.some((u) => u === 'dep' || u === 'mixed'), `${d.id}: arrivals and departures`);
  }
});

test('Schengen and non-Schengen contact stands where the airport separates them', async () => {
  const { G } = await game();
  // (Fiumicino's OpenStreetMap data has gates on Pier E only, non-Schengen: DATA.md.)
  for (const id of ['brussels', 'frankfurt', 'paris-cdg']) {
    const b = bundle(G.airports.find((a) => a.id === id));
    const contact = b.stands.filter((s) => s.contact);
    assert.ok(contact.some((s) => s.area === 'S') && contact.some((s) => s.area === 'N'), `${id}: both areas`);
  }
});
