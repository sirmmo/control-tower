// OpenTower: an engine for airport-control games on real airports.
//
//   import { loadGame, createEngine } from './src/index.js';
//   const engine = createEngine(game);                      // a game from loadGame (src/game.js)
//   const net = engine.airport(bundle);                     // an airport bundle (src/bundle.js)
//   const st = engine.newShift(net, { seed: 'turno-1', day: engine.game.days[0], profile });
//   engine.command(net, st, { t: 'release', id: 'a3' });
//   engine.run(net, st, 60);                                // a minute of the shift
//   engine.view(net, st);                                   // what an interface draws
//   const again = engine.load(net, engine.save(st), { day, profile });   // the same shift, replayed
//   engine.fingerprint(again) === engine.fingerprint(st);
import { makeNetwork } from './network.js';
import { newShift, command, run, save, load } from './sim.js';
import { decide } from './bot.js';
import { generateDay, autoProfile } from './schedule.js';
import { fingerprint } from './fingerprint.js';
import { makeTexts } from './i18n.js';

export { loadGame, GameError } from './game.js';
export { buildAirport } from './bundle.js';
export { makeNetwork } from './network.js';
export { fingerprint } from './fingerprint.js';
export { generateDay, autoProfile } from './schedule.js';
export { CATEGORIES } from './aircraft.js';

export function createEngine(G) {
  const nets = new Map();
  const engine = {
    game: G,
    texts: (lang) => makeTexts(G, lang),
    /** The network of a bundle (kept, one per airport). */
    airport(bundle) {
      const key = `${bundle.id}|${bundle.osm?.timestamp}`;
      if (!nets.has(key)) nets.set(key, makeNetwork(bundle, G.net || {}));
      return nets.get(key);
    },
    /** The day's flights: from opts.flights, or generated from the airport's profile (or an automatic one). */
    flights(net, opts = {}) {
      if (opts.flights) return { flights: opts.flights, parked: opts.parked || [] };
      const day = opts.day || {};
      const profile = opts.profile || autoProfile(net, Object.values(G.airlines || {}).slice(0, 6));
      return generateDay(profile, {
        seed: `${opts.seed}|${net.id}|${day.id || ''}`, t0: day.start ?? 7 * 3600, t1: day.end ?? 9 * 3600, density: day.density ?? 1,
        delayFactor: day.delayFactor ?? 1, slots: day.slots, stands: net.stands.length,
      });
    },
    newShift(net, opts = {}) {
      const { flights, parked } = engine.flights(net, opts);
      const st = newShift(G, net, { ...opts, flights, parked });
      if (opts.profile?.rigs) st.rigs = opts.profile.rigs;
      return st;
    },
    command: (net, st, cmd) => command(G, net, st, cmd),
    run: (net, st, seconds) => run(G, net, st, seconds),
    save: (st) => save(st),
    load: (net, data, opts = {}) => { const { flights, parked } = engine.flights(net, { ...opts, seed: data.seed }); return load(G, net, data, { ...opts, flights, parked }); },
    fingerprint: (st) => fingerprint(st),
    decide: (net, st, pos) => decide(G, net, st, pos),
  };
  return engine;
}
