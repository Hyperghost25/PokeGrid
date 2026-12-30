"""Generate assets/ASSET_REQUESTS.pdf with attached pokefirered reference PNGs and selectable prompts."""

from __future__ import annotations

import json
from pathlib import Path
import re
import textwrap

import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import FancyBboxPatch, Rectangle
import numpy as np
from PIL import Image


def _clean_md(s: str) -> str:
    return s.replace("`", "").replace("**", "").strip()


def _parse_asset_requests_md(md_path: Path) -> list[dict[str, str]]:
    """Parse structured asset cards from assets/ASSET_REQUESTS.md."""
    text = md_path.read_text()
    sections = re.split(r"\n### \d+\.\s+", text)[1:]
    cards = []
    for sec in sections:
        lines = sec.strip().splitlines()
        title = _clean_md(lines[0])
        body = "\n".join(lines[1:])

        def extract_field(label: str) -> str:
            m = re.search(rf"-\s+\*\*{re.escape(label)}:\*\*\s*(.+)", body)
            return _clean_md(m.group(1)) if m else ""

        aid_raw = extract_field("Asset ID & Drop Path")
        aid_m = re.search(r"assets/raw/([a-z0-9_]+)\.png", aid_raw)
        asset_id = aid_m.group(1) if aid_m else ""
        role = extract_field("Role & Render Type")
        size_raw = extract_field("Target Game Size")
        size_m = re.search(r"(\d+x\d+\s*px)", size_raw)
        size = size_m.group(1) if size_m else size_raw[:20]
        spec = extract_field("Text Specification")

        prompt_m = re.search(r"-\s+\*\*Copy-Paste Gemini Prompt:\*\*\s*\n\s*>\s*(.+)", body)
        prompt = prompt_m.group(1).strip() if prompt_m else ""

        checks = re.findall(r"-\s+\*\*Pass/Fail Check:\*\*\s*\n((?:\s+-\s+.+\n?)+)", body)
        check_lines = []
        if checks:
            for cl in checks[0].strip().splitlines():
                check_lines.append(_clean_md(cl.strip().lstrip("- ")))

        cards.append(
            {
                "title": title,
                "asset_id": asset_id,
                "drop_path": f"assets/raw/{asset_id}.png",
                "role": role,
                "size": size,
                "spec": spec,
                "prompt": prompt,
                "checks": check_lines,
                "example_path": f"assets/examples/{asset_id}_example.png",
            }
        )
    return cards


def _draw_cover_page(pdf: PdfPages, manifest: dict) -> None:
    fig = plt.figure(figsize=(8.27, 11.69), dpi=150)  # A4
    ax = fig.add_axes([0, 0, 1, 1])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.axis("off")

    # Header band
    ax.add_patch(Rectangle((0.0, 0.87), 1.0, 0.13, facecolor="#1e293b", edgecolor="none"))
    ax.text(0.06, 0.945, "TileWalk — MVP Starter Asset Pack", fontsize=20, fontweight="bold", color="#f8fafc", va="center")
    ax.text(
        0.06,
        0.90,
        "11 Core Assets · 2D Tilemap & 2.5D Paper-Mario / Gen-4 DS Style · Reference Visuals + Copy-Paste Gemini Prompts",
        fontsize=9.5,
        color="#cbd5e1",
        va="center",
    )

    # Workflow summary
    ax.text(0.06, 0.825, "How to Use This PDF", fontsize=13, fontweight="bold", color="#0f172a")
    steps = (
        "1. Attach THIS PDF (or screenshot a reference card) in Gemini so it sees the visual style examples.\n"
        "2. Copy-paste ONE Gemini prompt per image generation (never combine multiple assets in one prompt).\n"
        "3. Save each generated image into assets/raw/<asset_id>.png (JPG/PNG/WEBP all work).\n"
        "4. Run:  .venv/bin/python scripts/ingest_assets.py   (automatically removes Gemini watermark, strips\n"
        "   #FF00FF magenta background, splits #00FFFF cyan grids, and renders assets/ingested_preview.png)."
    )
    ax.text(0.06, 0.795, steps, fontsize=9.2, color="#334155", va="top", linespacing=1.45)

    # Shared Art Direction Anchor
    ax.add_patch(FancyBboxPatch((0.06, 0.56), 0.88, 0.10, boxstyle="round,pad=0.012", facecolor="#f1f5f9", edgecolor="#94a3b8", linewidth=1))
    ax.text(0.075, 0.64, "Shared Style Anchor (Included in Every Prompt)", fontsize=10.5, fontweight="bold", color="#0f172a", va="top")
    style_wrapped = textwrap.fill(manifest["art_direction"]["style_anchor"], width=86)
    ax.text(0.075, 0.615, style_wrapped, fontsize=9.2, family="monospace", color="#1e293b", va="top", linespacing=1.35)

    # Shared Palette Swatches
    ax.text(0.06, 0.525, "Shared Hex Palette Anchor", fontsize=13, fontweight="bold", color="#0f172a")
    pal = manifest["art_direction"]["palette"]
    items = list(pal.items()) + [
        ("chroma_key_bg", "#FF00FF"),
        ("grid_divider", "#00FFFF"),
    ]
    cols = 3
    for idx, (name, hex_c) in enumerate(items):
        r, c = divmod(idx, cols)
        x = 0.06 + c * 0.30
        y = 0.475 - r * 0.048
        ax.add_patch(Rectangle((x, y), 0.036, 0.028, facecolor=hex_c, edgecolor="#0f172a", linewidth=0.8))
        ax.text(x + 0.045, y + 0.014, f"{name}\n{hex_c}", fontsize=8.0, va="center", color="#1e293b", family="monospace")

    # Overview contact sheet at bottom of cover page
    sheet_path = Path("assets/examples/asset_examples_sheet.png")
    if sheet_path.exists():
        ax.text(0.06, 0.195, "All 11 Attached Real Reference Previews (pokefirered)", fontsize=11, fontweight="bold", color="#0f172a")
        im_ax = fig.add_axes([0.06, 0.025, 0.88, 0.16])
        im_ax.imshow(Image.open(sheet_path))
        im_ax.axis("off")

    pdf.savefig(fig)
    plt.close(fig)


def _draw_card(fig: plt.Figure, card: dict, idx: int, y_top: float, card_h: float) -> None:
    ax = fig.axes[0]
    y_bot = y_top - card_h

    # Outer card container
    ax.add_patch(
        FancyBboxPatch(
            (0.045, y_bot),
            0.91,
            card_h,
            boxstyle="round,pad=0.008",
            facecolor="#ffffff",
            edgecolor="#cbd5e1",
            linewidth=1.1,
        )
    )

    # Top bar
    bar_h = 0.038
    ax.add_patch(Rectangle((0.045, y_top - bar_h), 0.91, bar_h, facecolor="#0f172a", edgecolor="none"))
    ax.text(
        0.058,
        y_top - bar_h / 2,
        f"#{idx} {card['title']}",
        fontsize=9.5,
        fontweight="bold",
        color="#f8fafc",
        va="center",
    )
    ax.text(
        0.942,
        y_top - bar_h / 2,
        f"{card['size']}  |  {card['drop_path']}",
        fontsize=7.8,
        color="#93c5fd",
        va="center",
        ha="right",
        family="monospace",
    )

    # Left: Real reference image
    ex_path = Path(card["example_path"])
    img_box_x, img_box_y, img_box_w, img_box_h = 0.06, y_bot + 0.06, 0.23, card_h - bar_h - 0.09
    ax.add_patch(Rectangle((img_box_x, img_box_y), img_box_w, img_box_h, facecolor="#1e293b", edgecolor="#64748b", linewidth=0.8))
    if ex_path.exists():
        im = Image.open(ex_path)
        im_ax = fig.add_axes([img_box_x + 0.01, img_box_y + 0.01, img_box_w - 0.02, img_box_h - 0.02])
        im_ax.imshow(im, interpolation="nearest")
        im_ax.axis("off")
    ax.text(img_box_x + img_box_w / 2, img_box_y - 0.018, "Visual Reference (pokefirered)", fontsize=7.5, color="#475569", ha="center", va="top")

    # Right: Spec + Prompt + Checks
    rx = 0.31
    rw = 0.63

    ax.text(rx, y_top - bar_h - 0.016, f"Role: {card['role']}", fontsize=8.5, fontweight="bold", color="#0f172a", va="top")

    spec_wrapped = textwrap.fill(f"Spec: {card['spec']}", width=76)
    ax.text(rx, y_top - bar_h - 0.042, spec_wrapped, fontsize=8.0, color="#334155", va="top", linespacing=1.25)

    # Copy-paste prompt box
    prompt_y_top = y_top - bar_h - 0.145
    prompt_h = 0.165
    ax.add_patch(
        FancyBboxPatch(
            (rx, prompt_y_top - prompt_h),
            rw,
            prompt_h,
            boxstyle="round,pad=0.006",
            facecolor="#f8fafc",
            edgecolor="#94a3b8",
            linewidth=0.8,
        )
    )
    ax.text(rx + 0.008, prompt_y_top - 0.008, "COPY-PASTE GEMINI PROMPT:", fontsize=7.5, fontweight="bold", color="#0369a1", va="top")
    prompt_wrapped = textwrap.fill(card["prompt"], width=80)
    ax.text(rx + 0.008, prompt_y_top - 0.028, prompt_wrapped, fontsize=7.3, family="monospace", color="#0f172a", va="top", linespacing=1.24)

    # Pass/Fail check bullets
    chk_text = "Pass/Fail Check:\n" + "\n".join(f"• {c}" for c in card["checks"])
    chk_wrapped = "\n".join(textwrap.fill(line, width=78) for line in chk_text.splitlines())
    ax.text(rx, y_bot + 0.068, chk_wrapped, fontsize=7.5, color="#166534", va="top", linespacing=1.22)


def build_pdf(md_path: Path, manifest_path: Path, out_pdf: Path) -> None:
    manifest = json.loads(manifest_path.read_text())
    cards = _parse_asset_requests_md(md_path)

    out_pdf.parent.mkdir(parents=True, exist_ok=True)
    with PdfPages(out_pdf) as pdf:
        _draw_cover_page(pdf, manifest)

        # 2 cards per A4 page
        for page_start in range(0, len(cards), 2):
            fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
            ax = fig.add_axes([0, 0, 1, 1])
            ax.set_xlim(0, 1)
            ax.set_ylim(0, 1)
            ax.axis("off")

            _draw_card(fig, cards[page_start], page_start + 1, y_top=0.965, card_h=0.455)
            if page_start + 1 < len(cards):
                _draw_card(fig, cards[page_start + 1], page_start + 2, y_top=0.485, card_h=0.455)

            ax.text(0.5, 0.012, f"TileWalk Asset Brief · Page {page_start // 2 + 2}", fontsize=7.5, color="#64748b", ha="center")
            pdf.savefig(fig)
            plt.close(fig)

    print(f"Generated {out_pdf} ({1 + (len(cards) + 1) // 2} pages, {len(cards)} assets).")


if __name__ == "__main__":
    build_pdf(
        Path("assets/ASSET_REQUESTS.md"),
        Path("assets/asset_manifest.json"),
        Path("assets/ASSET_REQUESTS.pdf"),
    )
