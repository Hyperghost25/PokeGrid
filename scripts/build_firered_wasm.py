"""Compile pokefirered's real C engine, ASM battle/anim/AI scripts, and GBA assets to firered.wasm.

Leaves pokefirered/ completely unmodified. Uses pokefirered's own tools (jsonproc, preproc)
plus native clang --target=wasm32 + rust-lld into client/public/wasm/firered.wasm.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
from typing import Any

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parent.parent
DECOMP = ROOT / "pokefirered"
WASM_DIR = ROOT / "firered_wasm"
TOOLS_DIR = WASM_DIR / "tools"
SHIM_INC = WASM_DIR / "shim_include"
HAL_DIR = WASM_DIR / "hal"
GEN_DIR = WASM_DIR / "gen"
OBJ_DIR = WASM_DIR / "obj"
OUT_WASM = ROOT / "client" / "public" / "wasm" / "firered.wasm"
OUT_FONT = ROOT / "client" / "public" / "assets" / "fonts" / "firered.ttf"

def find_wasm_linker() -> tuple[Path, list[str]]:
    wasm_ld = shutil.which("wasm-ld")
    if wasm_ld:
        return Path(wasm_ld), []
    rust_lld = shutil.which("rust-lld")
    if rust_lld:
        return Path(rust_lld), ["-flavor", "wasm"]
    rustc = shutil.which("rustc")
    if rustc:
        sysroot = subprocess.check_output([rustc, "--print", "sysroot"], text=True).strip()
        vv = subprocess.check_output([rustc, "-vV"], text=True)
        host_match = re.search(r"^host:\s*(\S+)", vv, re.M)
        if host_match:
            candidate = Path(sysroot) / "lib" / "rustlib" / host_match.group(1) / "bin" / "rust-lld"
            if candidate.exists():
                return candidate, ["-flavor", "wasm"]
    raise RuntimeError("Could not find wasm-ld or rust-lld on PATH (or via rustc --print sysroot).")


def find_clang_res_inc() -> Path:
    clang = shutil.which("clang")
    if not clang:
        raise RuntimeError("Could not find clang on PATH.")
    res_dir = subprocess.check_output([clang, "-print-resource-dir"], text=True).strip()
    inc_dir = Path(res_dir) / "include"
    if not inc_dir.is_dir():
        raise RuntimeError(f"Clang resource include directory does not exist: {inc_dir}")
    return inc_dir


WASM_LINKER, WASM_LINKER_PREFIX_ARGS = find_wasm_linker()
CLANG_RES_INC = find_clang_res_inc()

ENGINE_C_SRCS = [
    "random.c",
    "trig.c",
    "util.c",
    "blend_palette.c",
    "sprite.c",
    "task.c",
    "palette.c",
    "decompress.c",
    "malloc.c",
    "bg.c",
    "window.c",
    "text.c",
    "text_printer.c",
    "text_window.c",
    "menu.c",
    "gpu_regs.c",
    "dma3_manager.c",
    "string_util.c",
    "strings.c",
    "pokemon.c",
    "pokemon_icon.c",
    "pokeball.c",
    "trainer_pokemon_sprites.c",
    "reshow_battle_screen.c",
    "scanline_effect.c",
    "item.c",
    "data.c",
    "graphics.c",
    "money.c",
    "event_data.c",
    "pokedex.c",
    "berry.c",
    "battle_main.c",
    "battle_util.c",
    "battle_util2.c",
    "battle_script_commands.c",
    "battle_ai_script_commands.c",
    "battle_ai_switch_items.c",
    "battle_controllers.c",
    "battle_controller_player.c",
    "battle_controller_opponent.c",
    "battle_gfx_sfx_util.c",
    "battle_interface.c",
    "battle_message.c",
    "battle_bg.c",
    "battle_intro.c",
    "battle_anim.c",
    "battle_anim_effects_1.c",
    "battle_anim_effects_2.c",
    "battle_anim_effects_3.c",
    "battle_anim_mons.c",
    "battle_anim_mon_movement.c",
    "battle_anim_status_effects.c",
    "battle_anim_sound_tasks.c",
    "battle_anim_utility_funcs.c",
    "battle_anim_special.c",
    "battle_anim_bug.c",
    "battle_anim_dark.c",
    "battle_anim_dragon.c",
    "battle_anim_electric.c",
    "battle_anim_fight.c",
    "battle_anim_fire.c",
    "battle_anim_flying.c",
    "battle_anim_ghost.c",
    "battle_anim_ground.c",
    "battle_anim_ice.c",
    "battle_anim_normal.c",
    "battle_anim_poison.c",
    "battle_anim_psychic.c",
    "battle_anim_rock.c",
    "battle_anim_smokescreen.c",
    "battle_anim_water.c",
    "move_descriptions.c",
    "text_window_graphics.c",
    "blit.c",
    "math_util.c",
    "dynamic_placeholder_text_util.c",
    "braille_text.c",
    "menu2.c",
    "new_menu_helpers.c",
    "menu_helpers.c",
    "m4a_tables.c",
    "m4a.c",
    "sound.c",
]


def _run(cmd: list[str], cwd: Path | None = None, input_bytes: bytes | None = None) -> subprocess.CompletedProcess[bytes]:
    r = subprocess.run(cmd, cwd=cwd, input=input_bytes, capture_output=True)
    if r.returncode != 0:
        raise RuntimeError(f"Command failed ({r.returncode}): {' '.join(cmd)}\n{r.stderr.decode('utf-8', 'replace')}")
    return r


def ensure_tools() -> None:
    TOOLS_DIR.mkdir(parents=True, exist_ok=True)
    if not (TOOLS_DIR / "jsonproc").exists():
        _run([
            "g++", "-std=c++17", "-O2",
            f"-I{DECOMP / 'tools/jsonproc'}",
            str(DECOMP / "tools/jsonproc/jsonproc.cpp"),
            "-o", str(TOOLS_DIR / "jsonproc"),
        ])
    if not (TOOLS_DIR / "preproc").exists():
        cpp_srcs = [str(p) for p in sorted((DECOMP / "tools/preproc").glob("*.cpp"))]
        _run(["g++", "-std=c++11", "-O2", f"-I{DECOMP / 'tools/preproc'}", *cpp_srcs, "-o", str(TOOLS_DIR / "preproc")])
    if not (TOOLS_DIR / "lzcomp").exists():
        main_c = TOOLS_DIR / "_lz_main.c"
        main_c.write_text(
            "#include <stdio.h>\n#include <stdlib.h>\n#include <stdarg.h>\n#include <stdbool.h>\n#include \"lz.h\"\n"
            "void FatalError(const char *fmt, ...) { va_list a; va_start(a, fmt); vfprintf(stderr, fmt, a); va_end(a); exit(1); }\n"
            "int main(int argc, char **argv) {\n"
            "  if (argc != 3) return 2;\n"
            "  FILE *f = fopen(argv[1], \"rb\"); if (!f) return 1;\n"
            "  fseek(f, 0, SEEK_END); long sz = ftell(f); fseek(f, 0, SEEK_SET);\n"
            "  unsigned char *buf = malloc(sz > 0 ? (size_t)sz : 1);\n"
            "  if (sz > 0 && fread(buf, 1, (size_t)sz, f) != (size_t)sz) return 1; fclose(f);\n"
            "  int out_sz = 0; unsigned char *out = LZCompress(buf, (int)sz, &out_sz, 2);\n"
            "  FILE *fo = fopen(argv[2], \"wb\"); if (!fo) return 1;\n"
            "  fwrite(out, 1, (size_t)out_sz, fo); fclose(fo); return 0;\n"
            "}\n",
            encoding="utf-8",
        )
        _run([
            "gcc", "-O3", f"-I{DECOMP / 'tools/gbagfx'}",
            str(main_c), str(DECOMP / "tools/gbagfx/lz.c"), "-o", str(TOOLS_DIR / "lzcomp"),
        ])
        main_c.unlink()
    if not (TOOLS_DIR / "mid2agb").exists():
        cpp_srcs = [str(p) for p in sorted((DECOMP / "tools/mid2agb").glob("*.cpp"))]
        _run(["g++", "-O2", f"-I{DECOMP / 'tools/mid2agb'}", *cpp_srcs, "-o", str(TOOLS_DIR / "mid2agb")])
    if not (TOOLS_DIR / "wav2agb").exists():
        cpp_srcs = [str(p) for p in sorted((DECOMP / "tools/wav2agb").glob("*.cpp"))]
        _run(["g++", "-O2", f"-I{DECOMP / 'tools/wav2agb'}", *cpp_srcs, "-o", str(TOOLS_DIR / "wav2agb")])


def generate_headers() -> None:
    (GEN_DIR / "include/constants").mkdir(parents=True, exist_ok=True)
    (GEN_DIR / "src/data/region_map").mkdir(parents=True, exist_ok=True)

    mg = json.loads((DECOMP / "data/maps/map_groups.json").read_text(encoding="utf-8"))
    mg_lines = ["#pragma once\n"]
    for gi, grp in enumerate(mg.get("group_order", [])):
        for mi, mname in enumerate(mg.get(grp, [])):
            snake = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", mname)
            snake = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1_\2", snake).upper()
            mg_lines.append(f"#define MAP_{snake} ({mi} | ({gi} << 8))\n")
    (GEN_DIR / "include/constants/map_groups.h").write_text("".join(mg_lines), encoding="utf-8")
    (GEN_DIR / "include/constants/map_event_ids.h").write_text("#pragma once\n", encoding="utf-8")

    jsonproc = str(TOOLS_DIR / "jsonproc")
    jobs = [
        ("src/data/items.json", "src/data/items.json.txt", "src/data/items.h"),
        ("src/data/wild_encounters.json", "src/data/wild_encounters.json.txt", "src/data/wild_encounters.h"),
        ("src/data/heal_locations.json", "src/data/heal_locations.json.txt", "src/data/heal_locations.h"),
        ("src/data/heal_locations.json", "src/data/heal_locations.constants.json.txt", "include/constants/heal_locations.h"),
        ("src/data/region_map/region_map_sections.json", "src/data/region_map/region_map_sections.entries.json.txt", "src/data/region_map/region_map_entries.h"),
        ("src/data/region_map/region_map_sections.json", "src/data/region_map/region_map_sections.strings.json.txt", "src/data/region_map/region_map_entry_strings.h"),
        ("src/data/region_map/region_map_sections.json", "src/data/region_map/region_map_sections.constants.json.txt", "include/constants/region_map_sections.h"),
    ]
    for src_j, tmpl_p, out_p in jobs:
        dst = GEN_DIR / out_p
        src_full = DECOMP / src_j
        if not dst.exists() or dst.stat().st_mtime < src_full.stat().st_mtime:
            _run([jsonproc, str(src_full), str(DECOMP / tmpl_p), str(dst)])


# ---------------------------------------------------------------------------
# GBA Graphics Converter -> 4bpp / 8bpp / 1bpp / fwlatfont / hwlatfont / gbapal / .lz
# ---------------------------------------------------------------------------
def _encode_tiles_4bpp(im: Image.Image) -> bytes:
    arr = np.array(im.convert("P") if im.mode not in ("P", "L") else im, dtype=np.uint8) & 0xF
    h, w = arr.shape
    out = bytearray((w // 8) * (h // 8) * 32)
    idx = 0
    for ty in range(0, h, 8):
        for tx in range(0, w, 8):
            for py in range(8):
                row = arr[ty + py, tx : tx + 8]
                for px in range(0, 8, 2):
                    out[idx] = int(row[px]) | (int(row[px + 1]) << 4)
                    idx += 1
    return bytes(out)


def _encode_tiles_8bpp(im: Image.Image) -> bytes:
    arr = np.array(im.convert("P") if im.mode not in ("P", "L") else im, dtype=np.uint8)
    h, w = arr.shape
    out = bytearray((w // 8) * (h // 8) * 64)
    idx = 0
    for ty in range(0, h, 8):
        for tx in range(0, w, 8):
            for py in range(8):
                out[idx : idx + 8] = arr[ty + py, tx : tx + 8].tobytes()
                idx += 8
    return bytes(out)


def _encode_tiles_1bpp(im: Image.Image) -> bytes:
    arr = (np.array(im, dtype=np.uint8) != 0).astype(np.uint8)
    h, w = arr.shape
    out = bytearray((w // 8) * (h // 8) * 8)
    idx = 0
    for ty in range(0, h, 8):
        for tx in range(0, w, 8):
            for py in range(8):
                v = 0
                for px in range(8):
                    v |= int(arr[ty + py, tx + px]) << px
                out[idx] = v
                idx += 1
    return bytes(out)


def _encode_lat_font(im: Image.Image, full_width: bool) -> bytes:
    """Match gbagfx/font.c ConvertToFullWidthLatinFont / ConvertToHalfWidthLatinFont (2bpp tiles)."""
    arr = np.array(im, dtype=np.uint8) & 0x3
    h, w = arr.shape
    # Pack 2bpp rows first (4 pixels per byte, MSB left pixel as in gbagfx)
    packed = np.zeros((h, w // 4), dtype=np.uint8)
    for px4 in range(w // 4):
        x0 = px4 * 4
        packed[:, px4] = (
            ((arr[:, x0] & 3) << 6)
            | ((arr[:, x0 + 1] & 3) << 4)
            | ((arr[:, x0 + 2] & 3) << 2)
            | (arr[:, x0 + 3] & 3)
        )
    num_rows = max(1, h // 16)
    cols = 16 if full_width else 32
    tiles_per_glyph = 4 if full_width else 2
    out = bytearray()
    for r in range(num_rows):
        for c in range(cols):
            for gt in range(tiles_per_glyph):
                px = (c * 16 + ((gt & 1) * 8)) if full_width else (c * 8)
                for i in range(8):
                    py = r * 16 + ((gt >> 1) * 8 if full_width else gt * 8) + i
                    out.append(int(packed[py, px // 4 + 1]))
                    out.append(int(packed[py, px // 4]))
    return bytes(out)


def _encode_jasc_or_png_pal(pal_path: Path | None, png_path: Path | None) -> bytes:
    cols: list[tuple[int, int, int]] = []
    if pal_path and pal_path.exists():
        lines = pal_path.read_text(encoding="utf-8", errors="ignore").splitlines()
        for l in lines[3:]:
            parts = l.split()
            if len(parts) >= 3:
                cols.append((int(parts[0]), int(parts[1]), int(parts[2])))
    elif png_path and png_path.exists():
        im = Image.open(png_path)
        pal = im.getpalette() or []
        cols = [(pal[i * 3], pal[i * 3 + 1], pal[i * 3 + 2]) for i in range(len(pal) // 3)]
    if not cols:
        cols = [(0, 0, 0)] * 16
    out = bytearray()
    for r, g, b in cols[:256]:
        bgr555 = ((r >> 3) & 0x1F) | (((g >> 3) & 0x1F) << 5) | (((b >> 3) & 0x1F) << 10)
        out.extend(struct.pack("<H", bgr555))
    return bytes(out)


def _lz_compress_bytes(raw: bytes, out_path: Path) -> None:
    tmp_raw = out_path.with_suffix(out_path.suffix + ".rawtmp")
    tmp_raw.write_bytes(raw if len(raw) > 0 else b"\x00" * 32)
    _run([str(TOOLS_DIR / "lzcomp"), str(tmp_raw), str(out_path)])
    tmp_raw.unlink()


def _encode_multi_part_4bpp(stem_path: Path) -> bytes | None:
    png_p = stem_path.with_suffix(".png")
    if png_p.exists():
        return _encode_tiles_4bpp(Image.open(png_p))
    # Concatenated multi-part assets (_0.png, _1.png, ...), matching graphics_file_rules.mk
    parts: list[bytes] = []
    idx = 0
    while True:
        cand = stem_path.parent / f"{stem_path.name}_{idx}.png"
        if not cand.exists():
            break
        parts.append(_encode_tiles_4bpp(Image.open(cand)))
        idx += 1
    if parts:
        return b"".join(parts)
    # Castform forms (normal, sunny, rainy, snowy)
    if stem_path.parent.name == "castform" and stem_path.name in ("front", "back"):
        form_parts: list[bytes] = []
        for form in ("normal", "sunny", "rainy", "snowy"):
            fp = stem_path.parent / form / f"{stem_path.name}.png"
            if fp.exists():
                form_parts.append(_encode_tiles_4bpp(Image.open(fp)))
        if form_parts:
            return b"".join(form_parts)
    # hp_numbers = hp_bar_anim + numbers1 + numbers2
    if stem_path.name == "hp_numbers":
        hp_parts: list[bytes] = []
        for sub in ("hp_bar_anim", "numbers1", "numbers2"):
            sp = stem_path.parent / f"{sub}.png"
            if sp.exists():
                hp_parts.append(_encode_tiles_4bpp(Image.open(sp)))
        if hp_parts:
            return b"".join(hp_parts)
    return None


def convert_referenced_assets(incbin_paths: set[str]) -> int:
    lzcomp_bin = TOOLS_DIR / "lzcomp"
    assert lzcomp_bin.exists()
    converted = 0
    for rel in sorted(incbin_paths):
        dst = GEN_DIR / rel
        if dst.exists() and dst.stat().st_size > 16:
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        is_lz = rel.endswith(".lz")
        base_rel = rel[:-3] if is_lz else rel
        raw_bytes: bytes | None = None

        if base_rel.endswith(".4bpp"):
            raw_bytes = _encode_multi_part_4bpp(DECOMP / base_rel[:-5])
        elif base_rel.endswith(".8bpp"):
            png_p = DECOMP / (base_rel[:-5] + ".png")
            if png_p.exists():
                raw_bytes = _encode_tiles_8bpp(Image.open(png_p))
        elif base_rel.endswith(".1bpp"):
            png_p = DECOMP / (base_rel[:-5] + ".png")
            if png_p.exists():
                raw_bytes = _encode_tiles_1bpp(Image.open(png_p))
        elif base_rel.endswith(".fwlatfont"):
            png_p = DECOMP / (base_rel[:-10] + ".png")
            if png_p.exists():
                raw_bytes = _encode_lat_font(Image.open(png_p), full_width=True)
        elif base_rel.endswith(".hwlatfont"):
            png_p = DECOMP / (base_rel[:-10] + ".png")
            if png_p.exists():
                raw_bytes = _encode_lat_font(Image.open(png_p), full_width=False)
        elif base_rel.endswith(".fwjpnfont"):
            raw_bytes = b"\x00" * 64
        elif base_rel.endswith(".gbapal"):
            stem = base_rel[:-7]
            if (DECOMP / stem).parent.name == "castform" and Path(stem).name in ("normal", "shiny"):
                pal_parts = [
                    _encode_jasc_or_png_pal(DECOMP / stem / ".." / form / f"{Path(stem).name}.pal", None)
                    for form in ("normal", "sunny", "rainy", "snowy")
                ]
                raw_bytes = b"".join(pal_parts)
            else:
                raw_bytes = _encode_jasc_or_png_pal(DECOMP / (stem + ".pal"), DECOMP / (stem + ".png"))
        elif base_rel.endswith(".bin"):
            src_bin = DECOMP / base_rel
            if src_bin.exists():
                raw_bytes = src_bin.read_bytes()

        if raw_bytes is None:
            raw_bytes = b"\x00" * 32

        if is_lz:
            _lz_compress_bytes(raw_bytes, dst)
        else:
            dst.write_bytes(raw_bytes)
        converted += 1
    return converted


def collect_incbin_paths() -> set[str]:
    paths: set[str] = set()
    scan_dirs = [DECOMP / "src", GEN_DIR / "src"]
    for root in scan_dirs:
        if not root.exists():
            continue
        for p in root.rglob("*"):
            if p.suffix in (".c", ".h"):
                txt = p.read_text(encoding="utf-8", errors="ignore")
                for m in re.finditer(r'INCBIN_[US](?:8|16|32)\(([^)]+)\)', txt):
                    for spath in re.findall(r'"([^"]+)"', m.group(1)):
                        paths.add(spath)
    return paths


# ---------------------------------------------------------------------------
# Relocatable ASM -> wasm32 .s compiler (battle_scripts_1/2, battle_ai, battle_anim)
# ---------------------------------------------------------------------------
class AsmMacro:
    def __init__(self, name: str, params: list[tuple[str, str | None]], vararg_name: str | None, body: list[str]):
        self.name = name
        self.params = params
        self.vararg_name = vararg_name
        self.body = body


def _parse_macros(inc_path: Path) -> dict[str, AsmMacro]:
    macros: dict[str, AsmMacro] = {}
    lines = inc_path.read_text(encoding="utf-8").splitlines()
    i = 0
    while i < len(lines):
        raw = re.sub(r"(?<!\\)@.*", "", lines[i]).strip()
        m = re.match(r"^\.macro\s+([A-Za-z0-9_]+)(?:\s+(.*))?$", raw)
        if m:
            mname = m.group(1)
            param_str = (m.group(2) or "").strip()
            params: list[tuple[str, str | None]] = []
            vararg: str | None = None
            if param_str:
                raw_toks = _split_top_commas(param_str) if "," in param_str else param_str.split()
                for tok in raw_toks:
                    tok = tok.strip()
                    if not tok:
                        continue
                    if ":vararg" in tok:
                        vararg = tok.split(":")[0].strip()
                    else:
                        default = None
                        if "=" in tok:
                            pname_part, default = tok.split("=", 1)
                            default = default.strip()
                        else:
                            pname_part = tok
                        pname = pname_part.split(":")[0].strip()
                        params.append((pname, default))
            body: list[str] = []
            i += 1
            while i < len(lines):
                braw = re.sub(r"(?<!\\)@.*", "", lines[i]).strip()
                if braw == ".endm":
                    break
                if braw:
                    body.append(braw)
                i += 1
            macros[mname] = AsmMacro(mname, params, vararg, body)
        i += 1
    return macros


def _split_top_commas(s: str) -> list[str]:
    out: list[str] = []
    depth = 0
    cur: list[str] = []
    for ch in s:
        if ch in "([":
            depth += 1
            cur.append(ch)
        elif ch in ")]":
            depth = max(0, depth - 1)
            cur.append(ch)
        elif ch == "," and depth == 0:
            out.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
    if cur:
        out.append("".join(cur).strip())
    return out


def compile_asm_script(s_rel: str, macros: dict[str, AsmMacro], out_s: Path) -> Path:
    src = DECOMP / s_rel
    # Filter `.include` lines (C constants already come from `#include`, macro `.inc` we parse in Python)
    filtered_tmp = GEN_DIR / f"_{src.name}.precpp.s"
    clean_lines = []
    include_lines = []
    for line in src.read_text(encoding="utf-8").splitlines():
        if re.match(r"^\s*#include\b", line):
            include_lines.append(line.strip())
        if re.match(r"^\s*\.include\b", line):
            continue
        stripped = line.split("@")[0]
        clean_lines.append(stripped)
    filtered_tmp.write_text("\n".join(clean_lines) + "\n", encoding="utf-8")

    cpp_res = _run([
        "clang", "-E", "-P", "-nostdinc", "-x", "assembler-with-cpp",
        "-include", str(SHIM_INC / "wasm_predef.h"),
        f"-I{GEN_DIR / 'include'}",
        f"-I{SHIM_INC}",
        f"-I{DECOMP / 'include'}",
        str(filtered_tmp),
    ])
    preprocessed_lines = cpp_res.stdout.decode("utf-8", "replace").splitlines()

    # Expand macros and translate into wasm32 LLVM assembly data items
    out_items: list[str] = []
    func_decls: set[str] = set()
    sets: dict[str, str] = {"NULL": "0", "FALSE": "0", "TRUE": "1", "ANIM_ATTACKER": "0", "ANIM_TARGET": "1", "ANIM_ATK_PARTNER": "2", "ANIM_DEF_PARTNER": "3"}

    def _subst_sets(expr: str) -> str:
        def rep(m: re.Match[str]) -> str:
            w = m.group(0)
            return sets.get(w, w)
        return re.sub(r"\b[A-Za-z_][A-Za-z0-9_]*\b", rep, expr)

    def _emit_data_directive(cmd: str, arg_str: str) -> None:
        if not arg_str:
            return
        vals = _split_top_commas(arg_str)
        if cmd == ".byte":
            for v in vals:
                out_items.append(f"    .byte {_subst_sets(v)}")
        elif cmd == ".2byte":
            for v in vals:
                out_items.append(f"    .short {_subst_sets(v)}")
        elif cmd == ".4byte":
            for v in vals:
                sv = _subst_sets(v)
                out_items.append(f"    .long {sv}")
                # Track C visual/sound task function pointers referenced in .4byte
                tm = re.match(r"^(AnimTask_[A-Za-z0-9_]+|SoundTask_[A-Za-z0-9_]+)$", sv)
                if tm:
                    func_decls.add(tm.group(1))
        elif cmd == ".space":
            n = int(_subst_sets(vals[0]), 0)
            out_items.append(f"    .zero {n}")

    def _expand_macro(cmd: str, rest: str, depth: int = 0) -> None:
        if depth > 16:
            raise RuntimeError(f"Macro recursion too deep at {cmd} in {s_rel}")
        mac = macros.get(cmd)
        if not mac:
            raise RuntimeError(f"Unknown ASM macro/directive '{cmd}' in {s_rel}: {cmd} {rest}")

        call_args = _split_top_commas(rest) if rest else []
        if len(mac.params) > 1 and not mac.vararg_name and len(call_args) < len(mac.params) and len(call_args) == 1:
            # Handle GNU as space-separated args such as `setbyte sSTATCHANGER \stat | ...`
            space_m = re.match(r"^([A-Za-z_0-9()+\-*]+)\s+(.+)$", rest)
            if space_m and len(mac.params) == 2:
                call_args = [space_m.group(1).strip(), space_m.group(2).strip()]

        if cmd in ("createvisualtask", "createsoundtask", "callasm") and call_args and re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", call_args[0]):
            func_decls.add(call_args[0])
        bindings: dict[str, str] = {}
        for idx_p, (pname, pdef) in enumerate(mac.params):
            bindings[pname] = call_args[idx_p] if idx_p < len(call_args) else (pdef or "0")
        vararg_list = call_args[len(mac.params) :] if mac.vararg_name else []
        sorted_bindings = sorted(bindings.items(), key=lambda kv: -len(kv[0]))

        def _subst_bindings(text: str, use_sets: bool = False) -> str:
            res_s = text
            for k, v in sorted_bindings:
                rep_v = _subst_sets(v) if use_sets else v
                res_s = res_s.replace(f"\\{k}", rep_v)
            return res_s.replace("\\()", "")

        m_if_stack: list[bool] = [True]
        for bline in mac.body:
            if bline.startswith(".if "):
                cond = _subst_bindings(bline[4:].strip(), use_sets=True)
                eq_m = re.match(r"^(.+)==(.+)$", cond)
                res = False
                if eq_m:
                    l_val = eq_m.group(1).strip()
                    r_val = eq_m.group(2).strip()
                    try:
                        res = int(l_val, 0) == int(r_val, 0)
                    except ValueError:
                        res = l_val == r_val
                m_if_stack.append(m_if_stack[-1] and res)
                continue
            if bline == ".else":
                if len(m_if_stack) > 1:
                    m_if_stack[-1] = m_if_stack[-2] and (not m_if_stack[-1])
                continue
            if bline == ".endif":
                if len(m_if_stack) > 1:
                    m_if_stack.pop()
                continue
            if not m_if_stack[-1]:
                continue
            if re.match(r"^\.L[A-Za-z0-9_\\@]+:$", bline):
                continue

            sub = _subst_bindings(bline, use_sets=False)
            if mac.vararg_name and f"\\{mac.vararg_name}" in sub:
                if not vararg_list:
                    continue
                sub = sub.replace(f"\\{mac.vararg_name}", ", ".join(vararg_list))
            if "(.L" in sub and "/ 2" in sub:
                sub = f".byte {len(vararg_list)}"

            sp = sub.split(None, 1)
            scmd = sp[0]
            srest = sp[1].strip() if len(sp) > 1 else ""
            if scmd in (".byte", ".2byte", ".4byte", ".space"):
                _emit_data_directive(scmd, srest)
            elif scmd in macros:
                _expand_macro(scmd, srest, depth + 1)
            else:
                raise RuntimeError(f"Unhandled ASM line '{sub}' inside macro '{cmd}' in {s_rel}")

    if_stack: list[bool] = [True]
    for raw in preprocessed_lines:
        line = raw.strip()
        if not line:
            continue
        if line.startswith(".if "):
            cond = line[4:].strip()
            active = if_stack[-1] and ("REVISION" not in cond)
            if_stack.append(active)
            continue
        if line == ".else":
            if len(if_stack) > 1:
                if_stack[-1] = if_stack[-2] and (not if_stack[-1])
            continue
        if line == ".endif":
            if len(if_stack) > 1:
                if_stack.pop()
            continue
        if not if_stack[-1]:
            continue

        if line.startswith(".section"):
            continue
        if line.startswith(".align"):
            n = line.split()[1] if len(line.split()) > 1 else "2"
            out_items.append(f"    .p2align {n}")
            continue
        if line.startswith(".set ") or line.startswith(".equiv "):
            rest = line.split(None, 1)[1]
            k, v = [p.strip() for p in rest.split(",", 1)]
            sets[k] = _subst_sets(v)
            continue

        lm = re.match(r"^([A-Za-z_.][A-Za-z0-9_]*)\s*(:{1,2})$", line)
        if lm:
            lbl, colons = lm.group(1), lm.group(2)
            out_items.append(f"__LBL__:{lbl}:{1 if colons == '::' else 0}")
            continue

        parts = line.split(None, 1)
        cmd = parts[0]
        rest = parts[1].strip() if len(parts) > 1 else ""

        if cmd in (".byte", ".2byte", ".4byte", ".space"):
            _emit_data_directive(cmd, rest)
            continue

        _expand_macro(cmd, rest, 0)

    # Assemble clean wasm32 .s with .size on every label (llvm wasm32 backend requirement!)
    blob_sym = f"__wasm_{src.stem}_blob"
    asm_out: list[str] = []
    for fn in sorted(func_decls):
        asm_out.append(f"    .functype {fn} (i32) -> ()")
    asm_out.append(f'    .section .rodata.{src.stem},"",@')
    asm_out.append(f"    .globl {blob_sym}")
    asm_out.append(f"{blob_sym}:")

    # Track byte size per label by calculating data bytes between labels (giving >=1 byte or exact delta)
    # Using LLVM local expressions `.size Lbl, .Lnext_Lbl - Lbl` works natively inside `.rodata`!
    labels: list[tuple[int, str, bool]] = []
    for idx_i, item in enumerate(out_items):
        if item.startswith("__LBL__:"):
            _, lname, is_gl = item.split(":", 2)
            labels.append((idx_i, lname, is_gl == "1"))

    lbl_idx = 0
    for idx_i, item in enumerate(out_items):
        if item.startswith("__LBL__:"):
            _, lname, is_gl = item.split(":", 2)
            next_end = labels[lbl_idx + 1][1] if lbl_idx + 1 < len(labels) else f".Lend_{src.stem}"
            lbl_idx += 1
            if is_gl:
                asm_out.append(f"    .globl {lname}")
            asm_out.append(f"    .type {lname},@object")
            asm_out.append(f"{lname}:")
            asm_out.append(f"    .size {lname}, {next_end} - {lname}")
        else:
            asm_out.append(item)
    asm_out.append(f".Lend_{src.stem}:")
    asm_out.append(f"    .size {blob_sym}, .Lend_{src.stem} - {blob_sym}\n")

    out_s.parent.mkdir(parents=True, exist_ok=True)
    # Run C preprocessor on expanded directives so constants inside macro bodies (sSTATCHANGER, CMP_NOT_EQUAL, etc.) resolve!
    post_cpp_in = "\n".join(include_lines + asm_out) + "\n"
    post_cpp = _run(
        [
            "clang", "-E", "-P", "-nostdinc", "-x", "assembler-with-cpp",
            "-include", str(SHIM_INC / "wasm_predef.h"),
            f"-I{GEN_DIR / 'include'}",
            f"-I{SHIM_INC}",
            f"-I{DECOMP / 'include'}",
            "-",
        ],
        input_bytes=post_cpp_in.encode("utf-8"),
    )
    resolved_lines = [l for l in post_cpp.stdout.decode("utf-8", "replace").splitlines() if l.strip()]
    out_s.write_text("\n".join(resolved_lines) + "\n", encoding="utf-8")
    obj = OBJ_DIR / f"{src.stem}.asm.o"
    obj.parent.mkdir(parents=True, exist_ok=True)
    _run(["clang", "--target=wasm32", "-c", str(out_s), "-o", str(obj)])
    return obj


def compile_c_file(src_path: Path, is_decomp_c: bool) -> Path:
    OBJ_DIR.mkdir(parents=True, exist_ok=True)
    obj = OBJ_DIR / (src_path.stem + (".decomp.o" if is_decomp_c else ".hal.o"))
    if obj.exists() and obj.stat().st_mtime >= src_path.stat().st_mtime:
        return obj

    base_flags = [
        "-nostdinc",
        "-D__WASM__",
        "-include", str(SHIM_INC / "wasm_predef.h"),
        f"-iquote", str(GEN_DIR / "include"),
        f"-iquote", str(GEN_DIR / "src"),
        f"-iquote", str(SHIM_INC),
        f"-iquote", str(DECOMP / "include"),
        f"-iquote", str(DECOMP / "src"),
        f"-iquote", str(HAL_DIR),
        f"-isystem", str(SHIM_INC),
        f"-isystem", str(CLANG_RES_INC),
    ]

    if is_decomp_c:
        cpp = _run(["clang", "-E", "-P", *base_flags, str(src_path)])
        preproc = _run(
            [str(TOOLS_DIR / "preproc"), "-i", str(src_path), str(DECOMP / "charmap.txt")],
            cwd=GEN_DIR,
            input_bytes=cpp.stdout,
        )
        c_bytes = preproc.stdout
        if src_path.name == "pokemon.c":
            c_txt = c_bytes.decode("utf-8")
            c_txt = c_txt.replace(
                'u32 GetMonData2(struct Pokemon *mon, s32 field) __attribute__((alias("GetMonData3")));',
                'u32 GetMonData2(struct Pokemon *mon, s32 field) { return GetMonData3(mon, field, ((void *)0)); }',
            ).replace(
                'u32 GetBoxMonData2(struct BoxPokemon *boxMon, s32 field) __attribute__((alias("GetBoxMonData3")));',
                'u32 GetBoxMonData2(struct BoxPokemon *boxMon, s32 field) { return GetBoxMonData3(boxMon, field, ((void *)0)); }',
            )
            c_bytes = c_txt.encode("utf-8")
        elif src_path.name == "battle_main.c":
            c_txt = c_bytes.decode("utf-8")
            c_txt = "extern unsigned char gHostCustomEnemy;\n" + c_txt
            c_txt, n_pvp_decl = re.subn(
                r"extern\s+u8\s+FrWasm_IsPvpActive\s*\(\s*void\s*\)\s*;",
                "",
                c_txt,
            )
            assert n_pvp_decl == 1, f"Expected 1 FrWasm_IsPvpActive decl in battle_main.c, got {n_pvp_decl}"
            c_txt, n_pvp_use = re.subn(
                r"&&\s*!\s*FrWasm_IsPvpActive\s*\(\s*\)",
                "",
                c_txt,
            )
            assert n_pvp_use == 1, f"Expected 1 FrWasm_IsPvpActive use in battle_main.c, got {n_pvp_use}"
            c_txt, n_custom = re.subn(
                r"CreateNPCTrainerParty\(&gEnemyParty\[0\],\s*gTrainerBattleOpponent_A\);",
                "if (!gHostCustomEnemy) CreateNPCTrainerParty(&gEnemyParty[0], gTrainerBattleOpponent_A);",
                c_txt,
            )
            assert n_custom == 1, f"Expected 1 CreateNPCTrainerParty patch match in battle_main.c, got {n_custom}"
            c_bytes = c_txt.encode("utf-8")
        elif src_path.name == "battle_controller_opponent.c":
            c_txt = c_bytes.decode("utf-8")
            c_txt, n_act = re.subn(
                r"extern\s+u8\s+FrWasm_IsPvpActive\s*\(\s*void\s*\)\s*;\s*"
                r"extern\s+s32\s+FrWasm_ConsumePvpEnemyAction\s*\([^)]*\)\s*;\s*"
                r"if\s*\(\s*FrWasm_IsPvpActive\s*\(\s*\)\s*\)\s*\{[^}]*\{[^}]*\}[^}]*\}\s*else",
                "",
                c_txt,
            )
            assert n_act == 1, f"Expected 1 FrWasm_ConsumePvpEnemyAction block in battle_controller_opponent.c, got {n_act}"
            c_txt, n_sw = re.subn(
                r"extern\s+u8\s+FrWasm_IsPvpActive\s*\(\s*void\s*\)\s*;\s*"
                r"extern\s+s32\s+FrWasm_ConsumePvpEnemySwitch\s*\([^)]*\)\s*;\s*"
                r"if\s*\(\s*FrWasm_IsPvpActive\s*\(\s*\)\s*\)\s*\{[^}]*\}\s*else",
                "",
                c_txt,
            )
            assert n_sw == 1, f"Expected 1 FrWasm_ConsumePvpEnemySwitch block in battle_controller_opponent.c, got {n_sw}"
            c_bytes = c_txt.encode("utf-8")
        elif src_path.name == "battle_ai_script_commands.c":
            c_txt = c_bytes.decode("utf-8")
            c_txt = "extern unsigned char gHostCustomEnemy;\n" + c_txt
            c_txt, n_items = re.subn(
                r"if\s*\(\s*gTrainers\[gTrainerBattleOpponent_A\]\.items\[i\]\s*!=\s*0\s*\)",
                "if (!gHostCustomEnemy && gTrainers[gTrainerBattleOpponent_A].items[i] != 0)",
                c_txt,
            )
            assert n_items == 1, f"Expected 1 trainer items patch match in battle_ai_script_commands.c, got {n_items}"
            c_bytes = c_txt.encode("utf-8")
        elif src_path.name == "battle_script_commands.c":
            c_txt = c_bytes.decode("utf-8")
            c_txt = "extern unsigned int gHostXpMultiplier;\nextern unsigned int gHostLevelCap;\nextern unsigned char gHostGuaranteedCatch;\n" + c_txt
            # Avoid negative array index UB on ITEM_MASTER_BALL in Cmd_handleballthrow
            c_txt, n_ball = re.subn(
                r"ballMultiplier\s*=\s*sBallCatchBonuses\[gLastUsedItem\s*-\s*2\];",
                "ballMultiplier = (gLastUsedItem == 1) ? 255 : sBallCatchBonuses[gLastUsedItem - 2];",
                c_txt,
            )
            assert n_ball == 1, f"Expected 1 sBallCatchBonuses patch match in battle_script_commands.c, got {n_ball}"
            # Spec 09: Guaranteed tutorial catch (regular ball always succeeds with 3 shakes)
            c_txt, n_gc = re.subn(
                r"if\s*\(\s*odds\s*>\s*254\s*\)",
                "if (odds > 254 || gHostGuaranteedCatch)",
                c_txt,
            )
            assert n_gc == 1, f"Expected 1 odds > 254 patch match in battle_script_commands.c, got {n_gc}"
            # Spec 06: Apply host XP multiplier after base calculatedExp computation
            c_txt, n_exp = re.subn(
                r"(calculatedExp\s*=\s*gSpeciesInfo\[gBattleMons\[gBattlerFainted\]\.species\]\.expYield\s*\*\s*gBattleMons\[gBattlerFainted\]\.level\s*/\s*7;)",
                r"\1 calculatedExp = (u16)(((u32)calculatedExp * gHostXpMultiplier) > 65535u ? 65535u : ((u32)calculatedExp * gHostXpMultiplier));",
                c_txt,
            )
            assert n_exp == 1, f"Expected 1 calculatedExp patch match in battle_script_commands.c, got {n_exp}"
            # Spec 06: Enforce host level cap in Cmd_getexp (both case 2 check and case 3 guard)
            c_txt, n_cap2 = re.subn(
                r"(GetMonData2?\(&gPlayerParty\[gBattleStruct->expGetterMonId\],\s*56\))\s*==\s*100",
                r"\1 >= gHostLevelCap",
                c_txt,
            )
            assert n_cap2 == 1, f"Expected 1 Cmd_getexp == 100 level cap match, got {n_cap2}"
            c_txt, n_cap3 = re.subn(
                r"(GetMonData2?\(&gPlayerParty\[gBattleStruct->expGetterMonId\],\s*56\))\s*!=\s*100",
                r"\1 < gHostLevelCap",
                c_txt,
            )
            assert n_cap3 == 1, f"Expected 1 Cmd_getexp != 100 level cap match, got {n_cap3}"
            c_bytes = c_txt.encode("utf-8")
        elif src_path.name in ("m4a.c", "m4a_tables.c"):
            c_txt = c_bytes.decode("utf-8")
            c_txt = c_txt.replace("void SoundMainBTM(void);", "void SoundMainBTM(void *);")
            if src_path.name == "m4a.c":
                # Remove GBA-only hardware waits, ARM RAM-code copy, and mixed-arity dummy casts
                c_txt = (
                    "static void _wasm_dummy_cgb_oscoff(unsigned char ch) { (void)ch; }\n"
                    "static unsigned int _wasm_dummy_cgb_freq(unsigned char c, unsigned char k, unsigned char f) { (void)c; (void)k; (void)f; return 0; }\n"
                    + c_txt
                )
                c_txt = re.sub(
                    r"CpuCopy32\(\(void \*\)\(\(s32\)SoundMainRAM & ~1\), SoundMainRAM_Buffer, sizeof\(SoundMainRAM_Buffer\)\);",
                    "CpuFill32(0, SoundMainRAM_Buffer, sizeof(SoundMainRAM_Buffer));",
                    c_txt,
                )
                c_txt = re.sub(r'(?:__)?asm(?:__)?\("swi 0x2A"\);', "MPlayJumpTableCopy(gMPlayJumpTable);", c_txt)
                c_txt = c_txt.replace(
                    "void (*func)(void *) = *(&gMPlayJumpTable[34]);",
                    "void (*func)(void *) = (void (*)(void *))(*(&gMPlayJumpTable[34]));",
                ).replace(
                    "void (*func)(void *) = *(&gMPlayJumpTable[35]);",
                    "void (*func)(void *) = (void (*)(void *))(*(&gMPlayJumpTable[35]));",
                )
                c_txt = c_txt.replace("(CgbOscOffFunc)DummyFunc", "_wasm_dummy_cgb_oscoff")
                c_txt = c_txt.replace("(MidiKeyToCgbFreqFunc)DummyFunc", "_wasm_dummy_cgb_freq")
                # Hardware VBlank spin-waits cannot complete in synchronous WASM init
                c_txt = re.sub(r"while\s*\(\s*\*\(vu8 \*\)[^\n;]*159\s*\)\s*;\s*", "", c_txt)
            c_bytes = c_txt.encode("utf-8")
        elif src_path.name == "sound.c":
            c_txt = c_bytes.decode("utf-8")
            c_txt = (
                "void GbaAudioPushEvent(unsigned short kind, unsigned short id, short pan, short mode);\n"
                + c_txt
            )
            c_txt = c_txt.replace(
                "void PlayCryInternal(u16 species, s8 pan, s8 volume, u8 priority, u8 mode)\n{",
                "void PlayCryInternal(u16 species, s8 pan, s8 volume, u8 priority, u8 mode)\n{\n    GbaAudioPushEvent(2, species, pan, mode);",
            )
            c_txt = c_txt.replace(
                "void PlayBGM(u16 songNum)\n{",
                "void PlayBGM(u16 songNum)\n{\n    GbaAudioPushEvent(4, songNum, 0, 0);",
            )
            c_txt = c_txt.replace(
                "void PlaySE(u16 songNum)\n{",
                "void PlaySE(u16 songNum)\n{\n    GbaAudioPushEvent(1, songNum, 0, 0);",
            )
            c_txt = c_txt.replace(
                "void PlaySE12WithPanning(u16 songNum, s8 pan)\n{",
                "void PlaySE12WithPanning(u16 songNum, s8 pan)\n{\n    GbaAudioPushEvent(1, songNum, pan, 0);",
            )
            c_txt = c_txt.replace(
                "void PlayFanfare(u16 songNum)\n{",
                "void PlayFanfare(u16 songNum)\n{\n    GbaAudioPushEvent(3, songNum, 0, 0);",
            )
            c_bytes = c_txt.encode("utf-8")
        _run(
            ["clang", "--target=wasm32", "-O2", "-nostdlib", "-Wno-everything", "-c", "-x", "c", "-", "-o", str(obj)],
            input_bytes=c_bytes,
        )
    else:
        _run([
            "clang", "--target=wasm32", "-O2", "-nostdlib", "-Wall", "-Wextra",
            *base_flags,
            "-Wno-unused-parameter",
            "-c", str(src_path), "-o", str(obj),
        ])
    return obj


def build_sound_assets() -> list[Path]:
    """Convert DirectSound WAVs, Cry WAVs, and 347 MIDIs via pokefirered tools into WASM .o objects."""
    wav2agb = str(TOOLS_DIR / "wav2agb")
    mid2agb = str(TOOLS_DIR / "mid2agb")
    snd_gen = GEN_DIR / "sound"
    songs_gen = snd_gen / "songs"
    songs_gen.mkdir(parents=True, exist_ok=True)

    # 1. Convert DirectSound samples & compressed cries (.wav -> .bin)
    ds_inc_text = (DECOMP / "sound/direct_sound_data.inc").read_text(encoding="utf-8")
    ds_lines = ds_inc_text.splitlines()
    for rel_bin in re.findall(r'\.incbin\s+"([^"]+)"', ds_inc_text):
        wav_src = DECOMP / (rel_bin[:-4] + ".wav")
        bin_dst = snd_gen / rel_bin.removeprefix("sound/")
        bin_dst.parent.mkdir(parents=True, exist_ok=True)
        if not bin_dst.exists() or bin_dst.stat().st_mtime < wav_src.stat().st_mtime:
            if "/cries/" in rel_bin:
                _run([wav2agb, "-b", "-c", "-l", "1", "--no-pad", str(wav_src), str(bin_dst)])
            else:
                _run([wav2agb, "-b", str(wav_src), str(bin_dst)])

    # 2. Convert 347 MIDIs via mid2agb using midi.cfg parameters
    cfg_map: dict[str, list[str]] = {}
    for line in (DECOMP / "sound/songs/midi/midi.cfg").read_text(encoding="utf-8").splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            cfg_map[k.strip()] = v.strip().split()
    song_table_text = (DECOMP / "sound/song_table.inc").read_text(encoding="utf-8")
    song_entries = re.findall(r"^\s*song\s+([A-Za-z0-9_]+)\s*,\s*(\d+)\s*,\s*(\d+)", song_table_text, re.M)
    song_names = [name for name, _, _ in song_entries]
    for name in song_names:
        mid_src = DECOMP / "sound/songs/midi" / f"{name}.mid"
        s_dst = songs_gen / f"{name}.s"
        if not s_dst.exists() or s_dst.stat().st_mtime < mid_src.stat().st_mtime:
            flags = cfg_map.get(f"{name}.mid", [])
            _run([mid2agb, str(mid_src), str(s_dst), *flags])

    # 3. Assemble sound_data.asm.o (voicegroups, cry tables, keysplit, waves, player table, song table, samples)
    sound_data_s = GEN_DIR / "asm/sound_data.s"
    sound_data_obj = OBJ_DIR / "sound_data.asm.o"
    sound_deps = [
        DECOMP / "sound/voice_groups.inc",
        DECOMP / "sound/cry_tables.inc",
        DECOMP / "sound/keysplit_tables.inc",
        DECOMP / "sound/programmable_wave_data.inc",
        DECOMP / "sound/music_player_table.inc",
        DECOMP / "sound/song_table.inc",
        DECOMP / "sound/direct_sound_data.inc",
        Path(__file__).resolve(),
    ]
    if not sound_data_obj.exists() or sound_data_obj.stat().st_mtime < max(p.stat().st_mtime for p in sound_deps):
        sd_lines: list[str] = ['    .section .rodata.sound_data,"",@']
        lbl_counter = 0

        def _end_prev_lbl(out: list[str], cur_lbl: list[str | None]) -> None:
            if cur_lbl[0] is not None:
                lname = cur_lbl[0]
                end_lbl = f".Lend_sd_{lname}"
                out.append(f"{end_lbl}:")
                out.append(f"    .size {lname}, {end_lbl} - {lname}")
                cur_lbl[0] = None

        cur_lbl: list[str | None] = [None]

        def _open_lbl(out: list[str], lname: str, globalize: bool = True) -> None:
            _end_prev_lbl(out, cur_lbl)
            if globalize:
                out.append(f"    .globl {lname}")
            out.append(f"    .type {lname},@object")
            out.append(f"{lname}:")
            cur_lbl[0] = lname

        def _expand_voice_or_cry(line: str) -> list[str]:
            parts = line.split(None, 1)
            cmd = parts[0]
            args = [a.strip() for a in parts[1].split(",")] if len(parts) > 1 else []
            if cmd in (
                "voice_directsound",
                "voice_directsound_no_resample",
                "voice_directsound_reverse",
                "voice_directsound_compressed",
                "voice_directsound_compressed_reverse",
                "cry",
                "cry_reverse",
            ):
                if cmd == "cry":
                    t, key, pan, sample, a, d, s, r = "0x20", "60", "0", args[0], "255", "0", "255", "0"
                elif cmd == "cry_reverse":
                    t, key, pan, sample, a, d, s, r = "0x30", "60", "0", args[0], "255", "0", "255", "0"
                else:
                    tmap = {
                        "voice_directsound": "0",
                        "voice_directsound_no_resample": "0x8",
                        "voice_directsound_reverse": "0x10",
                        "voice_directsound_compressed": "0x20",
                        "voice_directsound_compressed_reverse": "0x30",
                    }
                    t = tmap[cmd]
                    key, pan, sample, a, d, s, r = args
                p = int(pan, 0)
                pan_b = str((0x80 | p) & 0xFF) if p != 0 else "0"
                return [
                    f"    .byte {t}, {key}, 0, {pan_b}",
                    f"    .4byte {sample}",
                    f"    .byte {a}, {d}, {s}, {r}",
                ]
            if cmd in ("voice_square_1", "voice_square_1_alt"):
                key, pan, swp, duty, a, d, s, r = args
                t = "1" if cmd == "voice_square_1" else "9"
                p = int(pan, 0)
                pan_b = str((0x80 | p) & 0xFF) if p != 0 else "0"
                return [
                    f"    .byte {t}, {key}, {pan_b}, {swp}, ({duty}) & 3, 0, 0, 0, ({a}) & 7, ({d}) & 7, ({s}) & 0xF, ({r}) & 7"
                ]
            if cmd in ("voice_square_2", "voice_square_2_alt"):
                key, pan, duty, a, d, s, r = args
                t = "2" if cmd == "voice_square_2" else "10"
                p = int(pan, 0)
                pan_b = str((0x80 | p) & 0xFF) if p != 0 else "0"
                return [
                    f"    .byte {t}, {key}, {pan_b}, 0, ({duty}) & 3, 0, 0, 0, ({a}) & 7, ({d}) & 7, ({s}) & 0xF, ({r}) & 7"
                ]
            if cmd in ("voice_programmable_wave", "voice_programmable_wave_alt"):
                key, pan, wptr, a, d, s, r = args
                t = "3" if cmd == "voice_programmable_wave" else "11"
                p = int(pan, 0)
                pan_b = str((0x80 | p) & 0xFF) if p != 0 else "0"
                return [
                    f"    .byte {t}, {key}, {pan_b}, 0",
                    f"    .4byte {wptr}",
                    f"    .byte ({a}) & 7, ({d}) & 7, ({s}) & 0xF, ({r}) & 7",
                ]
            if cmd in ("voice_noise", "voice_noise_alt"):
                key, pan, per, a, d, s, r = args
                t = "4" if cmd == "voice_noise" else "12"
                p = int(pan, 0)
                pan_b = str((0x80 | p) & 0xFF) if p != 0 else "0"
                return [
                    f"    .byte {t}, {key}, {pan_b}, 0, ({per}) & 1, 0, 0, 0, ({a}) & 7, ({d}) & 7, ({s}) & 0xF, ({r}) & 7"
                ]
            if cmd == "voice_keysplit":
                vg, ks = args
                return [f"    .byte 0x40, 0, 0, 0", f"    .4byte {vg}", f"    .4byte {ks}"]
            if cmd == "voice_keysplit_all":
                vg = args[0]
                return [f"    .byte 0x80, 0, 0, 0", f"    .4byte {vg}", f"    .4byte 0"]
            raise RuntimeError(f"Unknown sound directive: {line}")

        def _process_voice_file(lines: list[str]) -> None:
            for raw in lines:
                line = raw.split("@", 1)[0].strip()
                if not line:
                    continue
                if line == '.include "sound/cry_tables.inc"':
                    _process_voice_file((DECOMP / "sound/cry_tables.inc").read_text(encoding="utf-8").splitlines())
                    continue
                if line.startswith(".align"):
                    _end_prev_lbl(sd_lines, cur_lbl)
                    sd_lines.append("    .balign 4")
                    continue
                lm = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):{1,2}$", line)
                if lm:
                    _end_prev_lbl(sd_lines, cur_lbl)
                    sd_lines.append("    .balign 4")
                    _open_lbl(sd_lines, lm.group(1), True)
                    continue
                sd_lines.extend(_expand_voice_or_cry(line))

        _process_voice_file((DECOMP / "sound/voice_groups.inc").read_text(encoding="utf-8").splitlines())
        _end_prev_lbl(sd_lines, cur_lbl)

        # Keysplit tables (zero-pad negative base offset so KeySplitTableN[key] >= 0 is legal in C)
        for raw in (DECOMP / "sound/keysplit_tables.inc").read_text(encoding="utf-8").splitlines():
            line = raw.split("@", 1)[0].strip()
            if not line:
                continue
            sm = re.match(r"^\.set\s+([A-Za-z0-9_]+)\s*,\s*\.\s*-\s*(\d+)$", line)
            if sm:
                _end_prev_lbl(sd_lines, cur_lbl)
                pad_n = int(sm.group(2))
                sd_lines.append("    .balign 4")
                _open_lbl(sd_lines, sm.group(1), False)
                sd_lines.append(f"    .space {pad_n}")
                continue
            if line.startswith(".byte"):
                # Note KeySplitTable indices start AFTER pad_n if placed before label? Wait:
                # In GBA `.set Tbl, . - 36`, bytes emitted after `.set` live at Tbl + 36!
                # Our `_open_lbl` put `Tbl:` BEFORE `.space 36`, so `.byte 0 @ 36` lands right at Tbl + 36!
                sd_lines.append(f"    {line}")
        _end_prev_lbl(sd_lines, cur_lbl)

        # Programmable wave samples
        for raw in (DECOMP / "sound/programmable_wave_data.inc").read_text(encoding="utf-8").splitlines():
            line = raw.split("@", 1)[0].strip()
            if not line:
                continue
            lm = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):{1,2}$", line)
            if lm:
                _end_prev_lbl(sd_lines, cur_lbl)
                sd_lines.append("    .balign 4")
                _open_lbl(sd_lines, lm.group(1), True)
            elif line.startswith(".incbin"):
                m = re.search(r'"([^"]+)"', line)
                if m:
                    sd_lines.append(f'    .incbin "{DECOMP / m.group(1)}"')
        _end_prev_lbl(sd_lines, cur_lbl)

        # Music player table (rodata only; gMPlayTrack_* defined in m4a_mixer.c BSS)
        sd_lines.append("    .balign 4")
        _open_lbl(sd_lines, "gMPlayTable", True)
        for info, trk, ntrk, flag in (
            ("gMPlayInfo_BGM", "gMPlayTrack_BGM", 10, 0),
            ("gMPlayInfo_SE1", "gMPlayTrack_SE1", 3, 1),
            ("gMPlayInfo_SE2", "gMPlayTrack_SE2", 9, 1),
            ("gMPlayInfo_SE3", "gMPlayTrack_SE3", 1, 0),
        ):
            sd_lines.extend([
                f"    .4byte {info}",
                f"    .4byte {trk}",
                f"    .byte {ntrk}, 0",
                f"    .2byte {flag}",
            ])
        _end_prev_lbl(sd_lines, cur_lbl)

        # Song table
        sd_lines.append("    .balign 4")
        _open_lbl(sd_lines, "gSongTable", True)
        for sname, ms, me in song_entries:
            sd_lines.append(f"    .4byte {sname}")
            sd_lines.append(f"    .2byte {ms}, {me}")
        _end_prev_lbl(sd_lines, cur_lbl)

        # DirectSound samples + Cries
        for raw in ds_lines:
            line = raw.split("@", 1)[0].strip()
            if not line or line.startswith(".align"):
                continue
            lm = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):{1,2}$", line)
            if lm:
                _end_prev_lbl(sd_lines, cur_lbl)
                sd_lines.append("    .balign 4")
                _open_lbl(sd_lines, lm.group(1), False)
            elif line.startswith(".incbin"):
                m = re.search(r'"([^"]+)"', line)
                if m:
                    rel_bin = m.group(1).removeprefix("sound/")
                    sd_lines.append(f'    .incbin "{snd_gen / rel_bin}"')
        _end_prev_lbl(sd_lines, cur_lbl)

        sound_data_s.parent.mkdir(parents=True, exist_ok=True)
        sound_data_s.write_text("\n".join(sd_lines) + "\n", encoding="utf-8")
        _run(["clang", "--target=wasm32", "-c", str(sound_data_s), "-o", str(sound_data_obj)])

    # 4. Assemble all 347 songs in 8 cached WASM modules
    # Parse MPlayDef.s constants once
    base_equs: dict[str, int] = {}
    for raw in (DECOMP / "sound/MPlayDef.s").read_text(encoding="utf-8").splitlines():
        line = raw.split("@", 1)[0].strip()
        if not line:
            continue
        em = re.match(r"^\.equ\s+([A-Za-z0-9_]+)\s*,\s*(.+)$", line)
        if em:
            k, expr = em.group(1), em.group(2).strip().replace("/", "//")
            base_equs[k] = int(eval(expr, {"__builtins__": None}, base_equs))

    song_objs: list[Path] = [sound_data_obj]
    batch_count = 8
    batch_size = (len(song_names) + batch_count - 1) // batch_count
    for bi in range(batch_count):
        chunk = song_names[bi * batch_size : (bi + 1) * batch_size]
        if not chunk:
            continue
        batch_s = GEN_DIR / f"asm/sound_songs_{bi}.s"
        batch_obj = OBJ_DIR / f"sound_songs_{bi}.asm.o"
        deps = [songs_gen / f"{n}.s" for n in chunk] + [DECOMP / "sound/MPlayDef.s", Path(__file__).resolve()]
        if not batch_obj.exists() or batch_obj.stat().st_mtime < max(p.stat().st_mtime for p in deps):
            out: list[str] = ['    .section .rodata.songs,"",@']
            for sname in chunk:
                grp_sym = "voicegroup000"
                song_env = dict(base_equs)
                song_lines = (songs_gen / f"{sname}.s").read_text(encoding="utf-8").splitlines()
                filtered: list[str] = []
                for raw in song_lines:
                    line = raw.split("@", 1)[0].strip()
                    if not line:
                        continue
                    if line.startswith('.include') or line.startswith('.section') or line == '.end':
                        continue
                    gm = re.match(r"^\.equ\s+" + re.escape(sname) + r"_grp\s*,\s*([A-Za-z0-9_]+)$", line)
                    if gm:
                        grp_sym = gm.group(1)
                        continue
                    em = re.match(r"^\.equ\s+([A-Za-z0-9_]+)\s*,\s*(.+)$", line)
                    if em:
                        k, expr = em.group(1), em.group(2).strip().replace("/", "//")
                        song_env[k] = int(eval(expr, {"__builtins__": None}, song_env))
                        continue
                    filtered.append(line)
                cur_slbl: list[str | None] = [None]

                def _close_slbl() -> None:
                    if cur_slbl[0] is not None:
                        ln = cur_slbl[0]
                        out.append(f".Lend_{ln}:")
                        out.append(f"    .size {ln}, .Lend_{ln} - {ln}")
                        cur_slbl[0] = None

                for line in filtered:
                    if line.startswith(".global ") or line.startswith(".globl "):
                        continue
                    if line.startswith(".align"):
                        _close_slbl()
                        out.append("    .balign 4")
                        continue
                    lm = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):$", line)
                    if lm:
                        _close_slbl()
                        lname = lm.group(1)
                        if lname == sname:
                            out.append(f"    .globl {lname}")
                        out.append(f"    .type {lname},@object")
                        out.append(f"{lname}:")
                        cur_slbl[0] = lname
                        continue
                    if line.startswith(".word"):
                        arg = line[5:].strip()
                        if arg == f"{sname}_grp":
                            arg = grp_sym
                        out.append(f"    .4byte {arg}")
                        continue
                    if line.startswith(".byte"):
                        items = [it.strip() for it in line[5:].split(",") if it.strip()]
                        vals = [str(int(eval(it.replace("/", "//"), {"__builtins__": None}, song_env)) & 0xFF) for it in items]
                        out.append("    .byte " + ", ".join(vals))
                        continue
                    out.append(f"    {line}")
                _close_slbl()
            batch_s.write_text("\n".join(out) + "\n", encoding="utf-8")
            _run(["clang", "--target=wasm32", "-c", str(batch_s), "-o", str(batch_obj)])
        song_objs.append(batch_obj)
    return song_objs


def build_wasm(check_link_only: bool = False) -> int:
    ensure_tools()
    generate_headers()
    incbins = collect_incbin_paths()
    n_conv = convert_referenced_assets(incbins)
    if n_conv > 0:
        print(f"Converted {n_conv} GBA binary assets into {GEN_DIR / 'graphics'}")

    macros_bs = _parse_macros(DECOMP / "asm/macros/battle_script.inc")
    macros_ai = _parse_macros(DECOMP / "asm/macros/battle_ai_script.inc")
    macros_anim = {}
    if (DECOMP / "asm/macros.inc").exists():
        macros_anim.update(_parse_macros(DECOMP / "asm/macros.inc"))
    macros_anim.update(_parse_macros(DECOMP / "asm/macros/battle_anim_script.inc"))

    objs: list[Path] = []
    for s_rel, s_macros in (
        ("data/battle_scripts_1.s", macros_bs),
        ("data/battle_scripts_2.s", macros_bs),
        ("data/battle_ai_scripts.s", macros_ai),
        ("data/battle_anim_scripts.s", macros_anim),
    ):
        objs.append(compile_asm_script(s_rel, s_macros, GEN_DIR / "asm" / (Path(s_rel).stem + ".s")))

    extra_c = GEN_DIR / "src" / "extra_data.c"
    extra_c.parent.mkdir(parents=True, exist_ok=True)
    extra_src = '''#include "global.h"
#include "pokedex.h"
#include "event_scripts.h"
#include "constants/species.h"
#include "data/text/nature_names.h"
static const u8 gExpandedPlaceholder_PokedexDescription[] = _("");
#include "data/pokemon/pokedex_text.h"
#include "data/pokemon/pokedex_entries.h"

const u16 gDefaultWeatherSpritePalette[] = INCBIN_U16("graphics/weather/default.gbapal");
const u8 gWeatherFogHorizontalTiles[] = INCBIN_U8("graphics/weather/fog_horizontal.4bpp");

const u8 Text_MonSentToBoxInSomeonesPC[] = _("{STR_VAR_2} was transferred to\\nSomeone's PC.\\pIt was placed in \\nBOX “{STR_VAR_1}.”");
const u8 Text_MonSentToBoxInBillsPC[] = _("{STR_VAR_2} was transferred to\\nBILL'S PC.\\pIt was placed in \\nBOX “{STR_VAR_1}.”");
const u8 Text_MonSentToBoxSomeonesBoxFull[] = _("BOX “{STR_VAR_3}” on\\nSomeone's PC was full.\\p{STR_VAR_2} was transferred to\\nBOX “{STR_VAR_1}.”");
const u8 Text_MonSentToBoxBillsBoxFull[] = _("BOX “{STR_VAR_3}” on\\nBILL'S PC was full.\\p{STR_VAR_2} was transferred to\\nBOX “{STR_VAR_1}.”");
'''
    if not extra_c.exists() or extra_c.read_text(encoding="utf-8") != extra_src:
        extra_c.write_text(extra_src, encoding="utf-8")
    objs.append(compile_c_file(extra_c, is_decomp_c=True))

    for name in ENGINE_C_SRCS:
        objs.append(compile_c_file(DECOMP / "src" / name, is_decomp_c=True))

    objs.extend(build_sound_assets())

    for hal_c in sorted(HAL_DIR.glob("*.c")):
        objs.append(compile_c_file(hal_c, is_decomp_c=False))

    OUT_WASM.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        str(WASM_LINKER), *WASM_LINKER_PREFIX_ARGS, "--no-entry", "--error-limit=0",
        "--export=fr_init",
        "--export=fr_reset_party_and_bag",
        "--export=fr_set_player_mon",
        "--export=fr_set_player_mon_extra",
        "--export=fr_set_enemy_mon",
        "--export=fr_set_bag_item",
        "--export=fr_start_wild_battle",
        "--export=fr_start_trainer_battle",
        "--export=fr_step_frame",
        "--export=fr_step_until_input",
        "--export=fr_get_framebuffer_ptr",
        "--export=fr_get_input_state",
        "--export=fr_submit_input",
        "--export=fr_get_battle_outcome",
        "--export=fr_poll_sound_event",
        "--export=fr_get_audio_buffer_ptr",
        "--export=fr_render_audio_samples",
        "--export=fr_render_audio",
        "--export=fr_render_audio_samples",
        "--export=fr_get_audio_buffer_ptr",
        "--export=fr_get_bgm_status",
        "--export=fr_play_bgm",
        "--export=fr_stop_bgm",
        "--export=fr_play_se",
        "--export=fr_play_fanfare",
        "--export=fr_play_cry",
        "--export=fr_stop_all_sound",
        "--export=fr_get_player_mon_stat",
        "--export=fr_get_enemy_mon_stat",
        "--export=fr_get_box_mon_stat",
        "--export=fr_get_bag_qty",
        "--export=fr_get_money",
        "--export=fr_set_money",
        "--export=fr_get_player_party_count",
        "--export=fr_set_badges",
        "--export=fr_set_xp_multiplier",
        "--export=fr_set_level_cap",
        "--export=fr_set_custom_enemy",
        "--export=fr_set_guaranteed_catch",
        "--export=fr_get_pokedex_caught",
        "--export=fr_set_pokedex_caught",
        "--export=fr_is_forced_switch",
        "--export=fr_get_displayed_text_ptr",
        "--export=fr_get_active_mon_species",
        "--export=fr_get_active_move_id",
        "--export=fr_get_active_move_pp",
        "--export=fr_get_active_move_max_pp",
        "--export=fr_get_cursor_state",
        "--export=fr_get_diag",
        "--export=fr_get_debug",
        *[str(o) for o in objs],
        "-o", str(OUT_WASM),
    ]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        undef = sorted({l.split("undefined symbol:")[1].strip() for l in r.stderr.splitlines() if "undefined symbol:" in l})
        print(f"Link failed with {len(undef)} undefined symbols:")
        for u in undef:
            print(" ", u)
        if not undef:
            print(r.stderr[:2000])
        if check_link_only:
            return len(undef)
        raise SystemExit(1)

    ensure_firered_font()
    print(f"Linked {OUT_WASM} ({OUT_WASM.stat().st_size // 1024} KB) from {len(objs)} WASM modules")
    return 0


def ensure_firered_font() -> None:
    """Generate client/public/assets/fonts/firered.ttf directly from pokefirered's latin_normal font."""
    font_png = DECOMP / "graphics" / "fonts" / "latin_normal.png"
    text_c = DECOMP / "src" / "text.c"
    charmap_txt = DECOMP / "charmap.txt"
    sources = (font_png, text_c, charmap_txt)
    if OUT_FONT.exists():
        out_mtime = OUT_FONT.stat().st_mtime
        if all(p.stat().st_mtime <= out_mtime for p in sources):
            return

    try:
        from fontTools.fontBuilder import FontBuilder
        from fontTools.pens.ttGlyphPen import TTGlyphPen
    except ImportError:
        print("Warning: fontTools not available; skipping firered.ttf generation")
        return

    src_text = text_c.read_text(encoding="utf-8")
    m_widths = re.search(r"sFontNormalLatinGlyphWidths\[\]\s*=\s*\{([^}]+)\}", src_text, re.DOTALL)
    if not m_widths:
        raise RuntimeError("Could not parse sFontNormalLatinGlyphWidths from src/text.c")
    widths = [int(x) for x in re.findall(r"\b\d+\b", m_widths.group(1))]

    cmap: dict[int, int] = {}
    for raw_line in charmap_txt.read_text(encoding="utf-8").splitlines():
        line = raw_line.split("@", 1)[0].strip()
        if not line or "=" not in line:
            continue
        lhs, rhs = (part.strip() for part in line.split("=", 1))
        if not re.fullmatch(r"[0-9A-Fa-f]{2}", rhs):
            continue
        glyph_id = int(rhs, 16)
        if len(lhs) >= 3 and lhs.startswith("'") and lhs.endswith("'"):
            ch = lhs[1:-1]
            if ch == "\\'":
                ch = "'"
            elif ch == "\\\\":
                ch = "\\"
            if len(ch) == 1:
                cmap.setdefault(ord(ch), glyph_id)
    cmap.setdefault(ord("$"), 0xFF)
    cmap[ord(" ")] = 0x00

    sheet = np.array(Image.open(font_png))
    cols = sheet.shape[1] // 16
    unit = 64  # 16 px * 64 = 1024 unitsPerEm
    baseline_row = 12  # ascender rows above baseline

    glyph_order = [".notdef"]
    glyph_metrics: dict[str, tuple[int, int]] = {".notdef": (7 * unit, 0)}
    glyph_rects: dict[str, list[tuple[int, int, int, int]]] = {".notdef": []}
    code_to_name: dict[int, str] = {}

    for cp, gid in sorted(cmap.items()):
        gname = f"g_{gid:02X}"
        code_to_name[cp] = gname
        if gname in glyph_metrics:
            continue
        glyph_order.append(gname)
        gx = (gid % cols) * 16
        gy = (gid // cols) * 16
        tile = sheet[gy:gy + 16, gx:gx + 16]
        fg = tile == 1
        rects: list[tuple[int, int, int, int]] = []
        for y in range(16):
            for x in range(16):
                if fg[y, x]:
                    x0 = x * unit
                    y1 = (baseline_row - y) * unit
                    rects.append((x0, y1 - unit, x0 + unit, y1))
        adv_px = (widths[gid] if gid < len(widths) else 6) + (0 if gid == 0 else 1)
        glyph_metrics[gname] = (max(adv_px, 3) * unit, 0)
        glyph_rects[gname] = rects

    fb = FontBuilder(1024, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(code_to_name)

    glyf_map: dict[str, Any] = {}
    for gname in glyph_order:
        pen = TTGlyphPen(None)
        for x0, y0, x1, y1 in glyph_rects[gname]:
            pen.moveTo((x0, y0))
            pen.lineTo((x1, y0))
            pen.lineTo((x1, y1))
            pen.lineTo((x0, y1))
            pen.closePath()
        glyf_map[gname] = pen.glyph()

    fb.setupGlyf(glyf_map)
    fb.setupHorizontalMetrics(glyph_metrics)
    fb.setupHorizontalHeader(ascent=768, descent=-192)
    fb.setupNameTable({"familyName": "FireRedPixel", "styleName": "Regular"})
    fb.setupOS2()
    fb.setupPost()

    OUT_FONT.parent.mkdir(parents=True, exist_ok=True)
    fb.save(str(OUT_FONT))
    print(f"Generated {OUT_FONT} ({OUT_FONT.stat().st_size} B, {len(glyph_order)} glyphs)")


if __name__ == "__main__":
    build_wasm("--check" in sys.argv)
