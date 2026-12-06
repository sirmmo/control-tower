// The texts: Italian and English say the same things with the same placeholders; every day, level,
// achievement and refusal has its words; the announcements exist in all five languages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { game, root } from './load.mjs';

const holes = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
test('it and en: the same keys, the same placeholders', async () => {
  const { G } = await game();
  const it = G.texts.it; const en = G.texts.en;
  for (const k of Object.keys(it)) { assert.ok(k in en, `en lacks ${k}`); assert.equal(holes(en[k]), holes(it[k]), `placeholders of ${k}`); }
  for (const k of Object.keys(en)) assert.ok(k in it, `it lacks ${k}`);
});

test('every day, level, rank and achievement has its words', async () => {
  const { G } = await game();
  for (const lang of ['it', 'en']) {
    const T = G.texts[lang];
    for (const d of G.days) { assert.ok(T[`day.${d.id}.name`], `${lang} day ${d.id}`); assert.ok(T[`day.${d.id}.brief`]); }
    for (const L of G.levels) { assert.ok(T[`level.${L.id}`], `${lang} level ${L.id}`); assert.ok(T[`rank.${L.rank}`], `${lang} rank ${L.rank}`); }
    const ach = JSON.parse(readFileSync(`${root}achievements.json`, 'utf8')).achievements;
    for (const a of ach) { assert.ok(T[`ach.${a.id}.title`] && T[`ach.${a.id}.desc`], `${lang} ach ${a.id}`); }
  }
});

test('every refusal the engine gives has its reason in words', async () => {
  const { G } = await game();
  const src = readFileSync(`${root}vendor/opentower/src/sim.js`, 'utf8');
  const whys = new Set([...src.matchAll(/NO\('([a-z-]+)'/g)].map((m) => m[1]));
  for (const m of src.matchAll(/return '([a-z-]+)';/g)) whys.add(m[1]);
  whys.delete('mixed');
  for (const w of whys) assert.ok(G.texts.it[`why.${w}`] && G.texts.en[`why.${w}`], `why.${w}`);
});

test('the announcements in Italian, English, French, German and Dutch', async () => {
  const { G } = await game();
  for (const k of ['boarding', 'boarding_bus', 'final_call', 'delay', 'landed']) {
    for (const lang of ['it', 'en', 'fr', 'de', 'nl']) {
      const s = G.texts[lang][`announce.${k}`];
      assert.ok(s, `${lang} announce.${k}`);
      assert.equal(holes(s), holes(G.texts.it[`announce.${k}`]), `${lang} announce.${k} placeholders`);
    }
  }
  for (const p of Object.values(G.places)) for (const lang of ['it', 'en', 'fr', 'de', 'nl']) assert.ok(p.names[lang], `${p.id} in ${lang}`);
});
