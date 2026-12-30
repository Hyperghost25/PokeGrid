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
