// Shared by the tests: the game folder loaded from disk, the engine, the bundles.
import { readFileSync } from 'node:fs';
import { loadGame, createEngine } from '../vendor/opentower/src/index.js';

export const root = new URL('..', import.meta.url).pathname;
let cached = null;
export async function game() {
  if (!cached) {
    const G = await loadGame((n) => readFileSync(`${root}game/${n}`, 'utf8'));
    cached = { G, E: createEngine(G) };
  }
  return cached;
}
const bundles = new Map();
export function bundle(ap) {
  if (!bundles.has(ap.id)) bundles.set(ap.id, JSON.parse(readFileSync(`${root}game/${ap.bundle}`, 'utf8')));
  return bundles.get(ap.id);
}
