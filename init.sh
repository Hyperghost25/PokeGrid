#!/usr/bin/env bash
set -euo pipefail

# PokeGrid / TileWalk local setup script.
# Sets up Python + Node dependencies, clones pret/pokefirered locally (never committed),
# processes original pixel-art assets, converts pokefirered sprites/data locally,
# generates a 2.5D map from OpenStreetMap + Overture Maps, and builds the web client.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

LAT="37.7749"
LON="-122.4194"
DIST="300"
TILE_SIZE="3.0"
SKIP_SAT=0
SKIP_MAP=0
SKIP_FIRERED=0
GEN_HTTPS=0
POKEFIRERED_REPO="${POKEFIRERED_REPO:-https://github.com/pret/pokefirered.git}"

usage() {
  cat <<'EOF'
Usage: ./init.sh [OPTIONS]

Set up PokeGrid locally from a fresh clone:
  1. Create .venv and install Python dependencies (requirements.txt)
  2. Install Node.js dependencies in client/
  3. Clone pret/pokefirered locally into ./pokefirered (if missing)
  4. Process own world/character/HUD assets & extract pokefirered assets locally
  5. Generate map grid & export client/public/world.json
  6. Verify client production build

Options:
  --lat <FLOAT>        Map center latitude (default: 37.7749)
  --lon <LON>          Map center longitude (default: -122.4194)
  --dist <METERS>      Half-width radius in meters (default: 300)
  --tile-size <METERS> Meters per grid tile (default: 3.0)
  --skip-sat           Skip satellite GeoTIFF download & ExG vegetation pass
  --skip-map           Skip OSM/Overture map generation & world.json export
  --skip-firered       Skip cloning pret/pokefirered & converting its assets
  --https              Generate self-signed dev cert in client/.cert/ (for mobile GPS)
  -h, --help           Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --lat)
      LAT="$2"
      shift 2
      ;;
    --lon)
      LON="$2"
      shift 2
      ;;
    --dist)
      DIST="$2"
      shift 2
      ;;
    --tile-size)
      TILE_SIZE="$2"
      shift 2
      ;;
    --skip-sat)
      SKIP_SAT=1
      shift
      ;;
    --skip-map)
      SKIP_MAP=1
      shift
      ;;
    --skip-firered)
      SKIP_FIRERED=1
      shift
      ;;
    --https)
      GEN_HTTPS=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

log() {
  printf '\n\033[1;36m[init]\033[0m %s\n' "$1"
}

warn() {
  printf '\033[1;33m[warn]\033[0m %s\n' "$1" >&2
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

log "Checking prerequisites..."
require_cmd git
require_cmd node
require_cmd npm
if ! command -v uv >/dev/null 2>&1; then
  require_cmd python3
fi

log "Setting up Python virtual environment (.venv)..."
if command -v uv >/dev/null 2>&1; then
  if [[ ! -x ".venv/bin/python" ]]; then
    uv venv .venv
  fi
  uv pip install --python .venv/bin/python -r requirements.txt
else
  if [[ ! -x ".venv/bin/python" ]]; then
    python3 -m venv .venv
  fi
  .venv/bin/python -m pip install --upgrade pip
  .venv/bin/python -m pip install -r requirements.txt
fi

log "Installing root server dependencies..."
if [[ -f "package.json" ]]; then
  if [[ -f "package-lock.json" ]]; then
    npm ci || npm install
  else
    npm install
  fi
fi

log "Installing client dependencies (client/)..."
if [[ -f "client/package-lock.json" ]]; then
  (cd client && npm ci)
else
  (cd client && npm install)
fi

if [[ "$SKIP_FIRERED" -eq 0 ]]; then
  if [[ ! -d "pokefirered/.git" ]]; then
    log "Cloning pret/pokefirered (shallow) into ./pokefirered..."
    git clone --depth 1 "$POKEFIRERED_REPO" pokefirered
  else
    log "pokefirered/ already exists; skipping clone."
  fi
fi

log "Processing own world, character & v2 HUD pixel-art assets..."
.venv/bin/python scripts/ingest_assets.py
.venv/bin/python scripts/build_walk_cycle.py
.venv/bin/python scripts/ingest_hud_v2.py

if [[ -d "pokefirered" && "$SKIP_FIRERED" -eq 0 ]]; then
  log "Processing HUD assets & converting local pokefirered data/sprites/cries..."
  .venv/bin/python scripts/ingest_hud_assets.py
  log "Building pokefirered WASM engine (client/public/wasm/firered.wasm)..."
  .venv/bin/python scripts/build_firered_wasm.py
  if [[ ! -s "client/public/wasm/firered.wasm" ]]; then
    echo "Error: firered.wasm build failed or produced an empty file." >&2
    exit 1
  fi
else
  warn "Skipping pokefirered conversion. Note: the client requires client/public/data/firered_db.json and sprites to run."
fi

if [[ "$SKIP_MAP" -eq 0 ]]; then
  if [[ ! -d "pokefirered" ]]; then
    warn "pokefirered/ not found; skipping hybrid_pipeline.py (requires pokefirered tilesets)."
  else
    log "Generating map around (${LAT}, ${LON}) radius=${DIST}m tile=${TILE_SIZE}m..."
    PIPELINE_ARGS=(--lat "$LAT" --lon "$LON" --dist "$DIST" --tile-size "$TILE_SIZE")
    if [[ "$SKIP_SAT" -eq 1 ]]; then
      PIPELINE_ARGS+=(--skip-sat)
    fi
    .venv/bin/python scripts/hybrid_pipeline.py "${PIPELINE_ARGS[@]}"
    log "Exporting 2.5D world -> client/public/world.json..."
    .venv/bin/python scripts/export_25d_world.py
  fi
fi

if [[ "$GEN_HTTPS" -eq 1 ]]; then
  if command -v openssl >/dev/null 2>&1; then
    mkdir -p client/.cert
    if [[ ! -f "client/.cert/key.pem" || ! -f "client/.cert/cert.pem" ]]; then
      log "Generating self-signed HTTPS dev certificate in client/.cert/..."
      openssl req -x509 -newkey rsa:2048 -nodes \
        -keyout client/.cert/key.pem \
        -out client/.cert/cert.pem \
        -days 365 \
        -subj "/CN=localhost"
    fi
  else
    warn "openssl not found; skipping HTTPS certificate generation."
  fi
fi

log "Verifying TypeScript & Vite production build..."
(cd client && npm run build)

cat <<'EOF'

Setup complete!
Next steps:
  cd client
  npm run dev

Then open the URL printed by Vite in your browser.
EOF
