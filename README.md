# PokeGrid (TileWalk 2.5D)

A real-world GPS / campus-scale 2.5D pixel-art creature-battling prototype built with **Three.js**, **TypeScript**, **Vite**, and a **Python** geospatial map pipeline (OpenStreetMap + Overture Maps + optional satellite vegetation masking).

## Copyright & Asset Policy

- **Own Code & Original Assets Only:** This public repository contains only original source code (`client/`, `scripts/`), documentation, and original/custom-generated pixel-art & HUD assets (`assets/raw/`, `assets/raw_hud_zip/`, `assets/processed/`).
- **No Third-Party / Copyrighted Game Assets Distributed:** No Pokémon sprites, audio cries, tilesets, maps, or game databases from *Pokémon FireRed* or [`pret/pokefirered`](https://github.com/pret/pokefirered) are included in this repository.
- **Local Setup Required:** The included [`init.sh`](./init.sh) script clones `pret/pokefirered` locally on your own machine and runs [`scripts/convert_firered.py`](./scripts/convert_firered.py) + [`scripts/ingest_hud_assets.py`](./scripts/ingest_hud_assets.py) to generate runtime data and sprites locally (all ignored by `.gitignore`).
- **Trademarks:** *Pokémon* and *Pokémon FireRed* are trademarks of Nintendo, Creatures Inc., and GAME FREAK inc. This is a non-commercial educational/personal project and is not affiliated with or endorsed by them.
- **Map Data Attribution:** Generated maps use OpenStreetMap (`© OpenStreetMap contributors`) and Overture Maps data.

## Quick Start (`init.sh`)

### Prerequisites

- `git`
- `python3` (3.11+ recommended) or [`uv`](https://docs.astral.sh/uv/)
- `node` (18+) & `npm`

### One-Command Setup

```bash
git clone <your-repo-url>
cd PokeGrid
chmod +x init.sh
./init.sh
```

To generate a map centered on your own campus or neighborhood coordinates:

```bash
./init.sh --lat 37.7749 --lon -122.4194 --dist 300 --tile-size 3.0
```

Useful flags:
- `--skip-sat` — Skip downloading satellite imagery (uses OpenStreetMap + Overture Maps vectors only)
- `--skip-map` — Skip map generation (only install dependencies & convert local assets)
- `--skip-firered` — Skip cloning/converting `pret/pokefirered`
- `--https` — Generate a self-signed cert in `client/.cert/` for mobile GPS testing over LAN

### Run the Web Client

```bash
cd client
npm run dev
```

Or build for production:

```bash
cd client
npm run build
```

## Project Structure

- `client/` — Three.js 2.5D overworld renderer, GPS/pathfinding controller, battle/party/bag HUD, and in-browser admin map editor
- `scripts/` — Python pipeline for asset ingestion (`ingest_assets.py`, `build_walk_cycle.py`, `ingest_hud_assets.py`), `pokefirered` conversion (`convert_firered.py`), OSM/Overture/satellite map building (`stage1_extract.py`, `stage2_semantic_grid.py`, `stage3_tiled_export.py`, `hybrid_pipeline.py`), and 2.5D world export (`export_25d_world.py`)
- `assets/` — Original world/character/HUD pixel-art assets and manifests
- `GDD.md`, `POKEFIRERED_CONVERTER_SPEC.md`, `POKEFIRERED_INTEGRATION_GUIDE.md` — Design and architecture docs

## License

Original code and original assets in this repository are licensed under the [MIT License](./LICENSE).
