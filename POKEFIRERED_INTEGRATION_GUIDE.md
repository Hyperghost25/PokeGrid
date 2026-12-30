# `pokefirered` Decompilation Integration Guide & Gap Analysis

> **Scope:** Grounded in direct inspection of `pokefirered/` and the current PokeGrid pipeline (`scripts/convert_firered.py`, `client/public/data/firered_db.json`, `client/src/engine/fireredEngine.ts`, `client/src/gameHud.ts`).

---

## 1. How `pokefirered` Works (Why Sprites & Animations Are Separate)

Unlike Gen 3 *Emerald* (which added 2-frame `anim_front.png` sheets for Pokémon), **FireRed (`pokefirered`) stores single-frame Pokémon battle sprites** (`front.png`, `back.png`, `64×64`) and produces motion through **metadata + sprite callbacks + affine transforms + particle scripts**. Multi-frame sprite sheets *do* exist in `pokefirered`, but in specific subsystems (party icons, Poké Balls, trainer throws, overworld people, tileset animations, and move particles).

Currently, our converter extracts the static first frame for Pokémon/items and ports the core Gen-3 battle/stat/catch math, leaving most animation sheets, sprite callbacks, battle particle scripts, and advanced battle mechanics unextracted.

---

## 2. Complete Decompilation Inventory (Data, Metadata & Animations)

### A. Pokémon Sprites, Coordinates & Animations
| Asset / Metadata | Location in `pokefirered/` | Format / Contents | How FireRed Uses It |
| :--- | :--- | :--- | :--- |
| Front & Back Pics | `graphics/pokemon/<mon>/{front,back}.png` | `64×64` 4bpp PNG (Castform uses `normal/`, `sunny/`, `rainy/`, `snowy/`) | Static base frames indexed by `src/data/pokemon_graphics/{front,back}_pic_table.h` via `src/data/graphics/pokemon.h`. |
| Normal & Shiny Palettes | `graphics/pokemon/<mon>/{normal,shiny}.pal` | 16-color JASC `.pal` (index `0` = transparent) | Indexed by `palette_table.h` and `shiny_palette_table.h`. |
| Pic Coordinates | `src/data/pokemon_graphics/{front,back}_pic_coordinates.h` | `{ .size = MON_COORDS_SIZE(w, h), .y_offset = N }` | Positions sprites cleanly on battle pads and clips bottom rows during fainting (`SpriteCB_FaintOpponentMon` in `src/battle_main.c`). |
| Flying Elevation | `src/data/pokemon_graphics/enemy_mon_elevation.h` | `gEnemyMonElevation[NUM_SPECIES]` (`0..16` px) | Raises floating/flying enemy sprites (e.g., Gastly, Geodude, Magnemite, Zapdos) above their shadow (`src/battle_gfx_sfx_util.c`). |
| Battle Affine Anims | `src/data.c` (`gAffineAnims_BattleSpritePlayerSide`, `gAffineAnims_BattleSpriteOpponentSide`) | Scale/rotation keyframes (`EMERGE`, `RETURN`, `HorizontalSquishLoop`, `Grow`, `Shrink`, `SpinShrink`, `TipLeft/Right`, `RotateUpAndBack`, `Spin`) | Plays on ball release, fainting, switching out, and move impacts (`src/pokemon.c`, `src/battle_gfx_sfx_util.c`). |
| Battle Sprite Callbacks | `src/battle_main.c` (`SpriteCB_EnemyMon`, `SpriteCB_AllyMon`, `DoBounceEffect`, `SpriteCB_FaintOpponentMon`) | Frame callbacks & sine bounce | Wild slide-in + gray fade-in + cry playback (`PlayCry_Normal`), idle bounce, and faint sink-and-clip. |
| Move Mon-Movement | `src/battle_anim_mon_movement.c` | `AnimTask_ShakeMon`, `DoHorizontalLunge`, `DoVerticalDip`, `AnimTask_SwayMon`, `AnimTask_ScaleMonAndRestore` | Moves the attacker/defender sprites themselves during Tackle, Body Slam, Quick Attack, etc. |
| Party Menu Icons | `graphics/pokemon/<mon>/icon.png` + `graphics/pokemon/icon_palettes/icon_palette_{0..2}.pal` | **`32×64` (2 vertical `32×32` frames)** | `src/pokemon_icon.c` (`gMonIconTable`, `gMonIconPaletteIndices`, `sMonIconAnims`: `Fast=6f`, `MediumFast=8f`, `MediumSlow=14f`, `Slow=22f`, `Still=29f`) + `src/party_menu.c` (`SpriteCB_BouncePartyMonIcon` bounces `-3px / +1px`). |
| Footprints | `graphics/pokemon/<mon>/footprint.png` | `1bpp` Pokédex footprint | Indexed by `src/data/pokemon_graphics/footprint_table.h`. |

### B. Trainers, Poké Balls, Move Particles & Battle Terrain
| Asset / Metadata | Location in `pokefirered/` | Format / Contents | How FireRed Uses It |
| :--- | :--- | :--- | :--- |
| Trainer Front Pics | `graphics/trainers/front_pics/` (146 files) | `64×64` + `.pal` | Gym leaders, Elite Four, rival, and trainer classes (`src/data/trainers.h`, `src/data/trainer_parties.h`). |
| Trainer Back Throw Sheets | `graphics/trainers/back_pics/` (6 files, e.g. `red_back_pic.png`, `leaf_back_pic.png`) | **`64×320` (5 vertical `64×64` frames)** | Multi-frame Poké Ball throwing animation (`gTrainerBackPicTable_Red` in `src/data.c`). |
| Poké Ball Capture Sheets | `graphics/interface/ball/` (12 balls: `poke`, `great`, `ultra`, `master`, `safari`, `net`, `dive`, `nest`, `repeat`, `timer`, `luxury`, `premier`) | **`16×48` (3 vertical `16×16` frames: closed, mid-open, open)** | Throw arc, shrink-mon-into-ball, 1–3 shakes, and capture star burst (`src/pokeball.c`, `src/battle_anim_special.c`). |
| Move Animation Scripts | `data/battle_anim_scripts.s` (`gBattleAnims_Moves`), `src/battle_anim_*.c` | Scripted particle + sound + sprite commands | 309 particle sprites/palettes in `graphics/battle_anims/sprites/` (e.g., `Move_EMBER`, `Move_TACKLE`, `Move_THUNDERBOLT`). |
| Battle Backgrounds | `graphics/battle_terrain/` (10 folders: `grass`, `longgrass`, `water`, `pond`, `sand`, `cave`, `mountain`, `building`, `indoor`, `underwater`) | Tilemaps + palettes + entry masks | Selected by map/tile terrain (`src/battle_intro.c`, `src/battle_bg.c`). |
| Battle HUD & Transitions | `graphics/battle_interface/`, `src/battle_interface.c`, `src/battle_transition.c` | Healthboxes, HP/EXP bars, level-up banner, screen wipe transitions | Smooth HP/EXP drain animation, bounce on active turn, encounter screen wipes. |

### C. Overworld Sprites, Tilesets, Doors & Field Effects
| Asset / Metadata | Location in `pokefirered/` | Format / Contents | How FireRed Uses It |
| :--- | :--- | :--- | :--- |
| People / NPC Sheets | `graphics/object_events/pics/people/` (96 sheets) | e.g. `red_normal.png` (`144×32` = nine `16×32` frames: face S/N/W + walk/run frames) | Mapped via `src/data/object_events/object_event_pic_tables.h`, `object_event_graphics_info.h`, and `object_event_anims.h` (`sAnimTable_RedGreenNormal`, `sAnimTable_Standard`). |
| Tileset Animations | `src/tileset_anims.c`, `data/tilesets/{primary,secondary}/*/anim/` | Multi-frame `4bpp` tile swaps | Animates flowers (5 frames), water shorelines (8 frames), fountains (4–5 frames), steam, and gym doors. |
| Door Animations | `src/field_door.c`, `graphics/door_anims/` | Multi-frame door open/close tile strips | Triggered on `MB_WARP_DOOR` metatiles before map warp. |
| Field Effects | `graphics/field_effects/pics/`, `src/field_effect.c`, `src/field_weather.c` | Grass rustle (`tall_grass.png`), shadows, sand footprints, water ripples/splashes, weather particles | Triggered per step based on `src/metatile_behavior.c`. |
| Maps & Scripts | `data/maps/` (426 maps), `data/tilesets/` | `map.json` (NPC placements, warps, music, weather), `metatiles.bin`, `metatile_attributes.bin` | Overworld layout, NPC movement patterns, trainers, and warp destinations. |

### D. Audio & Cries
- **Pokémon Cries:** `sound/cry_tables.inc` + `sound/direct_sound_samples/` (386 species cries).
- **BGM & SFX:** `sound/song_table.inc` + `sound/songs/` (title, routes, wild/trainer/gym battle, victory, PokéCenter heal, ball shake/catch, hit SFX).

---

## 3. How to Use the Current Converter & Engine

### Regenerate Data & Sprites
```bash
# Runs HUD frame ingestion + full pokefirered data/sprite conversion
/home/hyperghost/PokeGrid/.venv/bin/python scripts/ingest_hud_assets.py

# Or run only the decomp converter directly
/home/hyperghost/PokeGrid/.venv/bin/python scripts/convert_firered.py
```

### Generated Artifacts
- **Database:** `client/public/data/firered_db.json` (~765 KB in the verified v2 conversion)
  - `types`: 18 FireRed types (`NORMAL`..`DARK`, index `9` = `MYSTERY`/`???`)
  - `typeChart`: 111 `[atkType, defType, multiplierTenths]` triples from `gTypeEffectiveness`
  - `natures`: 25 natures with `[atk, def, spd, spatk, spdef]` modifiers (`+1`, `-1`, `0`)
  - `statStageRatios`: 13 stage ratios (`-6` to `+6`)
  - `experienceTables`: 6 growth-rate tables (`0..100`)
  - `ballCatchBonuses`: Poké/Great/Ultra/Safari/Master multipliers
  - `species`: 386 species (`id`, `slug`, `name`, `baseStats`, `types`, `catchRate`, `expYield`, `genderRatio`, `growthRate`, `abilities`, level-up `learnset`, `tmhm`, `tutor`, `evolutions`, `elevation`, pic sizes/offsets, and FireRed `pokedex` metadata)
  - `moves`: 354 moves keyed by numeric move ID (`power`, `type`, `accuracy`, `pp`, `effectName`, `secondaryEffectChance`, `priority`)
  - `items`: 307 items (`healHp`, `revive`, `cureStatus`, `sacredAsh`, `levelUp`, `evoStone`, `ballMultiplier`, `hasIcon`)
  - `wildZones`: 113 FireRed `land_mons` encounter tables from `wild_encounters.json`
  - Additional extracted tables: `balls` (12), `trainerGfx` / `trainers` (6 back sheets, 148 portraits, 622 usable records), `particles` (288), `moveAnims` (355), and `terrains` (9 active terrain types; `unused` is excluded).
- **Extracted Sprites:**
  - `client/public/assets/ui/pokemon/<slug>_{front,back,front_shiny,back_shiny,icon,icon_sheet}.png` (386 sets; `icon_sheet` preserves both `32×32` frames)
  - `client/public/assets/ui/items/<slug>.png` (307 icons)
  - `client/public/assets/ui/balls/`, `trainers/`, `particles/`, `terrain/`, `npcs/`, and `fx/` (ball sheets, trainer sprites, particle strips, terrain renders, 96 NPC sheets, and 9 field effects)
  - `client/public/assets/audio/cries/` (386 copied cry WAVs)

### TypeScript Runtime Usage (`client/src/engine/fireredEngine.ts`)
```ts
const db: FireRedDatabase = await (await fetch('/data/firered_db.json')).json();
const engine = new FireRedEngine(db);

const lead = engine.createMon('charmander', 8);       // Gen-3 stats, IVs, nature, learnset
const wild = engine.rollWildEncounter('MAP_ROUTE1'); // Weighted FireRed route spawn
const hit  = engine.calculateMoveOutcome(lead, wild, lead.moves[0]);
const ball = engine.calculateCatchAttempt(wild, 'poke_ball', { turnCount: 2 });
const exp  = engine.awardVictoryExp(lead, wild);     // EXP, level-up, learnset, EVO_LEVEL
```

---

## 4. What Is Converted vs. What Is Missing

| Category | Currently Converted in PokeGrid | Missing from `pokefirered` |
| :--- | :--- | :--- |
| **Pokémon Sprites** | All 386 normal/shiny `front`/`back`, 2-frame icon sheets, and pic/elevation metadata are extracted. The party HUD uses the sheets with HP-based cadence/bounce; battle sprites use shiny variants and offsets/elevation. | Form-specific selection (Castform, Deoxys, Unown); tune source-exact icon cadence and battle motion. |
| **Battle Animations** | Converter exports 12 ball sheets, trainer throw/front sheets, 288 particles, 355 move hints, and 9 active terrain renders. HUD now plays party icon cadence/bounce, battle entry/lunge/hit/faint/capture effects, move particles, capture-ball motion, sprite offsets/elevation, and smooth HP/EXP bars. | Tune exact FireRed timing; add ball shake/catch-star sequence, use trainer/terrain sheets, and verify irregular particle frame layouts. |
| **Battle Logic** | Gen-3 stats/damage core, status checks/ticks, move priority/speed ordering, selected move effects, catch formula, EXP/level-up/`EVO_LEVEL`, and trainer-party construction. | Audit source parity and fill gaps: weather/held-item effects, broader move effects, AI/turn flow, item/friendship evolutions, and a complete trainer battle loop. |
| **Overworld & Map** | Custom 2.5D map pipeline; converter copies 96 NPC sheets and 9 selected field-effect sheets. | Parse NPC graphics/animation metadata, tileset and door strips, broader field/weather effects, and add authentic FRLG map/layout conversion. |
| **Audio** | 386 cries are copied and mapped in the database; the engine plays a cry on wild encounter. | Add other cry playback moments and convert/add selected BGM/SFX as needed. |

---

## 5. Recommended Next Steps (Bringing Animations Online)

1. **Refine extracted animation playback in `client/src/gameHud.ts` + `client/src/style.css`:**
  - Basic icon cadence/bounce, sprite metadata positioning, entry/lunge/hit/faint/capture transitions, move particles, capture-ball motion, and smooth HP/EXP bars are implemented.
  - Tune exact FireRed frame timing and the ball shake/catch-star sequence; test reduced-motion and narrow-screen behavior.
2. **Improve converter completeness (`scripts/convert_firered.py`):**
  - Add explicit Deoxys/Castform/Unown form records and variant-aware assets.
  - Export NPC animation metadata, tileset animations, door strips, broader field effects/weather assets, and validate unusual particle sheet layouts.
3. **Audit and complete battle source parity (`client/src/engine/fireredEngine.ts`):**
  - Verify implemented turn order, status, damage, catch, and trainer-party behavior against the decomp; then add missing weather/held-item effects, move effects, evolutions, and trainer battle flow.
