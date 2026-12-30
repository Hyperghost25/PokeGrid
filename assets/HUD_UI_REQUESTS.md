# TileWalk — HUD & UI Asset Requests (Decompilation Reference Pack)

Derived directly from the UI graphics, tilemaps, and `.pal` palettes in `pokefirered/graphics/` (`text_window`, `battle_interface`, `interface`, `party_menu`, `region_map`, `trainer_card`) and mapped to TileWalk's overworld + battle HUD screens (`GDD.md` Sections 7 & 12).

## Shared Art Direction Anchor
- **Style:** Crisp 16-bit GBA / Nintendo DS pixel art UI style (Pokemon FireRed & HeartGold), sharp dark `#231F20` outlines, bright daytime UI palette, strictly flat 2D orthographic view, zero anti-aliasing blur, zero perspective skew.
- **Chroma Key:** Solid pure magenta `#FF00FF` behind every rounded outer border and icon cell.
- **Multi-Cell Dividers:** Pure cyan `#00FFFF` 2px vertical dividers between uniform square cells.

---

### 1. Overworld Dialogue Window Frame (`ui_window_dialogue`)
- **Asset ID & Drop Path:** `assets/raw/ui_window_dialogue.png`
- **Role & Render Type:** `ui_9slice_panel` (`pokefirered/graphics/text_window/type1.png` + `stdpal_2.pal`)
- **Target Game Size:** `48x48 px` (clean 9-slice expandable dialogue/menu panel)
- **Text Specification:** Classic FireRed 9-slice rounded square window frame: crisp dark `#231F20` outer outline, vibrant royal-blue `#2878C8` shaded bevel frame with lighter `#58A8F8` highlight bevel, and pure `#FFFFFF` white interior. Outer corners transparent (`#FF00FF`). Zero placeholder text inside.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA Nintendo DS pixel art UI window frame, flat 2D orthographic view, inspired by Pokemon FireRed text box border type 1. A clean empty square 9-slice UI dialogue box with a dark #231F20 1px outer pixel outline, royal blue #2878C8 beveled border with sky-blue #58A8F8 corner highlights, and solid pure white #FFFFFF interior. Centered with generous padding on a solid flat pure magenta #FF00FF chroma-key background. Zero text, zero letters, zero drop shadows, zero anti-aliasing blur.
- **Pass/Fail Check:**
  - Corners and edges are symmetric (`1:1` square) on solid `#FF00FF` background.
  - Interior is clean white `#FFFFFF` with zero text or gradient artifacts.

### 2. Zone Location Popup Banner (`ui_zone_banner`)
- **Asset ID & Drop Path:** `assets/raw/ui_zone_banner.png`
- **Role & Render Type:** `ui_banner_frame` (`pokefirered/graphics/text_window/std.png` + `stdpal_3.pal`, `map_name_popup.c`)
- **Target Game Size:** `128x32 px` (top-left slide-in zone header bar)
- **Text Specification:** Horizontal FireRed location popup banner with dark `#231F20` pixel outline, cool slate-silver `#8898A8` double-bevel frame, and bright `#FFFFFF` white center bar ready for dynamic zone names (`Tall Grass Park`, `Campus Plaza`). No text inside.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA Nintendo DS pixel art horizontal UI banner frame, flat 2D orthographic view, inspired by Pokemon FireRed map name popup bar. Wide horizontal pill-rectangle UI frame with a dark #231F20 outer outline, cool slate-grey #8898A8 stepped double-bevel border, and clean empty white #FFFFFF center bar. Centered on a solid flat pure magenta #FF00FF chroma-key background. Zero text, zero numbers, zero drop shadow, zero perspective distortion.
- **Pass/Fail Check:**
  - Clean horizontal 4:1 aspect banner frame with `#FFFFFF` empty center.
  - Crisp pixel outline against pure `#FF00FF` outer background.

### 3. Battle Bottom Command & Dialogue Box (`ui_battle_textbox`)
- **Asset ID & Drop Path:** `assets/raw/ui_battle_textbox.png`
- **Role & Render Type:** `ui_panel_frame` (`pokefirered/graphics/battle_interface/textbox.png` + `textbox.bin` + `textbox1.pal`)
- **Target Game Size:** `240x48 px` (full-width bottom battle panel)
- **Text Specification:** Authentic FireRed bottom battle box: warm golden-amber `#D8B048` rounded outer trim, thin cream `#F8F0E0` inner border line, and deep teal-slate `#2B526B` solid interior panel. Completely empty center for dynamic combat text or 2x2 Fight/Bag/Team/Run menu buttons.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA pixel art battle UI textbox panel, flat 2D orthographic view, inspired by Pokemon FireRed bottom battle dialogue box. Wide horizontal rectangle with rounded corners, golden-amber #D8B048 outer frame trim, thin cream-white #F8F0E0 inner border, and solid deep teal-slate #2B526B empty interior. Centered on a solid flat pure magenta #FF00FF chroma-key background. Zero text, zero buttons inside, zero drop shadows, zero blur.
- **Pass/Fail Check:**
  - Golden-amber `#D8B048` outer frame + cream inner border + solid `#2B526B` interior.
  - No baked text or menu labels inside the panel.

### 4. Player Creature Battle HUD Card (`ui_healthbox_player`)
- **Asset ID & Drop Path:** `assets/raw/ui_healthbox_player.png`
- **Role & Render Type:** `ui_hud_card` (`pokefirered/graphics/battle_interface/healthbox_singles_player.png` + `healthbox.pal`)
- **Target Game Size:** `104x40 px` (bottom-right player battle status plate)
- **Text Specification:** Angled cream-ivory `#FFFCE0` FireRed player status card with dark `#304038` border, bottom-right charcoal shadow skirt `#506860`, slanted left corner tab, dark `#384048` horizontal HP bar trough with bright green `#70F8A8` fill slot, and slim bottom EXP bar trough with cyan `#40C8F8` accent. Empty name/level space so engine renders text dynamically.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA pixel art player battle status HUD card, flat 2D orthographic view, matching Pokemon FireRed player healthbox. Cream-ivory #FFFCE0 horizontal status plate with angled left edge, dark #304038 pixel outline, grey-teal #506860 bottom drop-bevel skirt, dark horizontal HP bar trough filled bright green #70F8A8, and thin cyan #40C8F8 EXP bar slot along the bottom skirt. Centered on solid pure magenta #FF00FF chroma-key background. Zero letters, zero numbers, zero creature names, zero anti-aliasing blur.
- **Pass/Fail Check:**
  - Cream `#FFFCE0` plate + green HP bar + bottom EXP trough cleanly separated on `#FF00FF`.
  - No baked/garbled letters inside the nameplate area.

### 5. Opponent Creature Battle HUD Card (`ui_healthbox_enemy`)
- **Asset ID & Drop Path:** `assets/raw/ui_healthbox_enemy.png`
- **Role & Render Type:** `ui_hud_card` (`pokefirered/graphics/battle_interface/healthbox_singles_opponent.png` + `healthbox.pal`)
- **Target Game Size:** `104x32 px` (top-left wild/opponent battle status plate)
- **Text Specification:** Compact FireRed opponent status plate: cream-ivory `#FFFCE0` rounded plate with dark `#304038` pixel outline, angled right shadow tail `#506860`, and clean empty horizontal HP bar trough with `#70F8A8` green fill. No baked text/level numbers.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA pixel art enemy battle status HUD card, flat 2D orthographic view, matching Pokemon FireRed opponent healthbox. Compact cream-ivory #FFFCE0 horizontal plate with dark #304038 pixel border, angled right shadow tail in grey-teal #506860, and a dark horizontal HP bar trough filled bright green #70F8A8 along the lower half. Centered on solid pure magenta #FF00FF chroma-key background. Zero letters, zero numbers, zero text, zero blur.
- **Pass/Fail Check:**
  - Compact shape without EXP bar, matching `#FFFCE0` palette and angled right shadow tail.
  - Zero garbled text inside the nameplate.

### 6. Team / Party Roster Slot Card (`ui_party_slot`)
- **Asset ID & Drop Path:** `assets/raw/ui_party_slot.png`
- **Role & Render Type:** `ui_hud_card` (`pokefirered/graphics/party_menu/bg.png` + `pokeball.png`)
- **Target Game Size:** `144x26 px` (horizontal party slot card)
- **Text Specification:** FireRed party menu creature row bar: rounded teal-blue `#3090B8` plate with dark navy `#183850` pixel border, sky-blue `#70D0F0` inner highlight line, circular Capture Ball icon docked on the left end, and empty dark HP trough (`#70F8A8` bar) on the lower-right. No text inside.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA pixel art party roster HUD slot bar, flat 2D orthographic view, matching Pokemon FireRed party menu card. Wide horizontal teal-blue #3090B8 rounded bar with dark navy #183850 outline, light sky-blue #70D0F0 inner highlight rim, a classic red-and-white pixel Pokeball emblem overlapping the left edge, and a slim dark HP bar trough on the bottom right. Centered on solid pure magenta #FF00FF background. Zero text, zero numbers, zero creature sprites.
- **Pass/Fail Check:**
  - Pokeball emblem on left edge + empty teal nameplate + HP trough on right.
  - Crisp pixel outline over `#FF00FF` background.

### 7. Capture Capsules 4x1 Icon Strip (`ui_capsules_4x1`)
- **Asset ID & Drop Path:** `assets/raw/ui_capsules_4x1.png`
- **Role & Render Type:** `ui_icon_grid` (`pokefirered/graphics/interface/ball/{poke,great,ultra,master}.png`)
- **Target Game Size:** `96x24 px` (4 cells of `24x24 px`)
- **Text Specification:** Uniform 4x1 horizontal strip separated by pure cyan `#00FFFF` 2px vertical dividers on solid `#FF00FF`: (1) Classic red/white Capsule, (2) Blue Great Capsule with red fins, (3) Black/yellow-ring Ultra Capsule, (4) Purple/pink-bumps Master Capsule. Crisp dark `#231F20` outlines.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA pixel art 4x1 icon strip separated by exact 2px solid pure cyan #00FFFF vertical divider lines into 4 equal square cells on a solid pure magenta #FF00FF chroma-key background. Four distinct spherical pixel-art capture capsules from left to right: 1) Red-and-white standard capsule, 2) Blue-and-white Great capsule with red side accents, 3) Black-and-white Ultra capsule with yellow top stripes, 4) Purple Master capsule with pink top bumps. Crisp #231F20 dark outlines, zero text, zero drop shadows.
- **Pass/Fail Check:**
  - All 4 capsules cleanly centered inside 4 equal cells split by vertical `#00FFFF` lines.
  - No magenta/cyan spill inside white sphere halves.

### 8. Battle Status Condition Badges 6x1 (`ui_status_badges_6x1`)
- **Asset ID & Drop Path:** `assets/raw/ui_status_badges_6x1.png`
- **Role & Render Type:** `ui_icon_grid` (`pokefirered/graphics/interface/status_icons.png`)
- **Target Game Size:** `144x12 px` (6 cells of `24x12 px`)
- **Text Specification:** Uniform 6x1 horizontal strip of rounded pixel-art status pills separated by 2px `#00FFFF` vertical dividers on solid `#FF00FF`: (1) Purple `PSN`, (2) Gold-yellow `PAR`, (3) Grey `SLP`, (4) Ice-blue `FRZ`, (5) Orange-red `BRN`, (6) Crimson `FNT`. Clean crisp pixel uppercase letters in white inside each pill.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA pixel art 6x1 status badge icon strip separated by exact 2px vertical pure cyan #00FFFF divider lines into 6 equal cells on a solid pure magenta #FF00FF background. Six tiny rounded rectangular status pills reading from left to right in crisp pixel white text: purple "PSN", yellow-gold "PAR", grey "SLP", ice-blue "FRZ", orange-red "BRN", and dark-red "FNT". Clean pixel edges, zero drop shadow, zero blur.
- **Pass/Fail Check:**
  - Exactly 6 legible pixel pills (`PSN`, `PAR`, `SLP`, `FRZ`, `BRN`, `FNT`) separated by `#00FFFF` lines.
  - Distinct color coding per ailment with clean `#FF00FF` margins.

### 9. Overworld Mobile HUD Buttons 4x1 (`ui_overworld_buttons_4x1`)
- **Asset ID & Drop Path:** `assets/raw/ui_overworld_buttons_4x1.png`
- **Role & Render Type:** `ui_icon_grid` (`pokefirered/graphics/interface/{bag_male,red_arrow}.png` + `party_menu/pokeball.png` + `region_map/player_icon_red.png`)
- **Target Game Size:** `128x32 px` (4 cells of `32x32 px`)
- **Text Specification:** Uniform 4x1 horizontal strip of tactile rounded square HUD buttons (`#FFFFFF` / `#F8FAFC` face with `#231F20` 2px outline) separated by 2px `#00FFFF` vertical dividers on `#FF00FF`: (1) Team Pokeball icon, (2) Yellow-brown Backpack Bag icon, (3) Red-cap Trainer Head portrait icon, (4) Red Compass/Navigation Arrow icon.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit Nintendo DS GBA pixel art 4x1 mobile HUD icon button strip separated by exact 2px pure cyan #00FFFF vertical divider lines into 4 equal square cells on a solid pure magenta #FF00FF chroma-key background. Each cell holds one rounded-square white #F8FAFC game button with a crisp #231F20 dark pixel border containing from left to right: 1) Red-and-white Pokeball team icon, 2) Tan-gold adventure backpack bag icon, 3) Red-cap pixel trainer portrait head icon, 4) Bright red-orange compass navigation pointer icon. Flat 2D UI, zero text, zero drop shadows.
- **Pass/Fail Check:**
  - 4 matching rounded-square white UI buttons neatly split by vertical `#00FFFF` lines.
  - Icons are centered and instantly readable at `32x32 px`.

### 10. TileWalk Campus Gym Badges 4x1 (`ui_gym_badges_4x1`)
- **Asset ID & Drop Path:** `assets/raw/ui_gym_badges_4x1.png`
- **Role & Render Type:** `ui_icon_grid` (`pokefirered/graphics/trainer_card/badges.png`)
- **Target Game Size:** `96x24 px` (4 cells of `24x24 px`)
- **Text Specification:** Uniform 4x1 strip of gleaming metallic pixel-art Gym Badges separated by 2px `#00FFFF` dividers on solid `#FF00FF`, matching TileWalk's elemental Gyms (`GDD.md`): (1) Coral-orange Flame Octagon badge, (2) Sky-blue Water Drop badge, (3) Emerald-green Leaf Star badge, (4) Bright-gold Spark Sunburst badge. Crisp dark `#231F20` pixel outlines and specular pixel shine.
- **Copy-Paste Gemini Prompt:**
  > Crisp 16-bit GBA pixel art 4x1 Gym Badge collectible strip separated by exact 2px vertical pure cyan #00FFFF divider lines into 4 equal square cells on a solid pure magenta #FF00FF chroma-key background. Four gleaming metallic gemstone pixel-art badges from left to right: 1) Fiery coral-orange octagon Flame badge, 2) Bright ocean-blue teardrop Tide badge, 3) Vibrant emerald-green 4-point Leaf star badge, 4) Golden-yellow 8-point Spark sunburst badge. Sharp #231F20 dark outlines, crisp specular pixel highlights, zero text, zero drop shadows.
- **Pass/Fail Check:**
  - 4 distinct elemental badges (`Flame`, `Tide`, `Leaf`, `Spark`) centered in equal `#00FFFF`-separated cells.
  - Zero dark background smear or cropped edges.
