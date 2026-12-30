# PokeGrid

A campus-scale real-world GPS creature-battling event app. Players join indoors with a 6-character event code, complete a short onboarding tutorial, walk campus to catch creatures, beat **4 of 6 gyms before the cutoff**, and compete in an automated **Lv.30 League** bracket.

Built for ~100 concurrent phones on mobile data (load-tested with 150 bots and 30 concurrent PvP matches).

## Copyright & Generated Asset Policy

- **No third-party/copyrighted Nintendo assets are committed.** Check `.gitignore` — `pokefirered/`, `client/public/data/firered_db.json`, `client/public/wasm/firered.wasm`, generated sprites/cries, and `client/public/world.json` stay out of git.
- On the **server machine**, `./init.sh` clones `pret/pokefirered` locally and builds every runtime asset locally:
  1. `scripts/ingest_assets.py`, `scripts/build_walk_cycle.py`, `scripts/ingest_hud_v2.py` — original world/character/HUD assets
  2. `scripts/ingest_hud_assets.py` + `scripts/convert_firered.py` — local extraction of sprites, cries, and `client/public/data/firered_db.json`
  3. `scripts/build_firered_wasm.py` — compiles `client/public/wasm/firered.wasm` (~5.5 MB; delete `firered_wasm/obj/` if you modify patches)
  4. `scripts/hybrid_pipeline.py` + `scripts/export_25d_world.py` — builds your campus map into `client/public/world.json`

*Pokémon* and *Pokémon FireRed* are trademarks of Nintendo, Creatures Inc., and GAME FREAK inc. Map data uses OpenStreetMap (`© OpenStreetMap contributors`) and Overture Maps.

## Exact Setup Commands

### Prerequisites
- `git`
- `python3` (3.11+) or `uv`
- `node` (22.24+ / 24+) & `npm`
- `clang` and `wasm-ld` (or `rust-lld`) for building `firered.wasm`

### 1. Clone and Generate Local Assets & Campus Map
```bash
git clone <your-repo-url>
cd PokeGrid
chmod +x init.sh
./init.sh --lat <CAMPUS_LAT> --lon <CAMPUS_LON> --dist 300 --tile-size 3.0
```
Useful flags: `--skip-sat`, `--skip-map`, `--skip-firered`.

### 2. Generate Player Event Codes
```bash
node server/scripts/makeCodes.ts --count 150 --store server/data/store.json --out server/data/codes.csv
```
Print join slips and gym QR posters from `/organiser/print` once the server is running.

### 3. Build & Start Production Server
```bash
npm run build
ORGANISER_PASSWORD="change-me-strong-password" PORT=5177 npm start
```
The single Node process serves:
- Player UI (`/`)
- League projector (`/league`) & organiser controls (`/organiser`, `/organiser/print`, `/organiser/world`)
- REST API (`/api/*`, health check at `/api/health`)
- WebSocket upgrades (`/ws`)
- Brotli/gzip compression + long cache headers (`max-age=31536000, immutable` for hashed bundles, 30 days for `.wasm`/sprites/fonts/audio, `ETag` + `304`, `no-cache` for HTML/`sw.js`, `no-store` for `/world.json`)

## HTTPS & `/ws` Reverse Proxy (Caddy)

Phone GPS and camera QR scanning require **trusted HTTPS** (never self-signed certs for players outdoors). Players use mobile data, so expose a public domain or tunnel (not a LAN-only IP).

1. Install Caddy on the server machine and point your domain (e.g. `play.example.edu`) to it.
2. Copy [`deploy/Caddyfile.example`](./deploy/Caddyfile.example) to `/etc/caddy/Caddyfile` and replace `play.example.edu` with your domain.
3. Reload Caddy:
   ```bash
   sudo systemctl reload caddy
   ```
   Caddy handles trusted Let's Encrypt TLS certificates, WebSocket `/ws` upgrades, and unbuffered SSE streaming for `/api/league/stream`.

*Alternative without a public domain/port forwarding:* run a trusted HTTPS tunnel such as `cloudflared tunnel --url http://127.0.0.1:5177`.

## Backup & Restore

The server writes state atomically to `server/data/store.json` and automatically saves timestamped backups in `server/data/backups/` every 5 minutes.

### Manual Backup
```bash
mkdir -p backups
cp server/data/store.json "backups/store-$(date +%Y%m%d-%H%M%S).json"
tar -czf "backups/pokegrid-data-$(date +%Y%m%d-%H%M%S).tar.gz" server/data/store.json server/data/backups shared/eventConfig.json shared/zones.json
```

### Restore From Backup
```bash
# 1. Stop the running server cleanly (SIGTERM flushes pending writes)
# 2. Verify and copy the backup into place:
cp server/data/backups/<latest-backup>.json server/data/store.json
# 3. Restart the server:
ORGANISER_PASSWORD="change-me-strong-password" PORT=5177 npm start
```
The server refuses to boot empty over a corrupt `store.json` and prints the exact path of the latest backup.

## Automated Verification

### Unit & Integration Tests + Build
```bash
cd client && npx tsc && npx vite build && npm test
```

### Load Test (`scripts/loadtest.ts`)
Simulates **150 bots** joining, walking, saving every 30 s, and **30 concurrent PvP matches** (configurable duration up to 30 minutes / 1800 s). Passes only with no crashes, p95 reply under 500 ms, and zero lost saves persisted to disk.
```bash
# Quick smoke check (150 bots, 30 concurrent matches, 15s, saves every 5s):
npm run loadtest -- --bots 150 --matches 30 --duration 15 --save-interval 5

# Full 30-minute soak test:
npm run loadtest -- --bots 150 --matches 30 --duration 1800 --save-interval 30
```

### Playwright End-to-End Test (Two Browser Contexts)
Runs two isolated `360x640` mobile browser contexts through join, tutorial, gym entry, 4 badges via test helper, and a live league match:
```bash
npm install -D @playwright/test
npx playwright install chromium
npm run test:e2e
```

## Organiser Pre-Event Checklist
1. Rehearse with 5 people (45 min), then 20 people outdoors on Android + iPhone (90 min), then an 8-player full rehearsal with real codes and posters.
2. Freeze code 48 hours before the event; verify cutoff, gyms, `helpdeskLocation`, backup cron, and restore test.
3. Have a spare phone, power banks, charging table, one volunteer per gym, two roaming, one on `/organiser`, a paper bracket fallback, and announce no-play areas (roads, stairs, labs, classes).
