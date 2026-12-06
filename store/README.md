# Store art and text

What Control Tower's store pages use, on Wavedash and on itch.io. None of it is part of the game's
builds (`tools/wavedash.sh` and `tools/itch.sh` copy only the game's own folders). Made by
`tools/store/art.mjs` and `tools/store/video.mjs` (Playwright against a local server of the game).

| File | Size | What it shows |
|---|---|---|
| `cover.png` | 1920 × 1080 (16:9) | The title over Charles de Gaulle's Terminal 2 at dusk in the living view: the satellites of 2E and the piers of 2F, floodlit aprons, aircraft at their stands with the jet bridges at their doors, the taxiways' lights coming on. |
| `itch-cover.png` | 630 × 500 | The same, closer. |
| `itch-banner.png` | 1920 × 600 (960 × 300 at 2×) | The title over the same. `itch-banner-960.png` is the same at 960 × 300. |
| `preview.webm` | 1280 × 720, about 55 s, VP8, no sound | The title over Bologna played by the bot; a pushback at Bologna followed by the camera, then a taxi to the holding point at speed; an arrival on final at Charles de Gaulle, cleared to land, touching down; Frankfurt before dawn, the living view above the panel, at 60×; the end of a shift. |
| `screenshot-1-title.png` | 1920 × 1080 | The title. |
| `screenshot-2-bologna.png` | 1920 × 1080 | Bologna's morning peak: the living view above, the panel with the arrival sequence below, the strip bay, the announcer's subtitle and the radio. |
| `screenshot-3-fiumicino.png` | 1920 × 1080 | Fiumicino close up: an aircraft taxiing with its route glowing, the stands of Pier E, its card. |
| `screenshot-4-frankfurt.png` | 1920 × 1080 | Frankfurt before dawn: a widebody rolling on 25C with its lights, the runway and taxiway lights, the panel below. |
| `screenshot-5-phone.png` | 1920 × 1080 | Three phone screens (390 × 844 at 2×, touch): Bologna's living view with an aircraft taxiing, Charles de Gaulle's panel with a card, Brussels's piers with the strip bay. |
| `listing.md` | | The store text in Italian and English: title, tagline, short and long description, credits and licences, and the classification for each store. |

## Where each goes

**Wavedash** (Developer Portal, the game's page): cover art `cover.png`; preview video
`preview.webm`; screenshots `screenshot-1-title.png` to `screenshot-5-phone.png`, in that order;
description, genre and tags from `listing.md`. The game id goes in `wavedash.toml` (empty now) or
the repository variable `WAVEDASH_GAME_ID_CONTROL_TOWER`.

**itch.io** (Edit game): cover image `itch-cover.png`; banner `itch-banner.png`; the five
screenshots; the trailer only as a YouTube or Vimeo link; the long description and the credits;
the classification from `listing.md`; the HTML5 build pushed by `tools/itch.sh`
(`sirmmo/control-tower:html5`), marked "This file will be played in the browser", viewport
1280 × 720 with fullscreen and mobile friendly.
