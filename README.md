# Control Tower

*LIBECCIO 1622, pista 16L, vento 180 gradi 9 nodi, autorizzato all'atterraggio.*

You are the **controller of a real airport**: clearance delivery and ground, the tower, and a
simplified approach, all in one (or only one of them, with an automatic colleague on the others).
You give arrivals a stand and departures their pushback, you set taxi routes along the real
taxiways with their holding points and runway crossings, you line aircraft up and clear them for
take-off with the wake turbulence behind the last one in mind, you space arrivals on final and
clear them to land, you send them around when the runway is not clear, and you turn the runways
round when the wind turns. Every airport is real, taken from OpenStreetMap: Bari, Bologna, Milano
Linate, Brussels, Berlin Brandenburg, Milano Malpensa, Roma Fiumicino, Frankfurt and Paris
Charles de Gaulle; or any airport in the world, imported live.

Play: https://ingmmo.com/control-tower/ · Italian by default, English selectable. Desktop (mouse
and keys) and phone (touch). Installable, and playable offline.

Built on [OpenTower](https://github.com/sirmmo/opentower), an engine made for it, the airport
counterpart of [OpenSignalbox](https://github.com/sirmmo/opensignalbox) and
[Dirigente Movimento](https://ingmmo.com/dirigente-movimento/).

**This is a game.** It is not for real air traffic control, and nothing in it describes how any
real airport is operated. It is not affiliated with or endorsed by any airport operator, airline or
air navigation service provider (ENAV, skeyes, DFS, DSNA or any other); its airlines are fictional.

## How to play

- **The strip bay.** On the right, departures (blue) and arrivals (buff) in their bays: at the
  gate, taxiing and at the holding point, on the runway; in the stack, on final, on the ground.
  The button on a strip gives the next clearance; a tap on a strip (or on an aircraft in a view)
  opens its card with all of them.
- **Departures.** When boarding is over they ask for pushback: give it, and the tug pushes them out
  tail first, and the game sets the taxi route to the holding point of the runway in use (tap
  another holding point to choose it, or a taxiway to go that way). At the holding point: line
  up, or take off at once. The runway must be free and no arrival within about a minute of the
  threshold; between two take-offs keep the wake (two minutes behind a heavy, three behind a
  super), or it is a loss of separation. Some days give departures a slot (CTOT): not before it,
  and not ten minutes after. In winter they are de-iced at the gate first, and the de-icing holds
  twenty-five minutes.
- **Arrivals.** They hold in the stack (the panel's column at the top right). Release them to
  final: the button says the gap they will have at the threshold behind the one ahead, and the gap
  they need. Clear them to land; ten seconds from the threshold, with no clearance or with the
  runway taken, they go around and come back seven minutes later. Give each a stand (contact or
  remote, the right size, in its Schengen area or not) and send it there; cleared during its
  landing roll, it rolls straight on off the runway.
- **Runways** are crossed only with a clearance (the red stop bars at the holding points). The
  **Runways** tab turns a runway round (when nobody is on it or on final) and sets its use:
  arrivals, departures, mixed, closed. When the wind turns, the runway in use gets a tailwind:
  turn it.
- **Weather and events.** Fog brings low-visibility procedures (wider spacing, slow taxiing,
  taxiways closed); snow brings de-icing; works close a taxiway; an inspection or a bird strike
  closes a runway; an emergency wants to land first.
- **Scoring.** Points are lost for every minute an aircraft waits on the ground for you, holds in
  the stack, or waits at its gate ready to go, for engines running on the ground, for go-arounds
  you caused, for losses of separation and missed slots; earned for flights on time and arrivals at
  contact stands. A serious loss of separation ends the shift. One to three stars.
- **Positions.** In the briefing, choose all positions, or only ground, tower or approach (the
  automatic colleague takes the others). The autopilot takes them all in quiet stretches.
- **The clock** runs at 1×, 5×, 15× or 60×, or pauses.
- **The two views.** The living airport, from above, drawn from OpenStreetMap: runways with their
  markings and lights, taxiways, aprons, stands, terminals and piers, the tower; aircraft at their
  real size in their airline's colours, pushback tugs, follow-me cars, buses, de-icing rigs, jet
  bridges; arrivals on final, departures climbing out; day and night from the clock; fog and snow.
  And the panel: the movement area as a tidy schematic, blocks free, reserved and occupied, stop
  bars, stands and data blocks, and the arrival sequence along the top. On a wide screen they sit
  one above the other; on a phone the button switches between them.
- **The announcer** reads boarding, final calls, delays and arrivals in the terminal's languages
  (Italian at the Italian airports, French and Dutch in Brussels, German in Frankfurt and Berlin,
  French at Charles de Gaulle) and in English, with subtitles (♪ switches it off). **The radio**
  shows the clearances in simplified English phraseology (⌁ switches it off).
- **Keys:** space pause, 1-4 speed, M view, A autopilot, V announcements, R radio, Enter the next
  clearance, D departures, L arrivals, F fit, + − zoom, arrows move, Esc deselects. **Touch:** tap,
  drag to move, pinch to zoom.

### The career and the free airport

- **Shifts** are an hour of an airport's day, replayable: the same seed, the same flights.
- **The career** starts at Bari, one runway, and goes on to Bologna, Linate, Brussels, Berlin,
  Malpensa, Fiumicino, Frankfurt and Charles de Gaulle (stars at one open the next), with the
  morning peak, a hub's wave, fog, a wind shift, snow, works, an inspection, a bird strike, an
  emergency, slots.
- **The free airport** plays any bundled airport, or any airport in the world imported live from
  OpenStreetMap by its code, its name or a tap on the map, with a day generated from its runways
  and stands and a note on how good OSM's data is there.

**Achievements** (14) are listed in `achievements.json`, kept and reported by
[openachievements](https://ingmmo.com/openachievements/) (`vendor/openachievements/`, copied from
Dirigente Movimento), and sent to Wavedash when the game runs there. `js/achievements.js` decides
what a shift earns from its state; replays, the simulator and the tests earn nothing.

## The game folder

`game/` is the game on the engine, in OpenTower's conventions:

| | |
|---|---|
| `game.toml` | the simulation's numbers (`[sim]`), scoring (`[score]`), the airlines (fictional, with their liveries), the airports (bundles, profiles, the announcer's languages) |
| `places.toml` | where flights go: real places, Schengen or not, named in five languages |
| `params.toml` | every number, used as `$name` (`--set name=value` in the simulator) |
| `career.toml` | the career: levels (an airport, a rank, the stars to open it) and days (hours, wind, runways, traffic, flags, star thresholds) |
| `profiles/*.toml` | each airport's traffic: hourly movements, airlines and fleets, places, hub waves, night bans |
| `disturbances.sbx`, `career.sbx` | events (`on` / `every` / `at` / `if` / `chance` / `do`): fog, wind shifts, snow, works, inspections, bird strikes, emergencies, slots, bonuses |
| `i18n/it.toml`, `i18n/en.toml` | every text; `fr`, `de`, `nl`: the announcements |

`airports/` holds the airport bundles (built by `tools/build-airports.mjs` from
`airports/airports.toml`), `data/world/` the maps for the career and the free airport. See
[DATA.md](DATA.md).

## Develop

Node 22, no build step. The engine is copied into `vendor/opentower/` by
`tools/vendor-opentower.sh` (which notes its version and commit); change it there, and copy it
again.

```sh
npm test                                              # airports, career, the bot through every day, texts, builds
node vendor/opentower/tools/simulate.mjs game --runs 3                 # the bot plays every day
node vendor/opentower/tools/simulate.mjs game --days bologna-punta --set per_minute=2
node tools/build-airports.mjs [id ...] [--fetch]      # rebuild the bundles (Overpass with --fetch)
node tools/build-icons.mjs                            # the icons
sh tools/assemble.sh _site                            # a build of the site
WAVEDASH_DRY_RUN=1 sh tools/wavedash.sh               # the Wavedash build, checked (files, size, links)
ITCH_DRY_RUN=1 sh tools/itch.sh                       # the itch.io build, the same files
```

Tests and fetches with Docker: `docker run --rm -u $(id -u):$(id -g) -v $PWD:/w -w /w node:22-slim npm test`
(add `--network host` for `--fetch`). Store art and the preview video: `tools/store/art.mjs` and
`tools/store/video.mjs` (Playwright, see `store/README.md`).

## Publishing

- **The site** (https://ingmmo.com/control-tower/): `.github/workflows/pages.yml` tests,
  assembles the site with the service worker stamped with the commit, and deploys it to GitHub
  Pages (enable Pages with *GitHub Actions* as the source).
- **Wavedash:** `.github/workflows/wavedash.yml`, by hand; needs the secret `WAVEDASH_TOKEN` and
  the variable `WAVEDASH_GAME_ID_CONTROL_TOWER` (or `game_id` in `wavedash.toml`, empty for now).
  Publishing a build is a separate step.
- **itch.io:** `.github/workflows/itch.yml`, by hand; needs the secret `BUTLER_API_KEY` and the
  page `sirmmo/control-tower` (kind HTML) created first.
- **Store art and text:** `store/` (cover, banners, screenshots, a preview video, `listing.md`).

## Credits and licences

- Code: GPL-3.0-or-later (`LICENSE`), like OpenTower, OpenSignalbox, Dirigente Movimento, Binario
  XVI and Lilienstern.
- Airports: **© OpenStreetMap contributors**, ODbL 1.0; the bundles in `airports/` are a derived
  database under the ODbL 1.0 (see [DATA.md](DATA.md)).
- Flights: generated by the game from public facts about each airport; no real schedules. The
  airlines are fictional, with original liveries and codes chosen not to collide with real ones.
  The places are real cities, named as plain words.
- Maps: Natural Earth (public domain). Font: Barlow Condensed (SIL OFL 1.1, `fonts/`). The
  announcement chime and voice (`js/sound.js`): from Binario XVI by way of Dirigente Movimento, by
  the same author. Achievements: openachievements (MIT).
- **No affiliation:** not affiliated with or endorsed by any airport, airline or air navigation
  service provider. Procedures and numbers are simplified and partly invented. Not for real
  aviation use.
