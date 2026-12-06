# Data and licences

Control Tower plays real airports with generated days of flights. This file says where every piece
of data comes from, under which terms, and how it is made.

## Airports: OpenStreetMap (ODbL 1.0)

Every airport's runways, taxiways, taxilanes, stands, gates, holding points, aprons, terminals and
buildings come from [OpenStreetMap](https://www.openstreetmap.org/), **© OpenStreetMap
contributors**, available under the [Open Database Licence (ODbL 1.0)](https://opendatacommons.org/licenses/odbl/1-0/).

- `airports/<id>.json` (the bundled airports) are **derived databases** of OpenStreetMap, built
  by `tools/build-airports.mjs` with OpenTower's importer: the movement area as a graph, with
  holding points inferred where OSM has none, stands' sizes, contact stands, Schengen areas, and
  the scene for the living view, simplified and rounded (42 to 634 KB an airport). As the ODbL
  requires, they are under the **ODbL 1.0** too (share-alike): you may use, share and adapt them,
  crediting "© OpenStreetMap contributors" and keeping them under the ODbL. The code that makes
  them is in this repository and in OpenTower, so anyone can rebuild them from OpenStreetMap
  (`node tools/build-airports.mjs --fetch`).
- `airports/airports.toml` says what was asked for each airport (one Overpass query per airport,
  by its ICAO code, with a generic User-Agent; for Charles de Gaulle only the airport's own
  buildings) and how its piers split between the Schengen area and the rest;
  `airports/index.json` lists the bundles with the date of the OSM data and a report on its
  quality. The raw answers are cached in `data/osm/` and kept out of git.
- Airports imported live in the free airport are asked of the Overpass API by the player's browser
  (one query to find the airport, one for its field), built in the browser and kept in its local
  storage only.
- The game credits OpenStreetMap on its title screen, in the credits, on the living view and here.

### The airports and their data (OSM data of 6 December 2026)

| Airport | Runways | Stands (contact) | Holding points (from OSM) | Taxi ways (km) | Joined | Grade | |
|---|---|---|---|---|---|---|---|
| Bologna (LIPE/BLQ) | 12/30 | 52 (9) | 10 (4) | 15.7 | 100% | A | the displaced thresholds are mapped as runway pieces, and joined |
| Bari (LIBD/BRI) | 07/25 | 39 (8) | 7 (7) | 11.7 | 100% | A | every holding point in OSM |
| Milano Linate (LIML/LIN) | 17/35 | 50 (4) | 4 (2) | 16.6 | 100% | A | half the stands are pull-through lines, cut short of their gates; few gates mapped, so few contact stands |
| Brussels (EBBR/BRU) | 07L/25R, 07R/25L, 01/19 | 185 (73) | 34 (17) | 66 | 100% | A | Pier A and Pier B mapped with their gates; 01/19 crosses the other two |
| Berlin Brandenburg (EDDB/BER) | 06R/24L, 06L/24R | 96 (19) | 23 (4) | 83.6 | 99.1% | A | the piers' stands are not in OSM: the 19 contact stands are inferred from the gates |
| Milano Malpensa (LIMC/MXP) | 17L/35R, 17R/35L | 107 (38) | 22 (9) | 51.6 | 100% | B | some stands without refs; 12 contact stands inferred from gates |
| Roma Fiumicino (LIRF/FCO) | 16R/34L, 16L/34R, 07/25 | 116 (26) | 28 (14) | 72.7 | 100% | A | gates are mapped on Pier E only (non-Schengen): Schengen flights park at remote stands |
| Frankfurt (EDDF/FRA) | 07C/25C, 07R/25L, 18/36, 07L/25R | 360 (93) | 60 (60) | 151.7 | 98.1% | B | every holding point in OSM; 33 stands' lead-ins reach no taxilane and are left out; 18 West is mapped as 18/36 (the game uses it for take-offs southwards only) |
| Paris Charles de Gaulle (LFPG/CDG) | 09R/27L, 08L/26R, 09L/27R, 08R/26L | 496 (193) | 62 (41) | 192.9 | 99.9% | A | the field holds a town of other buildings: only the airport's own are drawn |

The grade (A to D) is the importer's measure of how playable the data is (stands with refs,
contact stands where there are gates, a joined taxi graph). No airport was too poor to play: the
weakest points are Berlin's piers (inferred from gates) and Fiumicino's Schengen piers (no gates
mapped).

### What the importer infers

Holding points where the taxi ways cross the runway's protected distance (90 m, 75 m on short
runways, less beside a close parallel taxiway), or at OSM's own nearby; the runways' designators
matched to their ends by bearing; displaced thresholds from `runway=displaced_threshold` pieces
and `aeroway=threshold` nodes; stand sizes (ICAO code letters) from the spacing between stands;
contact stands from gates and jet bridges, and made in front of gates OSM maps without stands;
gaps in the taxi graph closed. See OpenTower's documentation,
[Airports from OpenStreetMap](https://ingmmo.com/opentower/osm.html).

### Schengen and non-Schengen

Which piers serve flights inside the Schengen area is not in OpenStreetMap; `airports/airports.toml`
says it per airport, from the airports' public maps and descriptions of their terminals,
**approximately**: Brussels, Pier A Schengen and Pier B not; Frankfurt, A, D, G and H Schengen,
B, C, E, J and Z not; Charles de Gaulle, terminals 2B, 2D, 2F and 2G Schengen, terminal 1 and 2A,
2C, 2E (K, L, M) not; Fiumicino, Pier E not (areas A to C Schengen, but their gates are not mapped);
Malpensa, satellite A and terminal 2 Schengen, B and C not, the swing stands of A/B either; Berlin,
the stands of the A and B gates Schengen, those whose gates also serve the C and D levels either;
Linate, A Schengen and B not; Bari, A Schengen and B not; Bologna, by the terminal's own "Schengen"
mapping and the gates' numbers (a guess). Remote stands serve either area by bus.

## Flights: generated

Real flight schedules are not open data: airlines' and OAG's timetables are proprietary, and
ADS-B archives such as OpenSky's are for research and non-commercial use, not for redistribution in
a game. So every day is **generated** by the game (OpenTower's `generateDay`) from a profile of the
airport (`game/profiles/<id>.toml`): its movements hour by hour on a busy day, its airlines' shares
(fictional brands standing in for the kinds of airline that fly there: a network carrier, low-cost
carriers, regional, leisure, long-haul and cargo carriers), their fleets as generic categories,
the places they fly to, the hub's waves, the night curfew. The days are labelled "generated" in
every briefing. Inbound delays, turnarounds, slots and transfers at the hubs are drawn by the
generator.

The profiles follow public, citable descriptions of each airport, consulted in December 2026 (facts
only, no text copied; Wikipedia's texts are CC BY-SA):

| Airport | Sources | What the profile takes from them |
|---|---|---|
| Bari | [Wikipedia: Bari Karol Wojtyła Airport](https://en.wikipedia.org/wiki/Bari_Karol_Wojty%C5%82a_Airport) (airlines and destinations, statistics); Aeroporti di Puglia's traffic figures | about 6.6 million passengers and 50,000 movements a year (2023); one runway; a large low-cost base; domestic and European routes, Albania, Turkey |
| Bologna | [Wikipedia: Bologna Guglielmo Marconi Airport](https://en.wikipedia.org/wiki/Bologna_Guglielmo_Marconi_Airport); Aeroporto di Bologna's traffic figures | about 10 million passengers and 75,000 movements (2023); one runway, 12/30; a low-cost base; the south of Italy, Europe, North Africa, a Gulf carrier's long-haul |
| Milano Linate | [Wikipedia: Milan Linate Airport](https://en.wikipedia.org/wiki/Milan_Linate_Airport); the Italian decree limiting Linate's capacity | about 10 million passengers (2023); at most 18 commercial movements an hour; closed at night; the network carrier's shuttles, European capitals, business aviation |
| Brussels | [Wikipedia: Brussels Airport](https://en.wikipedia.org/wiki/Brussels_Airport); Brussels Airport Company's figures; its runway use preferences | about 22 million passengers and 190,000 movements (2023); 25L for landings and 25R for take-offs in westerly winds; the home carrier's waves; Africa routes; night quotas; DHL's cargo hub |
| Berlin Brandenburg | [Wikipedia: Berlin Brandenburg Airport](https://en.wikipedia.org/wiki/Berlin_Brandenburg_Airport) | about 23 million passengers and 180,000 movements (2023); two parallel runways; the core night ban from midnight to five; a low-cost base |
| Milano Malpensa | [Wikipedia: Milan Malpensa Airport](https://en.wikipedia.org/wiki/Milan_Malpensa_Airport); SEA's traffic figures | about 26 million passengers and 210,000 movements (2023); Italy's first cargo airport; a low-cost base at terminal 2; long-haul at terminal 1 |
| Roma Fiumicino | [Wikipedia: Rome Fiumicino Airport](https://en.wikipedia.org/wiki/Rome_Fiumicino_Airport); Aeroporti di Roma's figures | about 40 million passengers and 290,000 movements (2023); three runways, landings on 16L and 16R and take-offs from 25 in the usual configuration; the network carrier's hub and its waves |
| Frankfurt | [Wikipedia: Frankfurt Airport](https://en.wikipedia.org/wiki/Frankfurt_Airport); Fraport's traffic figures | about 59 million passengers and 430,000 movements (2023); up to 104 movements an hour; four runways, 18 West for take-offs only; the night ban from 23:00 to 05:00; the network carrier's banks |
| Paris Charles de Gaulle | [Wikipedia: Charles de Gaulle Airport](https://en.wikipedia.org/wiki/Charles_de_Gaulle_Airport); Groupe ADP's figures | about 67 million passengers and 470,000 movements (2023); four parallel runways in two pairs, the outer ones for landings and the inner ones for take-offs; the home carrier's waves |

The hourly shape of a day (an early departure bank, arrivals through the morning, an evening
wave) is the game's own, scaled to each airport; the hub waves' times and sizes are plausible, not
copied from any airline. The career's days use a share of the busy day (`density` in
`game/career.toml`), so that an hour stays playable.

## Airlines: fictional

The nineteen airlines are invented: their names, their colours (original combinations, drawn as
plain shapes, with no logo) and their ICAO-style codes and telephony designators. The codes (LBZ,
VVQ, RDQ, GBQ, TQJ, ZFQ, NBZ, EFQ, LLQ, FNQ, CQX, PRQ, CIQ, LXQ, AUQ, SFQ, FBQ, IBQ, BXQ) and the
telephony words were checked against [OpenFlights' airline database](https://openflights.org/data)
(ODbL; consulted, not copied or shipped) for collisions with real airlines, past and present; one
telephony word that collided (IBIS) was changed (IBISLINE). OpenFlights is not complete: a code may
still belong to a small operator it does not list. No airline's name, logo or livery is used.

The aircraft are generic categories ("narrowbody 180", "widebody 300"), sized as the common types
of each class, with their wake turbulence categories; no real type is named in the game.

The places are real cities, named as plain words in five languages (`game/places.toml`); no route
is claimed to be any real airline's.

## Other data

- World and Europe maps: [Natural Earth](https://www.naturalearthdata.com/) 1:110m and 1:50m
  admin-0 countries, public domain, simplified (`data/world/`; the 1:110m copied from Dirigente
  Movimento).
- Typeface: Barlow Condensed (© The Barlow Project Authors), SIL Open Font License 1.1 (`fonts/`,
  copied from Dirigente Movimento).
- Icons, the living view and the panel are drawn in code (`tools/build-icons.mjs`, the engine's
  renderers): no map tiles or images of other parties.
- The announcement chime and the announcer (`js/sound.js`) come from Binario XVI by way of Dirigente
  Movimento (GPL-3.0-or-later, same author), made with WebAudio and the browser's speech synthesis:
  no recordings.
- openachievements (`vendor/openachievements/`, MIT): copied from Dirigente Movimento, which
  built it from sirmmo/openachievements.

## No affiliation, not for real use

Control Tower is a game. It is not affiliated with, endorsed or sponsored by any airport operator
(Aeroporti di Puglia, Aeroporto di Bologna, SEA, Aeroporti di Roma, Brussels Airport Company,
Flughafen Berlin Brandenburg, Fraport, Groupe ADP or any other), any airline, or any air navigation
service provider (ENAV, skeyes, DFS, DSNA or any other). Its procedures, phraseology, separations
and numbers are simplified and partly invented; nothing here describes how any real airport is
operated, and it must not be used for real air traffic control or any aviation purpose.
