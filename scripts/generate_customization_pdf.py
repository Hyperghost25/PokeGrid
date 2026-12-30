"""Generate assets/CHARACTER_CUSTOMIZATION_SPRITE_REQUESTS.pdf for paired Terraria-style Card + 4x4 Walk layers."""

from __future__ import annotations

from pathlib import Path
import textwrap

import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import FancyBboxPatch, Rectangle
import numpy as np
from PIL import Image, ImageDraw


ROOT = Path("/home/hyperghost/PokeGrid")
OUT_PDF = ROOT / "assets" / "CHARACTER_CUSTOMIZATION_SPRITE_REQUESTS.pdf"

REF_WALK = ROOT / "client/public/assets/char_player_walk_sheet.png"
REF_ACE = ROOT / "client/public/assets/ui/v2/trainer_portrait_ace.png"
REF_TRAIL = ROOT / "client/public/assets/ui/v2/trainer_portrait_trailblazer.png"
REF_RANGER = ROOT / "client/public/assets/ui/v2/trainer_portrait_ranger.png"
REF_SCI = ROOT / "client/public/assets/ui/trainers/scientist_front.png"
REF_COOL = ROOT / "client/public/assets/ui/trainers/cooltrainer_m_front.png"
REF_CAMPER = ROOT / "client/public/assets/ui/trainers/camper_front.png"
REF_STUDIO = Path(
    "/home/hyperghost/.gemini/antigravity/brain/40fba163-dc4c-4b52-922c-97834a718815/browser_evidence/2ee26b48-edab-4b3e-ac38-137b69c1932b/final_step_217.png"
)


def _load_rgba(path: Path) -> Image.Image | None:
    if not path.exists():
        return None
    return Image.open(path).convert("RGBA")


def _make_card_anchor_diagram() -> Image.Image | None:
    base = _load_rgba(REF_ACE)
    if base is None:
        return None
    scale = 2
    im = base.resize((base.width * scale, base.height * scale), Image.Resampling.NEAREST)
    bg = Image.new("RGBA", im.size, (248, 250, 252, 255))
    d_bg = ImageDraw.Draw(bg)
    # Draw subtle 16px blueprint grid
    for x in range(0, bg.width, 32):
        d_bg.line([(x, 0), (x, bg.height)], fill=(203, 213, 225, 255), width=1)
    for y in range(0, bg.height, 32):
        d_bg.line([(0, y), (bg.width, y)], fill=(203, 213, 225, 255), width=1)
    bg.alpha_composite(im)
    d = ImageDraw.Draw(bg)
    # Anchor boxes & crosshairs (scaled 2x of 160x224 -> 320x448)
    cx = bg.width // 2
    d.line([(cx, 0), (cx, bg.height)], fill=(2, 132, 199, 180), width=2)
    # Hat/Headgear snap box
    d.rectangle([cx - 64, 14, cx + 64, 98], outline=(234, 179, 8, 255), width=3)
    # Head / Hair snap box
    d.rectangle([cx - 56, 36, cx + 56, 124], outline=(239, 68, 68, 255), width=3)
    # Torso / Jacket zone
    d.rectangle([cx - 78, 126, cx + 78, 260], outline=(34, 197, 94, 255), width=2)
    # Baseline
    d.line([(16, bg.height - 12), (bg.width - 16, bg.height - 12)], fill=(30, 41, 59, 255), width=3)
    return bg


def _make_walk_anchor_diagram() -> Image.Image | None:
    base = _load_rgba(REF_WALK)
    if base is None:
        return None
    scale = 3
    im = base.resize((base.width * scale, base.height * scale), Image.Resampling.NEAREST)
    bg = Image.new("RGBA", im.size, (248, 250, 252, 255))
    bg.alpha_composite(im)
    d = ImageDraw.Draw(bg)
    cell = 32 * scale
    for r in range(4):
        for c in range(4):
            x0, y0 = c * cell, r * cell
            d.rectangle([x0, y0, x0 + cell - 1, y0 + cell - 1], outline=(56, 189, 248, 220), width=2)
            # Head / Hat snap box inside each 32x32 frame (y=1..14 -> *3)
            d.rectangle([x0 + 18, y0 + 3, x0 + cell - 18, y0 + 42], outline=(239, 68, 68, 220), width=2)
    return bg


def _draw_header(ax, title: str, subtitle: str) -> None:
    ax.add_patch(Rectangle((0.0, 0.905), 1.0, 0.095, facecolor="#0f172a", edgecolor="none"))
    ax.text(0.05, 0.962, title, fontsize=13.5, fontweight="bold", color="#f8fafc", va="center")
    ax.text(0.05, 0.924, subtitle, fontsize=8.0, color="#7dd3fc", va="center")


def _draw_prompt_box(ax, y_bottom: float, height: float, label: str, prompt_text: str) -> None:
    ax.add_patch(
        FancyBboxPatch(
            (0.05, y_bottom),
            0.90,
            height,
            boxstyle="round,pad=0.008,rounding_size=0.012",
            facecolor="#0f172a",
            edgecolor="#38bdf8",
            linewidth=1.3,
        )
    )
    ax.text(0.068, y_bottom + height - 0.022, label, fontsize=8.6, fontweight="bold", color="#38bdf8")
    wrapped = "\n".join(textwrap.wrap(prompt_text, width=92))
    ax.text(
        0.068,
        y_bottom + height - 0.044,
        wrapped,
        fontsize=8.2,
        color="#f8fafc",
        va="top",
        family="monospace",
        linespacing=1.35,
    )


def _page1_cover(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _draw_header(
        ax,
        "PokéGrid — Terraria-Style Character & Sprite Customization Spec",
        "Paired Layered Baker Blueprint: Non-Color-Specific Base Bodies + Hair + Everyday & Funny Hats (Card + 4x4 Walk)",
    )

    # Architecture box
    ax.add_patch(
        FancyBboxPatch(
            (0.05, 0.695),
            0.90,
            0.18,
            boxstyle="round,pad=0.01,rounding_size=0.014",
            facecolor="#f1f5f9",
            edgecolor="#94a3b8",
            linewidth=1.2,
        )
    )
    ax.text(0.068, 0.855, "1. UNIFIED LAYERED COMPOSITOR ARCHITECTURE (spriteBaker.ts)", fontsize=9.8, fontweight="bold", color="#0f172a")
    arch_lines = [
        "Z-Order Stack (drawn identically for BOTH Card Portrait & 4x4 Overworld Walk Sprite):",
        "   Layer 1 [Base + Outfit] (Bald, Hatless, Reserved Key Colors)  -->  recolored to Skin + Jacket + Pants + Backpack ramps",
        "   Layer 2 [Hair Overlay] (Neutral 3-Tone Grayscale, No Face)     -->  recolored to Hair ColorRamp",
        "   Layer 3 [Headgear Overlay] (Neutral 3-Tone Grayscale or Accent)-->  recolored to Headgear ColorRamp (or 'none' skips Layer 3)",
        "   Outputs synced in lockstep:  bakedCardCanvas (160x224 Portrait)  +  bakedWalkCanvas (128x128 4x4 Directional Walk)",
    ]
    yy = 0.828
    for line in arch_lines:
        ax.text(0.068, yy, line, fontsize=7.9, color="#1e293b", va="top")
        yy -= 0.024

    # Live Studio reference + 3 existing silhouettes
    ax.text(0.05, 0.665, "CURRENT CODE FOUNDATION & 3 BUILT ARCHETYPE SILHOUETTES", fontsize=9.2, fontweight="bold", color="#0f172a")
    previews = [
        ("Live Synced Locker (Built)", REF_STUDIO, (0.05, 0.435, 0.30, 0.215)),
        ("1. Ace Explorer", REF_ACE, (0.37, 0.435, 0.18, 0.215)),
        ("2. Trailblazer", REF_TRAIL, (0.57, 0.435, 0.18, 0.215)),
        ("3. Field Ranger", REF_RANGER, (0.77, 0.435, 0.18, 0.215)),
    ]
    for cap, path, box in previews:
        bx, by, bw, bh = box
        ax.add_patch(Rectangle((bx, by), bw, bh, facecolor="#ffffff", edgecolor="#cbd5e1", linewidth=1))
        im = _load_rgba(path)
        if im is not None:
            iax = fig.add_axes([bx + 0.008, by + 0.026, bw - 0.016, bh - 0.036])
            iax.imshow(im, interpolation="nearest")
            iax.axis("off")
        ax.text(bx + bw / 2, by + 0.012, cap, fontsize=7.6, fontweight="bold", color="#0f172a", ha="center", va="center")

    # Reserved Palette Key Table
    ax.text(0.05, 0.402, "2. STRICT COLOR-KEYING RULES (MAKE SHEETS NON-COLOR-SPECIFIC)", fontsize=9.5, fontweight="bold", color="#0f172a")
    swatches = [
        ("#231F20", "Locked Outline", "Never recolored. Crisp 1-2px dark ink border on all parts.", "#f8fafc"),
        ("#FF4040", "Reserved RED Key", "Jacket / Vest / Upper Outfit in Layer 1 Base Body sheets.", "#ffffff"),
        ("#3B82F6", "Reserved BLUE Key", "Pants / Shorts / Boots in Layer 1 Base Body sheets.", "#ffffff"),
        ("#22C55E", "Reserved GREEN Key", "Backpack / Straps / Bag in Layer 1 Base Body sheets.", "#ffffff"),
        ("#FBD2B4", "Warm PEACH Key", "Skin (Face, Neck, Hands, Legs) in Layer 1 Base Body sheets.", "#0f172a"),
        ("#94A3B8", "3-Tone GRAYSCALE", "Mandatory for ALL Hair (Layer 2) & Headgear (Layer 3) overlays.", "#0f172a"),
    ]
    sy = 0.36
    for hex_c, title, desc, fg in swatches:
        ax.add_patch(FancyBboxPatch((0.05, sy), 0.24, 0.030, boxstyle="round,pad=0.003,rounding_size=0.006", facecolor=hex_c, edgecolor="#231f20", linewidth=1))
        ax.text(0.17, sy + 0.015, f"{title} ({hex_c})", fontsize=6.6, fontweight="bold", color=fg, ha="center", va="center")
        ax.text(0.305, sy + 0.015, desc, fontsize=7.8, color="#334155", va="center")
        sy -= 0.038

    # Contents roadmap
    ax.add_patch(Rectangle((0.05, 0.04), 0.90, 0.095, facecolor="#eff6ff", edgecolor="#93c5fd", linewidth=1))
    ax.text(0.068, 0.118, "PDF ROADMAP (PAGES 2 - 8)", fontsize=8.8, fontweight="bold", color="#1e40af")
    ax.text(
        0.068,
        0.098,
        "Pg 2: Anchor Blueprint  |  Pg 3: Core 3 Archetypes (Bald/Hatless)  |  Pg 4: Bonus 3 Archetypes (+Skater, Scholar, Hiker)\n"
        "Pg 5: Hair Overlays Pair  |  Pg 6: Classic Hats Pair  |  Pg 7: Funny Hats (Cone, TopHat, Banana...)  |  Pg 8: Drop Paths & QA",
        fontsize=7.2,
        color="#1e293b",
        va="top",
        linespacing=1.45,
    )

    pdf.savefig(fig)
    plt.close(fig)


def _page2_anchors(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _draw_header(
        ax,
        "BLUEPRINT: Card Portrait & 4x4 Walk Anchor Alignment",
        "All Base Bodies, Hairstyles, and Hats MUST snap to these shared pixel anchors with zero per-item offsets",
    )

    card_diag = _make_card_anchor_diagram()
    walk_diag = _make_walk_anchor_diagram()

    # Left: Card anchor diagram
    ax.text(0.05, 0.87, "A. CARD ANCHOR (160x224 Frame)", fontsize=9.0, fontweight="bold", color="#0f172a")
    ax.add_patch(Rectangle((0.05, 0.37), 0.42, 0.485, facecolor="#ffffff", edgecolor="#94a3b8", linewidth=1.2))
    if card_diag is not None:
        iax = fig.add_axes([0.07, 0.39, 0.38, 0.45])
        iax.imshow(card_diag, interpolation="nearest")
        iax.axis("off")

    # Right: Walk sheet anchor diagram
    ax.text(0.51, 0.87, "B. WALK GRID (128x128 = 4x4 of 32x32)", fontsize=9.0, fontweight="bold", color="#0f172a")
    ax.add_patch(Rectangle((0.51, 0.43), 0.44, 0.425, facecolor="#ffffff", edgecolor="#94a3b8", linewidth=1.2))
    if walk_diag is not None:
        iax = fig.add_axes([0.53, 0.45, 0.40, 0.39])
        iax.imshow(walk_diag, interpolation="nearest")
        iax.axis("off")

    ax.text(0.51, 0.395, "Row 0: DOWN  |  Row 1: UP  |  Row 2: LEFT  |  Row 3: RIGHT\nCols 0..3: Idle -> Step A -> Idle -> Step B", fontsize=8.0, color="#1e293b", fontweight="bold")

    # Color Legend for anchor boxes
    ax.add_patch(FancyBboxPatch((0.05, 0.13), 0.90, 0.21, boxstyle="round,pad=0.008,rounding_size=0.012", facecolor="#f8fafc", edgecolor="#cbd5e1", linewidth=1))
    ax.text(0.068, 0.320, "HOW OVERLAY ANCHORING WORKS IN SPRITEBAKER.TS", fontsize=9.2, fontweight="bold", color="#0f172a")
    rules = [
        "1. Yellow Box (Card Top / Walk Crown): Headgear sits cleanly in the top crown zone across all skull shapes.",
        "   For taller funny hats (Cone Head, Top Hat, Banana), keep extra vertical headroom inside the top cell padding!",
        "2. Red Box (Head Center): Hair PNGs align on centerline (x=80 Card, x=16 in 32x32 cell) without covering eyes.",
        "3. Green Box (Torso/Outfit): Bald/Hatless Bases share identical shoulder width & foot baseline (y=218 on Card).",
        "4. Gemini Cell Padding: Keep ~18% sky margin above heads so tall hats never touch the #00FFFF cell borders.",
    ]
    ry = 0.292
    for r in rules:
        ax.text(0.068, ry, r, fontsize=7.6, color="#334155", va="top")
        ry -= 0.028

    pdf.savefig(fig)
    plt.close(fig)


def _page_archetypes(
    pdf: PdfPages,
    page_title: str,
    subtitle: str,
    refs: list[tuple[str, Path]],
    role_desc: str,
    card_prompt_label: str,
    card_prompt: str,
    walk_prompt_label: str,
    walk_prompt: str,
) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _draw_header(ax, page_title, subtitle)

    ax.text(0.05, 0.878, "VISUAL PROPORTION & SILHOUETTE REFERENCES (Generate Bald/Hatless Key-Colored Versions)", fontsize=8.8, fontweight="bold", color="#334155")
    rw = min(0.27, 0.86 / max(1, len(refs)))
    for i, (lbl, pth) in enumerate(refs):
        rx = 0.05 + i * (rw + 0.025)
        ax.add_patch(Rectangle((rx, 0.655), rw, 0.21, facecolor="#ffffff", edgecolor="#cbd5e1", linewidth=1))
        im = _load_rgba(pth)
        if im is not None:
            iax = fig.add_axes([rx + 0.008, 0.682, rw - 0.016, 0.172])
            iax.imshow(im, interpolation="nearest")
            iax.axis("off")
        ax.text(rx + rw / 2, 0.668, lbl, fontsize=7.5, fontweight="bold", color="#0f172a", ha="center", va="center")

    ax.add_patch(FancyBboxPatch((0.05, 0.565), 0.90, 0.072, boxstyle="round,pad=0.006,rounding_size=0.01", facecolor="#eff6ff", edgecolor="#bfdbfe", linewidth=1))
    ax.text(0.068, 0.622, "ARCHITECTURAL SPEC:", fontsize=8.4, fontweight="bold", color="#1e40af")
    ax.text(0.068, 0.602, "\n".join(textwrap.wrap(role_desc, width=96)), fontsize=8.0, color="#1e293b", va="top")

    _draw_prompt_box(ax, 0.315, 0.23, card_prompt_label, card_prompt)
    _draw_prompt_box(ax, 0.055, 0.24, walk_prompt_label, walk_prompt)

    pdf.savefig(fig)
    plt.close(fig)


def _page_funny_hats(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _draw_header(
        ax,
        "ASSET PACK #5: Funny & Novelty Hats (Cone Head, Top Hat, Banana...)",
        "Card Overlay Sheet (4x2 Grid) + Paired 4-Direction Walk Hat Overlays — All Isolated Headgear Layers",
    )

    ax.add_patch(FancyBboxPatch((0.05, 0.72), 0.90, 0.16, boxstyle="round,pad=0.008,rounding_size=0.012", facecolor="#fef9c3", edgecolor="#eab308", linewidth=1.2))
    ax.text(0.068, 0.86, "FUNNY HEADGEAR LINEUP (8 SLOTS IN 4x2 GRID — ZERO FACES, ZERO BODIES!)", fontsize=9.2, fontweight="bold", color="#854d0e")
    hats = [
        "[1] CONE HEAD: Tall traffic cone perched squarely on head",
        "[2] TOP HAT: Classic tall dapper top hat with ribbon band",
        "[3] BANANA HAT: Peeled bent yellow banana balanced as a crown",
        "[4] ROYAL CROWN: Chunky 3-point pixel king crown with front gem",
        "[5] PROPELLER CAP: Playful beanie with tiny top spinner blade",
        "[6] MAGIKARP HOOD: Goofy open-mouth fish beanie worn over skull",
        "[7] FROG BUCKET HAT: Cute derpy frog-eyes hat sitting above brim",
        "[8] TIN FOIL / ANTENNA: Retro sci-fi crumpled foil cone w/ spring orb",
    ]
    hy = 0.834
    for idx, line in enumerate(hats):
        col_x = 0.068 if idx < 4 else 0.515
        row_y = hy - (idx % 4) * 0.025
        ax.text(col_x, row_y, line, fontsize=7.5, color="#422006", va="top")

    ax.text(
        0.05,
        0.695,
        "Drop Path: assets/raw_hud_v2/custom_hats_funny_card_4x2.png & custom_hats_funny_walk_4x4.png\n"
        "Palette Rule: Use 3-tone NEUTRAL GRAYSCALE (#E0E0E0/#9E9E9E/#616161) to dye hats dynamically,\n"
        "or keep bright comic colors (orange Cone, yellow Banana) for fixed novelty hats.",
        fontsize=7.5,
        color="#334155",
        va="top",
        linespacing=1.35,
    )

    _draw_prompt_box(
        ax,
        0.37,
        0.255,
        "A. CARD OVERLAYS PROMPT (custom_hats_funny_card_4x2.png — Full-Body Hat Align)",
        "2D pixel art Pokemon trainer headgear overlay icons in a 4x2 grid (4 columns x 2 rows) separated by thin #00FFFF "
        "cyan lines on solid flat #FF00FF magenta background. Crisp #231F20 dark pixel outlines, drawn ONLY as isolated hats hovering "
        "slightly above the upper center of each cell (consistent scale matching anime trainer bust head, ZERO heads, ZERO faces, "
        "ZERO necks): Top row: [1] orange/white traffic cone hat ('cone head'), [2] tall classy black/gray top hat with band, [3] bright "
        "peeled yellow banana balancing on top of a small cap rim, [4] golden royal crown. Bottom row: [5] colorful beanie with tiny top "
        "propeller, [6] goofy red Magikarp fish-shaped knit cap, [7] cute wide-eyed frog plush hat, [8] crinkled silver tin-foil UFO "
        "hat with tiny antenna orb. Sharp pixel art, no text.",
    )

    _draw_prompt_box(
        ax,
        0.08,
        0.265,
        "B. OVERWORLD 4x4 WALK HAT PROMPT (Generate per Funny Hat, e.g. walk_hat_cone_4x4.png)",
        "2D pixel art chibi Pokemon Gen-4 DS overworld hat sprite sheet in a 4x4 grid (4 columns walk cycle x 4 rows directions: "
        "Row 1 front-facing DOWN, Row 2 back-facing UP, Row 3 side LEFT, Row 4 side RIGHT), thin #00FFFF cyan grid dividers on solid "
        "flat #FF00FF magenta background. Draw ONLY the isolated [TRAFFIC CONE HAT / TOP HAT / BANANA HAT] anchored near the upper half "
        "of each 32x32 cell with a slight 1px step bounce in cols 2 & 4, matching a small top-down chibi head width (~16px wide), crisp "
        "#231F20 dark pixel outline, ZERO face, ZERO body, ZERO hair, ZERO text.",
    )

    pdf.savefig(fig)
    plt.close(fig)


def _page8_checklist(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _draw_header(
        ax,
        "DROP PATHS, DIRECTORY MAP & AUTO-BAKE QA CHECKLIST",
        "Everything needed so your generated master sheets slice cleanly into SpriteBaker with zero manual alignment",
    )

    rows = [
        ("Core Base Card 3x1 (Ace/Trail/Ranger)", "assets/raw_hud_v2/layers/custom_base_core_card_3x1.png", "Bald/Hatless, Red/Blue/Green/Skin keys"),
        ("Core Base Walk 4x4 (per archetype)", "assets/raw_hud_v2/layers/walk_base_<archetype>_4x4.png", "128x128 (4x4 32px), Bald/Hatless"),
        ("Bonus Base Card 3x1 (Skater/Scholar/Hiker)", "assets/raw_hud_v2/layers/custom_base_bonus_card_3x1.png", "Bald/Hatless, Red/Blue/Green/Skin keys"),
        ("Bonus Base Walk 4x4 (per archetype)", "assets/raw_hud_v2/layers/walk_base_<archetype>_4x4.png", "Matches exact walk anchor box"),
        ("Hair Overlays Card 4x1", "assets/raw_hud_v2/layers/custom_hair_card_4x1.png", "3-tone grayscale, no face"),
        ("Hair Overlays Walk 4x4 (per hair)", "assets/raw_hud_v2/layers/walk_hair_<hairId>_4x4.png", "3-tone grayscale, 4 dirs"),
        ("Standard Hats Card 4x1", "assets/raw_hud_v2/layers/custom_hats_std_card_4x1.png", "Cap, Beanie, Safari, Visor"),
        ("Funny Hats Card 4x2", "assets/raw_hud_v2/layers/custom_hats_fun_card_4x2.png", "Cone, TopHat, Banana, Crown, Prop..."),
        ("Hat Overlays Walk 4x4 (per hat)", "assets/raw_hud_v2/layers/walk_hat_<headgearId>_4x4.png", "4 dirs matching 32x32 top box"),
    ]

    ax.text(0.05, 0.878, "LAYER DROP LOCATIONS & SPECS", fontsize=9.6, fontweight="bold", color="#0f172a")
    yy = 0.824
    for name, path, note in rows:
        ax.add_patch(FancyBboxPatch((0.05, yy), 0.90, 0.044, boxstyle="round,pad=0.003,rounding_size=0.006", facecolor="#f8fafc", edgecolor="#e2e8f0", linewidth=0.9))
        ax.text(0.065, yy + 0.028, name, fontsize=7.9, fontweight="bold", color="#0f172a")
        ax.text(0.065, yy + 0.011, path, fontsize=7.1, family="monospace", color="#0284c7")
        ax.text(0.935, yy + 0.020, note, fontsize=7.4, color="#475569", ha="right", va="center")
        yy -= 0.052

    ax.add_patch(FancyBboxPatch((0.05, 0.07), 0.90, 0.275, boxstyle="round,pad=0.01,rounding_size=0.014", facecolor="#f0fdf4", edgecolor="#86efac", linewidth=1.2))
    ax.text(0.068, 0.322, "FINAL PASS / FAIL QA CHECKLIST BEFORE UPLOADING GENERATED SHEETS", fontsize=9.2, fontweight="bold", color="#14532d")
    checks = [
        "[ ] Background is 100% flat #FF00FF magenta (no sky, no room shadows, no checkerboard).",
        "[ ] Multi-panel sheets use thin #00FFFF cyan divider lines cleanly separating every cell.",
        "[ ] NO characters wear hair or hats on 'Layer 1 Base' sheets; NO faces appear inside 'Hair'/'Hat' sheets.",
        "[ ] Outlines stay solid dark ink (#231F20) so spriteBaker.ts locks crisp edges while recoloring.",
        "[ ] Tall novelty hats (Cone Head, Top Hat, Banana) leave ~18% top padding inside cells so tips fit.",
        "[ ] On Layer 1 Bases: Keep Jackets PURE RED (#FF4040), Pants PURE BLUE (#3B82F6), Packs PURE GREEN (#22C55E).",
    ]
    cy = 0.290
    for chk in checks:
        ax.text(0.068, cy, chk, fontsize=7.4, color="#166534", va="top")
        cy -= 0.032

    pdf.savefig(fig)
    plt.close(fig)


def main() -> None:
    OUT_PDF.parent.mkdir(parents=True, exist_ok=True)
    with PdfPages(OUT_PDF) as pdf:
        _page1_cover(pdf)
        _page2_anchors(pdf)

        # Page 3: Core 3 Archetypes (Bald / Hatless)
        _page_archetypes(
            pdf,
            "ASSET PACK #1: Core Base Bodies (Ace · Trailblazer · Ranger)",
            "Bald & Hatless Base + Outfit Layer — Reserved Color-Keyed (Card 3x1 + Walk 4x4)",
            [
                ("1. Ace (Outfit Ref)", REF_ACE),
                ("2. Trailblazer (Outfit Ref)", REF_TRAIL),
                ("3. Field Ranger (Outfit Ref)", REF_RANGER),
            ],
            "All 3 core archetypes share identical feet baseline (y=218) and center head anchor (x=80, y=42), drawn completely BALD & HATLESS so any Hair + Funny Hat snaps right on top.",
            "A. CORE BASE CARD 3x1 PROMPT (custom_base_core_card_3x1.png)",
            "2D pixel art Pokemon trainer paper-doll base body sheets, 3 evenly spaced horizontal columns separated by thin #00FFFF "
            "cyan lines on solid flat #FF00FF magenta background. CRITICAL RULE: ALL 3 characters MUST be COMPLETELY BALD AND HATLESS "
            "(smooth bare skull head, zero hair, zero cap, zero eyebrows overlapping hair) in the EXACT SAME standing front pose, height, "
            "and head position so modular hats & hair snap onto all 3 cleanly! Use strictly NON-COLOR-SPECIFIC KEY COLORS (#231F20 dark "
            "outline, warm peach skin, pure RED jacket/vest, pure BLUE pants/shorts, pure GREEN backpack): [1] Ace tech jacket & cargo "
            "pants, [2] Trailblazer zip hoodie & sporty shorts/leggings, [3] Ranger utility pocket vest & field pack. Crisp pixel art, no text.",
            "B. CORE BASE WALK 4x4 PROMPT (Generate 4x4 Directional Walk per Archetype)",
            "2D pixel art chibi Pokemon Gen-4 DS overworld base sprite sheet in a 4x4 grid (4 columns idle/stepL/idle/stepR x 4 rows "
            "DOWN/UP/LEFT/RIGHT), thin #00FFFF cyan grid dividers on solid flat #FF00FF magenta background. Draw a COMPLETELY BALD AND HATLESS "
            "chibi trainer (smooth bare head, zero hair, zero hat) wearing [ACE JACKET / TRAILBLAZER HOODIE / RANGER VEST] using strictly "
            "RESERVED KEY COLORS (#231F20 outline, peach skin, pure RED jacket, pure BLUE pants, pure GREEN backpack). Crisp 32x32 pixel proportions.",
        )

        # Page 4: Expanded Bonus Archetypes (+3 New Silhouettes)
        _page_archetypes(
            pdf,
            "ASSET PACK #2: Bonus Archetypes (Street Skater · Scholar · Hiker)",
            "3 Extra Bald & Hatless Silhouettes Expanding Customization Diversity (Card 3x1 + Walk 4x4)",
            [
                ("4. Street Cool Style Ref", REF_COOL),
                ("5. Scholar / Lab Style Ref", REF_SCI),
                ("6. Hiker / Camper Style Ref", REF_CAMPER),
            ],
            "Expands PokéGrid from 3 archetypes to 6 distinct silhouettes using identical foot/head anchors and reserved Red/Blue/Green/Skin key colors.",
            "A. BONUS BASE CARD 3x1 PROMPT (custom_base_bonus_card_3x1.png)",
            "2D pixel art Pokemon trainer paper-doll base body sheets, 3 evenly spaced horizontal columns separated by thin #00FFFF cyan "
            "lines on solid flat #FF00FF magenta background. CRITICAL: ALL 3 characters MUST be COMPLETELY BALD AND HATLESS in matching height "
            "& head anchor to Pack #1, with crisp #231F20 outlines and RESERVED KEY COLORS (peach skin, pure RED outer top/coat, pure BLUE "
            "lower pants/shorts, pure GREEN bag/pack): [1] Street Skater in oversized open pullover & joggers, [2] Campus Scholar in tailored "
            "lab-coat over sweater & slacks with satchel, [3] Mountain Camper in puffy puffer-vest & shorts with tall expedition pack. No text.",
            "B. BONUS ARCHETYPE WALK 4x4 PROMPT (walk_base_skater/scholar/camper_4x4.png)",
            "2D pixel art chibi Pokemon Gen-4 DS overworld sprite sheet in a 4x4 grid (DOWN/UP/LEFT/RIGHT rows, 4 walk frames per row), thin "
            "#00FFFF cyan dividers on #FF00FF background. Draw the matching BALD & HATLESS trainer ([SKATER PULLOVER / SCHOLAR COAT / CAMPER "
            "PUFFER & BIG PACK]) in reserved key colors (peach skin, pure RED top, pure BLUE pants, pure GREEN backpack). Crisp #231F20 outlines.",
        )

        # Page 5: Hair Overlays
        _page_archetypes(
            pdf,
            "ASSET PACK #3: Modular Hair Overlays (3-Tone Grayscale Pair)",
            "Isolated Haircuts That Snap Onto Any Bald Archetype — Neutral Grayscale for Live Color Ramps",
            [
                ("Walk Head Anchor Ref", REF_WALK),
                ("Card Head Anchor Ref", REF_ACE),
            ],
            "Author in 3-tone NEUTRAL GRAYSCALE (#E0E0E0 highlight, #9E9E9E mid, #616161 shadow + #231F20 ink outline). NO face, NO skin, NO ears—only hair!",
            "A. HAIR CARD OVERLAY 4x1 PROMPT (custom_hair_card_4x1.png)",
            "2D pixel art modular character hairstyle paper-doll overlays in a 4x1 horizontal strip separated by thin #00FFFF cyan lines on "
            "solid flat #FF00FF magenta background. Draw ONLY isolated wigs/hairstyles floating cleanly at head height with ZERO face, ZERO skin, "
            "ZERO eyes, ZERO neck. Use strictly 3-tone NEUTRAL GRAYSCALE shading (#E0E0E0 highlight, #9E9E9E mid, #616161 shadow) plus crisp "
            "#231F20 dark pixel outline (completely colorless gray so code recolors cleanly): [1] spiky anime hair, [2] sleek side-part bob, "
            "[3] long wavy shoulder-length hair, [4] high tied ponytail. Sharp pixel edges, no text.",
            "B. HAIR WALK OVERLAY 4x4 PROMPT (Generate 4x4 Directions per Hairstyle)",
            "2D pixel art chibi Pokemon overworld hairstyle overlay sheet in a 4x4 grid (Rows: DOWN, UP, LEFT, RIGHT; Cols: 4 walk bob frames) "
            "with thin #00FFFF cyan dividers on solid #FF00FF magenta background. Draw ONLY the isolated chibi-scale [SPIKY / BOB / WAVY / PONYTAIL] "
            "hairpiece aligned in the upper half of each cell (ZERO face, ZERO skin, ZERO body), shaded strictly in 3-tone NEUTRAL GRAYSCALE + "
            "#231F20 outline. Notice Row 2 (UP) must show full back-of-head hair coverage cleanly!",
        )

        # Page 6: Classic Headgear
        _page_archetypes(
            pdf,
            "ASSET PACK #4: Everyday Headgear Pair (Cap · Beanie · Safari · Visor)",
            "3-Tone Neutral Grayscale Hat Overlays — Card 4x1 + Paired 4x4 Walk Overlays",
            [
                ("Cap Proportion Ref", REF_ACE),
                ("Safari Hat Proportion Ref", REF_TRAIL),
                ("Goggle Cap Ref", REF_RANGER),
            ],
            "All 4 standard hats share neutral grayscale shading so players can dye any hat to League Red, Azure, Viridian, Violet, Volt Gold, or Charcoal.",
            "A. STANDARD HATS CARD 4x1 PROMPT (custom_hats_std_card_4x1.png)",
            "2D pixel art modular trainer hat overlays in a 4x1 horizontal strip separated by thin #00FFFF cyan vertical lines on solid flat "
            "#FF00FF magenta background. Draw ONLY isolated headgear floating at upper-center crown position (ZERO head, ZERO hair, ZERO face), "
            "shaded strictly in 3-tone NEUTRAL GRAYSCALE (#E0E0E0/#9E9E9E/#616161) + crisp #231F20 ink outline: [1] curved-brim Pokemon trainer "
            "cap with front emblem patch, [2] cozy folded knit beanie, [3] wide-brim explorer safari hat, [4] sleek futuristic goggle visor headband.",
            "B. STANDARD HATS WALK 4x4 PROMPT (walk_hat_cap/beanie/beret/visor_4x4.png)",
            "2D pixel art chibi Pokemon overworld hat sprite sheet in a 4x4 grid (Rows: DOWN, UP, LEFT, RIGHT; Cols: 4 walk bob frames) with thin "
            "#00FFFF cyan grid dividers on solid #FF00FF magenta background. Draw ONLY the isolated [CAP / BEANIE / SAFARI HAT / VISOR] sized to sit "
            "cleanly atop a 16px-wide chibi skull near the top of each 32x32 cell, shaded strictly in 3-tone NEUTRAL GRAYSCALE + #231F20 outline. "
            "Row 2 (UP) shows the back clasp/seam, Rows 3 & 4 show crisp left/right brim silhouettes.",
        )

        # Page 7: Funny Hats
        _page_funny_hats(pdf)

        # Page 8: Paths & QA
        _page8_checklist(pdf)

    print(f"Generated {OUT_PDF} ({OUT_PDF.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
