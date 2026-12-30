# PokeGrid — UI Redesign Asset Requests (v2)

Copy-paste **one prompt at a time** into Gemini, save the generated PNG to `assets/raw_hud_v2/<asset_id>.png`, and pass them back here to run ingestion and wire up the new UI (including the full **Bag → Party Item-Use** flow in both Overworld and Battle).

---

## Global Rules for Every Prompt
- **Style Anchor:** `Crisp 16-bit GBA / Nintendo DS pixel art UI style (Pokemon FireRed), sharp #231F20 dark pixel outlines, flat 2D orthographic view, zero anti-aliasing blur, zero perspective tilt, zero baked-in placeholder text or numbers unless specified.`
- **Chroma Key (Outside Borders):** `#FF00FF` (solid flat pure magenta)
- **Multi-Cell Strip Dividers:** `#00FFFF` (exact 2px solid pure cyan vertical lines)

---

## Part A: Overworld HUD & Controls (Images 1–3)

### 1. Beveled Zone Banner (`ui_zone_banner_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_zone_banner_v2.png`
- **Target Size:** `192x48 px` (9-slice / pill banner)
- **Prompt:**
  > Crisp 16-bit GBA pixel art horizontal UI location banner frame, flat 2D orthographic view. Wide rectangular plaque with a dark #231F20 1px outline, cool slate-blue #7888A8 stepped double-bevel border with four tiny metallic corner rivets, and a clean solid pure white #FFFFFF empty interior. Centered on solid pure magenta #FF00FF chroma-key background. Zero text, zero letters, zero drop shadow, zero blur.

### 2. Overworld Top Tools Panel & Pill Button (`ui_tools_panel_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_tools_panel_v2.png`
- **Target Size:** `128x64 px` (2x1 cyan strip: `[0] 9-slice parchment panel`, `[1] 9-slice parchment pill button`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 2x1 UI frame strip separated by an exact 2px vertical pure cyan #00FFFF divider line on a solid pure magenta #FF00FF background. Left cell: clean empty cream-parchment #F5ECD8 rectangular 9-slice panel with a #231F20 dark outline and warm brown #8B7355 beveled inner rim. Right cell: matching cream-parchment #F5ECD8 rounded pill button frame with #231F20 outline and #D8C8A8 bottom bevel. Flat 2D UI, zero text, zero icons, zero drop shadow.

### 3. Overworld Right Dock 4x1 Button Strip (`ui_overworld_buttons_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_overworld_buttons_v2.png`
- **Target Size:** `160x40 px` (4 cells of `40x40 px`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 4x1 mobile HUD icon button strip separated by exact 2px vertical pure cyan #00FFFF divider lines into 4 equal square cells on a solid pure magenta #FF00FF background. Each cell holds one square cream-ivory #FFF8E8 tactile button with a #231F20 dark outline and warm terracotta-tan #B87858 inner bevel frame, containing centered from left to right: 1) Red-and-white Pokeball team icon, 2) Tan-gold adventure backpack icon, 3) Red-cap pixel trainer portrait head icon, 4) Red-orange compass pointer needle icon. Flat 2D UI, zero text, zero drop shadows.

### 4. Pixel-Art Touch D-Pad (`ui_dpad_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_dpad_v2.png`
- **Target Size:** `96x96 px`
- **Prompt:**
  > Crisp 16-bit GBA / Nintendo DS pixel art game controller cross D-pad icon, flat 2D top-down orthographic view. Plus-shaped dark charcoal-slate #3A404D D-pad with #231F20 crisp dark pixel outline, subtle lighter grey #525A6B top bevel highlights, sunken circular center indent, and four tiny light-grey directional arrow triangles on up/down/left/right arms. Centered on solid pure magenta #FF00FF chroma-key background. Zero text, zero glow, zero drop shadow.

### 5. Wooden Toast Signpost Banner (`ui_toast_wood_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_toast_wood_v2.png`
- **Target Size:** `192x40 px`
- **Prompt:**
  > Crisp 16-bit GBA pixel art horizontal wooden signpost toast banner, flat 2D orthographic view. Warm oak wood #9C6638 plank rectangle with subtle darker woodgrain lines #7A4B26, dark #231F20 pixel outline, lighter #C48A54 top highlight bevel, and four small silver corner nails. Clean empty wood center for dynamic text. Centered on solid pure magenta #FF00FF chroma-key background. Zero text, zero drop shadow, zero blur.

---

## Part B: Overworld Dialogue & Battle Arena (Images 3, 7, 8)

### 6. Dialogue & Choice Frames 2x1 (`ui_dialogue_pair_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_dialogue_pair_v2.png`
- **Target Size:** `192x64 px` (2 cells: `[0] royal-blue 9-slice dialogue box`, `[1] red-orange 9-slice choice box`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 2x1 UI window frame strip separated by an exact 2px vertical pure cyan #00FFFF divider line on a solid pure magenta #FF00FF background. Left cell: classic FireRed royal-blue #2878C8 beveled 9-slice dialogue frame with #231F20 outline, sky-blue #68B8F8 inner corner accents, and solid pure white #FFFFFF empty interior. Right cell: matching 9-slice choice menu box with warm red-orange #D84838 beveled border, #231F20 outline, and solid pure white #FFFFFF empty interior. Zero text, zero arrows, zero drop shadow.

### 7. Battle Arena Striped Grass Backdrop (`ui_battle_bg_grass_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_battle_bg_grass_v2.png`
- **Target Size:** `240x112 px` (full-bleed seamless battle background, NO magenta)
- **Prompt:**
  > Crisp 16-bit GBA Pokemon FireRed battle arena background, flat 2D side-view perspective, full-bleed edge-to-edge filling 100% of the frame with no borders. Soft mint-cream #E0F8E8 and pale sky-mint #C8ECD8 alternating horizontal scanline sky stripes in the upper two-thirds, transitioning to a bright green grass field horizon with clean small dark-green #48A858 grass tufts along the bottom edge. Zero creatures, zero platforms/pads, zero text, zero UI boxes.

### 8. Battle Grass Pads 2x1 (`ui_battle_pads_2x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_battle_pads_2x1_v2.png`
- **Target Size:** `192x48 px` (`[0] enemy oval grass pad`, `[1] player wide oval grass pad`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 2x1 battle ground platform strip separated by an exact 2px vertical pure cyan #00FFFF divider line on a solid pure magenta #FF00FF background. Left cell: small flat elliptical enemy grass battle pad in bright meadow green #78D878 with darker green #40A048 outer rim and #231F20 outline. Right cell: wider flat elliptical player grass battle pad in matching bright green #78D878 with #40A048 stepped rim. Flat 2D pixel art, zero creatures, zero text, zero drop shadows.

### 9. Battle Bottom Frames 3x1 (`ui_battle_frames_3x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_battle_frames_3x1_v2.png`
- **Target Size:** `288x48 px` (`[0] red message box`, `[1] blue command box`, `[2] slate fight-menu box`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 3x1 battle UI frame strip separated by exact 2px vertical pure cyan #00FFFF divider lines into 3 equal cells on a solid pure magenta #FF00FF background. Left cell: wide FireRed battle message box with #D84838 red-orange outer frame, cream inner trim, and pure white #FFFFFF empty interior. Middle cell: matching royal-blue #2878C8 bordered command box with pure white #FFFFFF empty interior. Right cell: dark slate-purple #484058 bordered move-info box with pure white #FFFFFF empty interior. Zero text, zero buttons inside.

### 10. Battle Healthboxes 2x1 (`ui_battle_healthboxes_2x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_battle_healthboxes_2x1_v2.png`
- **Target Size:** `256x48 px` (`[0] enemy healthbox`, `[1] player healthbox with EXP slot`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 2x1 FireRed battle healthbox HUD strip separated by an exact 2px vertical pure cyan #00FFFF divider line on a solid pure magenta #FF00FF background. Left cell: compact cream-ivory #FFFCE0 enemy status plate with dark #304038 border, slanted right shadow skirt, and empty dark HP trough labeled with tiny pixel "HP" on the left. Right cell: slightly taller cream-ivory #FFFCE0 player status plate with slanted left edge, dark #304038 border, empty HP trough labeled "HP", and slim EXP bar track along the bottom skirt. Zero names, zero numbers, zero blur.

---

## Part C: Full Bag & Party Selection Flow (Images 4, 5, 9, 10)

### 11. Bag Interface Window & Footer (`ui_bag_frames_2x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_bag_frames_2x1_v2.png`
- **Target Size:** `256x96 px` (`[0] copper-red bordered cream bag window`, `[1] royal-blue bottom description bar`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 2x1 Bag UI frame strip separated by an exact 2px vertical pure cyan #00FFFF divider line on a solid pure magenta #FF00FF background. Left cell: 9-slice Adventure Bag modal frame with warm copper-red #C85038 double-bevel border, #231F20 outline, corner rivets, and warm cream-ivory #FFFCE0 empty interior. Right cell: 9-slice royal-blue #2878C8 bottom description panel with #231F20 outline and rich blue #2068B8 interior. Zero text, zero icons inside.

### 12. Bag Backpack Pocket States 3x1 (`ui_bag_backpack_3x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_bag_backpack_3x1_v2.png`
- **Target Size:** `192x64 px` (`[0] ITEMS pocket open`, `[1] POKE BALLS pocket open`, `[2] KEY ITEMS pocket open`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 3x1 Adventure Backpack icon strip separated by exact 2px vertical pure cyan #00FFFF divider lines into 3 equal square cells on a solid pure magenta #FF00FF background. Each cell shows the exact same classic red-and-gold pixel-art trainer backpack (#D84838 body, #F0C048 top flap and pockets, #231F20 outline) with subtle visual emphasis on a different pocket across the 3 frames: 1) Main front pocket highlighted, 2) Side ball pouch highlighted, 3) Top flap pocket highlighted. Zero text, zero drop shadows.

### 13. Party Screen Striped Backdrop (`ui_party_bg_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_party_bg_v2.png`
- **Target Size:** `64x64 px` (seamless tileable GBA teal scanline pattern, NO magenta)
- **Prompt:**
  > Crisp 16-bit GBA pixel art seamless 1:1 square UI background texture, full-bleed edge-to-edge with no borders. Classic Pokemon FireRed party menu alternating horizontal scanline stripes in deep sea-teal #288878 and bright aqua-teal #349C8C, strictly flat 2D pixel pattern, zero vignette, zero text, zero icons.

### 14. Party Slot Cards 3x1 (`ui_party_slots_3x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_party_slots_3x1_v2.png`
- **Target Size:** `576x48 px` (`3 x 192x48 px`: `[0] Lead/Selected`, `[1] Normal`, `[2] Fainted`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 3x1 Party Menu creature slot card strip separated by exact 2px vertical pure cyan #00FFFF divider lines into 3 equal wide horizontal bars on a solid pure magenta #FF00FF background. Left cell: selected/lead cyan-blue #48B8E0 bar with bright orange-gold #F08030 highlight outline, Pokeball emblem on the left edge, and empty HP bar trough. Middle cell: normal teal-blue #3090B8 bar with dark navy #183850 border, Pokeball emblem on the left edge, and empty HP bar trough. Right cell: fainted dark plum-red #783848 bar with #231F20 border, greyed Pokeball emblem, and empty HP trough. Zero text, zero creature sprites, zero numbers.

### 15. Party Cancel Pill & Bottom Prompt (`ui_party_widgets_2x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_party_widgets_2x1_v2.png`
- **Target Size:** `192x40 px` (`[0] white rounded prompt frame`, `[1] Pokeball CANCEL pill button`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 2x1 Party UI widget strip separated by an exact 2px vertical pure cyan #00FFFF divider line on a solid pure magenta #FF00FF background. Left cell: clean white #FFFFFF rounded 9-slice dialogue prompt box with #231F20 outline and slate-blue #587098 inner trim, completely empty inside. Right cell: rounded indigo-slate #485888 pill button with #231F20 outline and a mini red-white Pokeball docked on its left end (empty right side for CANCEL label). Zero text, zero drop shadow.

---

## Part D: Trainer Card & Extra Gym Badges (Image 6)

### 16. Trainer Card Frame & Badge Slots (`ui_trainer_card_2x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_trainer_card_2x1_v2.png`
- **Target Size:** `256x128 px` (`[0] cream Trainer Card frame`, `[1] earned/locked badge slot tiles`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 2x1 Trainer Card UI strip separated by an exact 2px vertical pure cyan #00FFFF divider line on a solid pure magenta #FF00FF background. Left cell: cream-ivory #FFFCE0 Trainer Card 9-slice plate with warm terracotta-copper #C86848 double-bevel frame, #231F20 outline, and subtle faint horizontal pinstripe texture inside. Right cell: two small square badge pedestal tiles stacked or side-by-side—top/left glowing gold-cream #FFF2C8 tile with orange border, bottom/right muted grey-beige #ECE8DC recessed tile. Zero text, zero portraits.

### 17. Remaining 4 Campus Gym Badges (`ui_gym_badges_extra_4x1_v2`)
- **Drop Path:** `assets/raw_hud_v2/ui_gym_badges_extra_4x1_v2.png`
- **Target Size:** `96x24 px` (`4 x 24x24 px`: `Stone`, `Gale`, `Frost`, `Apex`)
- **Prompt:**
  > Crisp 16-bit GBA pixel art 4x1 Gym Badge collectible strip separated by exact 2px vertical pure cyan #00FFFF divider lines into 4 equal square cells on a solid pure magenta #FF00FF background. Four gleaming metallic gemstone pixel-art badges from left to right: 1) Faceted grey-silver Stone shield badge, 2) Teal-white diamond Gale wing prism badge, 3) Icy sky-blue 6-point Frost snowflake badge, 4) Royal gold-and-violet winged Apex crown badge. Sharp #231F20 dark outlines, crisp pixel highlights, zero text, zero drop shadows.

---

## Planned Wiring Once You Drop These Elements Back
1. **Ingest Script (`scripts/ingest_hud_v2.py`):** Automatically removes `#FF00FF` magenta backgrounds, splits `#00FFFF` dividers, slices 9-slice panels cleanly, and outputs to `client/public/assets/ui/v2/`.
2. **Bag → Party Item-Use Flow (`client/src/gameHud.ts`):**
   - Clicking **BAG** (in either **Overworld** or **Battle**) opens the full **Adventure Bag** interface with pocket tabs (`ITEMS`, `POKé BALLS`, `KEY ITEMS`) and item descriptions.
   - Selecting a **Capture Ball** in Battle throws it directly; selecting a **Healing/Status/Revive Item** (`Potion`, `Soda Pop`, `Full Restore`, `Revive`) in either Overworld or Battle opens the **Party Selection** screen (`Choose a POKéMON.`) so you can tap any party member to apply it, then returns cleanly to the Bag (Overworld) or advances the enemy counter-turn (Battle).
3. **Full Visual Reskin (`client/src/style.css` + `gameHud.ts` + `main.ts`):** Swap every stage (`1–11`) to use the new pixel-art frames, wooden toasts, striped battle/party backdrops, split Fight move/PP box, and Trainer Card.
