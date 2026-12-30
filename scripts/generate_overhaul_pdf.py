"""Generate assets/CHARACTER_OVERHAUL_ARCHITECTURE.pdf with visual diagnosis, game-dev research, and clean v3 prompts."""

from __future__ import annotations

from pathlib import Path
import textwrap

import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import FancyBboxPatch, Rectangle
from PIL import Image


ROOT = Path("/home/hyperghost/PokeGrid")
OUT_PDF = ROOT / "assets" / "CHARACTER_OVERHAUL_ARCHITECTURE.pdf"

SHOT_OVERWORLD = Path(
    "/home/hyperghost/.gemini/antigravity/brain/40fba163-dc4c-4b52-922c-97834a718815/browser_evidence/2ee26b48-edab-4b3e-ac38-137b69c1932b/final_step_255.png"
)
SHOT_BAD_RECOLOR = Path(
    "/home/hyperghost/.gemini/antigravity/brain/40fba163-dc4c-4b52-922c-97834a718815/browser_evidence/2ee26b48-edab-4b3e-ac38-137b69c1932b/final_step_249.png"
)
GOOD_ACE_CARD = ROOT / "client/public/assets/ui/v2/trainer_portrait_ace.png"
GOOD_TRAIL_CARD = ROOT / "client/public/assets/ui/v2/trainer_portrait_trailblazer.png"
GOOD_RANGER_CARD = ROOT / "client/public/assets/ui/v2/trainer_portrait_ranger.png"
BAD_BALD_PREVIEW = ROOT / "assets/custom_layers_combo_preview.png"
BAD_WALK_PREVIEW = ROOT / "assets/walk_layers_combo_preview.png"


def _load_rgba(path: Path) -> Image.Image | None:
    if not path.exists():
        return None
    return Image.open(path).convert("RGBA")


def _header(ax, title: str, subtitle: str) -> None:
    ax.add_patch(Rectangle((0.0, 0.905), 1.0, 0.095, facecolor="#0f172a", edgecolor="none"))
    ax.text(0.05, 0.962, title, fontsize=12.2, fontweight="bold", color="#f8fafc", va="center")
    ax.text(0.05, 0.924, subtitle, fontsize=7.6, color="#7dd3fc", va="center")


def _prompt_box(ax, yb: float, h: float, title: str, text: str) -> None:
    ax.add_patch(
        FancyBboxPatch(
            (0.05, yb),
            0.90,
            h,
            boxstyle="round,pad=0.008,rounding_size=0.012",
            facecolor="#0f172a",
            edgecolor="#38bdf8",
            linewidth=1.3,
        )
    )
    ax.text(0.068, yb + h - 0.022, title, fontsize=8.6, fontweight="bold", color="#38bdf8")
    wrapped = "\n".join(textwrap.wrap(text, width=92))
    ax.text(
        0.068,
        yb + h - 0.044,
        wrapped,
        fontsize=8.0,
        color="#f8fafc",
        va="top",
        family="monospace",
        linespacing=1.36,
    )


def _page1_forensics(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _header(
        ax,
        "POKéGRID CHARACTER SYSTEM — POST-MORTEM & CLEAN RE-DESIGN",
        "Visual comparison of current renders vs. why separate bald paper-doll AI pieces broke cohesion",
    )

    # Top row: Visual comparison of Good Complete Art vs Bad Bald/Key-Colored Output
    ax.text(0.05, 0.875, "VISUAL DIAGNOSIS: COMPLETE COHESIVE SPRITES VS. SPLIT KEY-COLOR CHOPPING", fontsize=9.2, fontweight="bold", color="#0f172a")
    panels = [
        ("WORKS: Complete Overworld (In 3D)", SHOT_OVERWORLD, (0.05, 0.60, 0.285, 0.26), "#16a34a"),
        ("WORKS: Styled Complete Card", GOOD_ACE_CARD, (0.358, 0.60, 0.22, 0.26), "#16a34a"),
        ("BROKEN: Bald + Key-Tint Mix", SHOT_BAD_RECOLOR, (0.60, 0.60, 0.35, 0.26), "#dc2626"),
    ]
    for cap, path, box, border_c in panels:
        bx, by, bw, bh = box
        ax.add_patch(Rectangle((bx, by), bw, bh, facecolor="#ffffff", edgecolor=border_c, linewidth=2))
        im = _load_rgba(path)
        if im is not None:
            iax = fig.add_axes([bx + 0.008, by + 0.028, bw - 0.016, bh - 0.04])
            iax.imshow(im, interpolation="nearest")
            iax.axis("off")
        ax.text(bx + bw / 2, by + 0.013, cap, fontsize=7.4, fontweight="bold", color=border_c, ha="center", va="center")

    # Root cause card
    ax.add_patch(FancyBboxPatch((0.05, 0.325), 0.90, 0.245, boxstyle="round,pad=0.008,rounding_size=0.012", facecolor="#fef2f2", edgecolor="#fca5a5", linewidth=1.2))
    ax.text(0.068, 0.550, "4 REASONS THE SPLIT KEY-COLOR APPROACH LOOKED BAD", fontsize=9.4, fontweight="bold", color="#991b1b")
    causes = [
        "1. Key-Color Destruction (Monochrome Suits): Forcing Gemini to color whole jackets solid #FF4040 Red and whole pants solid #3B82F6\n"
        "   Blue kills all natural trim, dark cuffs, black pocket liners, zippers, and white details—making recolors look like flat bucket-fill.",
        "2. Hair-Hat Occlusion Disconnect: Generating bald heads + standalone wigs + standalone hats separately ignores how real hats\n"
        "   compress hair bangs underneath the brim, creating floating wigs or giant bald chibi temples sticking out under walk hats.",
        "3. Stiff Mannequin Poses: To keep modular layers lining up at identical pixels, every base had to stand stiffly straight-armed.",
        "4. Separate Card vs Walk Drift: Generating walk bases blindly without passing the exact Card sprite as an Image Reference\n"
        "   causes outfits, jackets, and hair proportions to drift noticeably between your Card portrait and 3D world avatar.",
    ]
    yy = 0.522
    for c in causes:
        ax.text(0.068, yy, c, fontsize=7.5, color="#450a0a", va="top", linespacing=1.35)
        yy -= 0.046

    # Walk preview crop note
    ax.text(0.05, 0.295, "CURRENT WALK HAT & BALD LAYER TESTS (REFERENCE SNAPSHOT)", fontsize=8.8, fontweight="bold", color="#334155")
    for cap, path, box in [
        ("Card Paper-Doll Combos", BAD_BALD_PREVIEW, (0.05, 0.05, 0.435, 0.23)),
        ("Walk Hat-Only Combos", BAD_WALK_PREVIEW, (0.515, 0.05, 0.435, 0.23)),
    ]:
        bx, by, bw, bh = box
        ax.add_patch(Rectangle((bx, by), bw, bh, facecolor="#f8fafc", edgecolor="#cbd5e1", linewidth=1))
        im = _load_rgba(path)
        if im is not None:
            iax = fig.add_axes([bx + 0.006, by + 0.024, bw - 0.012, bh - 0.032])
            iax.imshow(im, interpolation="nearest")
            iax.axis("off")
        ax.text(bx + bw / 2, by + 0.011, cap, fontsize=7.5, fontweight="bold", color="#475569", ha="center", va="center")

    pdf.savefig(fig)
    plt.close(fig)


def _page2_industry_solution(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _header(
        ax,
        "HOW REAL GAMES (+ AI PIPELINES) SOLVE CHARACTER CUSTOMIZATION",
        "Replacing fragile bald paper-dolls with Styled Complete Bases + Image-to-Sprite Anchoring + LUT Chromas",
    )

    sections = [
        (
            0.70,
            0.18,
            "#eff6ff",
            "#93c5fd",
            "#1e40af",
            "PILLAR 1: GENERATE COMPLETE STYLED TRAINERS — NOT BALD KEY-SUITS",
            [
                "• Look at how crisp your first styled trio (Ace / Trailblazer / Ranger) looked before we tried bald suits!",
                "• Real modern games (Pokemon UNITE, Hollow Knight skins, LoL Chromas) author FULL, richly shaded hero outfits with",
                "  black trim, white straps, pockets, and dynamic poses—then apply Indexed Palette LUT / Selective Hue Shifting ONLY",
                "  to ONE vibrant accent color (e.g., Red -> 6 Trainer Chromas) while black, white, jeans, brown leather stay crisp.",
            ],
        ),
        (
            0.50,
            0.18,
            "#f0fdf4",
            "#86efac",
            "#166534",
            "PILLAR 2: IMAGE-REFERENCE CHAINING (SINGLE ANCHOR -> WALK SHEET)",
            [
                "• AI pixel pipelines (PixelLab / Retro Diffusion / Gemini Img-to-Img) solve Card <-> Walk mismatch cleanly:",
                "  Step A: Generate the stylish Full-Body Trainer Card FIRST until you love the pose, hair, and outfit.",
                "  Step B: Upload THAT exact Trainer Card image back into Gemini with: 'Draw THIS exact trainer in a 4x4 chibi",
                "  Gen-4 DS walk sheet wearing these exact clothes and hair.' -> 100% visual lock between Card and 3D Overworld!",
            ],
        ),
        (
            0.30,
            0.18,
            "#fefce8",
            "#fde047",
            "#854d0e",
            "PILLAR 3: TERRARIA 'CROWN MASK' FOR FUNNY HATS (ZERO BALD HEADS!)",
            [
                "• Why did Terraria/Stardew look natural? Characters are NEVER bald! Hair frames the face normally on the Base art.",
                "• When a hat (Cap, Top Hat, Cone, Banana, Frog, Crown) is equipped, two simple layers handle it cleanly:",
                "  - Either draw Novelty Hats (Banana, Cone, Crown, Magikarp) perched ABOVE hairline cleanly on top of real hair,",
                "  - Or apply a lightweight Crown Clip Mask (or preset Hat-Integrated variants for Ace/Cap) so bangs still show below!",
            ],
        ),
        (
            0.10,
            0.18,
            "#f8fafc",
            "#cbd5e1",
            "#0f172a",
            "PILLAR 4: CLEAN MODERN-GAME STUDIO UI (BIG ART, ZERO VISUAL CLUTTER)",
            [
                "• Instead of crowding 25 tiny swatches & clipped bald thumbnails into a boxy menu, the Character Studio showcases:",
                "  - Hero Card + Animated 4-Direction Walk Partner standing on a crisp PokéGrid Lab platform,",
                "  - 6 Complete Boy & Girl Hero Presets -> 6 Curated Outfit Chromas (LUT) -> Skin Tone -> Hat Rack -> Partner.",
            ],
        ),
    ]

    for yb, h, bg, ec, tc, title, lines in sections:
        ax.add_patch(FancyBboxPatch((0.05, yb), 0.90, h, boxstyle="round,pad=0.008,rounding_size=0.012", facecolor=bg, edgecolor=ec, linewidth=1.2))
        ax.text(0.068, yb + h - 0.024, title, fontsize=9.2, fontweight="bold", color=tc)
        ly = yb + h - 0.050
        for line in lines:
            ax.text(0.068, ly, line, fontsize=7.6, color="#1e293b", va="top")
            ly -= 0.026

    pdf.savefig(fig)
    plt.close(fig)


def _page3_styled_cards(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _header(
        ax,
        "STEP 1 PROMPTS: Stylized Hero Trainer Cards (Boy 3x1 + Girl 3x1)",
        "Complete natural hair, rich shading & dynamic trainer poses — Crimson Accent kept selective for clean Chromas",
    )

    # Show the good stylized trio that already worked great!
    ax.text(0.05, 0.875, "QUALITY BENCHMARK (YOUR EARLIER STYLED CARDS — KEEP THIS LEVEL OF FINISH!)", fontsize=8.8, fontweight="bold", color="#334155")
    for idx, (lbl, pth) in enumerate([("Boy Ace (Great Style)", GOOD_ACE_CARD), ("Trailblazer (Great Style)", GOOD_TRAIL_CARD), ("Ranger (Great Style)", GOOD_RANGER_CARD)]):
        rx = 0.05 + idx * 0.305
        ax.add_patch(Rectangle((rx, 0.65), 0.28, 0.21, facecolor="#ffffff", edgecolor="#cbd5e1", linewidth=1))
        im = _load_rgba(pth)
        if im is not None:
            iax = fig.add_axes([rx + 0.01, 0.678, 0.26, 0.172])
            iax.imshow(im, interpolation="nearest")
            iax.axis("off")
        ax.text(rx + 0.14, 0.663, lbl, fontsize=7.4, fontweight="bold", color="#0f172a", ha="center", va="center")

    _prompt_box(
        ax,
        0.355,
        0.265,
        "PROMPT A: BOY STYLED TRAINERS 3x1 (Complete Hair, Natural Detail, Selective Red Accent)",
        "Modern Pokemon trainer character pixel-art illustrations in a 3x1 horizontal strip separated by thin #00FFFF cyan dividers "
        "on solid flat #FF00FF magenta background. Crisp anime-pixel shading, #231F20 dark outline, rich fabric textures (black inner "
        "lining, white collar/zipper detail, natural brown/black hair with bangs—NOT bald, hatless top skull so funny hats can perch cleanly!). "
        "Give each boy a dynamic confident Pokemon trainer pose and use BRIGHT CRIMSON RED strictly as their primary jacket/vest color "
        "(so code can chroma-shift outfits cleanly while keeping black/white/denim untouched): [1] Ace Explorer in crimson open tech jacket "
        "over black tee, dark denim jeans & sneakers (hand in pocket), [2] Urban Skater in crimson-and-white zip hoodie, baggy charcoal cargo "
        "pants & sporty kicks (peace sign), [3] Campus Ranger in crimson utility vest over white shirt, khaki shorts & hiking boots (gripping pack strap). Zero text.",
    )

    _prompt_box(
        ax,
        0.06,
        0.275,
        "PROMPT B: GIRL STYLED TRAINERS 3x1 (Complete Hair, Natural Detail, Selective Red Accent)",
        "Modern Pokemon trainer character pixel-art illustrations in a 3x1 horizontal strip separated by thin #00FFFF cyan dividers "
        "on solid flat #FF00FF magenta background. Crisp anime-pixel shading, #231F20 dark outline, expressive stylized hair ALREADY DRAWN "
        "(no bald heads, hatless smooth crown so funny hats sit naturally on top!). Give each girl an energetic dynamic Pokemon trainer pose, "
        "using BRIGHT CRIMSON RED strictly as her primary jacket/hoodie/vest color (leaving black trim, white cuffs, denim shorts/skirts, and brown boots "
        "untouched): [1] Ace Girl with sleek chestnut bob hair, crimson cropped jacket over white tee, dark pleated skirt & boots (hand on hip), "
        "[2] Trailblazer Girl with long wavy hair, crimson zip windbreaker, navy athletic shorts/leggings & sneakers (thumbs in pockets), "
        "[3] Ranger Girl with high ponytail, crimson utility vest over white tee, khaki shorts, boots & field backpack (cheerful ready stance). Zero text.",
    )

    pdf.savefig(fig)
    plt.close(fig)


def _page4_paired_walks(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _header(
        ax,
        "STEP 2 WORKFLOW: Image-Reference Chibi 4x4 Walk Generation",
        "Always pass the exact Trainer Card image from Step 1 as your reference—guarantees 100% Card <-> Overworld match",
    )

    ax.add_patch(FancyBboxPatch((0.05, 0.72), 0.90, 0.16, boxstyle="round,pad=0.008,rounding_size=0.012", facecolor="#f0fdf4", edgecolor="#86efac", linewidth=1.2))
    ax.text(0.068, 0.858, "HOW TO USE IMAGE-REFERENCE LOCKING IN GEMINI / PIXELLAB (CRITICAL!)", fontsize=9.2, fontweight="bold", color="#14532d")
    steps = [
        "1. First generate Prompt A (Boys) and Prompt B (Girls) from Page 3 and upload them to PokeGrid (or crop 1 trainer).",
        "2. Open a fresh Gemini image chat, ATTACH ONE single trainer portrait image from Step 1 (e.g. Ace Girl portrait),",
        "   and ALSO attach PokéGrid's existing char_player_walk_sheet.png as the grid proportion reference.",
        "3. Paste Prompt C below! Gemini converts THAT EXACT character (same jacket cuffs, same bangs, same ponytail, same boots!)",
        "   into a matching 4x4 Gen-4 DS overworld walk sheet—ZERO bald heads, ZERO mismatched colors!",
    ]
    yy = 0.832
    for s in steps:
        ax.text(0.068, yy, s, fontsize=7.6, color="#166534", va="top")
        yy -= 0.023

    _prompt_box(
        ax,
        0.415,
        0.275,
        "PROMPT C: REFERENCE-LOCKED 4x4 WALK (Attach 1 Trainer Card + char_player_walk_sheet)",
        "Using the attached character illustration for EXACT outfit, colors, shoes, and hairstyle (WITH HAIR ALREADY DRAWN—NOT bald!), "
        "and matching the chibi Nintendo DS Gen-4 Pokemon proportion and 4x4 grid layout of the reference walk sheet: draw THIS EXACT "
        "trainer as a hatless 32x32-feel chibi overworld walk cycle sprite sheet in a 4x4 grid (4 cols walk: idle, stepL, idle, stepR "
        "x 4 rows directions: Row 1 DOWN, Row 2 UP back view showing full back of hair & backpack, Row 3 LEFT, Row 4 RIGHT). Thin #00FFFF "
        "cyan grid dividers on solid flat #FF00FF magenta background, crisp #231F20 outline, ~18% empty top margin above the head inside "
        "each cell so hats can sit on top cleanly. Zero text.",
    )

    _prompt_box(
        ax,
        0.095,
        0.29,
        "PROMPT D (OPTIONAL): CURATED HATS & ACCESSORY TOPPERS (Pre-Fitted onto Hairline)",
        "2D pixel art Pokemon trainer accessory hats in a 4x2 grid (4 columns x 2 rows) separated by thin #00FFFF cyan dividers on solid flat "
        "#FF00FF magenta background. Crisp #231F20 outlines, 3/4 cozy chibi-anime shading designed to perch stylishly ON TOP OF haired heads "
        "(no bald helmets needed): Top row: [1] classic Pokemon red/white trainer cap, [2] neon orange/white traffic cone ('Cone Head'), "
        "[3] dapper black velvet top hat with crimson ribbon, [4] peeled bright yellow banana crown. Bottom row: [5] golden jewel king crown, "
        "[6] cute green wide-eyed frog hat, [7] Magikarp plush hood, [8] cool retro aviator visor goggles. Sharp pixel art, zero text.",
    )

    pdf.savefig(fig)
    plt.close(fig)


def _page5_ui_plan(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    _header(
        ax,
        "STEP 3 ROADMAP: Clean Game-First Onboarding UI + Selective LUT Code Plan",
        "Next session blueprint once you upload your styled Boy/Girl Trainer Cards & paired 4x4 Walk Sheets",
    )

    blocks = [
        (
            0.66,
            0.21,
            "1. REPLACE MULTI-KEY BUCKET FILL WITH SELECTIVE ACCENT CHROMA SHADER",
            [
                "• SpriteBaker keeps black trim, white tees, denim pants, leather boots, bags, and natural skin/hair shading UNTOUCHED.",
                "• Selecting a Trainer Color Chroma (Crimson, Cobalt, Viridian, Violet, Gold, Obsidian) smoothly hue-shifts ONLY the",
                "  designated crimson jacket & trim pixels via HSL LUT—zero flat paint look, zero color bleed onto skin or pants!",
                "• Plus curated Hair Color + Skin Tone controls that apply cleanly without muddying hair highlights.",
            ],
        ),
        (
            0.41,
            0.22,
            "2. REDESIGN INITIALIZATION & TRAINER LOCKER SCREEN ('NEW GAME UI')",
            [
                "• Inspired by Nintendo Switch Pokemon Title + Lab Intro (clean full-screen stage matching your Intro Screen!):",
                "  - Stage 1 (Prof. Oak Welcome): Full-bleed pixel PokéGrid Lab backdrop + Oak portrait + crisp dialogue box.",
                "  - Stage 2 (Trainer Select): Big left-side Animated Trainer Card Stand (facing Prof. Oak spotlight pad) + compact",
                "    right-side Boy/Girl tabs -> 3 Hero Style Cards -> Accent Color -> Hat Topper -> Live 4-dir Overworld Sprite Box.",
                "  - Stage 3 (Starter Bench): Elemental 3-ball lab table showcase + cry + Enter World transition.",
            ],
        ),
        (
            0.14,
            0.24,
            "3. EXACT 4 UPLOAD FILES TO START NEXT SESSION CLEANLY",
            [
                "To make the next session blazing fast without burning tokens:",
                "  [1] Boy Styled 3x1 Trainer Cards (from Prompt A on Page 3)",
                "  [2] Girl Styled 3x1 Trainer Cards (from Prompt B on Page 3)",
                "  [3] Reference-Locked 4x4 Walk Sheets matching your favorite 1 Boy + 1 Girl (Prompt C on Page 4)",
                "  [4] (Optional) Modern PokéGrid Lab Wallpaper / Dialogue Frame UI pack",
                "Note: Your existing 6 Walk Hats (Top Hat, Cone Head, Visor, Safari, Beanie, Cap) + Prof. Oak + Intro Assets stay reusable!",
            ],
        ),
    ]

    for yb, h, heading, lines in blocks:
        ax.add_patch(FancyBboxPatch((0.05, yb), 0.90, h, boxstyle="round,pad=0.008,rounding_size=0.012", facecolor="#f8fafc", edgecolor="#94a3b8", linewidth=1.2))
        ax.text(0.068, yb + h - 0.025, heading, fontsize=9.4, fontweight="bold", color="#0f172a")
        ly = yb + h - 0.054
        for line in lines:
            ax.text(0.068, ly, line, fontsize=7.8, color="#334155", va="top")
            ly -= 0.028

    pdf.savefig(fig)
    plt.close(fig)


def main() -> None:
    OUT_PDF.parent.mkdir(parents=True, exist_ok=True)
    with PdfPages(OUT_PDF) as pdf:
        _page1_forensics(pdf)
        _page2_industry_solution(pdf)
        _page3_styled_cards(pdf)
        _page4_paired_walks(pdf)
        _page5_ui_plan(pdf)
    print(f"Generated {OUT_PDF} ({OUT_PDF.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
