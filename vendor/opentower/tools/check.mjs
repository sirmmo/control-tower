// Loads a game folder and checks it: its TOML, its parameters, its scripts, its days, its airports'
// bundles and profiles. Errors name their file.   node tools/check.mjs <game folder>
import { readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadGame } from '../src/index.js';

const folder = resolve(process.argv[2] || '.');
try {
  const G = await loadGame((n) => readFileSync(join(folder, n), 'utf8'));
  const problems = [];
  for (const A of G.airports) {
    if (A.bundle && !existsSync(join(folder, A.bundle))) problems.push(`airport ${A.id}: no bundle ${A.bundle}`);
    if (!A.profile) problems.push(`airport ${A.id}: no profile`);
  }
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log(`${G.name} ${G.version}: ${G.airports.length} airports, ${G.days.length} days, ${G.levels.length} levels, ${G.events.length} events, ${Object.keys(G.airlines).length} airlines, languages ${G.languages.join(', ')}`);
} catch (e) { console.error(e.message); process.exit(1); }
