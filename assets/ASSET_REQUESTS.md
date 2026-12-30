# TileWalk MVP Starter Asset Pack (11 Core Assets)

Generate each image **one at a time** in Gemini using the exact **Copy-Paste Gemini Prompt** below, then drop the downloaded PNG into `assets/raw/<asset_id>.png` and run:

```bash
.venv/bin/python scripts/ingest_assets.py
```

---

## Shared Art Direction & Palette Anchor

Every prompt below repeats this locked style anchor so all textures, buildings, props, and characters share one cohesive 2D / 2.5D Paper-Mario / Gen-4 DS aesthetic:

> **Style Anchor:** `Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion.`

| Palette Role | Hex Tones |
| --- | --- |
| Grass Green | `#58B868` (mid), `#3C8D4C` (shade), `#8AE07E` (highlight) |
| Path Tan / Cobble | `#E2C992` (mid), `#C4A56E` (shade), `#F4E4BC` (highlight) |
| Roof Red | `#D94B43` (mid), `#A3302B` (shade), `#F27A6E` (highlight) |
| Wall Cream / Window | `#F0EAD6` (wall), `#C9BEA3` (shade), `#6B8BA4` (window glass) |
| Tree / Wood / Ink | `#2E7D32` (canopy), `#7A4E2D` (wood), `#231F20` (dark outline) |
| Chroma-Key BG (Cutouts) | `#FF00FF` (solid flat magenta) |
| Grid Divider (Multi-Cell) | `#00FFFF` (2px pure cyan vertical lines) |

---

## Part A: Seamless & Box-Face Textures (Full-Bleed 1:1 Square, Zero Borders)

### 1. Grass Ground Texture
- **Asset ID & Drop Path:** `assets/raw/tex_grass_ground.png`
- **Role & Render Type:** `ground_tile` (Type A — Seamless 1:1 Texture)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Seamless top-down daytime meadow grass tile. Medium grass green (`#58B868`) base filled evenly with tiny darker (`#3C8D4C`) and lighter (`#8AE07E`) 2–3px grass tufts and occasional tiny 3-leaf clovers. Full-bleed edge-to-edge with zero vignette, zero border, zero rocks, and flat even overhead lighting so it repeats infinitely on the 2.5D ground plane.
- **ASCII Layout Example:**
```text
+--------------------------------+
|  ,,    '      ,,       '    ,  |  <- Full-bleed 1:1 seamless edges
|     '     ,,      '      ,,    |     No borders, no shadows,
|  '    ,,      '     ,,      '  |     even grass tufts across
|    ,,     '     ,,      '      |     all 4 edges for tiling
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![tex_grass_ground_example](examples/tex_grass_ground_example.png) ([tex_grass_ground_example.png](file:///home/hyperghost/PokeGrid/assets/examples/tex_grass_ground_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. Seamless full-bleed 1:1 square top-down game ground texture of lush daytime meadow grass. Base color medium grass green (#58B868) with subtle repeating 2px grass tufts in darker green (#3C8D4C) and light highlights (#8AE07E). Completely flat overhead lighting, edge-to-edge seamless pattern, no vignette, no borders, no margins, no stones, no characters, no text.
- **Pass/Fail Check:**
  - Image fills 100% of the square frame edge-to-edge with no white/black border or vignette.
  - Lighting is completely even (no bright center hotspot or dark corners that would create a grid seam when tiled).

---

### 2. Road & Pathway Texture
- **Asset ID & Drop Path:** `assets/raw/tex_road_path.png`
- **Role & Render Type:** `ground_tile` (Type A — Seamless 1:1 Texture)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Seamless top-down warm tan cobblestone / packed campus path texture. Warm sand-tan (`#E2C992`) base with rounded light cobble stones (`#F4E4BC`) separated by subtle warm-brown mortar seams (`#C4A56E`). Full-bleed edge-to-edge, flat overhead lighting, zero perspective tilt.
- **ASCII Layout Example:**
```text
+--------------------------------+
| [===][==][====][===][==][====] |  <- Full-bleed 1:1 seamless stones
| [==][====][===][==][====][===] |     No dark edges or drop shadows
| [====][===][==][====][===][==] |     Flat 90-degree top-down view
| [===][==][====][===][==][====] |
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![tex_road_path_example](examples/tex_road_path_example.png) ([tex_road_path_example.png](file:///home/hyperghost/PokeGrid/assets/examples/tex_road_path_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. Seamless full-bleed 1:1 square top-down game ground texture of a warm tan packed-dirt and smooth light cobblestone campus path. Warm tan stone faces (#E2C992) with pale highlights (#F4E4BC) and soft warm-brown grout lines (#C4A56E). Completely flat overhead 90-degree view, edge-to-edge tileable, no vignette, no borders, no margins, no grass, no text.
- **Pass/Fail Check:**
  - Stones are seen strictly from directly above (no 3D side bevel tilt) and extend flush to all four edges.
  - Contrast between stone and grout is soft enough that walking avatars stand out clearly on top.

---

### 3. Building Front Wall Texture
- **Asset ID & Drop Path:** `assets/raw/tex_building_wall_front.png`
- **Role & Render Type:** `box_wall` (Type A — Seamless 1:1 Box-Face Texture)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Straight-on 90-degree front facade wall for 2.5D extruded buildings (repeated horizontally across building fronts). Cream plaster / light brick (`#F0EAD6`) with subtle mortar shading (`#C9BEA3`), a clean dark stone base plinth along the bottom 15%, and two centered blue-glass rectangular windows (`#6B8BA4`) with dark outlines (`#231F20`) and crisp white window-sill highlights. **No door** (doors are stamped separately via `prop_door_wood`).
- **ASCII Layout Example:**
```text
+--------------------------------+
|  cream plaster / brick (#F0EAD6)|  <- Top edge aligns under roof
|   +--------+      +--------+   |
|   | window |      | window |   |  <- Two symmetric blue windows
|   | #6B8BA4|      | #6B8BA4|   |     NO door on this texture
|   +--------+      +--------+   |
|================================|  <- Bottom stone trim plinth
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![tex_building_wall_front_example](examples/tex_building_wall_front_example.png) ([tex_building_wall_front_example.png](file:///home/hyperghost/PokeGrid/assets/examples/tex_building_wall_front_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. Full-bleed 1:1 square straight-on front facade texture for a cozy town building wall. Warm cream plaster and subtle brick lines (#F0EAD6) with soft beige shading (#C9BEA3), a flat horizontal stone foundation strip along the bottom edge, and two identical evenly spaced rectangular blue-glass windows (#6B8BA4) framed with dark ink outlines (#231F20). Strictly flat 90-degree elevation view, NO door, NO roof, NO ground, NO sky, edge-to-edge full bleed, no margins, no text.
- **Pass/Fail Check:**
  - Wall fills the entire 1:1 square with zero sky above or grass below, and zero doors.
  - Both windows sit at the exact same height and the bottom plinth runs straight horizontally across the full width.

---

### 4. Building Side Wall Texture
- **Asset ID & Drop Path:** `assets/raw/tex_building_wall_side.png`
- **Role & Render Type:** `box_wall` (Type A — Seamless 1:1 Box-Face Texture)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Matching 90-degree side wall texture for the left/right faces of 2.5D building boxes. Uses the exact same warm cream plaster/brick (`#F0EAD6`), shading (`#C9BEA3`), and bottom stone foundation strip as `tex_building_wall_front`, with clean blank wall or one tiny centered vent/shutter—no doors or large front windows—so corners align seamlessly with the front facade.
- **ASCII Layout Example:**
```text
+--------------------------------+
|  cream plaster / brick (#F0EAD6)|  <- Matches front wall color
|                                |
|       subtle brick texture     |  <- Clean side face (no doors)
|                                |
|================================|  <- Same height bottom plinth
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![tex_building_wall_side_example](examples/tex_building_wall_side_example.png) ([tex_building_wall_side_example.png](file:///home/hyperghost/PokeGrid/assets/examples/tex_building_wall_side_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. Full-bleed 1:1 square straight-on side wall texture for a cozy town building. Warm cream plaster with subtle horizontal brick courses (#F0EAD6 and #C9BEA3) and a flat stone foundation strip along the bottom edge matching a front facade. Strictly flat 90-degree orthographic elevation, NO doors, NO large windows, NO roof, NO sky, NO ground, edge-to-edge full bleed, no borders, no text.
- **Pass/Fail Check:**
  - Color tone and bottom stone strip match `tex_building_wall_front` cleanly.
  - Entire square is wall texture edge-to-edge with no perspective angle.

---

### 5. Building Red Roof Texture
- **Asset ID & Drop Path:** `assets/raw/tex_building_roof_red.png`
- **Role & Render Type:** `box_roof` (Type A — Seamless 1:1 Texture)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Seamless terracotta-red clay roof shingle texture viewed straight-on from above/orthographic front-top. Rich red shingles (`#D94B43`) with darker shingle overlap lines (`#A3302B`), crisp dark outlines (`#231F20`), and warm coral highlights (`#F27A6E`). Full-bleed 1:1 square, flat even lighting, no chimney or sky.
- **ASCII Layout Example:**
```text
+--------------------------------+
| (___)(___)(___)(___)(___)(___) |  <- Repeating red clay shingles
|   (___)(___)(___)(___)(___)(__ |     Full-bleed 1:1 square
| (___)(___)(___)(___)(___)(___) |     No sky, no walls, no gable
|   (___)(___)(___)(___)(___)(__ |
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![tex_building_roof_red_example](examples/tex_building_roof_red_example.png) ([tex_building_roof_red_example.png](file:///home/hyperghost/PokeGrid/assets/examples/tex_building_roof_red_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. Seamless full-bleed 1:1 square pixel art roof shingle texture. Terracotta-red clay roof tiles (#D94B43) arranged in neat horizontal staggered rows with deep red-brown shadows (#A3302B), warm coral edge highlights (#F27A6E), and subtle crisp dark pixel seams (#231F20). Completely flat orthographic view, edge-to-edge tileable, no walls, no sky, no chimneys, no borders, no text.
- **Pass/Fail Check:**
  - Shingles run horizontally edge-to-edge across the whole square with zero sky or walls visible.
  - Lighting is uniform across top, middle, and bottom so multi-tile roofs tile seamlessly.

---

## Part B: Cutout Billboard Sprites (Solid Pure Magenta `#FF00FF` Background)

> **Critical rule for all Part B sprites:** Background must be **solid, flat pure magenta (`#FF00FF`)** with **NO floor, NO drop shadow, NO gradient, and NO labels**.

### 6. Tall Grass Encounter Clump
- **Asset ID & Drop Path:** `assets/raw/prop_tall_grass.png`
- **Role & Render Type:** `billboard_sprite` (Type B — Cutout 1:1)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Upright wild-encounter tall grass tuft cluster for 2.5D billboards and 2D tall-grass tiles. Dense fan of overlapping pointed grass blades in `#58B868`, `#3C8D4C`, and `#8AE07E` with clean `#231F20` outlines, flat-bottomed along the base so it sits flush on the ground plane. Centered on solid `#FF00FF` magenta with generous padding.
- **ASCII Layout Example:**
```text
+--------------------------------+
| ########## #FF00FF ########### |
| ######   /|\  /|\  /|\   ##### |  <- Pointed green blades
| #####   / | \/ | \/ | \   #### |     Centered, generous magenta
| #####  |__tall_grass___|  #### |     Flat bottom edge, no shadow
| ########## #FF00FF ########### |
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![prop_tall_grass_example](examples/prop_tall_grass_example.png) ([prop_tall_grass_example.png](file:///home/hyperghost/PokeGrid/assets/examples/prop_tall_grass_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. One standalone upright cluster of wild tall grass blades for an RPG encounter patch. Fan-shaped overlapping pointed blades in lush greens (#58B868, #3C8D4C, #8AE07E) with crisp dark ink outlines (#231F20) and a clean flat bottom edge. Centered with generous padding on a completely solid, flat pure magenta (#FF00FF) background. NO ground plane, NO drop shadow, NO soil, NO gradients, NO text.
- **Pass/Fail Check:**
  - Background is uniform `#FF00FF` magenta with zero ground dirt or dark shadow underneath the blades.
  - Grass tuft is cleanly outlined and leaves clear magenta padding on all 4 sides.

---

### 7. Upright Pine / Park Tree
- **Asset ID & Drop Path:** `assets/raw/prop_tree_pine.png`
- **Role & Render Type:** `billboard_sprite` (Type B — Cutout 2:3 Portrait)
- **Target Game Size:** `32x48 px`
- **Text Specification:** Classic layered FireRed/DS rounded pine/park tree viewed straight-on as an upright Y-axis billboard. Three puffy scalloped green foliage tiers (`#2E7D32`, `#58B868`, `#8AE07E`) over a sturdy vertical brown trunk (`#7A4E2D`) with `#231F20` outlines. Tall portrait silhouette centered on solid `#FF00FF` magenta, zero ground shadow.
- **ASCII Layout Example:**
```text
+----------------------+
| ##### #FF00FF ###### |
| ####### /\ ######### |  <- 2:3 upright tree
| ##### (    ) ####### |     Layered green canopy
| #### (      ) ###### |     #2E7D32 / #58B868
| ### (________) ##### |
| ######## || ######## |  <- Brown trunk #7A4E2D
| ##### #FF00FF ###### |     NO ground shadow
+----------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![prop_tree_pine_example](examples/prop_tree_pine_example.png) ([prop_tree_pine_example.png](file:///home/hyperghost/PokeGrid/assets/examples/prop_tree_pine_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. One standalone upright rounded pine park tree viewed straight-on from the front. Three lush scalloped foliage tiers in deep forest green (#2E7D32), mid green (#58B868), and bright leaf highlights (#8AE07E) above a short centered brown wood trunk (#7A4E2D), all with crisp dark outlines (#231F20). Centered with generous margins on a completely solid, flat pure magenta (#FF00FF) background. NO ground shadow, NO grass patch, NO soil, NO gradient, NO text.
- **Pass/Fail Check:**
  - Entire tree (crown top to trunk base) fits inside the frame with magenta padding on all 4 sides.
  - Zero dark oval shadow beneath the trunk.

---

### 8. White Park Fence (Horizontally Tileable)
- **Asset ID & Drop Path:** `assets/raw/prop_fence_white.png`
- **Role & Render Type:** `billboard_sprite` (Type B — Cutout 1:1)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Straight-on horizontal white picket/metal park fence section whose left and right horizontal rails reach cleanly to the left and right content edges so adjacent fence billboards connect into a continuous fence line. Off-white painted pickets (`#F0EAD6`) with cool grey shading (`#C9BEA3`) and `#231F20` outlines, centered vertically/lower-middle on solid `#FF00FF` magenta.
- **ASCII Layout Example:**
```text
+--------------------------------+
| ########## #FF00FF ########### |
|                                |
|  [|]===[|]===[|]===[|]===[|]   |  <- Horizontal rails connect
|  [|]   [|]   [|]   [|]   [|]   |     evenly left-to-right
| ########## #FF00FF ########### |     No grass or shadow under
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![prop_fence_white_example](examples/prop_fence_white_example.png) ([prop_fence_white_example.png](file:///home/hyperghost/PokeGrid/assets/examples/prop_fence_white_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. One standalone straight-on horizontal section of a low white wooden/metal RPG park fence. Evenly spaced upright rounded pickets connected by two clean horizontal rails in warm off-white (#F0EAD6) and light grey shading (#C9BEA3) with crisp dark ink outlines (#231F20). Centered on a completely solid, flat pure magenta (#FF00FF) background with generous magenta padding above and below. NO grass, NO ground shadow, NO 3D angle, NO text.
- **Pass/Fail Check:**
  - Fence is perfectly horizontal (straight 90-degree front view, not angled in perspective).
  - Pickets are uniform height on a clean `#FF00FF` magenta background with zero ground clutter.

---

### 9. Wooden Signpost
- **Asset ID & Drop Path:** `assets/raw/prop_sign_wood.png`
- **Role & Render Type:** `billboard_sprite` (Type B — Cutout 1:1)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Cute RPG wooden directional/info signpost viewed straight-on. Wide rectangular tan-brown wooden signboard (`#7A4E2D` frame, `#E2C992` wood face with subtle horizontal grain/scribble lines—no readable letters!) mounted on a short central wooden post. Centered with generous padding on solid `#FF00FF` magenta, zero shadow.
- **ASCII Layout Example:**
```text
+--------------------------------+
| ########## #FF00FF ########### |
| ##### +--------------+ ####### |
| ##### | ~~~~~~~~~~~~ | ####### |  <- Blank/scribble grain only
| ##### +--------------+ ####### |     (no real letters)
| ###########  ||  ############# |
| ########## #FF00FF ########### |
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![prop_sign_wood_example](examples/prop_sign_wood_example.png) ([prop_sign_wood_example.png](file:///home/hyperghost/PokeGrid/assets/examples/prop_sign_wood_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. One standalone straight-on RPG wooden town signpost. Rectangular light-tan wood sign face (#E2C992) framed with warm brown wood (#7A4E2D) and crisp dark ink outlines (#231F20), showing two subtle horizontal pixel grain lines (no readable text or letters), supported by one short centered wooden post. Centered with generous padding on a completely solid, flat pure magenta (#FF00FF) background. NO grass, NO ground shadow, NO gradient, NO text.
- **Pass/Fail Check:**
  - Signboard is straight front-facing with no actual AI-garbled letters on it.
  - Background is completely flat `#FF00FF` magenta with no dirt or shadow under the post.

---

### 10. Building Entrance Door Overlay
- **Asset ID & Drop Path:** `assets/raw/prop_door_wood.png`
- **Role & Render Type:** `billboard_sprite` (Type B — Cutout 1:1)
- **Target Game Size:** `32x32 px`
- **Text Specification:** Straight-on RPG entrance door with frame and flat stone threshold step, designed to overlay on `tex_building_wall_front`. Warm red-brown wood door (`#7A4E2D` / `#D94B43` trim) with brass doorknob, small glass transom window (`#6B8BA4`), stone frame (`#C9BEA3`), and `#231F20` outline, centered on solid `#FF00FF` magenta.
- **ASCII Layout Example:**
```text
+--------------------------------+
| ########## #FF00FF ########### |
| ####### +------------+ ####### |
| ####### | [window]   | ####### |  <- Door + frame + step only
| ####### |         o  | ####### |     (overlays wall texture)
| ####### |____________| ####### |
| ########## #FF00FF ########### |
+--------------------------------+
```
- **Visual Reference Example (`pokefirered`):**
  ![prop_door_wood_example](examples/prop_door_wood_example.png) ([prop_door_wood_example.png](file:///home/hyperghost/PokeGrid/assets/examples/prop_door_wood_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. One standalone straight-on front entrance door with stone doorway frame for a cozy town building. Warm brown wood door (#7A4E2D) with a small upper blue-glass pane (#6B8BA4), tiny gold handle, light grey-beige stone doorframe (#C9BEA3), and crisp dark pixel outlines (#231F20). Centered with generous margins on a completely solid, flat pure magenta (#FF00FF) background. NO surrounding brick wall, NO ground shadow, NO roof, NO text.
- **Pass/Fail Check:**
  - Only the doorway + frame is drawn (no surrounding cream wall attached).
  - Door is strictly 90-degree flat front-facing on solid `#FF00FF` magenta.

---

## Part C: Multi-Cell Character Grid (`#00FFFF` 2px Dividers on `#FF00FF` BG)

### 11. Player Avatar 4-Direction Strip
- **Asset ID & Drop Path:** `assets/raw/char_player_walk.png`
- **Role & Render Type:** `billboard_grid` (`4x1` Grid, Type B Cutout)
- **Target Game Size:** `128x32 px` (`4` square cells of `32x32 px` each: `down`, `up`, `left`, `right`)
- **Text Specification:** Horizontal `4x1` sprite strip containing 4 equal square cells separated by **exact 2px pure cyan (`#00FFFF`) vertical divider lines** on a **solid `#FF00FF` magenta background**. Features an original college-student adventurer avatar (red cap `#D94B43`, cream/blue hoodie `#6B8BA4` / `#F0EAD6`, dark backpack/shorts, `#231F20` outline) in 4 standing/idle facing directions from left to right: **1: Facing Down (Front), 2: Facing Up (Back), 3: Facing Left, 4: Facing Right**. Equal scale and feet aligned at the same baseline across all 4 cells.
- **ASCII Layout Example:**
```text
+------------+--+------------+--+------------+--+------------+
|  #FF00FF   |##|  #FF00FF   |##|  #FF00FF   |##|  #FF00FF   |
|   (DOWN)   |##|    (UP)    |##|   (LEFT)   |##|  (RIGHT)   |
|    o       |##|    o       |##|    o       |##|       o    |
|   /|\      |##|   [ ]      |##|   /|       |##|       |\   |
|   / \      |##|   / \      |##|   / \      |##|      / \   |
+------------+--+------------+--+------------+--+------------+
  Cell 1 (32) 2px Cell 2 (32) 2px Cell 3 (32) 2px Cell 4 (32)
              ^-- Pure Cyan (#00FFFF) 2px vertical dividers
```
- **Visual Reference Example (`pokefirered`):**
  ![char_player_walk_example](examples/char_player_walk_example.png) ([char_player_walk_example.png](file:///home/hyperghost/PokeGrid/assets/examples/char_player_walk_example.png))
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art style, clean dark pixel outlines (#231F20), bright daytime palette, flat orthographic projection, zero anti-aliasing blur, zero 3D perspective distortion. A horizontal 4-column by 1-row (4x1) sprite sheet strip showing ONE original chibi RPG college-student trainer character (wearing a red cap #D94B43, blue jacket #6B8BA4, cream shirt #F0EAD6, dark backpack, and sneakers, with crisp #231F20 outlines) in 4 equal square cells separated by thin 2px vertical pure cyan (#00FFFF) divider lines. Left to right: Cell 1 facing Down toward camera, Cell 2 facing Up away from camera, Cell 3 facing Left, Cell 4 facing Right. Same character height and baseline in every cell, centered in each cell on a completely solid, flat pure magenta (#FF00FF) background. NO ground shadow, NO extra poses, NO text, NO numbers.
- **Pass/Fail Check:**
  - Exactly 4 poses in order (`Down, Up, Left, Right`), each cleanly inside its own cell separated by cyan lines without overlapping the dividers.
  - Background is flat `#FF00FF` magenta with no shadows under the shoes and no text labels (`"Down"`, `"Left"`, etc.).
