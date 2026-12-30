# PokeGrid Design & Architecture Decisions

## Baseline (Before Step 1 Changes)

Recorded on `2026-12-30` at commit `6127615`:

- Command: `cd client && npx tsc && npx vite build && npm test`
- Node version: `v24.18.0`
- `npx tsc`: passed (0 errors)
- `npx vite build`: passed in `1.41s`
  - `dist/index.html`: `0.46 kB` (`gzip: 0.31 kB`)
  - `dist/assets/index-BSvzZJ3y.css`: `47.95 kB` (`gzip: 9.93 kB`)
  - `dist/assets/index-BrdLBNcJ.js`: `846.97 kB` (`gzip: 228.14 kB`)
- `npm test`: `72` tests, `72` pass, `0` fail, `0` skipped (`7451.35 ms`)

## Step 1 Decisions (`01_architecture.md`)

1. **Unified single-process server (`server/index.ts`)**:
   - One Node process (Node 24 native TypeScript stripping, compatible with Node 22.24+) serves `client/dist`, `/api/*` (including `/api/health`), and WebSocket `/ws` on one port and origin (default `PORT`/`GAME_PORT` = `5177`).
   - Root `package.json` added with `"type": "module"`, `"start": "node server/index.ts"`, and the `ws` dependency (plus `@types/ws` devDependency).
   - Vite dev and preview configs proxy `/ws` (`ws: true`) and `/api` to `http://127.0.0.1:${process.env.GAME_PORT || process.env.PORT || 5177}` so local dev uses the same relative origin (`/ws`, `/api`). Note: `adminWorldPlugin` registers `/api/admin/save-world` in `configureServer`/`configurePreviewServer` before Vite's proxy middleware so the existing dev-time world editor endpoint continues working.

2. **WebSocket library & legacy relay cleanup**:
   - `server/index.ts` uses the `ws` package (`WebSocketServer` with `path: '/ws'`, `maxPayload: 65536`, `noServer` or `server` upgrade handling rejecting non-`/ws` upgrades).
   - Deleted: `server/pvpRelay.mjs`, `client/src/pvp/pvpClient.ts`, all `BroadcastChannel` usage, and the `LINK SPAR (AI)` button in `client/src/gameHud.ts`.
   - `server/gameServer.mjs` is retained temporarily (migrated off hand-written WS framing to `ws`, and with **D3** fixed from `SEM_TALL_GRASS = 1` to `SEM_TALL_GRASS = 2`) solely so the pre-existing `client/tests/gameServer.test.ts` remains unmodified and passing under the rule "never weaken or delete a test to pass". The client and `npm start` do not use `server/gameServer.mjs`.

3. **D6 — Unified-origin WebSocket URL**:
   - `client/src/net/mpClient.ts` resolves the default WS URL as `(location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'`.
   - Reconnect backoff: `[1000, 2000, 4000, 8000, 15000]` ms, resetting on successful connection, and immediate reconnect on `document` `visibilitychange` when returning to `visible`.
   - Added a visible `#mp-status-badge` ("Offline" / "Online (N)") indicator in `client/src/main.ts` so disconnect state is always shown on screen.

4. **D9 — Portable WASM build & `init.sh`**:
   - `scripts/build_firered_wasm.py` resolves linker via `shutil.which("wasm-ld")`, then `shutil.which("rust-lld")`, then `rustc --print sysroot` + host triple `<sysroot>/lib/rustlib/<host>/bin/rust-lld` as a portable fallback when `rust-lld` is installed via rustup but not on `$PATH` (no hardcoded user path). Passes `-flavor wasm` only for `rust-lld`.
   - `CLANG_RES_INC` is resolved via `clang -print-resource-dir` + `/include`.
   - `init.sh` now builds `client/public/wasm/firered.wasm` via `scripts/build_firered_wasm.py` whenever `pokefirered/` is present and `--skip-firered` is not set, and exits non-zero if the build fails.

5. **Step 1 Protocol, Auth & Storage scope boundaries**:
   - `shared/eventConfig.json` holds tunable event constants and is sent to clients in `auth_ok` alongside `serverNow`; clients track clock offset (`serverNow - Date.now()`).
   - `shared/protocol.ts` defines the client-to-server and server-to-client message types and constants (`MAX_MESSAGE_BYTES = 65536`, `NEARBY_PLAYER_RADIUS_TILES = 20`, `PLAYERS_BROADCAST_INTERVAL_MS = 1000`).
   - `players` broadcasts use Chebyshev distance `max(|dr|, |dc|) <= 20` tiles at 1 Hz and include only public fields (`playerId, name, row, col, profile` look fields).
   - `server/auth.ts` hashes tokens with SHA-256 (`tokenHash`), verifies returning players with `crypto.timingSafeEqual`, and strips `tokenHash` from `auth_ok`. Full registration/PIN/name-filter UI belongs to Step 2 (`02_save_identity.md`).
   - `server/store.ts` stores state in a single JSON file (`server/data/store.json`) with atomic write (write temp file in same directory + `fs.renameSync`) and timestamped backup every 5 minutes (keeping backups in `server/data/backups/`).
   - `server/validate.ts` rejects non-object payloads (`null`, primitives, arrays), unknown types, oversized payloads (> 64 KB), and invalid field types; dropped/malformed messages are counted.
   - `server/pvp.ts`, `server/league.ts`, `server/gyms.ts`, and `server/organiser.ts` establish the Step 1 module boundaries without faking unimplemented Step 5–10 gameplay; handlers for unimplemented gameplay messages return explicit `error` (`not_implemented`) responses.
   - **D3 note**: `SEM_TALL_GRASS` is `2` in `client/src/types.ts` (water is `1`). `server/gameServer.mjs` previously had `1`; updated to `2` while migrating off hand-written WS framing. Full server encounter validation belongs to Step 4 (`04_encounters.md`).
   - **Existing `./init.sh --lat <campus_lat> --lon <campus_lon>`**: Not re-run in Step 1 because campus coordinates were not provided and `client/public/world.json`, `client/public/data/firered_db.json`, and `pokefirered/` already exist locally.

## Step 2 Decisions (`02_save_identity.md`)

1. **Store filename & atomic durability (`server/store.ts`)**:
   - Kept the Step 1 unified server store path `server/data/store.json` rather than overwriting legacy `server/data/players.json` (which is still used in an older schema by `server/gameServer.mjs` and `client/tests/gameServer.test.ts`).
   - Hardened `writeAtomic()` to write `${targetPath}.tmp`, `fs.fsyncSync(fd)`, close `fd`, `fs.renameSync(tmpPath, targetPath)`, and attempt directory fsync.
   - `JsonStore.load()` refuses to start empty over an existing corrupt file or invalid root/collection shape; it throws an error naming both the corrupt file path and the latest backup in `backupDir`.
   - `startCliServer()` flushes debounced writes (500 ms) synchronously on `SIGINT` and `SIGTERM`.

2. **Join codes, hashed tokens, recovery & rate limits (`server/scripts/makeCodes.ts`, `server/auth.ts`)**:
   - `server/scripts/makeCodes.ts` generates unique 6-character codes from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (excluding `0/O/1/I`) and registers them in the store (`--count`, `--store`, `--out`).
   - `POST /api/join {eventCode, name}` issues a 32-byte random hex token and stores only its SHA-256 `tokenHash`. Neither `tokenHash` nor `eventCode` is exposed in `auth_ok` or `players` broadcasts.
   - Reusing an already-claimed `eventCode` performs dead-phone recovery: keeps the same `playerId`, progress, and existing trainer name, rotates `tokenHash` to a new 32-byte token, saves immediately, and disconnects the previous WebSocket with close code `4001`.
   - Rate-limiting defaults to `5` attempts per `60000` ms per IP (from `req.socket.remoteAddress`, without blindly trusting spoofed forwarding headers) and per normalized code; all three numbers are tunable in `shared/eventConfig.json` (`joinRateLimitPerIp`, `joinRateLimitPerCode`, `joinRateLimitWindowMs`) so organisers can raise the IP limit if campus Wi-Fi shares one NAT IP.
   - Tightened WebSocket `auth` to reject unregistered `playerId`s (`auth_failed`) instead of auto-creating accounts on WS connect; updated `client/tests/architecture.test.ts` to seed registered players before connecting (no assertions weakened or removed).

3. **Save sync (`client/src/net/saveSync.ts`, `client/src/net/mpClient.ts`, `client/src/gameHud.ts`, `client/src/main.ts`)**:
   - Auth credentials live in `localStorage` under `pokegrid-auth` (`{playerId, token}`).
   - `SaveSyncController` persists `{version, baseVersion, state, dirty}` under `pokegrid_gamestate_v2` **before** dispatching `sync_state`, keeping `version = baseVersion + 1` while `dirty` so multiple offline mutations still sync cleanly on the next `auth_ok`.
   - Legacy Step 1 `{version: 1, state}` envelopes without `dirty` are loaded cleanly as `{version: 0, baseVersion: 0, dirty: false}`.
   - `save_ok` clears `dirty` (or advances and resends if newer local edits happened while in flight). `save_conflict` adopts the server copy unless local is `dirty` and `baseVersion === serverVersion` (bounded to 2 resends). `auth_ok` uploads local if `dirty && version > serverVersion`; otherwise adopts server.
   - `store.hydrate` is deferred whenever a battle is active (`setInBattle(true)`) and flushed when the battle ends.
   - In-app browser detection warns users inside Instagram, Facebook, WhatsApp, WeChat, LINE, Snapchat, Telegram, LinkedIn, X/Twitter, Android `; wv)` WebViews, and iOS embedded WebViews to open in Chrome or Safari.

4. **Server validation & D8 boundary (`server/validate.ts`, `server/organiser.ts`)**:
   - Reuses `parseGameState` from `client/src/core/persistence.ts`, then validates `party` (1–6), `pcBox` (<= `maxBoxSize`, default 60, with full mon schema validation), species existence in `firered_db.json`, level <= current badge-based cap (or exact `(species, level)` multiset match against previous save), moves (<= 4 and legal via species `learnset` + `tmhm` + `tutor` + forward-propagated pre-evolution moves + Tackle fallback for empty learnsets), at most `maxNewCreaturesPerSave` (default 1) added per save after the initial save, and no `master_ball > 0`.
   - Client-claimed `badges` are overwritten from `record.badges`, and any injected `qualifiedAt` field is stripped.
   - Rejected saves are logged to stderr, stored in a bounded ring (`200` entries), and exposed via `GET /api/admin/rejected-saves` (guarded by `Authorization: Bearer $ADMIN_TOKEN` when `ADMIN_TOKEN` is set) without banning the player. Full organiser UI belongs to Step 10 (`10_organiser.md`).
   - **D8 note**: `createDefaultBag()` (`master_ball: 1`) and `createDefaultBadges()` (2 earned badges) in `client/src/core/gameState.ts` were intentionally left untouched in Step 2 because `client/tests/battleTurn.test.ts` asserts `master_ball` starting at `1` and D8 is scheduled for Step 3 (`03_progression.md`). Because the server enforces `no master_ball` and strips `badges`, a real player's initial save will be rejected for `master_ball_not_allowed` until Step 3 removes the starter Master Ball.

## Step 3 Decisions (`03_progression.md` / Spec 06)

1. **Single source of truth for event tuning (`client/src/core/eventConfig.ts`)**:
   - Enabled `"resolveJsonModule": true` in `client/tsconfig.json` and imported `shared/eventConfig.json` with `with { type: 'json' }` (compatible with Node 24 native TS stripping, TypeScript 5.7, and Vite 6).
   - `getLevelCap(badgesOrCount, levelCaps?)` computes `levelCaps[min(badges, levelCaps.length - 1)]` = `12, 18, 24, 30, 35`.
   - `client/src/main.ts` wires `MultiplayerClient`'s `onConfig` callback into `gameHud.setEventConfig(config)` so live server config overrides take effect on client battles and centre heals.

2. **D8 part 1 — New-game state (`client/src/core/gameState.ts`, `client/src/core/gameStore.ts`)**:
   - `createInitialGameState` creates only the chosen starter (`bulbasaur`, `charmander`, `squirtle`, or `pikachu`) at `EVENT_CONFIG.starterLevel` (`8`) with `status: 'ok'`, `creaturesCaught: 1`, `pokedexCaught: [starter]`, empty `pcBox`, empty `defeatedTrainers`, and omits `money`.
   - `createDefaultBag` starts with `poke_ball: 15` (`startBalls`), `potion: 5` (`startPotions`), `revive: 2`, and `0` for `great_ball`, `ultra_ball`, `master_ball`, `soda_pop`, `full_restore`.
   - `createDefaultBadges` keeps the 8 badge slots with all `earned: false`.
   - `syncStarter` creates the replacement starter at `EVENT_CONFIG.starterLevel` (`8`) with `status: 'ok'` and updates `pokedexCaught` on a fresh single-starter save.

3. **WASM XP multiplier, level cap, and badge-boost removal (`firered_wasm/hal/firered_bridge.c`, `scripts/build_firered_wasm.py`, `client/src/wasm/fireredWasmClient.ts`)**:
   - Exported `gHostXpMultiplier` (default `1`), `gHostLevelCap` (default `100`), `fr_set_xp_multiplier`, and `fr_set_level_cap` from `firered_bridge.c`.
   - Extended the preprocessed `battle_script_commands.c` patch in `scripts/build_firered_wasm.py` with `assert` match checks (`n == 1`) for `sBallCatchBonuses`, `calculatedExp` multiplier (saturated to `u16` max `65535`), `Cmd_getexp` case 2 (`== 100` -> `>= gHostLevelCap`), and `Cmd_getexp` case 3 (`!= 100` -> `< gHostLevelCap`), matching preprocessed `GetMonData2(..., 56)`.
   - `syncStateToWasm` always calls `fr_set_badges(0)` and `fr_set_money(0)`.
   - `syncWasmToState` stops reading `money` from WASM and runs `clampMonToLevelCap` whenever `opts?.levelCap` or `setLevelCap(...)` is configured. Unconfigured direct WASM callers still default to `1x` XP and cap `100` so low-level engine tests remain valid; `GameHud` configures both on every battle.

4. **Bench XP, move learn/skip, and evolutions (`client/src/core/progression.ts`, `client/src/presentation/hudTemplates.ts`, `client/src/gameHud.ts`)**:
   - `reconcilePostBattleProgression` clamps all party members to `levelCap`, awards each living non-participant `floor(bestParticipantExp * benchXpShare)` XP (0.5x), collects unlearned level-up moves in `(preLevel, postLevel]` (plus any overflow moves from bench XP) into `pendingMoveLearns` without silently overwriting moves, and runs level evolutions + `EVO_TRADE` evolutions at `TRADE_EVOLUTION_LEVEL = 28` (excluding `EVO_TRADE_ITEM` and stone `EVO_ITEM` evolutions).
   - Added `moveLearnModalHtml` and the `'move-learn'` modal queue in `GameHud` so players choose Learn/Replace or Skip and immediately commit the updated save.
   - `client/src/core/battleTurn.ts` (TS fallback) also passes `EVENT_CONFIG` `levelCap`, `xpMultiplier`, and `benchXpShare` in `awardPartyExpOnEnemyFaint`.

5. **Healing & Mart/money removal (`client/src/core/gameStore.ts`, `client/src/gameHud.ts`, `server/index.ts`)**:
   - `store.healAtCentre(targetPotions)` performs full heal (HP, status, PP) and refills `potion` up to `startPotions` (`5`) without reducing potions if already above `5`.
   - `server/index.ts` handles `heal_at_centre` with the same heal + potion refill, bumps `saveVersion`, marks store dirty, and responds with `save_ok` + `notice`.
   - `GameHud` heals full party (including PP) before and after every gym battle and after every loss (`BattleOutcome.LOST` / `whiteout`).
   - Removed the Mart modal flow, `SHOP MART` / `FREE +3` buttons, `activeTrainerRewardMoney`, `addMoney`, and `+$` victory text from `client/src/gameHud.ts` (leaving `martModalHtml` in `hudTemplates.ts` and legacy `buyMartItem`/`prizeMoney` helpers in core untouched solely so unmodified pre-existing tests `battleTimeline.test.ts` and `battleAIAndProgression.test.ts` continue passing; Vite tree-shakes `martModalHtml` out of the player bundle).

## Step 4 Decisions (`04_encounters.md` / Spec 05)

1. **D3 & single client-side encounter source (`server/gameServer.mjs`, `client/src/net/mpClient.ts`, `client/src/main.ts`, `client/src/gameHud.ts`)**:
   - Removed `rollWildEncounterServer`, `WILD_POOL`, `client.grassSteps`, the `wild_encounter` send path, and the local `SEM_TALL_GRASS` constant from `server/gameServer.mjs`.
   - Removed `ServerWildEncounter` and `onServerWildEncounter` from `client/src/net/mpClient.ts` and `client/src/main.ts`.
   - Removed the `if (!mpClient.isConnected())` guard in `client/src/main.ts` so the phone always rolls encounters locally whether online or offline.
   - `client/src/gameHud.ts` and `client/src/core/encounters.ts` import `SEM_TALL_GRASS` (2) directly from `client/src/types.ts` (no literal `=== 2` check or local override).

2. **Encounter trigger controller & tunable config (`client/src/core/encounters.ts`, `shared/eventConfig.json`, `shared/protocol.ts`)**:
   - Added tunable defaults in `shared/eventConfig.json`: `greatBallRefill: 5`, `greatBallBadgeCount: 2`, `encounterCooldownSec: 45`, `encounterExpireSec: 30`, `encounterFailsafeSec: 180`, `gpsEncounterMinM: 15`, `gpsEncounterMaxM: 40`, `manualEncounterChanceDenom: 6`, `wildLevelMinOffset: 2`, `wildLevelMaxOffset: 4`, `wildLevelMin: 3`.
   - `EncounterTriggerController` never auto-starts battles while walking; it produces timed `EncounterOffer` alerts ("Something is here!") that expire after `30 s`, enforce a `45 s` cooldown measured from `lastOfferAtMs` (starting `null` so the first encounter after leaving spawn can appear promptly), ignore repeat standing tiles in manual mode, accumulate accepted GPS walking distance on or within 1 tile (8-neighbor) of `SEM_TALL_GRASS` toward a random `15–40 m` target, and trigger a fail-safe offer after `180 s` of continuous walking anywhere (ignoring single idle step gaps > `15 s`).
   - Trigger alerts fire `navigator.vibrate?.([120, 60, 120])`, authentic FireRed `DING_DONG` SFX (`encounter_alert`), a brief `.pg-encounter-flash` screen flash, and the pulsing `.encounter-banner.alert` button.

3. **Zones & wild level formula (`shared/zones.json`, `client/src/core/encounters.ts`)**:
   - Created `shared/zones.json` with `default` plus 6 campus zones (5 rectangles + 1 polygon `southeast_grounds`), each containing 6 valid FireRed species and covering every gym counter listed in Spec 05 (Rock, Water, Electric, Grass, Poison, Psychic). The existing tall grass cluster in `client/public/world.json` (rows `84–113`, cols `30–71`) splits across `meadow_west` and `meadow_east`.
   - Wild level formula: `clamp(highestPartyLevel - rand(minOffset..maxOffset), wildLevelMin, levelCap)` using the highest level across the entire party.

4. **Balls, refills, zero-balls arrow & Master Ball boundary (`client/src/core/gameStore.ts`, `server/index.ts`, `client/src/gameHud.ts`, `client/src/main.ts`)**:
   - `GameStore.healAtCentre` and server `heal_at_centre` refill `poke_ball` to at least `startBalls` (`15`), `potion` to at least `startPotions` (`5`), and—once earned badge count `>= 2`—`great_ball` to at least `greatBallRefill` (`5`), never reducing counts already above the target.
   - `GameHud` hides `master_ball` from the live Bag UI and blocks throwing `master_ball` in `throwBallInBattle`. Core registries (`inventory.ts`, `battle.ts`, `fireredWasmClient.ts`) retain `master_ball` solely so unmodified pre-existing tests (`inventory.test.ts`, `battleTurn.test.ts`, `fireredWasm.test.ts`, `status-and-catch.test.ts`, `saveIdentity.test.ts`) remain passing.
   - `getTotalCatchBalls` ignores `master_ball`. When total catch balls is `0` outside battle, `#pg-zero-balls-banner` shows `Refill at a centre` with a camera-relative arrow pointing toward the nearest `pokecenter`.

5. **Box catch deduplication, box swap offer & save-on-catch (`client/src/wasm/fireredWasmClient.ts`, `client/src/presentation/hudTemplates.ts`, `client/src/gameHud.ts`)**:
   - `FireRedWasmEngine.snapshotBoxSlots()` records pre-battle box slot signatures during `syncStateToWasm()` so consecutive full-party catches on a reused WASM instance only import newly caught box slots (no duplicate `pcBox` entries and no WASM rebuild required). Newly boxed mons are also clamped to `levelCap`.
   - Added `GameStore.swapPartyWithBox(partyIdx, boxIdx)`, `boxSwapModalHtml`, and the `'box-swap'` modal flow in `GameHud` when a catch lands in the PC box (both WASM and TS fallback paths).
   - `finishWasmBattle` calls `commitSave()` on battle end (including catch); removed the mid-turn `this.commitSave()` in the TS fallback `runBattleTurn` so killing the app during any wild battle loads the last committed save.

## Step 5 Decisions (`05_gyms_badges.md` / Spec 07)

1. **Gym definitions & D8 part 2 (`shared/eventConfig.json`, `client/src/core/gyms.ts`, `client/src/gameHud.ts`, `client/src/main.ts`)**:
   - Configured the 6 gyms in `shared/eventConfig.json` (`rock/stone`, `water/tide`, `electric/spark`, `grass/leaf`, `poison/gale`, `psychic/frost`) mapped to 6 existing distinct buildings in the generated `client/public/world.json` (`12, 84, 247, 641, 472, 614`), because `world.json` currently has no `kind: "gym"` buildings and is gitignored.
   - Added `gymMinBattleSec: 45` and `gymTicketTtlSec: 1200` alongside `gymLossCooldownSec: 300` in `shared/eventConfig.json`.
   - Removed `GYM_CHALLENGERS` and the "next unearned badge" logic from `GameHud.interactDoor`; doors now resolve strictly via `findGymForBuilding(bldg.id, eventConfig.gyms)`.
   - Kept `createDefaultBadges()` and the `/ 8` Trainer Card display untouched so unmodified `client/tests/hudTemplates.test.ts` continues passing.

2. **Badge ID mapping & startup validation (`server/gyms.ts`, `server/validate.ts`)**:
   - `GymManager` stores `{ gymId: ticket.gymId, at }` in `rec.badges` and emits `badge_granted` with both `gymId` and `badgeId`. `server/validate.ts` maps `recordBadges` through `config.gyms` (`gymId -> badgeId`) while still accepting direct `badgeId` values so pre-existing tests (`saveIdentity.test.ts`, `encounters.test.ts`) continue passing.
   - `validateGymConfigAndTeams(config, db)` runs during `createPokeGridServer()` startup and fails loudly if any trainer slug or species slug across any gym/tier is missing from `firered_db.json`, or if any entry lacks an attacking move.
   - Move selection uses the last 4 unique learnset moves at `<= level`. When none is damaging, it rescues the highest-level attacking move learned earlier (fixes `gloom` Lv 20 pulling back `ABSORB` id `71`), then `ATTACKING_MOVE_OVERRIDES` (`abra` -> `CONFUSION` id `93`), then Tackle (`33`).

3. **WASM custom enemy & AI item suppression (`firered_wasm/hal/firered_bridge.c`, `scripts/build_firered_wasm.py`, `client/src/wasm/fireredWasmClient.ts`)**:
   - Exported `gHostCustomEnemy` and `fr_set_custom_enemy(u32 flag)`. Reset to `0` on `fr_init`, `fr_start_wild_battle`, `fr_start_pvp_battle`, and in `GameHud` after gym battles and before all non-gym battles.
   - Added asserted (`n == 1`) preprocessed text patches for `battle_main.c` (wrapping `CreateNPCTrainerParty(&gEnemyParty[0], gTrainerBattleOpponent_A);` in `if (!gHostCustomEnemy)`) and `battle_ai_script_commands.c` (skipping `gTrainers[...].items[i]` when `gHostCustomEnemy` is set, preventing leader `super_potion`/`hyper_potion`/`full_heal` stalls during gym fights).

4. **Gym entry QR/code flow, tickets, 45s rule, offline resend & cutoff (`client/src/core/gyms.ts`, `client/src/presentation/hudTemplates.ts`, `client/src/net/mpClient.ts`, `server/gyms.ts`)**:
   - Installed `jsqr` in `client/package.json` for in-app camera QR scanning (works on iOS where `BarcodeDetector` is unavailable), with printed code input fallback (`parseGymQrPayload` accepts bare codes or `pokegrid:gym:CODE`).
   - `GymTicketSync` persists unfinished active tickets (`pokegrid_gym_active_ticket_v1`) so closing/reloading mid-battle converts to a pending loss (5-min cooldown on reconnect), and persists finished offline results (`pokegrid_gym_pending_results_v1`) for resend on every `auth_ok` within the 20-min ticket TTL.
   - `GymManager.submitResult` enforces single use, holder ownership, 20-min TTL, and 45-s minimum elapsed time on both wins and losses (keeping the ticket active on `battle_too_short` so early flees cannot dodge the cooldown). Qualification on badge 4 checks `ticket.issuedAt <= Date.parse(config.qualificationCutoff)`.
   - Removed both silent fallbacks in `GameHud.startTrainerBattle` (unknown `trainerId` and WASM `.catch`) and removed the now-unused `beginBattlePresentation` helper; launch errors now display an error overlay with no cooldown applied.
   - Post-loss modal displays the gym's type, counters, matching `shared/zones.json` zone + example species, and remaining cooldown.

## Step 6 Decisions (`06_pvp.md` / Spec 03)

1. **D1 & D2 removal without editing `pokefirered/`**:
   - Removed `sHostPvp*`, `HOST_INPUT_ENEMY_WAIT`, `FrWasm_IsPvpActive`, `FrWasm_ConsumePvpEnemyAction`, `FrWasm_ConsumePvpEnemySwitch`, `fr_start_pvp_battle`, and `fr_submit_enemy_action` from `firered_wasm/hal/firered_bridge.c` and the export list in `scripts/build_firered_wasm.py`.
   - Because `pokefirered/src/battle_main.c` and `pokefirered/src/battle_controller_opponent.c` still contained pre-existing `#ifdef __WASM__` calls to those symbols and Rule 5 forbids editing `pokefirered/`, added asserted (`n == 1`) preprocessed text patches in `scripts/build_firered_wasm.py` to strip those calls during compilation, cleaned `firered_wasm/obj/`, and rebuilt `client/public/wasm/firered.wasm` (5484 KB, 103 modules).
   - Removed `ENEMY_WAIT`, `fr_start_pvp_battle`, `fr_submit_enemy_action`, `startPvpBattle`, `submitEnemyAction`, and `syncPeerPartyToWasm` from `client/src/wasm/fireredWasmClient.ts`; removed `onNeedEnemyAction`, `waitingForEnemy`, and `submitEnemyAction` from `client/src/presentation/wasmBattleStage.ts`; removed `openPvpLobby` and `joinPvpRoom` from `client/src/gameHud.ts` (replacing with `openPvpPanel` and server-driven handlers).
   - Replaced the obsolete D1 test `'firered.wasm executes native PVP battle with host-controlled opponent moves'` in `client/tests/fireredWasm.test.ts` (which called the deleted exports) with a regression guard asserting those exports and prototype methods remain removed.

2. **`client/src/pvp/pvpSession.ts` fixes**:
   - Added `normalizeTeamForPvp(db, party, level)` (using `getExpForLevel` and `recalculateStats(db, mon, false)` from `core/stats.ts`) to clone and scale teams to Lv.30 with restored HP/PP/status and `defaultStatStages()` without mutating saved parties.
   - Wired `resolvePreMove` into `runSideMove` so `slp`, `frz`, `par`, `confusion`, flinch, recharge, Disable/Taunt, and Truant actually execute; failing to act clears any 2-turn charging move (`Fly`, `Dig`, `Solar Beam`).
   - Locked charging creatures from switching out and ensured `pickMoveSlot` returns `chargingMoveIdx` on turn 2 even if PP dropped to 0.
   - Wired `handleSwitchOut` and `applySwitchInEffects` into voluntary switches and `applyPvpForcedSwitchDetailed` (keeping `applyPvpForcedSwitch(session, side, idx)` signature unchanged).
   - Changed EoT gate from `myMon.hp > 0 && peerMon.hp > 0` to `myMon.hp > 0 || peerMon.hp > 0` so the surviving creature still receives end-of-turn effects when the opponent faints during moves.
   - Added `withOwnerNames` to prefix both sides' creature names (`"Asha's PIKACHU"`) in engine events (including mirror matches) and emit owner-prefixed `"X's Y fainted!"` messages while preserving bare names on healthbox readouts.
   - Returned `visualEvents: BattleVisualEvent[]` alongside `events: string[]` and added `flipVisualEventsForPeer` so both phones render animations with themselves on the near side.
   - Note on 500-match test: `whoGoesFirstAuthentic` consumes `rng.next() < 0.5` asymmetrically if two independent sessions swap `me`/`peer` on a speed tie; because PvP is strictly server-authoritative (one `PvpSessionState`, `me = player A`, `peer = player B`), the 500-match test runs one authoritative session alongside an identical replay session and asserts zero exceptions, exact replay determinism, and identical winner perspective sent to both clients.

3. **Server-authoritative match flow & persistence (`server/pvp.ts`, `server/store.ts`, `server/index.ts`, `server/validate.ts`, `shared/protocol.ts`, `shared/eventConfig.json`)**:
   - Added tunable defaults in `shared/eventConfig.json`: `pvpChallengeRadiusTiles: 3`, `pvpAcceptSec: 20`, `pvpTeamSelectSec: 20` (reusing existing `leagueLevel: 30`, `leagueTeamSize: 3`, `turnSec: 30`, `reconnectSec: 60`).
   - Allowed `requiredTeamSize = Math.min(config.leagueTeamSize, party.length)` so standard 3–6 creature parties must choose exactly 3 distinct creatures, while 1–2 creature parties (such as the Mewtwo vs Pikachu test) still work without deadlocking.
   - Server generates RNG seed with `crypto.randomInt(1, 0x7fffffff)` and never sends it to clients.
   - `pvp_action` validates `turn === session.turn`, keeps choices hidden until both arrive (`action_accepted` goes only to the sender), and rejects repeat submissions (`already_acted`). Forfeit resolves immediately.
   - Turn and forced-switch timeouts (30 s) pick first usable move / first healthy reserve; accept timeout (20 s) cancels challenge; choose-3 timeout (20 s) auto-picks leading creatures.
   - Disconnect pauses the match up to 60 s (preserving remaining turn time), resumes on reconnect via `auth_ok.activeMatchId`, and forfeits after 60 s.
   - Persisted active matches in `store.json` (`pvpMatches`) after every state transition and turn via `store.saveNow()`, encoding `Infinity` weather turns (`Drizzle`/`Drought`/`Sand Stream`) as `-1` and restoring them on load.
   - PvP never mutates `PlayerRecord.state` or grants XP/badges/items.

4. **Phone UI (`client/src/presentation/hudTemplates.ts`, `client/src/presentation/battleRenderer.ts`, `client/src/gameHud.ts`, `client/src/net/mpClient.ts`, `client/src/main.ts`, `client/src/style.css`)**:
   - Replaced the old lobby stub with a live nearby-players list showing all online players (challenge enabled for idle trainers within 3 tiles Chebyshev distance, not only adjacent tiles) and updated the overworld `[E] PVP` prompt radius to 3 tiles.
   - Added the Lv.30 Pick-3 modal, invite Accept/Decline dialogue, and casual result screen overlay.
   - Extended `BattleStageRenderer.updateBottomPanel` (plus `updatePvpCountdown` and optional PvP callbacks) with `pvpBottomHtml` showing 4 moves (with type, PP, and effectiveness hint), Switch list, turn countdown, `"Waiting for opponent"` banner, disabled state after choosing, Forfeit confirmation, and no Bag/items.

## Step 7 Decisions (`07_league.md` / Spec 08)

1. **League tuning & protocol (`shared/eventConfig.json`, `shared/protocol.ts`, `server/validate.ts`)**:
   - Added tunable defaults in `shared/eventConfig.json`: `leagueVenue: "Main Auditorium"`, `leagueVenueCode: "ARENA7"`, `leagueCheckInSec: 600` (10 min), and `leagueTeamLockSec: 180` (3 min before auto-locking top 3 highest levels). Reused `leagueLevel: 30`, `leagueTeamSize: 3`, `turnSec: 30`, `reconnectSec: 60`, and `matchLimitSec: 480`.
   - Extended `league_team` to accept `picks: Array<{ source: 'party' | 'box'; idx: number }>` (keeping `partyIdx` accepted for compatibility) so players can lock 3 creatures from party or PC box.
   - Typed `league_update` with `LeaguePublicSnapshot` (never exposing `venueCode`, `tokenHash`, `eventCode`, or RNG seeds) and per-player `LeagueMyState`.

2. **Reusing the Spec 03 PvP engine (`server/pvp.ts`, `server/league.ts`, `server/store.ts`)**:
   - Added `startLeagueMatch`, `pauseMatch`, `resumeMatch`, `forceFinishMatch`, `cancelMatch`, `getLiveSnapshot`, `getMatchRuntimeInfo`, `adminPaused`, `matchEndsAt`/`remainingMatchMs`, and `onLeagueMatchEvent` to `PvpManager` so every round runs concurrently through the exact Step 6 `resolvePvpTurn` engine with zero duplicated battle code or fake AI.
   - 8-minute match limit tiebreakers resolve in order: more creatures standing -> higher total HP percent -> higher seed (lower seed number). Disconnect >60 s forfeits (both disconnected -> higher seed). Double KO resolves to higher seed.
   - Persisted league state under `store.json` (`league`) alongside `pvpMatches` via `store.saveNow()` so mid-round server restarts preserve finished results, running PvP matches, exact HP/turn, and paused remaining clocks.
   - Non-qualified players keep catching, gyms, and casual PvP untouched and still see the bracket.

3. **Bracket, seeding & Final separation (`server/league.ts`)**:
   - Seeded strictly by earliest `qualifiedAt`, with fold seeding (`buildSeedOrder`) so seeds 1 and 2 sit in opposite halves and top seeds (`1..byes`) receive Round 1 byes that advance immediately into Round 2.
   - Works for any size including 1, 2, 3, 5, 16, 17, 64, and 100 players. A sole qualifier (`n = 1`) is immediately shown as champion (`soleQualifier: true`).
   - Reaching the last round enters `final_ready` so the organiser can start the Final separately on the projector.
   - Locking all checked-in players' teams automatically draws the bracket (and `drawBracket` can also be invoked explicitly to auto-lock any remaining players with their 3 highest-level creatures).
   - Standings CSV export (`GET /api/league/standings.csv`) uses RFC 4180 quoting and neutralizes leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`).

4. **Projector `/league`, organiser controls `/league/admin`, and phone UI (`client/src/leagueProjector.ts`, `client/src/presentation/hudTemplates.ts`, `client/src/gameHud.ts`, `client/src/main.ts`, `server/organiser.ts`, `server/index.ts`)**:
   - Added read-only `GET /api/league`, live SSE `GET /api/league/stream`, and `GET /api/league/standings.csv` (no auth required, no secrets leaked).
   - `/league` routes early in `client/src/main.ts` before loading `/world.json`, `firered_db.json`, or WebGL; displays large bracket, live matches with HP bars, round timer, champion banner, and standings CSV export, strictly read-only with no admin controls.
   - Organiser league endpoints (`POST /api/admin/league/*`, `GET /api/admin/league/players`) reuse `isAdminAuthorized` (`ADMIN_TOKEN` Bearer guard when configured) and audit-log every control action (`freeze_cutoff`, `add_next_best`, `add_late_player`, `open_team_select`, `draw_bracket`, `start_round`, `set_winner`, `restart_match`, `remove_player`, `pause`, `resume`).
   - Added minimal `/league/admin` route for Step 7 organiser buttons (`Freeze Cutoff`, `Add Next Best`, `Add Late Player`, `Open Team Lock`, `Draw Bracket`, `Start Round`/`Start Final`, `Pause`/`Resume`, `Set Winner`, `Restart`, `Remove`, `Audit Log`, CSV export) without building Step 10's full organiser dashboard.
   - Added `LEAGUE` dock button and modal in `GameHud` showing cutoff notice, venue-code check-in, party/box pick-3 lock UI, locked Lv.30 readout, live match summary, bracket preview, champion card, projector link, and CSV export.

## Step 8 Decisions (`04_movement.md` / Spec 04)

1. **Client GPS filter & helpers (`client/src/gps.ts`, `client/src/core/overworld.ts`)**:
   - Added `GpsFilterPipeline` (defaults: 25 m max accuracy, 3-reading average, 4 m min move, 2 s send interval) with `flushPending(now)` for rate-limited readings. `min_move` compares the raw incoming reading against the last sent averaged point; the window still includes accurate tiny movements so averaging matches the spec (12 m spike smoothed to ~4.8 m) while 3 minutes of standing noise stays within 2 tiles.
   - Added `SpeedLockTracker` (sustained >12 km/h for 15 s; a single 60 m jump never locks immediately; slow/still clears), `getOutOfBoundsInfo` (explicit direction + return direction, never silent clamping), `haversineDistanceM`, and `WakeLockController` (acquires, releases, re-acquires on visibility change, tolerates unsupported/rejecting APIs).
   - Added A* `findAStarPath`, `getGpsArrivalAction` (`stay` / `walk` / `jump` over 15 tiles), and unlimited-radius `findNearestWalkable` (removed the 12-tile cap).

2. **Server-authoritative motion (`server/index.ts`, `server/organiser.ts`, `shared/protocol.ts`)**:
   - `GET /world.json` now serves the exact same frozen world object the server loaded; client `AdminEditor.loadCachedDraft()`/`applySnapshot` is gated behind `location.hash.includes('admin')`.
   - `position` messages in `gps` mode reject accuracy > `gpsMaxAccuracyM` (`gps_low_accuracy`), convert with `latLonToGrid` + `findNearestWalkable`, have no 3-tile snap limit, persist the new position, and reply `position_update` with `speedLocked`, `outOfBounds`, `outOfBoundsDirection`, `returnDirection`, and warning text. `step` messages are rejected in `gps` mode (`invalid_mode`) and accepted in `manual` mode.
   - Speed trackers are kept per player in memory (reset on server restart is acceptable; speed lock is a transient anti-cheat/encounter brake). While locked, `gym_enter` returns `gym_denied` with a "Slow down" reason. Client mirrors the tracker to pause encounters/gym entry and shows a "Slow down!" banner.
   - Added `POST /api/admin/player/mode` (`{ playerId, mode, durationSec? }`, admin-guarded when `ADMIN_TOKEN` is set) with temporary manual expiry (`modeExpiresAt`), enforced in tick and on incoming messages, emitting `mode_update` to the connected client. Added `position_update`/`mode_update` protocol messages and optional `PlayerRecord.modeExpiresAt`.

3. **Client wiring (`client/src/main.ts`, `client/src/net/mpClient.ts`, `client/src/style.css`)**:
   - Movement mode comes from auth/`mode_update`; in `gps` mode arrow keys, D-pad, and tap-to-walk are ignored and `step` is never sent. GPS uses `watchPosition` with high accuracy, feeds `GpsFilterPipeline`, flushes pending sends every 500 ms, and sends via `mpClient.sendPosition`.
   - Server `position_update` arrivals use `getGpsArrivalAction`: `walk` follows an A* path (existing 4+ tiles/s animator), `jump` over 15 tiles fades and snaps with no encounter distance counted. Out-of-bounds shows "You left the play area" with direction; low accuracy/no secure context/permission denied shows help for Android Chrome, iOS Safari, and "Find an organiser". Hardcoded `10.134.222.247` URL text removed in favour of "Open the event link".
   - Requested screen Wake Lock while GPS/pocket mode is active, re-requested on `visibilitychange`; added "Pocket Mode" dark overlay that keeps the screen on with minimal power.

4. **Done / not done / verified**:
   - Done: all Spec 04 acceptance tests and source wiring. Follow-up gap fixes applied in this session: capped `PlayerController.tilesPerSec` from `4.6` to `4.0`, added `configure()` on `GpsFilterPipeline` and `SpeedLockTracker` wired to live `EventConfig`, tracked `gpsPendingAccuracy` for rate-limited flushes, added persistent `#pg-oob-banner`, and disabled Spawn/PokéCenter warp buttons in `gps` mode. Updated `movementSpec04.test.ts` to match Step 10's auth guard (`401` unauthenticated, `200` with Bearer token) and complete removal of `#admin`/`loadCachedDraft` from player builds.
   - Not done: real-device outdoor walk calibration / frozen campus `world.json` regeneration (Step 12).

## Step 9 Decisions (`09_onboarding.md` / Spec 09)

1. **Server-stored `tutorialStep` & idempotent rewards (`shared/protocol.ts`, `shared/eventConfig.json`, `client/src/core/onboarding.ts`, `server/auth.ts`, `server/index.ts`)**:
   - Added `lateStarterLevel: 12`, `lateStartBalls: 20`, `tutorialWalkSteps: 3`, `tutorialAreaRadius: 4`, `tutorialMoveBonusBalls: 2`, `tutorialCatchBonusBalls: 3`, and `tutorialTrainerBonusPotions: 2` to `shared/eventConfig.json`.
   - New players joining via `POST /api/join` start at `tutorialStep: 1` (`LOOK_AND_STARTER`) with `mode: 'manual'`, `tutorialRewardsClaimed: []`, and `lateJoiner` set from `store.getEventState().released`. Existing legacy/test players with `tutorialStep: 0` continue working unchanged.
   - `tutorial_action` advances steps `1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7`, enforces the indoor tutorial box around `playerStart` during step 2 (`tutorial_bounds`), persists every transition immediately, and guards every bonus reward behind `tutorialRewardsClaimed` so repeat requests never double-grant items.
   - Release (`POST /api/admin/event/release`) switches waiting players to `mode: 'gps'` and `tutorialStep: 7`. Late joiners run the same steps with Lv.12 / 20 Poké Balls and auto-release straight into `gps` mode upon agreeing to the safety rules.

2. **Guaranteed catch & Lv.5 tutorial battle (`firered_wasm/hal/firered_bridge.c`, `scripts/build_firered_wasm.py`, `client/src/core/battle.ts`, `client/src/wasm/fireredWasmClient.ts`, `client/src/gameHud.ts`)**:
   - Added `gHostGuaranteedCatch` and `fr_set_guaranteed_catch(u32)` (asserted `n == 1` patch on `if (odds > 254)` in preprocessed `battle_script_commands.c`) and `guaranteedCatch?: boolean` in `calculateCatchAttempt`. Reset in `fr_init` and `fr_start_trainer_battle` (NOT in `fr_start_wild_battle` so pre-battle configuration sticks; caught by `onboardingSpec09.test.ts`!).
   - Tutorial catch spawns a Lv.3 Pidgey knowing only Tackle (`[33]`) with guaranteed capture. Tutorial trainer battle uses a 1-mon Lv.5 Rattata (`[33]`) via `setCustomEnemy(true)` and retries on loss after free heal.

3. **Intro skip, asset preloading & service worker (`client/src/main.ts`, `client/src/onboardingScreen.ts`, `client/src/assetPreloader.ts`, `client/public/sw.js`)**:
   - Persists `pokegrid-intro-seen` (`INTRO_SEEN_KEY`) so the intro animation never replays on reload; added a Skip button on the trainer look step as well as the Oak intro step.
   - Added `GET /api/asset-manifest` covering core bundles, `world.json`, `firered_db.json`, `firered.wasm`, fonts, overworld PNGs (excluding `real_satellite_overlay.png`), UI v2/balls/NPCs, and starter/zone species sprites (~focused Wi-Fi precache rather than all 3,714 files / 28 MB).
   - Added `client/public/sw.js` (`pokegrid-assets-v1`) cache-first for static outdoor assets, network-first for navigations, and explicitly skipping `/api/admin/`, `/api/organiser/`, `/api/league/stream`, and `/ws`.
   - Waiting screen displays the preload progress bar and SW cache status; release opens an explanation dialog before triggering `startGpsWatch()` inside a user click gesture.

## Step 10 Decisions (`10_organiser.md` / Spec 10)

1. **Auth lockout & player build separation (`server/organiser.ts`, `client/src/main.ts`, `client/vite.config.ts`, `client/src/adminEditor.ts`)**:
   - `isAdminAuthorized` checks `ORGANISER_PASSWORD` (falling back to `ADMIN_TOKEN` for Step 7 compatibility) with `crypto.timingSafeEqual` on every `/api/organiser/*` and `/api/admin/*` route and **fails closed (`401`)** when unset or mismatched. Updated `saveIdentity.test.ts` and `movementSpec04.test.ts` to verify `401` without token and pass Bearer auth.
   - Removed `#btn-admin`, `AdminEditor`, `loadCachedDraft`, and `#admin` hash handling from player builds (`client/src/main.ts`). Removed unauthenticated `adminWorldPlugin` from `client/vite.config.ts` and moved `POST /api/admin/save-world` to the Node server behind organiser auth (atomic write + live world swap + audit log).

2. **Organiser dashboard, live stats, printables & QR (`server/store.ts`, `server/index.ts`, `server/pvp.ts`, `server/gyms.ts`, `client/src/organiserPage.ts`, `client/src/core/qrCode.ts`)**:
   - Persisted `eventState` (`released`, `paused`, `pauseReason`, `xpMultiplierOverride`, `cutoffOverride`, `gymCodeOverrides`, `gymStats`) and unified `auditLog` (up to 2,000 entries) in `store.json`.
   - Implemented player list/search (`GET /api/admin/players?q=`), all 9 player actions (`move`, `heal`, `badge` grant/remove with immediate `<5s` `badge_granted`/`badge_revoked` push, `qualified`, `mode`, `clear-cooldown`, `unstick-battle`, `new-code`, `remove`), event controls (`release`, `cutoff`, `notice`, `gym-code`, `xp-multiplier`, `pause` blocking new `gym_enter`/`pvp_challenge` + wild battles client-side, plus league controls), and `GET /api/admin/stats` (`onlineCount`, `0/1/2/3/4+` badge distribution, per-gym battles/win rate, sliding 60 s `errorsPerMinute`, live `xpMultiplier`).
   - Added `/organiser`, `/organiser/world` (organiser-only Three.js world editor), and `/organiser/print` (join slips generator + gym QR posters with large code text below each QR). Implemented a zero-dependency ISO/IEC 18004 Byte-mode QR encoder (`client/src/core/qrCode.ts`) verified round-trip against `jsqr`.


## Step 11 Decisions (`11_screens.md` / Spec 11)

1. **Outdoor status HUD & prioritized next-step line (`client/src/core/playerHud.ts`, `client/src/main.ts`, `client/src/style.css`)**:
   - Added pure helpers `computeNextStep`, `formatCutoffCountdown`, `formatGpsQuality`, `formatActionableError`, `computeCampusMapPoints`, and `triggerGameStuckReset`.
   - Shared `GYM_TIER_LEVELS` (`[9,10]`, `[14,15,16]`, `[20,21,22]`, `[26,26,27,28]`) between `client/src/core/gyms.ts` and `server/gyms.ts` so the `"train"` step compares the team's highest level against the exact next gym ace level (`10, 16, 22, 28`).
   - Replaced the old top tools panel with `#pg-outdoor-hud` displaying badges `n/4`, cutoff countdown, online/offline status, GPS quality, `? Help` button (`>= 44px`), and the always-visible prioritized `#pg-next-step` bar (heal -> refill -> catch -> train -> nearest unbeaten gym with distance/arrow -> qualified wait for League).
   - Repositioned `.fr-mobile-dock` to a portrait one-hand bottom thumb bar (`TEAM`, `BAG`, `MAP`, `NEARBY`, `MENU`) with `>= 44px` touch targets and raised `.dpad`, `.action-btn`, `.toast`, `.encounter-banner`, and `.pg-zero-balls-banner` so nothing overlaps at `360x640`. High-contrast dark-on-cream surfaces (`#0f172a` on `#fffdf5`) support outdoor sunlight readability.

2. **Menu, Map, Help & event code privacy (`client/src/presentation/hudTemplates.ts`, `client/src/gameHud.ts`, `client/src/net/mpClient.ts`, `shared/eventConfig.json`, `shared/protocol.ts`, `server/index.ts`)**:
   - Added `menuModalHtml` (Team, Bag, Map, Nearby players, Trainer card, League, Pocket mode, Help), `mapModalHtml` (inline 25x25 grass-bucket SVG with gyms done/cooldown/ready state, PokéCentres, player marker + facing arrow, and distance list), and `helpModalHtml` (player name, event code, `helpdeskLocation`, online/badge summary, and `"My game is stuck"` button).
   - Added `helpdeskLocation` to `shared/eventConfig.json` (`"Main Lobby Helpdesk"`).
   - Kept `auth_ok.record.eventCode` stripped (preserving Step 2 privacy invariant in `saveIdentity.test.ts`), while persisting the player's own code locally under `pokegrid-event-code` on `/api/join` and echoing `playerEventCode` at the top level of `auth_ok` exclusively to the authenticated owning socket so regenerated codes update on Help too.
   - `"My game is stuck"` (`triggerGameStuckReset`) preserves `pokegrid-auth`, `pokegrid_gamestate_v2`, and `pokegrid_gym_pending_results_v1`, sets `pokegrid-resync-requested`, disconnects, and reloads; on next `auth_ok` the client clears the flag and toasts confirmation.

3. **Removed debug UI, mart/money, and raw error dumps**:
   - Removed `btn-battle-test`, `btn-gyro`, `btn-orient`, `btn-rot-l`, `btn-rot-r`, `btn-view`, `btn-center`, `btn-pokecenter`, `btn-tools-toggle`, `tools-drawer`, `coords-line`, `fr-btn-compass`, `bindCompassAction`, `setCompassActive`, `deviceorientation`, Paper Mario spin, and `GRID (row, col)` from player builds (`main.ts` and `gameHud.ts`).
   - Verified zero `alert()` calls across `client/src/` and `server/`, and zero debug/mart tokens in built `client/dist/assets/*.js`.
   - Replaced raw battle launch / bootstrap error dumps with sunlight-readable 1-sentence actionable error cards with `>= 44px` `Reload` / `Close` buttons; cleared cached `wasmEnginePromise` on rejection so transient failures can recover without reloading.

## Step 12 Decisions (`12_deploy_test.md` / Spec 12)

1. **Compression & caching (`server/index.ts`)**:
   - Added `br` (quality 4, preferred) and `gzip` (level 6) compression with a bounded 128-entry in-memory cache for static compressible assets (`.html`, `.js`, `.mjs`, `.css`, `.json`, `.wasm`, `.svg`, `.ttf`, `.csv`) and live `/world.json` (preserving `no-store` on `/world.json` and `Vary: Accept-Encoding`). Already-compressed media (`.png`, etc.) is served raw.
   - Measured real asset sizes: `firered.wasm` `5.62 MB -> 3.40 MB` (`br`), `firered_db.json` `1.47 MB -> 178 KB` (`br`), `world.json` `265 KB -> 21 KB` (`gzip`).
   - Long cache headers: `public, max-age=31536000, immutable` for hashed `assets/*-<hash>.(js|css)`, `public, max-age=2592000` (30 days) for `.wasm`/sprites/fonts/audio, `no-cache` for HTML and `sw.js`. Added `ETag` + `If-None-Match` (`304`), `HEAD` support, and `X-Content-Type-Options: nosniff`.

2. **Deployment config & docs (`deploy/Caddyfile.example`, `README.md`, `package.json`)**:
   - Added `deploy/Caddyfile.example` for trusted Let's Encrypt HTTPS, `/ws` upgrade proxy, and unbuffered `/api/league/stream` SSE.
   - Rewrote `README.md` with exact setup, code generation, start, Caddy HTTPS/tunnel, backup/restore, local generated-asset policy, loadtest, Playwright E2E, and event-day checklist commands.

3. **Loadtest & Playwright E2E (`scripts/loadtest.ts`, `playwright.config.ts`, `e2e/twoPlayerLeague.spec.ts`)**:
   - Implemented `scripts/loadtest.ts` (configurable via `--bots`, `--matches`, `--duration` up to 1800 s, `--save-interval`, `--max-p95-ms`, optional `--url`/`--codes-file`). Smoke test (`150` bots, `30` concurrent PvP matches, `15s`, saves every `5s`) passed with `p95 = 151.66 ms` (< `500 ms`), `600` saves acked, `0` lost saves on disk, `612` completed matches, `2,504` turns, and `0` errors.
   - Authored `playwright.config.ts` and `e2e/twoPlayerLeague.spec.ts` using two isolated `360x640` browser contexts (join, tutorial, gym, 4 badges via organiser API helper, league match). Not executed here because `@playwright/test` and Chromium are not installed in this offline sandbox.
