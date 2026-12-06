// Builds the airport bundles: node tools/build-airports.mjs [id ...] [--fetch]
// For each airport in airports/airports.toml: the Overpass answer from data/osm/<ICAO>.json, or,
// with --fetch, asked of Overpass once, politely (a generic User-Agent, one query at a time, a
// pause between them, backing off when it is busy), and cached there; built into a bundle by the
// engine's importer (vendor/opentower/src/bundle.js) and written to airports/<id>.json, with
// airports/index.json listing them all with their data-quality report. A rebuild from the same
// cached answer gives the same bundle.
// Overpass needs the network: run it in Docker with --network host.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { parseToml } from '../vendor/opentower/src/toml.js';
import { airportQuery, overpass } from '../vendor/opentower/src/osm.js';
import { buildAirport } from '../vendor/opentower/src/bundle.js';

const root = new URL('..', import.meta.url).pathname;
const args = process.argv.slice(2);
const fetchMissing = args.includes('--fetch');
const only = args.filter((a) => !a.startsWith('--'));
const { value } = parseToml(readFileSync(`${root}airports/airports.toml`, 'utf8'), 'airports.toml');
mkdirSync(`${root}data/osm`, { recursive: true });
const index = [];
for (const s of value.airport) {
  const cache = `${root}data/osm/${s.icao}.json`;
  if (only.length && !only.includes(s.id)) {
    if (existsSync(`${root}airports/${s.id}.json`)) index.push(entry(s, JSON.parse(readFileSync(`${root}airports/${s.id}.json`, 'utf8'))));
    continue;
  }
  if (!existsSync(cache)) {
    if (!fetchMissing) { console.error(`${s.id}: no ${cache} (run with --fetch)`); continue; }
    console.log(`${s.id}: asking Overpass...`);
    const json = await overpass(airportQuery(s.icao, { light: !!s.light }), { retries: 6, wait: 15000, onRetry: (i, w, e) => console.log(`  busy (${e?.message || e}), again in ${w / 1000} s`) });
    writeFileSync(cache, JSON.stringify(json));
    await new Promise((r) => setTimeout(r, 10000));
  }
  const json = JSON.parse(readFileSync(cache, 'utf8'));
  const b = buildAirport(json, { ...s, maxBuildings: s.max_buildings });
  writeFileSync(`${root}airports/${s.id}.json`, JSON.stringify(b));
  const q = b.quality;
  console.log(`${s.id}: grade ${q.grade}, ${q.runways} runways, ${q.stands} stands (${q.contact} contact), ${q.holds} holding points (${q.holdsOsm} from OSM), ${q.taxiKm} km of taxi ways, ${Math.round(JSON.stringify(b).length / 1024)} KB`);
  for (const R of b.runways) console.log(`   ${R.id} ${Math.round(R.len)} m x ${R.width} m${R.thr.some((x) => x) ? `, displaced thresholds ${R.thr.join(' / ')} m` : ''}, holding points at ${R.hold} m`);
  if (q.notes.length) console.log(`   notes: ${q.notes.slice(0, 6).join('; ')}${q.notes.length > 6 ? ` (and ${q.notes.length - 6} more)` : ''}`);
  index.push(entry(s, b));
}
function entry(s, b) {
  return { id: s.id, icao: s.icao, iata: s.iata, name: s.name, city: s.city, country: s.country, lat: s.lat, lon: s.lon, runways: b.runways.map((R) => R.id), stands: b.stands.length, quality: b.quality, timestamp: b.osm.timestamp };
}
const order = value.airport.map((a) => a.id);
index.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
if (!only.length || index.length) writeFileSync(`${root}airports/index.json`, JSON.stringify(index, null, 1));
