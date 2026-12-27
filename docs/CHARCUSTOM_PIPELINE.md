# PokeGrid Character Customization Revamp Pipeline

## Why the Previous System Looked Broken
1. **Stiff straight-arm poses**: All 12 `card_base_*` sprites had rigid front-facing arms-at-sides poses.
2. **Bald base + floating wigs**: Drawing a bald head and pasting separate wig/hat PNGs caused dark halo seams and floating/misaligned hats.
3. **Combinatorial trap**: Crossing `7 hair × 5 hats × 6 archetypes × 2 genders` as full sprites explodes to 420+ images.

## New Non-Combinatorial Pipeline

### Step 0 — Locked Customization Axes
- **Bases**: 6 archetypes (`ace`, `trailblazer`, `ranger`, `skater`, `scholar`, `camper`) × 2 genders (`boy`, `girl`) = 12 anchors (start with Boy + Girl for each, progressively).
- **Hair**: 4–7 styles (`spiky`, `bob`, `wavy`, `ponytail`, etc.) via head-region img2img inpainting on the anchor.
- **Hats**: Shared transparent overlay PNGs (`cap`, `beanie`, `beret`, `visor`, `cone`, `tophat`, `banana`, `crown`, `propeller`, `magikarp`, `frog`, `tinfoil`) with concave bottom hairline notch + `{ x, y, scale }` anchor metadata.
- **Colors & Skin**: Runtime HSL recolor on the designated accent region + skin ramp (0 extra art).

### Step 1 — Frozen Hatless, Haired Anchors (Dynamic Poses)
- Every anchor is **full-body, hatless, with natural hair already drawn**, dynamic 3/4 trainer pose (hand in pocket, gripping pack strap, peace sign, hand on hip), `#231F20` outline, `#FF00FF` flat magenta background.
- **Signature Accent Color** per archetype (for runtime HSL shifting):
  - `ace`: Crimson (`#dc2626`)
  - `trailblazer`: Cobalt Blue (`#2563eb`)
  - `ranger`: Forest Green (`#16a34a`)
  - `skater`: Purple (`#9333ea`)
  - `scholar`: Navy/Slate (`#334155`)
  - `camper`: Amber/Orange (`#d97706`)
- **Normalization Contract** (enforced by `scripts/normalize_anchors.py`):
  - Canvas: `160x224` (or `256x384` high-res card)
  - Shared `headCenter`, `headRadius`, `feetBaseline` recorded in `client/public/assets/ui/v2/anchors_meta.json`.

### Step 2 — Hair Variants (Head-Region img2img Inpaint)
- Input: frozen `anchor_<gender>_<arch>.png`
- Prompt: *"Redraw THIS exact character in the exact same pose, outfit, and colors. Change ONLY the hair to [style]."*
- Output: `anchor_<gender>_<arch>__hair_<style>.png`

### Step 3 — Shared Hat Overlays
- Generated once as transparent overlays with concave hairline notch + `{ anchorX, anchorY }` relative to `headCenter`.
- Hoods (`frog`, `magikarp`) cover the head crown cleanly.

### Step 4 — Runtime Compositing (`SpriteBaker`)
1. Load `anchor_<gender>_<arch>__hair_<style>.png` (or default anchor).
2. Apply HSL shift to the archetype's designated accent hue band + skin ramp + hair ramp.
3. Composite shared `hat_<id>.png` at `headCenter + hatAnchor`.
4. Render live animated 4×4 walk sprite (`walk_base_*` + `walk_hair_*` + crown-aligned `walk_hat_*`).
