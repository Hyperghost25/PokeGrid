# TileWalk (PokéGrid concept): Game Design Document

**Draft 1.1 · 23 December 2026 · College event build, non-commercial**

> **Revision notes (v1.1)**: Updated Sections 1, 4.1, 4.2, and 12 to use the `pokefirered` sprite/tileset assets directly and adopt a FireRed-faithful map pipeline (16×16 metatiles, auto-tiled road curbs, multi-tile building stamps, and deterministic block dressing).

---

## 1. Overview

TileWalk is a location-based creature-battling RPG played on one college campus. Players walk in real life, their avatar walks on a FireRed-style pixel-art map of the same campus, and they meet, catch, and battle creatures. Organisers place gyms and shops on real buildings, and student gym owners design the insides.

| Item | Decision |
| --- | --- |
| Platform | Mobile web app (PWA), joined by QR code |
| Audience | Students and staff of one college, 18+ unless consent is arranged |
| Event length | 2 days, about 6 hours each |
| Design load | 200 registered, 100 playing at once |
| Team assumed | 3 to 4 part-time builders |
| Build time | About 16 weeks |

**Asset & sprite policy (updated):** This non-commercial college event build directly uses the sprites, tilesets, metatiles, and palettes already present in `pokefirered/` (`pokefirered/data/tilesets/` and `pokefirered/graphics/`), avoiding placeholder-art bottlenecks.

**Role of `pret/pokefirered`:** `pokefirered` is a GBA C codebase, so it does not run in a browser with GPS or multiplayer—the runtime client and server remain our own TypeScript/Phaser 3/Node.js stack. However, we directly consume `pokefirered` graphics, palettes (`.pal`), tilesets (`tiles.png`), metatile definitions (`metatiles.bin`), and metatile attributes (`metatile_attributes.bin`) as our visual and tile-behavior source of truth.

---

## 2. Design pillars

1. **Walking matters.** Exploring real places is how you progress.
2. **Playable in one afternoon.** A new player catches a creature within 5 minutes and can beat a first gym within 1 hour.
3. **Meet people.** Gyms, challenges, and trades bring students together.
4. **Survive bad signal.** A dropped connection never destroys progress.
5. **Safe to play while walking.** Nothing demands a fast reaction outdoors.

---

## 3. Player journey and core loop

- **First 5 minutes:** scan QR, sign in with college email, accept rules and location consent, pick avatar, choose 1 of 3 starters, walk to the first tall-grass patch, win a guided battle.
- **Core loop:** `walk → encounter → battle or catch → level up → visit PokéMart or PokéCenter → challenge gym → earn badge → explore a new zone`.
- **Win condition:** collect 6 badges, then face the Champion at a scheduled final. Leaderboard ranks badges, then species caught, then time of last badge.

---

## 4. World and map

### 4.1 Map pipeline (built offline, once)

1. Export the campus/neighborhood features (`building`, `highway`, `leisure`, `landuse`, `waterway`) from OpenStreetMap using `osmnx` (`scripts/fetch_osm_map.py`). Show OpenStreetMap attribution in the app.
2. Project latitude and longitude to local metres (UTM) centered on a fixed origin (`home_point` / campus center).
3. Rasterise onto a grid at `1 tile = 2 m` (matching FireRed's `5×5` house and `3`-tile street proportions), rendered using **`16 × 16` px `pokefirered` metatiles** (`primary/general` + `secondary/celadon_city` or town tileset).
4. **Auto-tiled roads and paths:** Clean road masks morphologically (`>= 2` tiles wide, single-tile pockets filled) and apply FireRed's **13-tile paved road auto-tiler** (`357..375`, `405..414`) so every street has shaded curbs and rounded inner/outer corners instead of flat strips.
5. **Multi-tile FireRed buildings:** Snap OSM building footprints to FireRed-proportioned multi-tile stamps (`>= 4 × 4` tiles):
   - **Rest Halls** → `pokefirered` PokéCenter (`5 × 5` stamp, metatiles `379..415` / `72..98`)
   - **Supply Shops** → `pokefirered` PokéMart (`4 × 4` stamp, metatiles `40..99`)
   - **Residential / Academic / Gym buildings** → `Celadon` / `Pallet` multi-tile stamps with left/right roof bevels, eaves, multi-pane windows, front doors (`61`), and doorstep path connectors.
6. **Deterministic block dressing (fixed seed):** OSM omits backyard trees, fences, gardens, and wild-grass patches. Dress open non-road, non-building blocks (keeping `>= 2` tiles clearance around roads/doors) with:
   - `2 × 2` overlapping FireRed pine trees (`28,29 / 36,37` + `30,31`) along the map border and open block edges
   - Tall-grass encounter patches (`13`) bordered by white fences (`231`)
   - Flower beds (`4`), round bushes (`5`), roadside signs (`2`, `3`), and the 4-tile FireRed grass mosaic (`8, 9, 16, 17`).
7. Hand-edit special doors, restricted areas, and gym placements in Tiled if needed, then validate that every door and encounter zone is reachable.
8. Export versioned JSON containing ground/metatile layers, collision grid, door triggers, and zone grid (loaded in `32 × 32` chunks).
9. **Camera framing:** The client renders a FireRed-proportioned viewport (`~15 × 10` to `36 × 24` metatiles at `2×–3×` nearest-neighbor scale, like Pallet Town / Celadon City) so the `16 × 32` player sprite and `16 × 16` tiles stay sharp and properly scaled.

### 4.2 Tile types & metatile behavior

| Tile | FireRed Metatile(s) | Walkable | Effect |
| --- | --- | --- | --- |
| Road, footpath | `357..375`, `405..414`, `441` | Yes | No encounters |
| Open ground | `8, 9, 16, 17`, `4` (flowers) | Yes | Rare encounters |
| Tall grass | `10..13` (`MB_TALL_GRASS`) | Yes | Main encounters |
| Tree, fence, water | `28..39`, `231`, `425` | No | Blocks movement |
| Building wall / roof | `729..790`, PokéCenter, PokéMart | No | Blocks movement |
| Door | `61`, `675`, `98` | Yes | Enters building / gym / shop |
| Restricted | Fences / barriers | No | Labs, private areas, heavy traffic |

### 4.3 Zones

Divide the campus into 6 to 8 zones, each with its own creature table, level range, and gym. Admins can adjust spawn weights during the event.

---

## 5. Movement and location

Phone GPS is often off by 5 to 20 m and worse near buildings. The game follows intent, not every raw reading:

1. Discard readings whose reported accuracy is worse than 25 m.
2. Smooth with a moving average (upgrade to Kalman filter if field tests need it).
3. Ignore movement under 4 m from the last accepted position.
4. Snap to the nearest walkable tile, preferring paths/roads.
5. Find a 4-direction A* route from the avatar to that tile, with no diagonals.
6. Animate along the route at walking speed, at most 4 tiles per second (4-direction walk frames from `pokefirered/graphics/object_events/pics/people/`).
7. If the target is more than 15 tiles away, fade and reposition with no encounter rolls.
8. Above 12 km/h for 15 seconds, pause encounters and show a "slow down" notice.

- **Browser limits:** Use Screen Wake Lock API where available, offer a dim battery-saver view, and advise carrying a power bank.
- **Fallback:** Indoors or with poor GPS, show accuracy and freeze the avatar; organisers can grant a temporary D-pad.

---

## 6. Creatures & 7. Battle system

- **Roster:** 30 species mapped to `pokefirered` creature sprites (64 × 64 front/back views from `pokefirered/graphics/pokemon/`).
- **Elements (6):** Flame, Tide, Leaf, Spark, Stone, Gale (strong `1.5×`, weak `0.67×`, neutral `1×`).
- **Battle:** Turn-based teams of up to 4; actions Move, Item, Switch, Run; 30 s PvP turn timer; server-authoritative RNG and damage resolution:
  `Damage = Power × Attack / (Attack + Defence) × Element × STAB (1.25) × Random (0.9..1.0) × LevelFactor (0.5 + Level / 20)`
- **Catch chance:** `species_rate × capsule_bonus × (1 - 0.66 × HP_fraction) × status_bonus`, capped at 95%.

---

## 8. Encounters, progression & 9. Social play

- **Encounters:** 10% chance per new tall-grass tile, with at least 30 s and 15 m of real movement between encounters; waits for player tap so they can stop safely.
- **Items:** Capsule, Great Capsule, Potion, Revive, Energy Drink.
- **Social:** Nearby players within ~40 m (nickname + avatar only), "hide me" toggle, 20 s challenge invites, daily PvP reward caps, preset emotes only (no free-text chat).

---

## 10. Buildings and gyms & 11. Admin tools

- **Entry:** Within ~15 m of building door (or QR code backup at the entrance).
- **Buildings:** Gym (up to `15 × 15` puzzle + up to 3 trainers + leader), Supply Shop (PokéMart), Rest Hall (PokéCenter), Landmark.
- **Roles:** Super admin, Organiser, Gym owner, Volunteer.

---

## 12. Screens, art and audio

- **Screens:** sign-in and consent, avatar select, overworld, encounter and battle, team, bag, creature log, badges, leaderboard, building interior, gym editor, admin dashboard, settings.
- **Controls:** portrait, one-handed, touch targets >= 44 px.
- **Art (updated):** Directly uses `pokefirered` pixel art:
  - **`16 × 16` px metatiles** from `pokefirered/data/tilesets/` (`primary/general` + city/town secondary tilesets) rendered crisp with nearest-neighbor scaling.
  - **`16 × 32` px overworld character sprites** (`pokefirered/graphics/object_events/pics/people/`, e.g. `red_normal.png`, `leaf_normal.png`, NPC trainers) with 4-direction walk animations.
  - **`64 × 64` px front/back battle sprites** from `pokefirered/graphics/pokemon/` and FireRed battle HUD frames from `pokefirered/graphics/battle_interface/`.
- **Audio:** Off by default outdoors.

---

## 13. Technical design, 14. Privacy/Safety, 15. Phases & 16. Testing

- **Stack:** Phaser 3 + TypeScript + Vite (client), React (menus/admin), Node.js + TypeScript + Socket.IO (server), PostgreSQL (DB), Python offline map pipeline (`osmnx`, `geopandas`, `shapely`, `Pillow`).
- **Safety & Privacy:** No spawns/doors in heavy traffic/water; daylight hours; plain-language location consent; delete raw location history within 7 days; India DPDP Act compliance.
- **Phase 0 status:** `scripts/fetch_osm_map.py` and `scripts/render_test_map.py` completed for the 600 m × 600 m test area (`home_test_map.geojson` → `home_test_map.png` & `home_test_map_firered_view.png`).
