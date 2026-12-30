# `pokefirered` Complete Decompilation & Converter Specification

> **Purpose:** Complete technical reference for converting data, sprites, animations, maps, scripts, battle/overworld engine logic, and audio directly from `pokefirered/` into PokeGrid.
> **Coverage:** Synthesized from direct inspection of 397 files across `pokefirered/` (`Makefile`, `*_rules.mk`, `asm/`, `constants/`, `include/`, `src/`, `data/`, `graphics/`, `sound/`, `tools/`) and verified against PokeGrid's current pipeline (`scripts/convert_firered.py`, `client/public/data/firered_db.json`, `client/src/engine/fireredEngine.ts`, `client/src/gameHud.ts`).

---

## 1. Build Architecture: What to Read vs. What to Bypass

`pokefirered/` compiles raw source assets (`.png`, `.pal`, `.json`, `.bin`, `.h`, `.c`, `.s`, `.wav`, `.mid`) into GBA binaries using 11 tools in `tools/`:
- **Consume directly / replicate in converter:**
  - `gbagfx` (`tools/gbagfx/`): PNG ↔ `1bpp`/`4bpp`/`8bpp` tiles & `-mwidth`/`-mheight` spritesheets, JASC-PAL `.pal` → `.gbapal`, `.hwlatfont`/`.fwlatfont`/`.fwjpnfont`, LZ77 (`.lz`) / RL (`.rl`).
  - `mapjson` (`tools/mapjson/mapjson.cpp`): reads `data/layouts/layouts.json`, `data/maps/map_groups.json`, `data/maps/<Map>/map.json`.
  - `jsonproc` (`tools/jsonproc/jsonproc.cpp`): Inja templates `src/data/*.json` (`items.json`, `wild_encounters.json`, `heal_locations.json`, `region_map/region_map_sections.json`).
  - `preproc` (`tools/preproc/`): `INCBIN_*` (including multi-file concatenation) and `charmap.txt` text encoding.
  - `wav2agb` (`tools/wav2agb/`) & `mid2agb` (`tools/mid2agb/`) + `sound/songs/midi/midi.cfg`: raw `.wav` and `.mid` assets.
- **Bypass completely:** `agbcc`/`arm-none-eabi-*`, `gbafix`, `ramscrgen`, `scaninc`, `bin2c`, `rsfont` (unused by `Makefile`; `gbagfx` builds all fonts), and intermediate `.o`/`.elf`/`.gba` artifacts.
- **Version flags to handle when parsing headers/scripts:** `#ifdef FIRERED` vs `LEAFGREEN`, `GAME_REVISION` (`0`, `1`, `10`), `ENGLISH`, `MODERN`, `BUGFIX`/`UBFIX`.

---

## 2. Graphics, Palettes, Fonts & Sprite Sheet Packing (`gbagfx` & `*_rules.mk`)

### A. Pixel, Tile & Palette Encoding (`tools/gbagfx/{gfx,convert_png,jasc_pal,font,lz,rl}.c`)
- **Tiles:** GBA tiles are `8×8` pixels, ordered row-major unless `-mwidth MW -mheight MH` is specified (metatiles pack `MW × MH` tiles row-major per metatile, then metatiles left-to-right, top-to-bottom).
  - `1bpp`: 8 bytes/tile (MSB→LSB in PNG is bit-reversed to LSB→MSB).
  - `4bpp`: 32 bytes/tile, 2 pixels/byte: `(rightPixel << 4) | leftPixel` (index `0` is transparent for sprites/BG overlays).
  - `8bpp`: 64 bytes/tile, 1 byte/pixel.
  - **Grayscale PNG quirk (`!hasPalette`):** `gbagfx` inverts pixel values (`~pixels` / `15 - p`). Indexed PNGs preserve palette indices literally (if 8-bit PNG is packed to 4bpp, indices wrap via `% 16`).
  - **`-num_tiles N -Wnum_tiles`:** Truncates trailing all-zero tiles beyond `N` (used by `tileset_rules.mk` and `water_current_landwatersedge/7.4bpp` with `N=47`).
- **Palettes (`.pal` → `.gbapal`):** JASC-PAL (`JASC-PAL\n0100\n<count>\nR G B...`) downconverts RGB888 → BGR555 `u16`: `((b >> 3) << 10) | ((g >> 3) << 5) | (r >> 3)`.
- **Compression:**
  - `.lz` (header `0x10`, 24-bit LE uncompressed size): MSB-first 8-item flag byte (`0` = literal, `1` = 2-byte backref `len 3..18`, `dist 2..4096`), 4-byte padded.
  - `.rl` (header `0x30`, 24-bit LE size).
- **Fonts (`graphics_file_rules.mk:54-85`, `tools/gbagfx/font.c`):** `2bpp` glyph sheets (`0`=bg, `1`=fg, `2`=shadow) with swapped byte-pairs per 8px row:
  - `.hwlatfont`: 256px wide, 32 cols × `8×16` px (`32 B/glyph`).
  - `.fwlatfont` / `.fwjpnfont`: 256px wide, 16 cols × `16×16` px (`64 B/glyph`).
  - `.hwjpnfont`: 128px wide, 16 cols × `8×16` px (`32 B/glyph`).

### B. Multi-File Concatenation & Bit-Depth Quirks (`graphics_file_rules.mk` & `src/data/graphics/`)
A converter reading raw `.png`/`.pal` files **must** handle build-time concatenations and path quirks:
1. **Castform (`graphics_file_rules.mk:29-52`):** `castform/front.4bpp`, `back.4bpp`, `normal.gbapal`, and `shiny.gbapal` concatenate `castform/{normal,sunny,rainy,snowy}/` in that exact order (`4` frames of `64×64` + `4` 16-color palettes), while sharing one `castform/icon.png` and `footprint.png`.
2. **Deoxys (`src/data/graphics/pokemon.h:2699-2715`):**
   - `FIRERED` uses `deoxys/{front,back}.png` (`64×128` = frame 0 NormalRS, frame 1 Attack) + `INCBIN_U8("icon.4bpp", "icon_attack.4bpp")` (`0x400 + 0x400` bytes).
   - `LEAFGREEN` uses `deoxys/{front_def,back_def}.png` (frame 1 Defense) + `icon_defense.4bpp`.
3. **Unown (`src/data/graphics/pokemon.h:1401-1406, 2727-2833`):** 28 distinct `front.png`/`back.png`/`icon.png` (`a`–`z`, `exclamation_mark`, `question_mark`), all sharing `unown/normal.pal`, `unown/shiny.pal`, and `unown/footprint.png`.
4. **Concatenated UI / Battle Anim Assets (`graphics_file_rules.mk`):** `ice_cube` (`0..3`), `ice_crystals` (`0..4`), `mud_sand` (`0..1`), `flower` (`0..1`), `spark` (`0..1`), `hp_numbers` (`hp_bar_anim`, `numbers1`, `numbers2`), `textbox.gbapal` (`textbox1`, `textbox2`), `area_markers/marker` (`0..6`), `composite_1`, `composite_2`.
5. **Other PNG quirks:**
   - `graphics/battle_interface/healthbox_elements.png` (`320×24`) is an 8-bit PNG (`colortype=3`) packed as `4bpp` (`gBattleInterface_Gfx`, 118 sub-regions).
   - `graphics/trainers/back_pics/*.4bpp` are **uncompressed** `INCBIN_U8` (unlike front pics/particles).
   - `graphics/door_anims/*_elevator.png` (4 files) are 8-bit indexed (`% 16` indices); `unused_*.png` (4 files) are `16×32` grayscale.

---

## 3. Pokémon, Items, Moves, Evolutions & Pokédex (`src/data/pokemon/`, `src/pokemon*.c`, `src/item*.c`)

### A. Core Structs & Constants
- **Species IDs (`include/constants/species.h`):** `SPECIES_NONE = 0`, Kanto `1..151`, Johto `152..251`, `OLD_UNOWN_B..Z = 252..276` (unused R/S placeholders), Hoenn `277..411` (386 canonical Pokémon), `NUM_SPECIES = SPECIES_EGG = 412`, `SPECIES_UNOWN_B..QMARK = 413..439`.
- **`struct SpeciesInfo` (28 B, `src/data/pokemon/species_info.h`):** `baseHP/Attack/Defense/Speed/SpAttack/SpDefense`, `types[2]`, `catchRate`, `expYield`, `evYield_*` (2-bit × 6), `itemCommon`, `itemRare`, `genderRatio` (`0` = M, `254` = F, `255` = genderless, `PERCENT_FEMALE(p)` = `min(254, p*255/100)`), `eggCycles`, `friendship`, `growthRate` (`0..5`), `eggGroups[2]`, `abilities[2]`, `safariZoneFleeRate`, `bodyColor:7`, `noFlip:1`.
  - **Deoxys stats:** `species_info.h` stores Normal stats (`50/150/50/150/150/50`); `GetDeoxysStat` swaps to `sDeoxysBaseStats` (FR Attack `50/180/20/150/180/20`, LG Defense `50/70/160/90/70/160`) outside link battles.
- **Pokemon Save/Runtime Structs (`include/pokemon.h`):**
  - `BoxPokemon` (80 B): `personality`, `otId`, `nickname[10]`, `language`, `isBadEgg/hasSpecies/isEgg/blockBoxRS`, `otName[7]`, `markings`, `checksum`, 48 B `secure` (`Substruct0..3` permuted by `personality % 24` and XOR'd with `personality ^ otId`).
  - `Pokemon` (100 B): `BoxPokemon` + `status`, `level`, `mail`, `hp`, `maxHP`, `attack`, `defense`, `speed`, `spAttack`, `spDefense`.
  - `BattlePokemon` (88 B): runtime stats, `moves[4]`, `pp[4]`, 5-bit IVs, `statStages[8]` (`0..12`, default `6`), `ability`, `type1`, `type2`, `status1`, `status2`.
- **Personality-Derived Traits (`src/pokemon.c`):**
  - **Nature:** `personality % 25` (`sNatureStatTable[25][5]`).
  - **Shiny:** `HIHALF(otId) ^ LOHALF(otId) ^ HIHALF(personality) ^ LOHALF(personality) < 8` (`1/8192`).
  - **Ability slot:** `abilities[1] ? (personality & 1) : 0`.
  - **Unown letter (`0..27`):** `(((p & 0x03000000) >> 18) | ((p & 0x00030000) >> 12) | ((p & 0x00000300) >> 6) | (p & 0x00000003)) % 28` (`0` = `SPECIES_UNOWN`, `1..27` = `SPECIES_UNOWN_B..QMARK`; `pokemon_icon.c` returns `0` if `personality == 0`).
  - **Spinda spots:** 4 `16×16` binary masks (`sSpindaSpotGraphics[0..3]`) overlaid on front sprite only at base coords `(16,7), (40,8), (22,25), (34,26)` offset by `(nibble - 8)`, shifting palette index `+4`.
- **Stats, EXP & PP (`src/pokemon.c`, `experience_tables.h`):**
  - `HP`: Shedinja always `1`; else `(((2 * baseHP + iv + ev / 4) * level) / 100) + level + 10`.
  - Other stats: `ModifyStatByNature(nature, (((2 * base + iv + ev / 4) * level) / 100) + 5, statIdx)` (`+10% = *110/100`, `-10% = *90/100`).
  - EXP: `6` curves (`MEDIUM_FAST`, `ERRATIC`, `FLUCTUATING`, `MEDIUM_SLOW`, `FAST`, `SLOW` for levels `0..100`).
  - PP: `basePP + ((basePP * 20 * bonusCount) / 100)` (`bonusCount` 0..3).
- **Learnsets & Evolutions (`src/data/pokemon/`):**
  - `level_up_learnsets.h`: `LEVEL_UP_MOVE(lvl, move)` = `(lvl << 9) | move`, terminated by `0xFFFF`.
  - `tmhm_learnsets.h`: 64-bit bitmasks over `sTMHMMoves[58]` (`50` TMs + `8` HMs).
  - `tutor_learnsets.h`: 16-bit masks over `sTutorMoves[15]` + Frenzy Plant / Blast Burn / Hydro Cannon.
  - `egg_moves.h`: `20000 + species` headers, `0xFFFF` end.
  - `evolution.h`: `gEvolutionTable[NUM_SPECIES][5]`, methods `EVO_FRIENDSHIP..EVO_BEAUTY` (`DAY`/`NIGHT` disabled in FRLG; evolutions to `> 151` blocked until National Dex; `CreateShedinja` in FRLG does **not** consume a Poké Ball).
- **Pokémon Graphics Metadata (`src/data/pokemon_graphics/`):**
  - `front.png` & `back.png` (`64×64`), `normal.pal` & `shiny.pal`.
  - `front_pic_coordinates.h` & `back_pic_coordinates.h`: `{ .size = MON_COORDS_SIZE(w, h), .y_offset }`.
  - `enemy_mon_elevation.h`: `gEnemyMonElevation[NUM_SPECIES]` (`0..16` px hover height; Castform form coords/elevations in `battle_anim_mons.c`).
  - `icon.png` (`32×64` = **2 vertical `32×32` frames**) + shared `icon_palette_{0..2}.pal` selected via `gMonIconPaletteIndices[species]` (`src/pokemon_icon.c`; note `gMonIconPaletteTable` entries `3..5` point past the 3-palette array and are unused).
  - `footprint.png` (`16×16` `1bpp`, `32` bytes).
- **Items & Berries (`src/data/items.json`, `item_effects.h`, `item_icon_table.h`, `src/berry.c`):**
  - `ITEMS_COUNT = 375`, 5 bag pockets (`POCKET_ITEMS=1..POCKET_BERRY_POUCH=5`), max stack `999`, quantities XOR'd with `(u16)encryptionKey`.
  - Item icons (`24×24` `4bpp` = `0x120` B) padded to `32×32` OAM by `CopyItemIconPicTo4x4Buffer`.
  - `gItemEffectTable[item - ITEM_POTION]`: `ITEM0..ITEM5` bitflags + args starting at `[6]`.
  - `gBerries[]`: 43 berries (`FIRST_BERRY_INDEX=133..175`) + Enigma fallback.
- **Pokédex (`src/data/pokemon/pokedex_{entries,orders,categories}.h`):** 151 Kanto / 386 National entries (`height` in `0.1m`, `weight` in `0.1kg`, descriptions, `pokemonScale/Offset`).

---

## 4. Animation Engine, Battle VFX, Trainers, Poké Balls & Battle UI

### A. Core Sprite Animation Primitives (`include/sprite.h`, `src/sprite.c`)
- **`union AnimCmd` (4 B):**
  - `ANIMCMD_FRAME(imageValue:16, duration:6, hFlip:1, vFlip:1)`: `duration` waits `duration ? duration - 1 : 0` extra frames (so `0` and `1` both display 1 frame). `usingSheet=TRUE` offsets VRAM tiles by `imageValue`; `usingSheet=FALSE` copies `SpriteFrameImage[imageValue]`. **Gotcha:** `hFlip`/`vFlip` are ignored whenever `oam.affineMode != 0`.
  - `ANIMCMD_LOOP(count)` (`type = -3`), `ANIMCMD_JUMP(target)` (`type = -2`), `ANIMCMD_END` (`type = -1`). Nested loops are unsupported (`ContinueAnim` scans backward to the first `-3`).
- **`union AffineAnimCmd` (8 B):**
  - `AFFINEANIMCMD_FRAME(xScale, yScale, rotation, duration)`:
    - **`duration == 0` = ABSOLUTE assignment** (`xScale = frame.xScale`, `yScale = frame.yScale`, `rot = frame.rotation << 8`; negative scale mirrors).
    - **`duration > 0` = RELATIVE per-tick delta** added for `duration` ticks (**gotcha:** `duration` is `u8`, so `-56` in `sAffineAnim_Teleport` wraps to `200` ticks).
    - Scale `0x0100 = 1.0` (GBA `ObjAffineSet` stores inverse `0x10000 / scale`); `u8 rotation` maps `256` steps to `360°`.
  - `LOOP` (`0x7FFD`), `JUMP` (`0x7FFE`), `END` (`0x7FFF`) / `END_ALT` (`.val` ignored).

### B. Battler, Party Icon, Trainer & Poké Ball Animations
| Subject | Source Assets & Sheets | Runtime Motion / Metadata |
| :--- | :--- | :--- |
| **Pokémon Front/Back** | `64×64` static base (`gBattlerPicTable_*` in `src/data.c`) | `gAffineAnims_BattleSpritePlayerSide` / `OpponentSide` (`EMERGE`, `RETURN`, `HorizontalSquishLoop`, `Grow`, `Shrink`, `SpinShrink`, `TipLeft/Right`, `RotateUpAndBack`, `Spin`), `SpriteCB_EnemyMon` (slide-in + gray fade + cry), `DoBounceEffect` (sine bounce), `SpriteCB_AnimFaintOpponent` (`y2 += 8` + row-zero clipping), and `battle_anim_mon_movement.c` (`ShakeMon`, `HorizontalLunge`, `VerticalDip`, `SwayMon`, `ScaleMonAndRestore`). |
| **Party Menu Icons** | `icon.png` (`32×64` = 2× `32×32` frames) | `sMonIconAnims` (`Fast` 6f, `MediumFast` 8f, `MediumSlow` 14f, `Slow` 22f, `Still` 29f by HP status) + `SpriteCB_BouncePartyMonIcon` (`y2 = -3 / +1` px in `src/party_menu.c`). |
| **Trainer Back Throws** | `graphics/trainers/back_pics/*.png` (uncompressed `.4bpp`) | Red/Leaf: **`64×320` (5 frames)** sequence `1,2,3,4,0`; Pokedude/OldMan/RSBrendan/RSMay: **`64×256` (4 frames)** (`back_pic_anims.h`) + `sPlayerThrowXTranslation` X-shifts (`src/battle_main.c`). |
| **Trainer Front Pics** | `graphics/trainers/front_pics/` (148 entries) | Most `64×64` 1f; 4 entries (`SR_AND_JR`, `POKEFAN_M`, `CYCLING_TRIATHLETE_M`, `BATTLE_GIRL`) are `64×128` 2f (`front_pic_tables.h`). |
| **Poké Balls** | `graphics/interface/ball/*.png` (12 balls, **`16×48` = 3 frames**: closed, half-open, open) | `LoadBallGfx` patches frame 2 of 9 balls (all except Dive, Luxury, Premier) with `graphics/interface/ball_open.png` (`16×16`). `battle_anim_special.c` runs throw arc → shrink mon → `0..3` affine shakes (`sAffineAnim_BallRotate`) → breakout puff or catch star burst + dark monochrome blend. |

### C. Move Animation VM, Particles, Healthbox & Battle Transitions
- **Move Animation VM (`data/battle_anim_scripts.s`, `src/battle_anim.c`):**
  - 48 opcodes (`0x00..0x2F`): `loadspritegfx` (`0x00`, max 8 tracked `ANIM_TAG_*`), `unloadspritegfx` (`0x01`), `createsprite` (`0x02`, bit 7 = target vs attacker, varargs into `gBattleAnimArgs[0..7]`), `createvisualtask` (`0x03`), `delay` (`0x04`), `waitforvisualfinish` (`0x05`), `playse`/`playsewithpan`/`panse`/`loopsewithpan` (pan `-64` attacker ↔ `+63` target), `monbg`/`clearmonbg` (copies battler OAM to `BG1`/`BG2` for scanline distortion or alpha blend), `setalpha`/`blendoff`, `call`/`return` (1-deep), `choosetwoturnanim`, `fadetobg`/`restorebg`/`changebg`, `createsoundtask`/`waitsound`, `splitbgprio`, `invisible`/`visible`.
  - **Particle Assets (`src/data/battle_anim.h`):** `289` `ANIM_TAG_*` entries backed by `279` `4bpp` indexed PNGs in `graphics/battle_anims/sprites/` (vertical frame strips matching each template's `OamData` size, some sharing one sheet with distinct palettes), `27` `BattleAnimBackground` entries (`backgrounds/` + `.bin.lz` tilemaps), and `6` mask PNGs (`masks/`).
  - **No `battle_anim_grass.c`:** Grass move callbacks live in `battle_anim_effects_1.c`.
- **Healthbox & Bars (`src/battle_interface.c`):**
  - HP bar = `48 px` (6 tiles, `>50%` Green, `21..50%` Yellow, `<=20%` Red, `>0` HP clamped to `>= 1 px`, drains `1` unit/frame or Q24.8 if `maxHP < 48`).
  - EXP bar = `64 px` (8 tiles, sweeps smoothly per frame).
- **Terrains & Transitions (`src/battle_bg.c`, `battle_intro.c`, `battle_transition.c`):**
  - `sBattleTerrainTable[20]` (`graphics/battle_terrain/*`: 10 terrain types).
  - `18` `B_TRANSITION_*` screen wipes (Blur, Swirl, Ripple, Wave, Slice, GridSquares, BigPokeball, PokeballsTrail, ClockwiseWipe, Mugshots, etc.).

---

## 5. Battle Engine, Scripts, AI & Trainers (`src/battle_*.c`, `data/battle_*.s`)

- **Turn Order (`battle_main.c:3400-3621`):**
  - Safari keeps battler index order; `RUN` goes first; `USE_ITEM` and `SWITCH` run in battler-index order **before any moves** (except Pursuit checking switches).
  - Moves sort by `priority` (`s8`), then `effectiveSpeed`: `speed * (2 if SwiftSwim/Chlorophyll in active weather) * gStatStageRatios[STAT_SPEED] * (1.1 if Badge 3 player non-link) / (2 if Macho Brace) / (4 if Paralysis)`, or `UINT_MAX` if Quick Claw procs. Ties coinflip (`Random() & 1`).
- **Accuracy & OHKO (`battle_script_commands.c:570-585, 958-1106, 7104-7188`):**
  - `sAccuracyStageRatios[13]` (`33/100` to `300/100`), Thunder (`100%` in Rain, `50%` in Sun), CompoundEyes (`1.3×`), Sand Veil (`0.8×` in Sandstorm), Hustle physical (`0.8×`), BrightPowder/Lax Incense (`100 - param`). Standard hits require `(Random() % 100 + 1) <= acc`; OHKO requires `atk.level >= def.level`, non-Sturdy, and strict `< (moveAcc + atk.level - def.level)`.
- **Crit Tiers:** `stage = 0 + 2*FocusEnergy + HighCrit + ScopeLens + 2*LuckyPunch/Stick`, clamped `0..4` → `sCriticalHitChance = {16, 8, 4, 3, 2}`. Blocked by Battle/Shell Armor; ignores negative attacker & positive defender stages and screens.
- **Damage Pipeline (`pokemon.c:2385-2649`, `battle_script_commands.c`):**
  1. **Physical vs Special:** strictly by move type (`type < TYPE_MYSTERY (9)` physical, `> 9` special, `9` neutral).
  2. **Pre-stage modifiers:** Huge/Pure Power (`2×`), Badges 1/5/7 (`1.1×`), type hold items (`+param%`), Choice Band/Hustle/Guts/Marvel Scale (`1.5×`), Light Ball/Thick Club/Metal Powder/DeepSea (`2×`), Thick Fat (`0.5×` Fire/Ice), Mud/Water Sport (`0.5×`), Overgrow/Blaze/Torrent/Swarm (`1.5× <=1/3 HP`), Explosion (`0.5×` Def).
  3. **Stages, Screens, Doubles, Weather:** `gStatStageRatios[13][2]`, Reflect/Light Screen (`1/2`, or `2/3` in doubles w/ 2 alive foes), doubles spread `/2` on `MOVE_TARGET_BOTH` ONLY (not `FOES_AND_ALLY`), Sun/Rain `1.5×`/`0.5×` on Special Fire/Water, Flash Fire `1.5×`, then `floor(((2*lvl/5 + 2) * power * atk / def) / 50) + 2`.
  4. **Final Modifiers:** `× critMultiplier (2) × dmgMultiplier` (Charged `×2`, Helping Hand `×1.5`) → STAB (`×1.5`) → `gTypeEffectiveness` (Levitate/Foresight/Wonder Guard) → Random `(100 - Random()%16) / 100` (`85..100%`) → Endure/Focus Band/False Swipe `1 HP` clamp.
- **214 Move Effects (`constants/battle_move_effects.h`, `battle_scripts_1.s`):** Variable-damage/type moves (`Hidden Power`, `Return`/`Frustration`, `Low Kick` weight LUT, `Flail`/`Reversal` HP LUT, `Eruption`/`Water Spout`, `Magnitude`, `Present`, `Rollout`, `Fury Cutter`, `Psywave`, `Counter`/`Mirror Coat`, `Endeavor`), multi-hit (`2–5` weighted `3/8,3/8,1/8,1/8`), 2-turn semi-invulnerable, trapping, Baton Pass, Substitute, Protect (`{0xFFFF, 0x7FFF, 0x3FFF, 0x1FFF}`), Wish/Future Sight/Perish Song.
- **Status & End-of-Turn Order (`battle_util.c`):** Sleep `2..5` turns (`Rest=3`), Paralysis `25%` + `1/4` speed, Freeze `20%` thaw, Poison/Burn `1/8` HP, Toxic `k/16` incrementing, Confusion `2..5` attacks (`50%` 40-power self-hit). End turn: `DoFieldEndTurnEffects` (Weather) → per battler `DoBattlerEndTurnEffects` (Ingrain, Rain Dish, Shed Skin, Leftovers, Leech Seed, PSN/TOX/BRN, Nightmare, Curse, Wrap, Uproar, Rampage, Disable, Encore, Lock-On, Charge, Taunt, Yawn) → Wish/Future Sight/Perish Song.
- **Catch Formula (`Cmd_handleballthrow`, `battle_script_commands.c:9463-9615`):**
  - `ballMult` (tenths): Poke `10`, Great/Safari `15`, Ultra `20`, Net `30` (Water/Bug), Dive `35` (Underwater), Nest `max(10, 40 - lvl)`, Repeat `30` (caught), Timer `min(40, turns + 10)`, Master = instant.
  - `odds = floor(floor(catchRate * ballMult / 10) * (3*maxHP - 2*hp) / (3*maxHP))` × `2` (SLP/FRZ) or `1.5` (PSN/BRN/PRZ/TOX).
  - If `odds > 254`, instant catch; else `shakeOdds = 1048560 / Sqrt(Sqrt(16711680 / odds))`, up to 3 checks `Random() < shakeOdds`.
- **Trainers & AI (`trainers.h`, `trainer_parties.h`, `battle_ai_*.c`, `data/battle_ai_scripts.s`):**
  - `743` trainers, `107` classes (`gTrainerMoneyTable`), `4` party struct layouts switched by `partyFlags` (`0x1` custom moves, `0x2` held item), single-byte `iv * 31 / 255` scaled to all 6 stats, gender bit `0x80` matching PID low byte (`0x78` F, `0x88` M, `0x80` double).
  - AI scores start at `100` and execute `sBattleAICmdTable` (`0x00..0x5D`) per `AI_SCRIPT_*` bitflag (`0..10, 29..31`), plus `AI_TrySwitchOrUseItem`. (Beware vanilla bugs under `#ifndef BUGFIX`: empty `AI_DoubleBattle`, `BattleHistory` side indexing, Arena Trap ignoring Flying/Levitate.)

---

## 6. Overworld, Maps, Tilesets, Doors, Field Effects & Encounters

### A. Map & Tileset Binary Formats (`include/global.fieldmap.h`, `src/fieldmap.c`, `tools/mapjson/mapjson.cpp`)
- **`layouts.json` (`383` layouts) + `map.bin` + `border.bin`:**
  - Row-major little-endian `u16[]`: bits `0–9` `metatileId` (`0x3FF` = `MAPGRID_UNDEFINED`), bits `10–11` `collision` (`0` passable, `1..3` blocked), bits `12–15` `elevation` (`0..15`; `0` = universal bridge/transition, `15` = preserve elevation).
  - Runtime virtual map (`gBackupMapData[0x2800]`) pads by `MAP_OFFSET = 7` on top/left (`Xsize = width + 15`, `Ysize = height + 14`), tiles border outside bounds (guard `LittlerootTown_MaysHouse_2F` `border_width = 0`), and stitches `connections` (`up`/`down`/`left`/`right` shifted by `offset`).
- **Tilesets (`data/tilesets/{primary,secondary}/*`):**
  - Primary: up to `640` tiles (`0..639`), `640` metatiles, palettes **`0..6`** (slot `0` color `0` forced `RGB_BLACK`).
  - Secondary: up to `384` tiles (`640..1023`; **quirk:** `cable_club/tiles.png` builds `632` tiles, VRAM caps copy at `384`), palettes **`7..12`** (loaded from `.gbapal[7..12]`, **not `0..6`**).
  - `metatiles.bin`: 8× `u16` (`16 B`) per metatile (`[0..3]` bottom `2×2` subtiles `[TL,TR,BL,BR]`, `[4..7]` top `2×2` subtiles). Each `u16`: `tileId:10 | hFlip:1 | vFlip:1 | pal:4`.
  - `metatile_attributes.bin`: `u32` (`4 B`) per metatile in FireRed:
    - Bits `0–8` (`0x000001FF`): `BEHAVIOR` (`MB_*` `0x00..0xD1` in `metatile_behavior.c`).
    - Bits `9–13` (`0x00003E00`): `TERRAIN` (`NORMAL=0`, `GRASS=1`, `WATER=2`, `WATERFALL=3`).
    - Bits `24–26` (`0x07000000`): `ENCOUNTER_TYPE` (`NONE=0`, `LAND=1`, `WATER=2`).
    - Bits `29–30` (`0x60000000`): `LAYER_TYPE` (`NORMAL=0`, `COVERED=1`, `SPLIT=2`).
- **Compositing Order (`sOverworldBgTemplates`, `sElevationToPriority[16]`):**
  - BG3 (prio 3): bottom tiles when `COVERED`/`SPLIT` → OAM Sprites (elevations `4,6,8,10,12` prio `1`; `13,14` prio `0`; others prio `2`, Y-sorted) → BG2 (prio 2: bottom if `NORMAL`, top if `COVERED`, transparent if `SPLIT`) → BG1 (prio 1: top if `NORMAL`/`SPLIT`, transparent if `COVERED`) → BG0 (prio 0 UI).
- **`map.json` (`426` maps in `data/maps/`):** `music`, `weather`, `map_type`, `floor_number` (`s8`), `allow_cycling`/`escaping`/`running`, `show_map_name`, `object_events` (`object` & `clone` cross-map mirrors), `warp_events`, `coord_events` (`trigger`/`weather`), `bg_events` (`sign`, `hidden_item` w/ `quantity` + `underfoot`, `secret_base`).

### B. Overworld Sprites, Animations, Doors, Weather & Wild Encounters
- **Object Events (`src/data/object_events/`):** `154` `ObjectEventGraphicsInfo` entries (`96` people PNGs in `graphics/object_events/pics/people/`):
  - Standard NPCs (`144×32`, 9 frames of `16×32`; `E` H-flipped from `W`), `ANIM_RAISE_HAND` NPCs (`160×32`, 10f), small NPCs (`144×16`/`160×16`), Bikes/Surf (`288×32`/`320×32` 9–10f of `32×32`), Fish (`384×32` 12f), `Seagallop` (`64×64`), `SSAnne` (`128×64`).
  - `RedNormal`/`GreenNormal` (`width=16, height=32`, struct `.size=512` quirk) stitch frames `0..8` from `*_normal.png` + running frames `9..19` from `*_surf_run.png` frames `3..13`.
  - Driven by `16` `sAnimTable_*` tables in `object_event_anims.h` (`462` `ANIMCMD_FRAME` entries); movement speeds: normal walk `16f/tile` (`1 px/f`), Running Shoes `11f/tile`, Fast `8f`, Faster `4f`, Fastest `2f`.
- **Tileset Animations (`src/tileset_anims.c`):**
  - `General`: `SandWatersEdge` (8f, 18 tiles @ `%8`), `Water_Current_LandWatersEdge` (8f, 48 tiles @ `%16`), `Flower` (5f, 4 tiles @ `%16`).
  - Secondary: `CeladonCity` fountain (5f), `SilphCo` fountain (4f), `MtEmber` steam (4f), `VermilionGym` motorized door (2f), `CeladonGym` flowers (`[0,1,2,1]`).
- **Doors (`src/field_door.c`, `graphics/door_anims/`):** `32` entries (`DOOR_SIZE_1x1` `16×48` 3f, `DOOR_SIZE_1x2` `16×96` 3f) copied dynamically to VRAM tiles `1016..1023` with `COVERED` layer type.
- **Field Effects (`src/field_effect.c`, `graphics/field_effects/pics/`):** `70` `FLDEFF_*` scripts & `45` PNGs (`tall_grass.png` `16×80`, `ripple.png` `16×80`, `sand_footprints.png` `16×32`, `shadow_*`, `jump_*`, `splash`, etc.).
- **Weather (`src/field_weather.c`):** Active FRLG maps use `NONE(0)`, `SUNNY(2)`, `FOG_HORIZONTAL(6)`, `SHADE(11)`; gamma shift LUTs (`19×32`) + `BLDALPHA` blending + sprite particle pools (`rain.png` `16×192`, `ash.png` `64×128`, `sandstorm.png` `64×80`, `fog_*.png`, `cloud.png`).
- **Wild Encounters (`src/wild_encounter.c`, `wild_encounters.json`):** Per-step cooldown (`minSteps` + `5%` base pass, modified by White/Black Flute, Cleanse Tag, Stench, Illuminate) → `60%` check on metatile behavior change → `WildEncounterRandom() % 1600 < rate` (`baseRate * 16`, `0.8×` on Bike, ramps per failed step) → Repel level filter → slot weights (Land `[20,20,10,10,10,10,5,5,4,4,1,1]`, Water/Rock `[60,30,5,4,1]`, Fishing Old/Good/Super).

---

## 7. Core Engine, Text/Charmap, Save Format & Audio (`src/{sprite,task,palette,text,save,m4a,sound}.c`, `sound/`)

- **Main Loop & Scheduler (`task.c`, `sprite.c`, `palette.c`):**
  - `RunTasks()` (16 priority-sorted tasks) → `AnimateSprites()` (64 sprites, 32 OAM matrices) → `BuildOamBuffer()` → `UpdatePaletteFade()`.
  - `BlendPalette` interpolates 5-bit BGR channels `c + (((blend - c) * coeff) >> 4)`; Normal/Fast fades alternate BG and OBJ palettes on even/odd frames.
- **9-Slice Windows & Text (`text_window.c`, `text.c`, `charmap.txt`):**
  - User frames (`graphics/text_window/type1..10.png`) are `24×24` (9 tiles); dialogue frames (`menu_message.png`, `signpost.png`) use 14 tiles with `BG_TILE_V_FLIP` on bottom rows.
  - **`charmap.txt` encoding quirks:** `_("...")` appends `0xFF`, `__('...')` and ASM `.string` do **not**; `0x01..0xA0` overlap Latin & Japanese (`{JPN}`/`{ENG}` toggle); `0xFD 00..0D` overlap field & battle placeholders; `preproc` requires LF line endings.
- **Save & RNG (`save.c`, `load_save.c`, `random.c`):** 2 slots × 14 4KB sectors (`signature = 0x08012025`, 32-bit folded checksum, ASLR `Random() & 0x7C` shift, `encryptionKey` XOR on money/coins/bag/stats); `Random()` LCG `1103515245 * gRngValue + 24691` (ticks every VBlank).
- **Audio (`m4a.c`, `sound.c`, `sound/`, `tools/wav2agb/`):**
  - `WaveData` (16B header + s8 PCM or DPCM `0x21`-byte 64-sample blocks via `gDeltaEncodingTable[16]`); `wav2agb` reads custom RIFF chunks `agbp` (`pitch*1024`) and `agbl` (`loopEnd`).
  - `gCryTable[388]` + `gCryTable_Reverse[388]`: cries convert with `--no-pad`, play at `15360` base pitch (`Cn3`), and duck BGM to `85/256`.
  - `gSongTable[350]` + `sound/songs/midi/midi.cfg` (`-E`, `-R`, `-G`, `-V`, `-P`, `-X`).

---

## 8. PokeGrid Converter Coverage & Implementation Roadmap

**Verified converter snapshot:** `scripts/convert_firered.py` now exports the source data and assets listed as complete below. A successful run currently produces 386 species, 354 moves, 307 items, 113 wild zones, 12 Poké Ball sheets, 148 trainer portraits, 622 usable trainer records, 288 particle sheets, 355 move-animation hints, 9 active battle terrains, 96 NPC sheets, and 9 field-effect sheets. Counts are based on the checked-in FireRed decompilation; the `unused` battle-terrain folder is intentionally excluded. The complete tutor compatibility list is now emitted per species as move IDs.

| Subsystem | Current Status (`convert_firered.py` + `fireredEngine.ts`) | Target Converter Upgrades |
| :--- | :--- | :--- |
| **Species / Moves / Items Data** | **Done:** 386 species, 354 moves, 307 items, 113 wild zones, level-up/TM-HM/tutor learnsets, Pokédex text + measurements, 111 type triples, 25 natures, 6 EXP curves, trainer records/parties, `frontYOffset`, `backYOffset`, `elevation`. | Add explicit alternate-form records (Deoxys stats/forms; Castform form types/art; Unown letter identities) and improve variant asset selection. |
| **Pokémon & UI Sprites** | **Done in converter:** normal/shiny `front`/`back`, 2-frame icon sheets, 307 item icons, 12 Poké Ball `16×48` sheets, trainer back-throw sheets + 148 front pics, 288 particle sheets, and 9 active terrain renders. | Add form-specific sprite selection and use trainer/terrain sheets in the UI; verify individual sheet animation metadata where layout differs. |
| **Battle & Party Animations** | **Partially wired:** party icons use extracted 2-frame sheets with HP-based cadence/bounce; battle entry, sprite metadata offsets/elevation, lunge/hit/faint/capture effects, move-particle playback, capture-ball motion, and smooth HP/EXP bars are connected in the HUD. | Verify animation frame behavior across assets/devices; implement accurate ball shake/catch bursts, party animation timing fidelity, and remaining affine/terrain/transition effects. |
| **Battle Mechanics** | **Core implemented:** stats, natures, type chart, physical/special split, STAB, crits, status checks, selected move effects, priority/speed ordering, catch, EXP/level-up/`EVO_LEVEL`, and trainer-party construction. | Audit formulas/effects against source, then add weather and held-item turn effects, broader move effects, item/friendship evolutions, and trainer battle flow/AI. |
| **Overworld & Audio** | **Partially converted:** custom 2.5D pipeline, 96 raw NPC sheets, 9 field-effect sheets, and 386 cries. | Export NPC animation/graphics metadata, tileset and door animation strips, more field/weather effects, and add cry playback/UI integration plus music/SFX as required. |
