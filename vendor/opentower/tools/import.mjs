// An airport bundle from OpenStreetMap: one polite Overpass query (by ICAO code), the importer, a file.
//   node tools/import.mjs --icao LIPE --out bologna.json [--raw cache.json] [--name Bologna]
// With --raw, the Overpass answer is read from (or, if missing, saved to) that file. Needs the
// network (in Docker: --network host).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { airportQuery, overpass } from '../src/osm.js';
import { buildAirport } from '../src/bundle.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const icao = (opt('icao') || '').toUpperCase();
if (!/^[A-Z0-9]{4}$/.test(icao)) { console.error('usage: import.mjs --icao XXXX --out file.json [--raw cache.json]'); process.exit(2); }
const raw = opt('raw');
let json;
if (raw && existsSync(raw)) json = JSON.parse(readFileSync(raw, 'utf8'));
else {
  console.log(`${icao}: asking Overpass...`);
  json = await overpass(airportQuery(icao), { retries: 6, wait: 15000, onRetry: (i, w, e) => console.log(`  busy (${e?.message || e}), again in ${w / 1000} s`) });
  if (raw) writeFileSync(raw, JSON.stringify(json));
}
const b = buildAirport(json, { icao, id: opt('id', icao.toLowerCase()), name: opt('name') });
writeFileSync(opt('out', `${icao.toLowerCase()}.json`), JSON.stringify(b));
const q = b.quality;
console.log(`${b.name} (${b.icao}/${b.iata}): grade ${q.grade}; ${q.runways} runways (${b.runways.map((R) => R.id).join(', ')}), ${q.stands} stands (${q.contact} contact), ${q.holds} holding points (${q.holdsOsm} from OSM), ${q.taxiKm} km of taxi ways`);
for (const n of q.notes) console.log(`  ${n}`);
