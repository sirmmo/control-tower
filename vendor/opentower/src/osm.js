// OpenStreetMap in, by way of the Overpass API: the queries OpenTower makes (one to find an
// airport, one for its movement area and everything around it), how it makes them politely, and
// the parse of the answer into plain maps of nodes, ways and relations.
//
// The tags read (https://wiki.openstreetmap.org/wiki/Key:aeroway):
//   aeroway=aerodrome (+ icao, iata, name, ele): the airport, and its outline (the field)
//   aeroway=runway (+ ref "12/30", width, length, surface): centrelines (or, rarely, areas)
//   aeroway=taxiway, aeroway=taxilane (+ ref, width): the taxi graph
//   aeroway=parking_position (+ ref): stands, as nodes or as lead-in lines
//   aeroway=gate (+ ref): gates, on the terminals' edges (contact stands are the stands beside one)
//   aeroway=holding_position (+ ref): hold-short points (inferred where missing)
//   aeroway=stopway, aeroway=blast_pad, aeroway=threshold (displaced thresholds)
//   aeroway=apron, aeroway=terminal, aeroway=hangar, aeroway=control_tower, aeroway=windsock,
//   aeroway=navigationaid, aeroway=highway_strip, aeroway=jet_bridge
//   building=* inside the aerodrome (terminal, hangar, piers by name), man_made=tower with
//   service=aircraft_control or tower:type=observation, landuse=grass, natural=water, the main roads
//
// Politeness: one query per airport, a generic User-Agent (no personal address), answers cached
// by the caller (the game's builder keeps them on disk; the browser in localStorage), retries
// with an exponential backoff when the server is busy, and never two queries at once.
//
// OSM data is (c) OpenStreetMap contributors, available under the Open Database Licence (ODbL 1.0).

export const ATTRIBUTION = '© OpenStreetMap contributors (ODbL)';
export const ENDPOINTS = ['https://overpass-api.de/api/interpreter'];
export const USER_AGENT = 'OpenTower/0.1 (airport importer)';

const clean = (s) => String(s).replace(/[\\"]/g, '').trim();
const rx = (s) => clean(s).replace(/[.*+?^${}()|[\]]/g, '\\$&');

/** The query for airports by ICAO or IATA code, or by name (a few results, for a search box). */
export function airportSearchQuery(q, limit = 25) {
  const s = clean(q);
  const code = /^[A-Za-z0-9]{3,4}$/.test(s) ? s.toUpperCase() : null;
  const byCode = code ? `
  nwr["aeroway"="aerodrome"]["icao"="${code}"];
  nwr["aeroway"="aerodrome"]["iata"="${code}"];` : '';
  return `[out:json][timeout:60];
(${byCode}
  nwr["aeroway"="aerodrome"]["name"~"${rx(s)}",i]["icao"];
);
out center tags ${limit};`;
}

/** The query for airports around a point (a click on the map). */
export function airportsAroundQuery(lat, lon, radius = 30000, limit = 30) {
  return `[out:json][timeout:60];
nwr["aeroway"="aerodrome"]["icao"](around:${Math.round(radius)},${lat},${lon});
out center tags ${limit};`;
}

/** The roads drawn faintly on and around the field. */
export const ROAD_KINDS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link'];

/**
 * The query for an airport, by its ICAO code: the aerodrome (its outline: the field), and inside
 * it every aeroway, the buildings, grass, water and the main roads; then the aerodrome again with
 * its geometry. One query, everything the importer and the living view need.
 */
export function airportQuery(icao, opts = {}) {
  const code = clean(icao).toUpperCase();
  // opts.light: only the buildings that are the airport's own (terminals, hangars, the tower), for
  // the biggest airports, whose fields hold whole towns of other buildings.
  const buildings = opts.light ? `  way["building"]["aeroway"](area.a);
  way["building"~"^(terminal|hangar|transportation|control_tower)$"](area.a);
  relation["building"]["aeroway"](area.a);` : `  way["building"](area.a);
  relation["building"]["type"="multipolygon"](area.a);`;
  return `[out:json][timeout:300];
nwr["aeroway"="aerodrome"]["icao"="${code}"]->.ap;
.ap map_to_area->.a;
(
  way["aeroway"](area.a);
  node["aeroway"](area.a);
  relation["aeroway"](area.a);
${buildings}
  way["man_made"~"^(tower|apron)$"](area.a);
  node["man_made"="tower"](area.a);
  way["landuse"~"^(grass|meadow)$"](area.a);
  way["natural"="water"](area.a);
  way["highway"~"^(${ROAD_KINDS.join('|')})$"](area.a);
);
out body;
>;
out skel qt;
.ap out body;
.ap >;
out skel qt;`;
}

/**
 * The fallback when the aerodrome has no area Overpass can use (an outline mapped as a node, or
 * not closed): the same features within `radius` metres of (lat, lon).
 */
export function airportAroundQuery(lat, lon, radius = 3500) {
  const a = `(around:${Math.round(radius)},${lat},${lon})`;
  return `[out:json][timeout:300];
(
  way["aeroway"]${a};
  node["aeroway"]${a};
  relation["aeroway"]${a};
  way["building"]["aeroway"]${a};
  way["building"~"^(terminal|hangar|transportation)$"]${a};
  node["man_made"="tower"]${a};
);
out body;
>;
out skel qt;`;
}

/**
 * Runs a query: `opts.fetch` (the global fetch by default), `opts.endpoint`, `opts.retries`,
 * `opts.wait` (ms, doubled each retry), `opts.sleep`. Returns the parsed JSON. In Node the
 * User-Agent is set; a browser sends its own (it may not be changed there).
 */
export async function overpass(query, opts = {}) {
  const f = opts.fetch || globalThis.fetch;
  const endpoint = opts.endpoint || ENDPOINTS[0];
  const retries = opts.retries ?? 5;
  let wait = opts.wait ?? 4000;
  const sleep = opts.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (typeof window === 'undefined') headers['User-Agent'] = USER_AGENT;
  let last = null;
  for (let i = 0; i <= retries; i++) {
    let res;
    try {
      res = await f(endpoint, { method: 'POST', headers, body: `data=${encodeURIComponent(query)}` });
    } catch (e) { last = e; res = null; }
    if (res && res.ok) {
      const text = await res.text();
      try {
        const json = JSON.parse(text);
        // Overpass answers 200 with a "remark" when it ran out of time or memory: that is busy too.
        if (json.remark && /runtime error|timed out|out of memory/i.test(json.remark) && !(json.elements || []).length) last = new Error(`Overpass: ${json.remark}`);
        else return json;
      } catch { last = new Error(`Overpass answered with something that is not JSON: ${text.slice(0, 200)}`); }
    } else if (res) {
      last = new Error(`Overpass: HTTP ${res.status}`);
      if (res.status === 400) throw new Error(`Overpass refused the query (400): ${(await res.text()).slice(0, 300)}`);
    }
    if (i < retries) { opts.onRetry?.(i + 1, wait, last); await sleep(wait); wait *= 2; }
  }
  throw last || new Error('Overpass: no answer');
}

/** An Overpass answer as maps: { nodes: Map(id -> {lat, lon, tags}), ways: Map(id -> {nodes, tags}), relations: Map, timestamp }. */
export function parseOsm(json) {
  const nodes = new Map(); const ways = new Map(); const relations = new Map();
  for (const e of json.elements || []) {
    if (e.type === 'node') {
      const prev = nodes.get(e.id);
      nodes.set(e.id, { id: e.id, lat: e.lat, lon: e.lon, tags: { ...(prev?.tags || {}), ...(e.tags || {}) } });
    } else if (e.type === 'way') {
      const prev = ways.get(e.id);
      ways.set(e.id, { id: e.id, nodes: e.nodes?.length ? e.nodes : prev?.nodes || [], tags: { ...(prev?.tags || {}), ...(e.tags || {}) } });
    } else if (e.type === 'relation') {
      const prev = relations.get(e.id);
      relations.set(e.id, { id: e.id, members: e.members?.length ? e.members : prev?.members || [], tags: { ...(prev?.tags || {}), ...(e.tags || {}) } });
    }
  }
  return { nodes, ways, relations, timestamp: json.osm3s?.timestamp_osm_base || null };
}

/** Airports from a search answer: [{ id, name, icao, iata, lat, lon }], by name. */
export function airportsFrom(json) {
  const seen = new Set();
  const out = [];
  for (const e of json.elements || []) {
    const t = e.tags || {};
    if (!t.icao) continue;
    const lat = e.lat ?? e.center?.lat; const lon = e.lon ?? e.center?.lon;
    if (lat === undefined || seen.has(t.icao)) continue;
    seen.add(t.icao);
    out.push({ id: `${e.type}/${e.id}`, name: t.name || t.icao, icao: t.icao, iata: t.iata || '', lat, lon, kind: t['aerodrome:type'] || t.aerodrome || '' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** A length tag in metres ("3000", "3000 m", "9843'", "9843 ft"); null when unknown. */
export function metres(v) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).split(';')[0].trim();
  const m = /^(\d+(?:\.\d+)?)\s*(m|ft|'|feet)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] && m[2] !== 'm' ? Math.round(n * 0.3048) : n;
}

/** Splits a ref list ("A;B", "A1, A2"). */
export function refs(v) {
  if (v === undefined || v === null || v === '') return [];
  return String(v).split(/\s*[;,]\s*/).map((x) => x.trim()).filter(Boolean);
}
