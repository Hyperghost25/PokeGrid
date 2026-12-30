"""Generate assets/ONBOARDING_CUSTOMIZATION_UI_REQUESTS.pdf with Oak references, modern UI captures, and Gemini prompts."""

from __future__ import annotations

from pathlib import Path
import textwrap

import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import FancyBboxPatch, Rectangle
from PIL import Image


ROOT = Path("/home/hyperghost/PokeGrid")
OUT_PDF = ROOT / "assets" / "ONBOARDING_CUSTOMIZATION_UI_REQUESTS.pdf"

REF_UPLOAD_OAK = Path(
    "/home/hyperghost/.gemini/antigravity/brain/40fba163-dc4c-4b52-922c-97834a718815/.user_uploaded/media_1798298371435_5a7405b7.png"
)
REF_OAK_PIC = ROOT / "pokefirered/graphics/oak_speech/oak/pic.png"
REF_RED_PIC = ROOT / "pokefirered/graphics/oak_speech/red/pic.png"
REF_LEAF_PIC = ROOT / "pokefirered/graphics/oak_speech/leaf/pic.png"
REF_PLATFORM = ROOT / "pokefirered/graphics/oak_speech/platform.png"
REF_WALK_SHEET = ROOT / "client/public/assets/char_player_walk_sheet.png"
REF_STUDIO_SHOT = Path(
    "/home/hyperghost/.gemini/antigravity/brain/40fba163-dc4c-4b52-922c-97834a718815/browser_evidence/2ee26b48-edab-4b3e-ac38-137b69c1932b/final_step_197.png"
)
REF_CARD_SHOT = Path(
    "/home/hyperghost/.gemini/antigravity/brain/40fba163-dc4c-4b52-922c-97834a718815/browser_evidence/2ee26b48-edab-4b3e-ac38-137b69c1932b/final_step_203.png"
)


CARDS = [
    {
        "num": 1,
        "title": "Modern Field Director / Professor Portrait",
        "asset_path": "assets/raw_hud_v2/onboard_prof_portrait.png -> client/public/assets/ui/v2/onboard_prof_portrait.png",
        "layout": "1x1 Bust Portrait (4:3 or 1:1) · Solid #FF00FF Magenta BG",
        "role": "Shown in Step 1 ('Welcome to PokéGrid') inside the frosted slate welcome card (currently uses FireRed professor_oak_front.png fallback).",
        "ref_images": [
            ("Classic Oak Greeting (User Ref)", REF_UPLOAD_OAK),
            ("FireRed Oak Sprite", REF_OAK_PIC),
        ],
        "prompt": (
            "Modern Pokemon trainer game UI character bust portrait of a stylish friendly Pokemon Professor / "
            "Field Director in a crisp white lab coat over a slate-blue tech vest holding a sleek glowing cyan Pokeball-scanner "
            "tablet, clean modern anime-pixel hybrid shading, sharp edges, centered waist-up pose. Solid flat #FF00FF magenta "
            "background, zero scenery, zero text bubbles, no drop shadow."
        ),
        "checks": [
            "100% solid #FF00FF background (easy clean key-out behind circular glass glow).",
            "Waist-up framing centered cleanly so head and shoulders are never cropped.",
        ],
    },
    {
        "num": 2,
        "title": "Modern Glass/Slate Onboarding Frame & Pedestal Pack",
        "asset_path": "assets/raw_hud_v2/onboard_modern_ui_3x1.png",
        "layout": "3x1 Horizontal Grid · #00FFFF Cyan Dividers · #FF00FF Magenta BG",
        "role": "Upgrades the dark-slate onboarding container frame, glowing 3D character turnaround floor pad, and primary CTA capsule.",
        "ref_images": [
            ("Current Live Studio Foundation", REF_STUDIO_SHOT),
            ("FireRed Oak Platform", REF_PLATFORM),
        ],
        "prompt": (
            "Clean modern game UI kit in 3 evenly spaced horizontal panels separated by thin bright cyan (#00FFFF) vertical "
            "divider lines on a solid flat #FF00FF magenta background: [1] sleek dark-navy frosted rounded dialogue/modal frame "
            "with thin glowing sky-blue corner trim and inner dark gradient, [2] isometric circular neon cyan holographic "
            "character display pedestal/floor pad (subtle tech grid rings), [3] glossy rounded electric-blue pill button bar "
            "with subtle top specular highlight. Crisp vector-pixel aesthetic, NO text, NO letters, NO icons."
        ),
        "checks": [
            "3 horizontal cells cleanly separated by #00FFFF vertical dividers on #FF00FF.",
            "Completely blank inside dialogue/button containers (HTML renders crisp text dynamically).",
        ],
    },
    {
        "num": 3,
        "title": "Elemental Starter Showcase Pods (Fire · Water · Grass · Volt)",
        "asset_path": "assets/raw_hud_v2/onboard_starters_4x1.png",
        "layout": "4x1 Horizontal Grid · #00FFFF Cyan Dividers · #FF00FF Magenta BG",
        "role": "Replaces starter card backing pads in Step 3 Partner Picker with 4 glowing elemental display pods.",
        "ref_images": [
            ("Current Studio & Card Baseline", REF_CARD_SHOT),
        ],
        "prompt": (
            "Modern Pokemon UI pedestal icons in 4 evenly spaced columns side by side with thin cyan (#00FFFF) vertical "
            "dividers on solid #FF00FF magenta background: 4 sleek futuristic hexagonal/circular display bases tilted slightly "
            "in 3/4 view — [1] fiery amber-orange glow core, [2] translucent aqua-blue ripple core, [3] vibrant emerald-leaf "
            "ring core, [4] electric yellow lightning-ring core. Clean modern game UI polish, crisp edges, no Pokemon, no text."
        ),
        "checks": [
            "All 4 pods share the same 3/4 camera angle and baseline alignment.",
            "Pure #FF00FF around each pod for clean composite behind sprites.",
        ],
    },
    {
        "num": 4,
        "title": "Modular Customizer Headgear & Hair Packs (Overlay Foundation)",
        "asset_path": "assets/raw_hud_v2/custom_headgear_hair_4x2.png",
        "layout": "4x2 Grid · Row 1: 4 Hats · Row 2: 4 Hairstyles · #FF00FF BG",
        "role": "Front-facing 32x32 scale headgear & hair silhouettes so customization can swap real hat/hair shapes, not only colors.",
        "ref_images": [
            ("Current Walk Sheet (128x128 4x4)", REF_WALK_SHEET),
        ],
        "prompt": (
            "2D pixel art modular character paper-doll accessories grid, 4 columns x 2 rows separated by thin #00FFFF cyan "
            "grid lines on solid #FF00FF magenta background, matching chibi DS/GBA Pokemon overworld top-down proportion (32x32 feel): "
            "Row 1 headgear facing forward in crisp neutral white/light-gray shading (for dynamic tinting): [1] sporty Pokeball cap, "
            "[2] knit streetwear beanie, [3] field ranger beret, [4] explorer visor headband. Row 2 hairstyles facing forward in neutral "
            "gray shading: [1] short spiky hair, [2] sleek side-part bob, [3] long wavy hair, [4] high ponytail. No face, no body."
        ),
        "checks": [
            "Neutral white/light-gray tones allow clean runtime recoloring to any user color.",
            "Headgear and hair drawn strictly as isolated overlays (no faces/bodies inside).",
        ],
    },
    {
        "num": 5,
        "title": "Full Body Style Walk Sheets + Modern Card Portraits (3 Archetypes)",
        "asset_path": "assets/raw_hud_v2/custom_portraits_3x1.png + custom_walk_ranger_4x4.png",
        "layout": "3x1 Front Portraits + Optional 4x4 Directional Walk Sheet (#FF00FF BG)",
        "role": "Upgrades the 3 Trainer Class cards & Trainer Card portrait (Ace Explorer, Trailblazer, Field Ranger) to cohesive modern outfits.",
        "ref_images": [
            ("FireRed Boy (Red)", REF_RED_PIC),
            ("FireRed Girl (Leaf)", REF_LEAF_PIC),
        ],
        "prompt": (
            "Modern Pokemon trainer character illustrations / crisp pixel-art portraits in 3 evenly spaced horizontal panels "
            "with thin cyan (#00FFFF) dividers on solid #FF00FF magenta background: [1] Ace Explorer boy/neutral trainer in sleek "
            "crimson tech jacket, cap & crossbody sling bag, [2] Trailblazer stylish trainer in azure layered windbreaker, hat & "
            "athletic sneakers, [3] Field Ranger tactical trainer in emerald utility vest, goggles-cap & expedition pack. Dynamic "
            "full-body trainer card poses, vibrant cel-shaded pixel look, no background scenery, no text."
        ),
        "checks": [
            "3 distinct silhouettes (Ace / Trailblazer / Ranger) in clean front-3/4 standing pose.",
            "Zero background props or floor shadows bleeding into #FF00FF.",
        ],
    },
]


def _load_pil(path: Path) -> Image.Image | None:
    if not path.exists():
        return None
    return Image.open(path).convert("RGBA")


def _draw_cover_page(pdf: PdfPages) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)  # A4
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    # Modern dark-slate cover banner
    ax.add_patch(Rectangle((0.0, 0.855), 1.0, 0.145, facecolor="#0f172a", edgecolor="none"))
    ax.text(
        0.055,
        0.945,
        "PokéGrid — Modern Onboarding & Character Studio UI Spec",
        fontsize=15.0,
        fontweight="bold",
        color="#f8fafc",
        va="center",
    )
    ax.text(
        0.055,
        0.892,
        "FireRed Oak Ref + Live Foundations Built + Gemini Asset Prompts (#FF00FF + #00FFFF)",
        fontsize=8.8,
        color="#7dd3fc",
        va="center",
    )

    # Architecture summary box
    ax.add_patch(
        FancyBboxPatch(
            (0.055, 0.67),
            0.89,
            0.155,
            boxstyle="round,pad=0.012,rounding_size=0.016",
            facecolor="#f1f5f9",
            edgecolor="#cbd5e1",
            linewidth=1.2,
        )
    )
    ax.text(0.072, 0.806, "WHAT IS ALREADY BUILT IN CODE (FOUNDATION READY)", fontsize=10.2, fontweight="bold", color="#0f172a")
    summary_lines = [
        "• trainerProfile.ts: Saved profile (Name, IDNo., Style Ace/Trailblazer/Ranger, 6 color layers, Starter) + walk recolorer.",
        "• onboardingScreen.ts: 4-step modern glass wizard (Professor Welcome -> 360 Character Studio -> Partner -> Pass).",
        "• player.ts & gameHud.ts: Instant WebGL 3D sprite swap + Trainer Card live custom sprite & 'STYLE' re-entry.",
        "• Gemini Asset Rules: Flat #FF00FF magenta BG, thin #00FFFF dividers on strips, crisp pixel edges, NO text.",
    ]
    y = 0.778
    for line in summary_lines:
        ax.text(0.072, y, line, fontsize=7.8, color="#334155", va="top")
        y -= 0.024

    # Show visual progression side-by-side: Classic Oak vs New Live Studio + Card
    specs = [
        ("Classic Ref (User Upload)", REF_UPLOAD_OAK, (0.055, 0.36, 0.28, 0.27)),
        ("Live Modern Studio (Built)", REF_STUDIO_SHOT, (0.36, 0.36, 0.28, 0.27)),
        ("Live Trainer Card (Built)", REF_CARD_SHOT, (0.665, 0.36, 0.28, 0.27)),
    ]
    for caption, img_path, box in specs:
        bx, by, bw, bh = box
        ax.add_patch(Rectangle((bx, by), bw, bh, facecolor="#0f172a", edgecolor="#94a3b8", linewidth=1))
        im = _load_pil(img_path)
        if im is not None:
            iax = fig.add_axes([bx + 0.008, by + 0.032, bw - 0.016, bh - 0.05])
            iax.imshow(im)
            iax.axis("off")
        ax.text(bx + bw / 2, by + 0.015, caption, fontsize=8.0, fontweight="bold", color="#f8fafc", ha="center", va="center")

    # Asset checklist table at bottom
    ax.text(0.055, 0.315, "REQUESTED ASSETS AT A GLANCE (5 PAGES FOLLOWING)", fontsize=10.2, fontweight="bold", color="#0f172a")
    row_y = 0.285
    for card in CARDS:
        ax.add_patch(
            FancyBboxPatch(
                (0.055, row_y - 0.034),
                0.89,
                0.04,
                boxstyle="round,pad=0.004,rounding_size=0.008",
                facecolor="#ffffff" if card["num"] % 2 else "#f8fafc",
                edgecolor="#e2e8f0",
                linewidth=0.9,
            )
        )
        short_title = card["title"] if len(card["title"]) <= 54 else card["title"][:51] + "..."
        short_layout = card["layout"].split("·")[0].strip()
        if len(short_layout) > 28:
            short_layout = short_layout[:25] + "..."
        ax.text(0.07, row_y - 0.014, f"#{card['num']}  {short_title}", fontsize=8.2, fontweight="bold", color="#0f172a", va="center")
        ax.text(0.93, row_y - 0.014, short_layout, fontsize=7.6, color="#2563eb", fontweight="bold", ha="right", va="center")
        row_y -= 0.048

    pdf.savefig(fig)
    plt.close(fig)


def _draw_card_page(pdf: PdfPages, card: dict) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    # Header bar
    ax.add_patch(Rectangle((0.0, 0.90), 1.0, 0.10, facecolor="#0f172a", edgecolor="none"))
    ax.text(
        0.055,
        0.962,
        f"ASSET #{card['num']}: {card['title']}",
        fontsize=12.4,
        fontweight="bold",
        color="#f8fafc",
        va="center",
    )
    ax.text(0.055, 0.922, f"{card['layout']}  |  {card['asset_path']}", fontsize=7.5, color="#7dd3fc", va="center")

    # Reference crops row
    ax.text(0.055, 0.872, "CURRENT VISUAL REFERENCE / CONTEXT", fontsize=9.5, fontweight="bold", color="#334155")
    refs = card["ref_images"]
    slot_w = min(0.42, 0.86 / max(1, len(refs)))
    for idx, (label, path) in enumerate(refs):
        rx = 0.055 + idx * (slot_w + 0.03)
        ry = 0.56
        rh = 0.295
        ax.add_patch(Rectangle((rx, ry), slot_w, rh, facecolor="#1e293b", edgecolor="#cbd5e1", linewidth=1))
        im = _load_pil(path)
        if im is not None:
            iax = fig.add_axes([rx + 0.01, ry + 0.032, slot_w - 0.02, rh - 0.045])
            iax.imshow(im, interpolation="nearest")
            iax.axis("off")
        ax.text(rx + slot_w / 2, ry + 0.014, label, fontsize=8.2, fontweight="bold", color="#f8fafc", ha="center", va="center")

    # Role & integration note
    ax.add_patch(
        FancyBboxPatch(
            (0.055, 0.46),
            0.89,
            0.075,
            boxstyle="round,pad=0.008,rounding_size=0.012",
            facecolor="#eff6ff",
            edgecolor="#bfdbfe",
            linewidth=1,
        )
    )
    ax.text(0.07, 0.518, "ROLE IN POKEGRID MODERN ONBOARDING:", fontsize=8.8, fontweight="bold", color="#1e40af")
    role_wrapped = "\n".join(textwrap.wrap(card["role"], width=95))
    ax.text(0.07, 0.498, role_wrapped, fontsize=8.6, color="#1e293b", va="top")

    # Copy-paste Gemini prompt card
    ax.add_patch(
        FancyBboxPatch(
            (0.055, 0.19),
            0.89,
            0.24,
            boxstyle="round,pad=0.01,rounding_size=0.014",
            facecolor="#0f172a",
            edgecolor="#38bdf8",
            linewidth=1.5,
        )
    )
    ax.text(0.075, 0.41, "COPY-PASTE GEMINI GENERATION PROMPT:", fontsize=9.2, fontweight="bold", color="#38bdf8")
    wrapped_prompt = "\n".join(textwrap.wrap(card["prompt"], width=88))
    ax.text(0.075, 0.384, wrapped_prompt, fontsize=9.1, color="#f8fafc", va="top", family="monospace", linespacing=1.42)

    # Pass/fail checklist
    ax.text(0.055, 0.155, "PASS / FAIL CHECKLIST BEFORE UPLOAD:", fontsize=9.0, fontweight="bold", color="#0f172a")
    cy = 0.128
    for chk in card["checks"]:
        ax.text(0.068, cy, f"[ ]  {chk}", fontsize=8.6, color="#334155")
        cy -= 0.028

    pdf.savefig(fig)
    plt.close(fig)


def main() -> None:
    OUT_PDF.parent.mkdir(parents=True, exist_ok=True)
    with PdfPages(OUT_PDF) as pdf:
        _draw_cover_page(pdf)
        for card in CARDS:
            _draw_card_page(pdf, card)
    print(f"Generated {OUT_PDF} ({OUT_PDF.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
