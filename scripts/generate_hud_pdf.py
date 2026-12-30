"""Generate assets/HUD_UI_REQUESTS.pdf with decompiled pokefirered UI references and selectable prompts."""

from __future__ import annotations

import json
from pathlib import Path
import re
import textwrap

import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
from matplotlib.patches import FancyBboxPatch, Rectangle
from PIL import Image


def _clean_md(s: str) -> str:
    return s.replace("`", "").replace("**", "").strip()


def _parse_hud_requests_md(md_path: Path) -> list[dict]:
    """Parse structured HUD/UI cards from assets/HUD_UI_REQUESTS.md."""
    text = md_path.read_text(encoding="utf-8")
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
        size = size_m.group(1) if size_m else size_raw[:24]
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
                "example_path": f"assets/hud_examples/{asset_id}_example.png",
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
    ax.add_patch(Rectangle((0.0, 0.87), 1.0, 0.13, facecolor="#0f172a", edgecolor="none"))
    ax.text(0.06, 0.945, "TileWalk — HUD & UI Asset Requests", fontsize=20, fontweight="bold", color="#f8fafc", va="center")
    ax.text(
        0.06,
        0.90,
        "10 Core UI Components · Audited from pokefirered Decompilation · Overworld, Battle, Party & Badge HUD",
        fontsize=9.5,
        color="#93c5fd",
        va="center",
    )

    # Workflow summary
    ax.text(0.06, 0.825, "How to Use This PDF", fontsize=13, fontweight="bold", color="#0f172a")
    steps = (
        "1. Every card pairs a real assembled reference from pokefirered/graphics/ (palettes + tilemaps decoded)\n"
        "   with a ready-to-copy Gemini prompt tuned for clean game UI ingestion.\n"
        "2. Copy-paste ONE prompt per generation and attach the corresponding visual reference card.\n"
        "3. Save generated PNGs/JPGs to assets/raw/<asset_id>.png for 9-slice, #FF00FF chroma, and #00FFFF grid slicing.\n"
        "4. Covers Overworld (Dialogue, Zone Banner, Mobile HUD Buttons), Battle (Textbox, HP/EXP Cards, Status, Capsules),\n"
        "   and Progression (Team Party Slot & 4 Elemental Gym Badges)."
    )
    ax.text(0.06, 0.795, steps, fontsize=9.0, color="#334155", va="top", linespacing=1.45)

    # Shared Art Direction Anchor
    ax.add_patch(FancyBboxPatch((0.06, 0.56), 0.88, 0.105, boxstyle="round,pad=0.012", facecolor="#f1f5f9", edgecolor="#94a3b8", linewidth=1))
    ax.text(0.075, 0.645, "Shared UI Art Direction Anchor (Included in Every Prompt)", fontsize=10.5, fontweight="bold", color="#0f172a", va="top")
    style_wrapped = textwrap.fill(manifest["art_direction"]["style_anchor"], width=86)
    ax.text(0.075, 0.618, style_wrapped, fontsize=9.0, family="monospace", color="#1e293b", va="top", linespacing=1.35)

    # Shared Palette Swatches
    ax.text(0.06, 0.525, "Decompiled FireRed UI Hex Palette", fontsize=13, fontweight="bold", color="#0f172a")
    pal = manifest["art_direction"]["palette"]
    items = list(pal.items()) + [
        ("chroma_key_bg", "#FF00FF"),
        ("grid_divider", "#00FFFF"),
    ]
    cols = 3
    for idx, (name, hex_c) in enumerate(items):
        r, c = divmod(idx, cols)
        x = 0.06 + c * 0.30
        y = 0.475 - r * 0.046
        ax.add_patch(Rectangle((x, y), 0.036, 0.028, facecolor=hex_c, edgecolor="#0f172a", linewidth=0.8))
        ax.text(x + 0.045, y + 0.014, f"{name}\n{hex_c}", fontsize=8.0, va="center", color="#1e293b", family="monospace")

    # Overview contact sheet at bottom of cover page
    sheet_path = Path("assets/hud_examples/hud_examples_sheet.png")
    if sheet_path.exists():
        ax.text(0.06, 0.235, "All 10 Assembled Decompilation Reference Previews (pokefirered)", fontsize=11, fontweight="bold", color="#0f172a")
        im_ax = fig.add_axes([0.05, 0.025, 0.90, 0.20])
        im_ax.imshow(Image.open(sheet_path))
        im_ax.axis("off")

    pdf.savefig(fig)
    plt.close(fig)


def _draw_card(fig: plt.Figure, card: dict, idx: int, y_top: float, card_h: float) -> None:
    ax = fig.axes[0]
    y_bot = y_top - card_h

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

    bar_h = 0.038
    short_title = re.sub(r"\s*\([a-z0-9_]+\)$", "", card["title"]).strip()
    ax.add_patch(Rectangle((0.045, y_top - bar_h), 0.91, bar_h, facecolor="#0f172a", edgecolor="none"))
    ax.text(
        0.058,
        y_top - bar_h / 2,
        f"#{idx} {short_title}",
        fontsize=9.0,
        fontweight="bold",
        color="#f8fafc",
        va="center",
    )
    ax.text(
        0.942,
        y_top - bar_h / 2,
        f"{card['size']}  |  {card['drop_path']}",
        fontsize=7.2,
        color="#93c5fd",
        va="center",
        ha="right",
        family="monospace",
    )

    ex_path = Path(card["example_path"])
    img_box_x, img_box_y, img_box_w, img_box_h = 0.06, y_bot + 0.06, 0.24, card_h - bar_h - 0.09
    ax.add_patch(Rectangle((img_box_x, img_box_y), img_box_w, img_box_h, facecolor="#1e293b", edgecolor="#64748b", linewidth=0.8))
    if ex_path.exists():
        im = Image.open(ex_path)
        im_ax = fig.add_axes([img_box_x + 0.008, img_box_y + 0.008, img_box_w - 0.016, img_box_h - 0.016])
        im_ax.imshow(im, interpolation="nearest")
        im_ax.axis("off")
    ax.text(img_box_x + img_box_w / 2, img_box_y - 0.016, "Decompiled Ref (pokefirered)", fontsize=7.4, color="#475569", ha="center", va="top")

    rx = 0.315
    rw = 0.625

    role_wrapped = textwrap.fill(f"Source & Role: {card['role']}", width=76)
    ax.text(rx, y_top - bar_h - 0.012, role_wrapped, fontsize=7.8, fontweight="bold", color="#0f172a", va="top", linespacing=1.18)

    spec_wrapped = textwrap.fill(f"Spec: {card['spec']}", width=80)
    ax.text(rx, y_top - bar_h - 0.056, spec_wrapped, fontsize=7.6, color="#334155", va="top", linespacing=1.20)

    prompt_y_top = y_top - bar_h - 0.155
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
    ax.text(rx + 0.008, prompt_y_top - 0.008, "COPY-PASTE GEMINI PROMPT:", fontsize=7.4, fontweight="bold", color="#0369a1", va="top")
    prompt_wrapped = textwrap.fill(card["prompt"], width=80)
    ax.text(rx + 0.008, prompt_y_top - 0.028, prompt_wrapped, fontsize=7.1, family="monospace", color="#0f172a", va="top", linespacing=1.22)

    chk_text = "Pass/Fail Check:\n" + "\n".join(f"• {c}" for c in card["checks"])
    chk_wrapped = "\n".join(textwrap.fill(line, width=78) for line in chk_text.splitlines())
    ax.text(rx, y_bot + 0.068, chk_wrapped, fontsize=7.4, color="#166534", va="top", linespacing=1.20)


def build_hud_pdf(md_path: Path, manifest_path: Path, out_pdf: Path) -> None:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    cards = _parse_hud_requests_md(md_path)

    out_pdf.parent.mkdir(parents=True, exist_ok=True)
    with PdfPages(out_pdf) as pdf:
        _draw_cover_page(pdf, manifest)

        for page_start in range(0, len(cards), 2):
            fig = plt.figure(figsize=(8.27, 11.69), dpi=150)
            ax = fig.add_axes([0, 0, 1, 1])
            ax.set_xlim(0, 1)
            ax.set_ylim(0, 1)
            ax.axis("off")

            _draw_card(fig, cards[page_start], page_start + 1, y_top=0.965, card_h=0.455)
            if page_start + 1 < len(cards):
                _draw_card(fig, cards[page_start + 1], page_start + 2, y_top=0.485, card_h=0.455)

            ax.text(0.5, 0.012, f"TileWalk HUD & UI Asset Brief · Page {page_start // 2 + 2}", fontsize=7.5, color="#64748b", ha="center")
            pdf.savefig(fig)
            plt.close(fig)

    print(f"Generated {out_pdf} ({1 + (len(cards) + 1) // 2} pages, {len(cards)} HUD/UI assets).")


if __name__ == "__main__":
    build_hud_pdf(
        Path("assets/HUD_UI_REQUESTS.md"),
        Path("assets/hud_manifest.json"),
        Path("assets/HUD_UI_REQUESTS.pdf"),
    )
