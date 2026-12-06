// What a shift earns, from its state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { earned } from '../js/achievements.js';

const st = (o = {}) => ({ airport: 'bologna', cmds: [], log: [], end: { score: 50, stars: 3, reason: null }, stats: { deps: 20, arrs: 15, flights: 30, infringements: 0, gaOwn: 0, slotsMissed: 0, emergencies: 0 }, ...o });
test('a clean shift by hand', () => {
  const e = earned(st(), { day: { flags: { fog: 1 } } }, true);
  for (const id of ['PRIMO_TURNO', 'TRE_STELLE', 'NEBBIA', 'NESSUNA_RIATTACCATA', 'SEPARAZIONI', 'TUTTO_A_MANO']) assert.ok(e.unlock.includes(id), id);
  assert.equal(e.add.movements, 35);
});
test('a serious loss earns no first shift; the autopilot no all-by-hand', () => {
  const e = earned(st({ end: { score: -300, stars: 0, reason: 'safety' }, cmds: [{ t: 0, c: { t: 'auto', on: true } }] }), {}, true);
  assert.ok(!e.unlock.includes('PRIMO_TURNO'));
  assert.ok(!e.unlock.includes('TUTTO_A_MANO'));
});
test('an emergency landed fast, a hub', () => {
  const e = earned(st({ airport: 'frankfurt', log: [{ k: 'emergency-landed', a: { mins: 12 } }], stats: { deps: 5, arrs: 5, flights: 8, emergencies: 1, infringements: 0, gaOwn: 0, slotsMissed: 0 } }), {}, true);
  assert.ok(e.unlock.includes('EMERGENZA'));
  assert.ok(e.unlock.includes('HUB'));
});
