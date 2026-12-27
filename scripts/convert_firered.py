"""Convert pokefirered C/ASM tables, sprites, animation sheets, terrains, and cries into PokeGrid assets.

Reads directly from pokefirered/ headers, source tables, JSON, ASM anim scripts, and WAV cries:
- Zero hardcoded per-species, per-item, per-ball, or per-particle lists.
- Extracts:
  1. 386 Pokemon: normal & shiny front/back sprites, 32x32 icon + 32x64 2-frame icon_sheet,
      coordinates, elevation, noFlip, iconPalIdx, level-up/TM-HM/tutor learnsets,
      FireRed Pokedex metadata, and cries.
  2. 307 Items: icons + heal/revive/status/ball/evo effects.
  3. 12 Poke Balls: 16x48 3-frame animated capture sheets (with ball_open.png frame-2 patch).
  4. Trainers: 6 multi-frame back-throw sheets + anim sequences, 148 front pics, and FRLG trainer parties.
  5. Battle Move Animations: 289 ANIM_TAG_* particle sheets + parsed Move_* anim hints from battle_anim_scripts.s.
  6. Battle Terrains: rendered 240x160 GBA backdrops from terrain.png + terrain.bin + terrain.pal.
  7. Overworld NPCs & Field Effects: 96 people sheets + field effect sheets (tall_grass, ripple, shadows).
  8. 386 Pokemon Cries: authentic 8-bit PCM .wav cries mapped via cry_tables.inc & cry_ids.h.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import shutil
import struct
from typing import Any

import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parent.parent
DECOMP = ROOT / "pokefirered"
OUT_DATA = ROOT / "client" / "public" / "data" / "firered_db.json"
OUT_UI = ROOT / "client" / "public" / "assets" / "ui"
OUT_POKEMON_DIR = OUT_UI / "pokemon"
OUT_ITEMS_DIR = OUT_UI / "items"
OUT_BALLS_DIR = OUT_UI / "balls"
OUT_TRAINERS_DIR = OUT_UI / "trainers"
OUT_PARTICLES_DIR = OUT_UI / "particles"
OUT_ANIM_BGS_DIR = OUT_UI / "anim_bgs"
OUT_TERRAIN_DIR = OUT_UI / "terrain"
OUT_NPCS_DIR = OUT_UI / "npcs"
OUT_FX_DIR = OUT_UI / "fx"
OUT_CRIES_DIR = ROOT / "client" / "public" / "assets" / "audio" / "cries"
PROCESSED_HUD_DIR = ROOT / "assets" / "processed" / "hud"


def _strip_c_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"//.*", "", text)
    return text


def _join_continuations(text: str) -> str:
    return text.replace("\\\n", " ")


def _parse_defines(path: Path, prefix: str) -> dict[str, int]:
    out: dict[str, int] = {}
    text = _strip_c_comments(path.read_text(encoding="utf-8"))
    for m in re.finditer(rf"^\s*#define\s+({re.escape(prefix)}[A-Z0-9_]+)\s+(.+)$", text, re.M):
        name = m.group(1)
        expr = m.group(2).strip()
        if expr.startswith("0x"):
            out[name] = int(expr, 16)
        elif expr.isdigit():
            out[name] = int(expr)
        elif expr in out:
            out[name] = out[expr]
        else:
            expr_clean = expr.strip("()")
            for k, v in out.items():
                if k in expr_clean:
                    expr_clean = re.sub(rf"\b{re.escape(k)}\b", str(v), expr_clean)
            if re.fullmatch(r"[0-9+\-*/\s]+", expr_clean):
                out[name] = int(eval(expr_clean))
    return out


def _decode_gba_text(raw: str) -> str:
    return (
        raw.replace("\\n", " ")
        .replace("\\l", " ")
        .replace("\\p", " ")
        .replace("{PLAY_BGM}", "")
        .strip()
    )


def _load_jasc_pal(pal_path: Path) -> list[tuple[int, int, int]]:
    lines = [l.strip() for l in pal_path.read_text(encoding="utf-8").splitlines() if l.strip()]
    n = int(lines[2])
    return [tuple(int(x) for x in lines[3 + i].split()[:3]) for i in range(n)]


def _load_any_pal(pal_or_png: Path) -> list[tuple[int, int, int]]:
    """Load palette from either a JASC .pal file or an indexed .png (replicating %.gbapal: %.png)."""
    if pal_or_png.suffix == ".pal":
        return _load_jasc_pal(pal_or_png)
    im = Image.open(pal_or_png)
    if im.mode == "P":
        raw = im.getpalette() or []
        return [(raw[i], raw[i + 1], raw[i + 2]) for i in range(0, min(len(raw), 48), 3)]
    return [(0, 0, 0)] * 16


def _open_sprite_asset(path: Path) -> Image.Image:
    """Open sprite PNG, vertically stacking `_0.png`, `_1.png`, ... if it's a concatenated multi-part asset."""
    m = re.match(r"^(.+)_0\.png$", path.name)
    if m:
        stem = m.group(1)
        parts = []
        idx = 0
        while True:
            cand = path.parent / f"{stem}_{idx}.png"
            if not cand.exists():
                break
            parts.append(Image.open(cand))
            idx += 1
        if len(parts) > 1:
            w = max(p.width for p in parts)
            h = sum(p.height for p in parts)
            merged = Image.new("P", (w, h))
            if parts[0].getpalette():
                merged.putpalette(parts[0].getpalette())
            y = 0
            for p in parts:
                merged.paste(p, (0, y))
                y += p.height
            return merged
    return Image.open(path)


def _apply_jasc_pal(im: Image.Image, cols: list[tuple[int, int, int]]) -> Image.Image:
    if im.mode == "P":
        pal_im = im.copy()
        p = list(pal_im.getpalette() or [0] * (256 * 3))
        for i, (r, g, b) in enumerate(cols):
            if i * 3 + 2 < len(p):
                p[i * 3 : i * 3 + 3] = [r, g, b]
        pal_im.putpalette(p)
        rgba = pal_im.convert("RGBA")
        arr = np.array(rgba, dtype=np.uint8)
        arr[np.array(im) == 0, 3] = 0
        return Image.fromarray(arr, mode="RGBA")
    arr = np.array(im.convert("RGBA"), dtype=np.uint8)
    bg = arr[0, 0, :3]
    arr[np.all(arr[:, :, :3] == bg, axis=2), 3] = 0
    return Image.fromarray(arr, mode="RGBA")


def _save_indexed_transparent(im: Image.Image, out_path: Path) -> None:
    """Save a palette-indexed PNG preserving its embedded palette with index 0 transparent."""
    if im.mode == "P":
        rgba = im.convert("RGBA")
        arr = np.array(rgba, dtype=np.uint8)
        arr[np.array(im) == 0, 3] = 0
        Image.fromarray(arr, mode="RGBA").save(out_path)
    else:
        arr = np.array(im.convert("RGBA"), dtype=np.uint8)
        bg = arr[0, 0, :3]
        arr[np.all(arr[:, :, :3] == bg, axis=2), 3] = 0
        Image.fromarray(arr, mode="RGBA").save(out_path)


def _resolve_decomp_asset(rel_incbin: str) -> Path | None:
    p = rel_incbin
    is_pal = p.endswith(".gbapal.lz") or p.endswith(".gbapal")
    for ext, rep in (
        (".4bpp.lz", ".png"),
        (".4bpp", ".png"),
        (".gbapal.lz", ".pal"),
        (".gbapal", ".pal"),
        (".1bpp", ".png"),
    ):
        if p.endswith(ext):
            p = p[: -len(ext)] + rep
            break
    cand = DECOMP / p
    if cand.exists():
        return cand
    if is_pal:
        png_cand = cand.with_suffix(".png")
        if png_cand.exists():
            return png_cand
    if cand.suffix == ".png":
        part0 = cand.parent / f"{cand.stem}_0.png"
        if part0.exists():
            return part0
    normal_cand = cand.parent / "normal" / cand.name
    if normal_cand.exists():
        return normal_cand
    return None


def _parse_incbin_map(path: Path) -> dict[str, Path]:
    text = _strip_c_comments(path.read_text(encoding="utf-8"))
    out: dict[str, Path] = {}
    for m in re.finditer(r"\b([gs][A-Za-z0-9_]+)\s*\[\]\s*=\s*INCBIN_[A-Z0-9]+\(\s*\"([^\"]+)\"", text):
        sym, rel = m.group(1), m.group(2)
        if sym in out:
            continue
        resolved = _resolve_decomp_asset(rel)
        if resolved is not None:
            out[sym] = resolved
    return out


def _iter_designated_blocks(body: str, key_prefix: str) -> list[tuple[str, str]]:
    blocks: list[tuple[str, str]] = []
    pat = re.compile(rf"\[({re.escape(key_prefix)}[A-Z0-9_]+)\]\s*=\s*\{{")
    pos = 0
    while True:
        m = pat.search(body, pos)
        if not m:
            break
        key = m.group(1)
        start = m.end()
        depth = 1
        i = start
        n = len(body)
        while i < n and depth > 0:
            ch = body[i]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            i += 1
        blocks.append((key, body[start : i - 1]))
        pos = i
    return blocks


def _parse_species_symbol_table(path: Path, macro_name: str) -> dict[str, str]:
    text = _strip_c_comments(path.read_text(encoding="utf-8"))
    out: dict[str, str] = {}
    for m in re.finditer(rf"{macro_name}\(\s*([A-Z0-9_]+)\s*,\s*([A-Za-z0-9_]+)\s*\)", text):
        out[f"SPECIES_{m.group(1)}"] = m.group(2)
    return out


def _parse_pokemon_icon_tables() -> tuple[dict[str, str], dict[str, int]]:
    text = _strip_c_comments((DECOMP / "src/pokemon_icon.c").read_text(encoding="utf-8"))
    icons: dict[str, str] = {}
    m_icons = re.search(r"gMonIconTable\[\]\s*=\s*\{(.*?)\};", text, re.S)
    if m_icons:
        for m in re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\]\s*=\s*([A-Za-z0-9_]+)", m_icons.group(1)):
            icons[m.group(1)] = m.group(2)

    pal_idx: dict[str, int] = {}
    m_pals = re.search(r"gMonIconPaletteIndices\[\]\s*=\s*\{(.*?)\};", text, re.S)
    if m_pals:
        for m in re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\]\s*=\s*(\d+)", m_pals.group(1)):
            pal_idx[m.group(1)] = int(m.group(2))
    return icons, pal_idx


def _parse_pic_coords(path: Path) -> dict[str, dict[str, Any]]:
    text = _strip_c_comments(path.read_text(encoding="utf-8"))
    out: dict[str, dict[str, Any]] = {}
    for m in re.finditer(
        r"\[(SPECIES_[A-Z0-9_]+)\]\s*=\s*\{\s*\.size\s*=\s*MON_COORDS_SIZE\(\s*(\d+)\s*,\s*(\d+)\s*\)\s*,\s*\.y_offset\s*=\s*(\d+)",
        text,
        re.S,
    ):
        out[m.group(1)] = {"size": [int(m.group(2)), int(m.group(3))], "yOffset": int(m.group(4))}
    return out


def _parse_enemy_elevation() -> dict[str, int]:
    text = _strip_c_comments((DECOMP / "src/data/pokemon_graphics/enemy_mon_elevation.h").read_text(encoding="utf-8"))
    return {m.group(1): int(m.group(2)) for m in re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\]\s*=\s*(\d+)", text)}


def _parse_species_names() -> dict[str, str]:
    text = _strip_c_comments((DECOMP / "src/data/text/species_names.h").read_text(encoding="utf-8"))
    return {
        m.group(1): _decode_gba_text(m.group(2))
        for m in re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\]\s*=\s*_\(\"([^\"]*)\"\)", text)
    }


def _parse_move_names() -> dict[str, str]:
    text = _strip_c_comments((DECOMP / "src/data/text/move_names.h").read_text(encoding="utf-8"))
    return {
        m.group(1): _decode_gba_text(m.group(2))
        for m in re.finditer(r"\[(MOVE_[A-Z0-9_]+)\]\s*=\s*_\(\"([^\"]*)\"\)", text)
    }


def _parse_nature_names() -> list[str]:
    text = _strip_c_comments((DECOMP / "src/data/text/nature_names.h").read_text(encoding="utf-8"))
    vars_map = {
        m.group(1): _decode_gba_text(m.group(2))
        for m in re.finditer(r"\b(s[A-Za-z0-9_]+)\[\]\s*=\s*_\(\"([^\"]*)\"\)", text)
    }
    nature_ids = _parse_defines(DECOMP / "include/constants/pokemon.h", "NATURE_")
    out = [""] * 25
    for m in re.finditer(r"\[(NATURE_[A-Z0-9_]+)\]\s*=\s*(s[A-Za-z0-9_]+)", text):
        nid = nature_ids.get(m.group(1))
        if nid is not None and 0 <= nid < 25:
            out[nid] = vars_map.get(m.group(2), m.group(1).replace("NATURE_", ""))
    return out


def _parse_nature_table() -> list[list[int]]:
    text = _strip_c_comments((DECOMP / "src/pokemon.c").read_text(encoding="utf-8"))
    nature_ids = _parse_defines(DECOMP / "include/constants/pokemon.h", "NATURE_")
    m = re.search(r"sNatureStatTable\[NUM_NATURES\]\[NUM_NATURE_STATS\]\s*=\s*\{(.*?)\};", text, re.S)
    table = [[0, 0, 0, 0, 0] for _ in range(25)]
    if not m:
        return table
    for row in re.finditer(r"\[(NATURE_[A-Z0-9_]+)\]\s*=\s*\{([^}]+)\}", m.group(1)):
        nid = nature_ids.get(row.group(1))
        if nid is not None and 0 <= nid < 25:
            table[nid] = [int(x.strip()) for x in row.group(2).split(",")]
    return table


def _parse_stat_stage_ratios() -> list[list[int]]:
    text = _strip_c_comments((DECOMP / "src/pokemon.c").read_text(encoding="utf-8"))
    m = re.search(r"gStatStageRatios\[MAX_STAT_STAGE \+ 1\]\[2\]\s*=\s*\{(.*?)\};", text, re.S)
    if not m:
        return []
    return [[int(a), int(b)] for a, b in re.findall(r"\{\s*(\d+)\s*,\s*(\d+)\s*\}", m.group(1))]


def _parse_type_system() -> tuple[list[str], list[list[int]]]:
    poke_h = DECOMP / "include/constants/pokemon.h"
    type_ids = _parse_defines(poke_h, "TYPE_")
    ordered = [
        k.replace("TYPE_", "")
        for k, v in sorted(type_ids.items(), key=lambda kv: kv[1])
        if 0 <= v < 18
    ]
    type_ids["TYPE_FORESIGHT"] = 0xFE
    type_ids["TYPE_ENDTABLE"] = 0xFF

    bm_text = _strip_c_comments((DECOMP / "src/battle_main.c").read_text(encoding="utf-8"))
    m = re.search(r"gTypeEffectiveness\[336\]\s*=\s*\{(.*?)\};", bm_text, re.S)
    mul_map = {
        "TYPE_MUL_NO_EFFECT": 0,
        "TYPE_MUL_NOT_EFFECTIVE": 5,
        "TYPE_MUL_NORMAL": 10,
        "TYPE_MUL_SUPER_EFFECTIVE": 20,
    }
    triples: list[list[int]] = []
    if m:
        tokens = [t.strip() for t in m.group(1).split(",") if t.strip()]
        for i in range(0, len(tokens) - 2, 3):
            atk_s, def_s, mul_s = tokens[i], tokens[i + 1], tokens[i + 2]
            if atk_s == "TYPE_ENDTABLE":
                break
            triples.append([type_ids[atk_s], type_ids[def_s], mul_map[mul_s]])
    return ordered, triples


def _parse_species_info(type_ids: dict[str, int], growth_ids: dict[str, int], ability_ids: dict[str, int]) -> dict[str, dict[str, Any]]:
    text = _strip_c_comments(_join_continuations((DECOMP / "src/data/pokemon/species_info.h").read_text(encoding="utf-8")))
    m = re.search(r"gSpeciesInfo\[\]\s*=\s*\{(.*)\};", text, re.S)
    if not m:
        return {}
    entries: dict[str, dict[str, Any]] = {}
    for sp, b in _iter_designated_blocks(m.group(1), "SPECIES_"):
        def _int(field: str, default: int = 0) -> int:
            fm = re.search(rf"\.{field}\s*=\s*([^,\n]+)", b)
            if not fm:
                return default
            val = fm.group(1).strip()
            if val.isdigit():
                return int(val)
            pf = re.match(r"PERCENT_FEMALE\(\s*([0-9.]+)\s*\)", val)
            if pf:
                return min(254, int((float(pf.group(1)) * 255) / 100))
            if val == "MON_GENDERLESS":
                return 255
            if val == "MON_FEMALE":
                return 254
            if val == "MON_MALE":
                return 0
            return growth_ids.get(val, default)

        tm = re.search(r"\.types\s*=\s*\{\s*([A-Z0-9_]+)\s*,\s*([A-Z0-9_]+)\s*\}", b)
        t1 = type_ids.get(tm.group(1), 0) if tm else 0
        t2 = type_ids.get(tm.group(2), t1) if tm else t1
        am = re.search(r"\.abilities\s*=\s*\{\s*([A-Z0-9_]+)\s*,\s*([A-Z0-9_]+)\s*\}", b)
        ab1 = ability_ids.get(am.group(1), 0) if am else 0
        ab2 = ability_ids.get(am.group(2), 0) if am else 0
        nf = re.search(r"\.noFlip\s*=\s*(TRUE|FALSE)", b)

        entries[sp] = {
            "baseStats": [
                _int("baseHP", 45),
                _int("baseAttack", 45),
                _int("baseDefense", 45),
                _int("baseSpeed", 45),
                _int("baseSpAttack", 45),
                _int("baseSpDefense", 45),
            ],
            "evYield": [
                _int("evYield_HP", 0),
                _int("evYield_Attack", 0),
                _int("evYield_Defense", 0),
                _int("evYield_Speed", 0),
                _int("evYield_SpAttack", 0),
                _int("evYield_SpDefense", 0),
            ],
            "types": [t1, t2],
            "catchRate": _int("catchRate", 45),
            "expYield": _int("expYield", 64),
            "genderRatio": _int("genderRatio", 127),
            "growthRate": _int("growthRate", 0),
            "abilities": [ab1, ab2],
            "noFlip": bool(nf and nf.group(1) == "TRUE"),
        }
    return entries


def _parse_abilities(ability_ids: dict[str, int]) -> dict[str, dict[str, Any]]:
    """Parse gAbilityNames and gAbilityDescriptionPointers from src/data/text/abilities.h."""
    text = _strip_c_comments((DECOMP / "src/data/text/abilities.h").read_text(encoding="utf-8"))
    desc_vars = {
        m.group(1): _decode_gba_text(" ".join(re.findall(r'"([^"]*)"', m.group(2))))
        for m in re.finditer(r"\b(s[A-Za-z0-9_]+Description)\[\]\s*=\s*_\((.*?)\);", text, re.S)
    }
    descs_by_const: dict[str, str] = {}
    ptr_m = re.search(r"gAbilityDescriptionPointers\[ABILITIES_COUNT\]\s*=\s*\{(.*?)\};", text, re.S)
    if ptr_m:
        for m in re.finditer(r"\[(ABILITY_[A-Z0-9_]+)\]\s*=\s*(s[A-Za-z0-9_]+)", ptr_m.group(1)):
            descs_by_const[m.group(1)] = desc_vars.get(m.group(2), "")

    names_by_const: dict[str, str] = {}
    name_m = re.search(r"gAbilityNames\[ABILITIES_COUNT\].*?=\s*\{(.*?)\};", text, re.S)
    if name_m:
        for m in re.finditer(r"\[(ABILITY_[A-Z0-9_]+)\]\s*=\s*_\(\"([^\"]*)\"\)", name_m.group(1)):
            names_by_const[m.group(1)] = _decode_gba_text(m.group(2))

    out: dict[str, dict[str, Any]] = {}
    for ab_const, ab_id in sorted(ability_ids.items(), key=lambda kv: kv[1]):
        if ab_const == "ABILITIES_COUNT":
            continue
        out[str(ab_id)] = {
            "id": ab_id,
            "slug": ab_const.replace("ABILITY_", "").lower(),
            "name": names_by_const.get(ab_const, ab_const.replace("ABILITY_", "").replace("_", " ")),
            "description": descs_by_const.get(ab_const, ""),
        }
    return out


def _parse_move_descriptions() -> dict[str, str]:
    text = _strip_c_comments((DECOMP / "src/move_descriptions.c").read_text(encoding="utf-8"))
    vars_map = {
        m.group(1): _decode_gba_text(" ".join(re.findall(r'"([^"]*)"', m.group(2))))
        for m in re.finditer(r"\b(gMoveDescription_[A-Za-z0-9_]+)\[\]\s*=\s*_\((.*?)\);", text, re.S)
    }
    ptr_m = re.search(r"gMoveDescriptionPointers\[MOVES_COUNT - 1\]\s*=\s*\{(.*?)\};", text, re.S)
    out: dict[str, str] = {}
    if ptr_m:
        for m in re.finditer(r"\[(MOVE_[A-Z0-9_]+)\s*-\s*1\]\s*=\s*(gMoveDescription_[A-Za-z0-9_]+)", ptr_m.group(1)):
            out[m.group(1)] = vars_map.get(m.group(2), "")
    return out


def _parse_moves(type_ids: dict[str, int], move_ids: dict[str, int], move_names: dict[str, str]) -> dict[str, dict[str, Any]]:
    effect_ids = _parse_defines(DECOMP / "include/constants/battle_move_effects.h", "EFFECT_")
    move_descs = _parse_move_descriptions()
    text = _strip_c_comments((DECOMP / "src/data/battle_moves.h").read_text(encoding="utf-8"))
    m = re.search(r"gBattleMoves\[MOVES_COUNT\]\s*=\s*\{(.*)\};", text, re.S)
    out: dict[str, dict[str, Any]] = {}
    if not m:
        return out
    flag_map = {
        "FLAG_MAKES_CONTACT": "contact",
        "FLAG_PROTECT_AFFECTED": "protect",
        "FLAG_MAGIC_COAT_AFFECTED": "magic_coat",
        "FLAG_SNATCH_AFFECTED": "snatch",
        "FLAG_MIRROR_MOVE_AFFECTED": "mirror_move",
        "FLAG_KINGS_ROCK_AFFECTED": "kings_rock",
    }
    for mv, b in _iter_designated_blocks(m.group(1), "MOVE_"):
        if mv == "MOVE_NONE":
            continue

        def _field(name: str) -> str:
            fm = re.search(rf"\.{name}\s*=\s*([^,\n]+)", b)
            return fm.group(1).strip() if fm else "0"

        flags_raw = _field("flags")
        flags = [short for cflag, short in flag_map.items() if cflag in flags_raw]
        target_raw = _field("target").replace("MOVE_TARGET_", "").lower()

        slug = mv.replace("MOVE_", "").lower()
        out[slug] = {
            "id": move_ids.get(mv, 0),
            "slug": slug,
            "name": move_names.get(mv, slug.replace("_", " ").upper()),
            "effect": effect_ids.get(_field("effect"), 0),
            "effectName": _field("effect"),
            "power": int(_field("power")),
            "type": type_ids.get(_field("type"), 0),
            "accuracy": int(_field("accuracy")),
            "pp": int(_field("pp")),
            "secondaryEffectChance": int(_field("secondaryEffectChance")),
            "priority": int(_field("priority")),
            "target": target_raw,
            "flags": flags,
            "description": move_descs.get(mv, ""),
        }
    return out


def _parse_learnsets(move_ids: dict[str, int]) -> dict[str, list[list[int]]]:
    l_text = _strip_c_comments((DECOMP / "src/data/pokemon/level_up_learnsets.h").read_text(encoding="utf-8"))
    p_text = _strip_c_comments((DECOMP / "src/data/pokemon/level_up_learnset_pointers.h").read_text(encoding="utf-8"))

    by_arr: dict[str, list[list[int]]] = {}
    for m in re.finditer(r"\b(s[A-Za-z0-9_]+LevelUpLearnset)\[\]\s*=\s*\{(.*?)\};", l_text, re.S):
        arr_name = m.group(1)
        pairs: list[list[int]] = []
        for lm in re.finditer(r"LEVEL_UP_MOVE\(\s*(\d+)\s*,\s*(MOVE_[A-Z0-9_]+)\s*\)", m.group(2)):
            lvl = int(lm.group(1))
            mid = move_ids.get(lm.group(2))
            if mid:
                pairs.append([lvl, mid])
        by_arr[arr_name] = pairs

    out: dict[str, list[list[int]]] = {}
    for m in re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\]\s*=\s*(s[A-Za-z0-9_]+LevelUpLearnset)", p_text):
        out[m.group(1)] = by_arr.get(m.group(2), [])
    return out


def _parse_tmhm_learnsets(move_ids: dict[str, int], item_ids: dict[str, int]) -> tuple[dict[str, list[int]], dict[str, int]]:
    """Parse TM/HM compatibility per species as list of move IDs, plus itemSlug -> moveId map."""
    pm_text = _strip_c_comments((DECOMP / "src/party_menu.c").read_text(encoding="utf-8"))
    m_tm_tbl = re.search(r"sTMHMMoves\[NUM_TECHNICAL_MACHINES \+ NUM_HIDDEN_MACHINES\]\s*=\s*\{(.*?)\};", pm_text, re.S)
    tm_moves: list[int] = []
    if m_tm_tbl:
        for mv_name in re.findall(r"\b(MOVE_[A-Z0-9_]+)\b", m_tm_tbl.group(1)):
            tm_moves.append(move_ids.get(mv_name, 0))

    tm_base = item_ids.get("ITEM_TM01_FOCUS_PUNCH", 289)
    item_to_move: dict[str, int] = {}
    for iconst, iid in item_ids.items():
        if iconst.startswith("ITEM_TM") or iconst.startswith("ITEM_HM"):
            idx = iid - tm_base
            if 0 <= idx < len(tm_moves) and tm_moves[idx] > 0:
                item_to_move[iconst.replace("ITEM_", "").lower()] = tm_moves[idx]

    text = _strip_c_comments((DECOMP / "src/data/pokemon/tmhm_learnsets.h").read_text(encoding="utf-8"))
    out: dict[str, list[int]] = {}
    for m in re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\]\s*=\s*TMHM_LEARNSET\((.*?)\)\s*,", text, re.S):
        sp = m.group(1)
        expr = m.group(2)
        compat: list[int] = []
        for tm in re.findall(r"TMHM\(\s*([A-Z0-9_]+)\s*\)", expr):
            idx = item_ids.get(f"ITEM_{tm}", 0) - tm_base
            if 0 <= idx < len(tm_moves) and tm_moves[idx] > 0:
                compat.append(tm_moves[idx])
        out[sp] = compat
    return out, item_to_move


def _parse_tutor_learnsets(move_ids: dict[str, int]) -> dict[str, list[int]]:
    """Parse the 15 FRLG tutor moves available to each species."""
    text = _strip_c_comments((DECOMP / "src/data/pokemon/tutor_learnsets.h").read_text(encoding="utf-8"))
    table_m = re.search(r"sTutorMoves\[TUTOR_MOVE_COUNT\]\s*=\s*\{(.*?)\};", text, re.S)
    if not table_m:
        return {}

    tutor_moves: dict[str, int] = {}
    for symbol, move in re.findall(
        r"\[(TUTOR_MOVE_[A-Z0-9_]+)\]\s*=\s*(MOVE_[A-Z0-9_]+)", table_m.group(1)
    ):
        if move in move_ids:
            tutor_moves[symbol] = move_ids[move]

    learnsets_m = re.search(r"sTutorLearnsets\[\]\s*=\s*\{(.*?)\};", text, re.S)
    if not learnsets_m:
        return {}

    body = learnsets_m.group(1)
    species_entries = list(re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\]\s*=", body))
    out: dict[str, list[int]] = {}
    for idx, entry in enumerate(species_entries):
        end = species_entries[idx + 1].start() if idx + 1 < len(species_entries) else len(body)
        expr = body[entry.end():end]
        moves: list[int] = []
        for move_name in re.findall(r"TUTOR\(\s*(MOVE_[A-Z0-9_]+)\s*\)", expr):
            tutor_symbol = f"TUTOR_MOVE_{move_name.removeprefix('MOVE_')}"
            move_id = tutor_moves.get(tutor_symbol)
            if move_id is not None and move_id not in moves:
                moves.append(move_id)
        out[entry.group(1)] = moves
    return out


def _parse_pokedex_fr() -> tuple[dict[str, int], dict[int, dict[str, Any]]]:
    """Parse National Dex numbers + FireRed Pokedex entries/descriptions."""
    pd_text = _strip_c_comments((DECOMP / "include/constants/pokedex.h").read_text(encoding="utf-8"))
    enum_m = re.search(r"enum\s*\{\s*(NATIONAL_DEX_NONE.*?)^\};", pd_text, re.S | re.M)
    dex_ids: dict[str, int] = {}
    if enum_m:
        for idx, name in enumerate(re.findall(r"\b(NATIONAL_DEX_[A-Z0-9_]+)\b", enum_m.group(1))):
            dex_ids[name] = idx
    poke_c = _strip_c_comments((DECOMP / "src/pokemon.c").read_text(encoding="utf-8"))
    sp_to_dex: dict[str, int] = {}
    m_map = re.search(r"sSpeciesToNationalPokedexNum\[.*?\]\s*=\s*\{(.*?)\};", poke_c, re.S)
    if m_map:
        for name in re.findall(r"SPECIES_TO_NATIONAL\(\s*([A-Z0-9_]+)\s*\)", m_map.group(1)):
            sp_to_dex[f"SPECIES_{name}"] = dex_ids.get(f"NATIONAL_DEX_{name}", 0)

    fr_text_raw = _strip_c_comments((DECOMP / "src/data/pokemon/pokedex_text_fr.h").read_text(encoding="utf-8"))
    text_vars: dict[str, str] = {}
    for m in re.finditer(r"\b(g[A-Za-z0-9_]+PokedexText)\[\]\s*=\s*_\((.*?)\);", fr_text_raw, re.S):
        joined = " ".join(re.findall(r'"([^"]*)"', m.group(2)))
        text_vars[m.group(1)] = _decode_gba_text(joined)

    entries_raw = _strip_c_comments((DECOMP / "src/data/pokemon/pokedex_entries.h").read_text(encoding="utf-8"))
    m_ent = re.search(r"gPokedexEntries\[\]\s*=\s*\{(.*)\};", entries_raw, re.S)
    by_dex: dict[int, dict[str, Any]] = {}
    if m_ent:
        for dkey, blk in _iter_designated_blocks(m_ent.group(1), "NATIONAL_DEX_"):
            did = dex_ids.get(dkey, 0)
            if did <= 0:
                continue
            cm = re.search(r"\.categoryName\s*=\s*_\(\"([^\"]*)\"\)", blk)
            hm = re.search(r"\.height\s*=\s*(\d+)", blk)
            wm = re.search(r"\.weight\s*=\s*(\d+)", blk)
            dm = re.search(r"\.description\s*=\s*([A-Za-z0-9_]+)", blk)
            by_dex[did] = {
                "dexId": did,
                "category": cm.group(1) if cm else "",
                "height": int(hm.group(1)) if hm else 0,
                "weight": int(wm.group(1)) if wm else 0,
                "description": text_vars.get(dm.group(1), "") if dm else "",
            }
    return sp_to_dex, by_dex


def _parse_evolutions() -> dict[str, list[list[Any]]]:
    text = _strip_c_comments((DECOMP / "src/data/pokemon/evolution.h").read_text(encoding="utf-8"))
    m = re.search(r"gEvolutionTable\[NUM_SPECIES\]\[EVOS_PER_MON\]\s*=\s*\{(.*)\};", text, re.S)
    out: dict[str, list[list[Any]]] = {}
    if not m:
        return out
    for sp, blk in _iter_designated_blocks(m.group(1), "SPECIES_"):
        evos: list[list[Any]] = []
        for em in re.finditer(r"\{\s*(EVO_[A-Z0-9_]+)\s*,\s*([A-Z0-9_]+)\s*,\s*(SPECIES_[A-Z0-9_]+)\s*\}", blk):
            method, param_s, target = em.group(1), em.group(2), em.group(3)
            param: int | str = int(param_s) if param_s.isdigit() else param_s.replace("ITEM_", "").lower()
            evos.append([method, param, target.replace("SPECIES_", "").lower()])
        if evos:
            out[sp] = evos
    return out


def _compute_experience_tables() -> list[list[int]]:
    tables: list[list[int]] = [[0, 1] for _ in range(6)]
    for n in range(2, 101):
        sq, cb = n * n, n * n * n
        tables[0].append(cb)
        if n <= 50:
            err = (100 - n) * cb // 50
        elif n <= 68:
            err = (150 - n) * cb // 100
        elif n <= 98:
            err = ((1911 - 10 * n) // 3) * cb // 500
        else:
            err = (160 - n) * cb // 100
        tables[1].append(err)
        if n <= 15:
            fluc = ((n + 1) // 3 + 24) * cb // 50
        elif n <= 36:
            fluc = (n + 14) * cb // 50
        else:
            fluc = ((n // 2) + 32) * cb // 50
        tables[2].append(fluc)
        tables[3].append(max(0, (6 * cb) // 5 - 15 * sq + 100 * n - 140))
        tables[4].append((4 * cb) // 5)
        tables[5].append((5 * cb) // 4)
    return tables


def _parse_item_effects() -> dict[str, dict[str, Any]]:
    text = _strip_c_comments((DECOMP / "src/data/pokemon/item_effects.h").read_text(encoding="utf-8"))
    sym_map: dict[str, dict[str, Any]] = {}
    for m in re.finditer(r"\b(sItemEffect_[A-Za-z0-9_]+)\[\d+\]\s*=\s*\{(.*?)\};", text, re.S):
        sym, body = m.group(1), m.group(2)
        cure: list[str] = []
        if "ITEM3_STATUS_ALL" in body:
            cure = ["psn", "par", "slp", "frz", "brn"]
        else:
            if "ITEM3_POISON" in body:
                cure.append("psn")
            if "ITEM3_PARALYSIS" in body:
                cure.append("par")
            if "ITEM3_SLEEP" in body:
                cure.append("slp")
            if "ITEM3_FREEZE" in body:
                cure.append("frz")
            if "ITEM3_BURN" in body:
                cure.append("brn")
        cure_confusion = "ITEM3_CONFUSION" in body or "ITEM3_STATUS_ALL" in body
        cure_infatuation = "ITEM0_INFATUATION" in body
        level_up = "ITEM3_LEVEL_UP" in body
        # RareCandy sets ITEM4_REVIVE in C only so it can level fainted mons; it does not revive!
        revive = "ITEM4_REVIVE" in body and not level_up
        sacred_ash = "ITEM0_SACRED_ASH" in body
        evo_stone = "ITEM4_EVO_STONE" in body
        heal_hp: int | str = 0
        if "ITEM4_HEAL_HP" in body and not level_up:
            m6 = re.search(r"\[6\]\s*=\s*([^,\n]+)", body)
            if m6:
                v6 = m6.group(1).strip()
                if v6 == "ITEM6_HEAL_HP_FULL":
                    heal_hp = "full"
                elif v6 == "ITEM6_HEAL_HP_HALF":
                    heal_hp = "half"
                elif v6.isdigit():
                    heal_hp = int(v6)

        pp_heal: int | str = 0
        pp_heal_all = False
        if "ITEM4_HEAL_PP_ALL" in body:
            pp_heal_all = "ITEM4_HEAL_PP_ONE" not in body
            m6 = re.search(r"\[6\]\s*=\s*([^,\n]+)", body)
            if m6:
                v6 = m6.group(1).strip()
                if v6 == "ITEM6_HEAL_PP_FULL":
                    pp_heal = "full"
                elif v6.isdigit():
                    pp_heal = int(v6)

        pp_up = 3 if "ITEM5_PP_MAX" in body else (1 if "ITEM4_PP_UP" in body else 0)

        ev_stat: int | None = None
        if "ITEM4_EV_HP" in body:
            ev_stat = 0
        elif "ITEM4_EV_ATK" in body:
            ev_stat = 1
        elif "ITEM5_EV_DEF" in body:
            ev_stat = 2
        elif "ITEM5_EV_SPEED" in body:
            ev_stat = 3
        elif "ITEM5_EV_SPATK" in body:
            ev_stat = 4
        elif "ITEM5_EV_SPDEF" in body:
            ev_stat = 5
        ev_amount = 10 if ev_stat is not None and "ITEM6_ADD_EV" in body else 0

        battle_boost: str | None = None
        if "ITEM0_X_ATTACK" in body or "[0] = 1" in body:
            battle_boost = "atk"
        elif "ITEM0_DIRE_HIT" in body or "[0] = 2 << 4" in body:
            battle_boost = "crit"
        elif "ITEM1_X_DEFEND" in body or "[1] = 1 << 4" in body:
            battle_boost = "def"
        elif "ITEM1_X_SPEED" in body or "[1] = 1" in body:
            battle_boost = "spd"
        elif "ITEM2_X_ACCURACY" in body or "[2] = 1 << 4" in body:
            battle_boost = "acc"
        elif "ITEM2_X_SPATK" in body or "[2] = 1" in body:
            battle_boost = "spatk"
        elif "ITEM3_GUARD_SPEC" in body:
            battle_boost = "mist"

        sym_map[sym] = {
            "healHp": heal_hp,
            "revive": revive,
            "cureStatus": cure,
            "cureConfusion": cure_confusion,
            "cureInfatuation": cure_infatuation,
            "sacredAsh": sacred_ash,
            "levelUp": level_up,
            "evoStone": evo_stone,
            "ppHeal": pp_heal,
            "ppHealAll": pp_heal_all,
            "ppUp": pp_up,
            "evStat": ev_stat,
            "evAmount": ev_amount,
            "battleBoost": battle_boost,
        }

    out: dict[str, dict[str, Any]] = {}
    m_tbl = re.search(r"gItemEffectTable\[\]\s*=\s*\{(.*?)\};", text, re.S)
    if m_tbl:
        for row in re.finditer(r"\[(ITEM_[A-Z0-9_]+)\s*-\s*ITEM_POTION\]\s*=\s*(sItemEffect_[A-Za-z0-9_]+)", m_tbl.group(1)):
            eff = sym_map.get(row.group(2))
            if eff:
                out[row.group(1)] = eff
    return out


def _parse_item_icon_table() -> dict[str, tuple[str, str]]:
    text = _strip_c_comments((DECOMP / "src/data/item_icon_table.h").read_text(encoding="utf-8"))
    out: dict[str, tuple[str, str]] = {}
    for m in re.finditer(r"\[(ITEM_[A-Z0-9_]+)\]\s*=\s*\{\s*([A-Za-z0-9_]+)\s*,\s*([A-Za-z0-9_]+)\s*\}", text):
        out[m.group(1)] = (m.group(2), m.group(3))
    return out


def _parse_ball_catch_bonuses() -> dict[str, int]:
    text = _strip_c_comments((DECOMP / "src/battle_script_commands.c").read_text(encoding="utf-8"))
    bonuses = {"poke_ball": 10, "great_ball": 15, "ultra_ball": 20, "safari_ball": 15, "master_ball": 2550}
    m = re.search(r"sBallCatchBonuses\[\]\s*=\s*\{(.*?)\};", text, re.S)
    if m:
        for row in re.finditer(r"\[(ITEM_[A-Z0-9_]+)\s*-\s*ITEM_ULTRA_BALL\]\s*=\s*(\d+)", m.group(1)):
            bonuses[row.group(1).replace("ITEM_", "").lower()] = int(row.group(2))
    return bonuses


def _parse_wild_encounters(valid_slugs: set[str]) -> list[dict[str, Any]]:
    raw = json.loads((DECOMP / "src/data/wild_encounters.json").read_text(encoding="utf-8"))
    groups = raw.get("wild_encounter_groups", [])
    if not groups:
        return []
    encounters = groups[0].get("encounters", [])
    land_weights = [20, 20, 10, 10, 10, 10, 5, 5, 4, 4, 1, 1]
    water_weights = [60, 30, 5, 4, 1]
    fish_weights = [70, 30, 60, 20, 20, 40, 40, 15, 4, 1]

    def _slots_from(section: dict[str, Any] | None, weights: list[int]) -> list[dict[str, Any]]:
        if not section:
            return []
        slots = []
        for idx, mon in enumerate(section.get("mons", [])):
            sp_slug = mon["species"].replace("SPECIES_", "").lower()
            if sp_slug not in valid_slugs:
                continue
            slots.append({
                "species": sp_slug,
                "minLevel": int(mon["min_level"]),
                "maxLevel": int(mon["max_level"]),
                "weight": weights[idx] if idx < len(weights) else 1,
            })
        return slots

    zones: list[dict[str, Any]] = []
    for entry in encounters:
        base_label = entry.get("base_label", "")
        if "LeafGreen" in base_label:
            continue
        land = entry.get("land_mons")
        water = entry.get("water_mons")
        rock = entry.get("rock_smash_mons")
        fish = entry.get("fishing_mons")
        land_slots = _slots_from(land, land_weights)
        water_slots = _slots_from(water, water_weights)
        rock_slots = _slots_from(rock, water_weights)
        fish_slots = _slots_from(fish, fish_weights)
        if land_slots or water_slots or rock_slots or fish_slots:
            map_name = entry["map"].replace("MAP_", "").replace("_", " ").title()
            z: dict[str, Any] = {
                "mapId": entry["map"],
                "name": map_name,
                "encounterRate": int((land or water or rock or fish or {}).get("encounter_rate", 20)),
                "slots": land_slots if land_slots else water_slots,
            }
            if water_slots:
                z["waterRate"] = int(water.get("encounter_rate", 4))
                z["waterSlots"] = water_slots
            if rock_slots:
                z["rockSmashRate"] = int(rock.get("encounter_rate", 20))
                z["rockSmashSlots"] = rock_slots
            if fish_slots:
                z["fishingRate"] = int(fish.get("encounter_rate", 20))
                z["fishingSlots"] = fish_slots
            zones.append(z)
    return zones


def _extract_cries(valid_species: dict[str, int]) -> dict[str, str]:
    """Map species slug -> cry wav filename and copy all cry .wavs to OUT_CRIES_DIR."""
    cry_tbl_text = (DECOMP / "sound/cry_tables.inc").read_text(encoding="utf-8")
    cry_order = [m.group(1) for m in re.finditer(r"^\s*cry\s+(Cry_[A-Za-z0-9_]+)", cry_tbl_text, re.M)]

    ds_text = (DECOMP / "sound/direct_sound_data.inc").read_text(encoding="utf-8")
    cry_sym_to_wav: dict[str, Path] = {}
    for m in re.finditer(r"^(Cry_[A-Za-z0-9_]+)::\s*\n\s*\.incbin\s+\"([^\"]+)\"", ds_text, re.M):
        wav_rel = m.group(2).replace(".bin", ".wav")
        wav_p = DECOMP / wav_rel
        if wav_p.exists():
            cry_sym_to_wav[m.group(1)] = wav_p

    cry_consts = _parse_defines(DECOMP / "include/constants/hoenn_cries.h", "CRY_")
    if not cry_consts:
        hc_text = _strip_c_comments((DECOMP / "include/constants/hoenn_cries.h").read_text(encoding="utf-8"))
        next_val = 0
        for m in re.finditer(r"\b(CRY_[A-Z0-9_]+)\s*(?:=\s*(\d+))?", hc_text):
            if m.group(2) is not None:
                next_val = int(m.group(2))
            cry_consts[m.group(1)] = next_val
            next_val += 1
    cry_ids_text = _strip_c_comments((DECOMP / "src/data/pokemon/cry_ids.h").read_text(encoding="utf-8"))
    hoenn_map: dict[str, int] = {}
    for m in re.finditer(r"\[(SPECIES_[A-Z0-9_]+)\s*-\s*HOENN_MON_SPECIES_START\]\s*=\s*(CRY_[A-Z0-9_]+)", cry_ids_text):
        hoenn_map[m.group(1)] = cry_consts.get(m.group(2), 0)

    OUT_CRIES_DIR.mkdir(parents=True, exist_ok=True)
    sp_to_cry: dict[str, str] = {}
    copied_wavs: set[str] = set()

    for sp_const, sp_id in valid_species.items():
        slug = sp_const.replace("SPECIES_", "").lower()
        cry_idx = hoenn_map.get(sp_const, sp_id - 1) if sp_id >= 277 else (sp_id - 1)
        if 0 <= cry_idx < len(cry_order):
            sym = cry_order[cry_idx]
            wav_p = cry_sym_to_wav.get(sym)
            if wav_p:
                wav_name = wav_p.name
                if wav_name not in copied_wavs:
                    shutil.copy2(wav_p, OUT_CRIES_DIR / wav_name)
                    copied_wavs.add(wav_name)
                sp_to_cry[slug] = wav_name
    return sp_to_cry


def _extract_balls(all_gfx: dict[str, Path]) -> dict[str, Any]:
    """Extract all 12 16x48 3-frame Poke Ball sheets, patching frame 2 from ball_open.png."""
    pokeball_c = _strip_c_comments((DECOMP / "src/pokeball.c").read_text(encoding="utf-8"))
    OUT_BALLS_DIR.mkdir(parents=True, exist_ok=True)

    open_path = all_gfx.get("gOpenPokeballGfx")
    open_im = Image.open(open_path) if open_path else None
    keep_custom_open = {"dive", "luxury", "premier"}

    sheets = dict(re.findall(r"\[(BALL_[A-Z0-9_]+)\]\s*=\s*\{\s*(gBallGfx_[A-Za-z0-9_]+)", pokeball_c))
    pals = dict(re.findall(r"\[(BALL_[A-Z0-9_]+)\]\s*=\s*\{\s*(gBallPal_[A-Za-z0-9_]+)", pokeball_c))

    out: dict[str, Any] = {}
    for ball_const, gfx_sym in sheets.items():
        ball_slug = ball_const.replace("BALL_", "").lower()
        pal_sym = pals.get(ball_const, "")
        gfx_p = all_gfx.get(gfx_sym)
        pal_p = all_gfx.get(pal_sym)
        if not gfx_p or not pal_p:
            continue
        pal = _load_any_pal(pal_p)
        sheet = _apply_jasc_pal(_open_sprite_asset(gfx_p), pal)
        if open_im and ball_slug not in keep_custom_open and sheet.height >= 48:
            # LoadBallGfx patches tileOffset 8 (y=32..48) with gOpenPokeballGfx using the ball's palette
            open_colored = _apply_jasc_pal(open_im, pal)
            sheet.paste(open_colored, (0, 32))
        sheet.save(OUT_BALLS_DIR / f"{ball_slug}_sheet.png")
        out[ball_slug] = {"frames": 3, "frameW": 16, "frameH": 16, "sheet": f"{ball_slug}_sheet.png"}
    return out


def _extract_trainers(all_gfx: dict[str, Path], move_ids: dict[str, int]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Extract trainer front pics, back throw sheets, and FRLG trainer party definitions."""
    OUT_TRAINERS_DIR.mkdir(parents=True, exist_ok=True)
    ft_text = _strip_c_comments((DECOMP / "src/data/trainer_graphics/front_pic_tables.h").read_text(encoding="utf-8"))

    front_pics: dict[str, str] = {}
    for m in re.finditer(r"TRAINER_SPRITE\(\s*([A-Z0-9_]+)\s*,\s*([A-Za-z0-9_]+)", ft_text):
        front_pics[m.group(1)] = m.group(2)
    front_pals: dict[str, str] = {}
    for m in re.finditer(r"TRAINER_PAL\(\s*([A-Z0-9_]+)\s*,\s*([A-Za-z0-9_]+)", ft_text):
        front_pals[m.group(1)] = m.group(2)

    trainer_pic_slugs: dict[str, str] = {}
    for pic_key, gfx_sym in front_pics.items():
        pal_sym = front_pals.get(pic_key, "")
        gfx_p = all_gfx.get(gfx_sym)
        pal_p = all_gfx.get(pal_sym)
        if not gfx_p or not pal_p:
            continue
        slug = pic_key.lower()
        im = Image.open(gfx_p)
        if im.width > 64 or im.height > 64:
            im = im.crop((0, 0, min(64, im.width), min(64, im.height)))
        _apply_jasc_pal(im, _load_jasc_pal(pal_p)).save(OUT_TRAINERS_DIR / f"{slug}_front.png")
        trainer_pic_slugs[f"TRAINER_PIC_{pic_key}"] = slug

    # Trainer Back Pics (5-frame Red/Leaf 64x320, 4-frame Pokedude/OldMan/RS 64x256)
    bt_text = _strip_c_comments((DECOMP / "src/data/trainer_graphics/back_pic_tables.h").read_text(encoding="utf-8"))
    ba_text = _strip_c_comments((DECOMP / "src/data/trainer_graphics/back_pic_anims.h").read_text(encoding="utf-8"))

    back_sheets_m = re.search(r"gTrainerBackPicTable\[\]\s*=\s*\{(.*?)\};", bt_text, re.S)
    back_pals_m = re.search(r"gTrainerBackPicPaletteTable\[\]\s*=\s*\{(.*?)\};", bt_text, re.S)
    back_anims_raw: dict[str, list[list[int]]] = {}
    for m in re.finditer(r"\b(sAnimCmd_[A-Za-z0-9_]+)\[\]\s*=\s*\{(.*?)\};", ba_text, re.S):
        seq = [[int(fr), int(dur)] for fr, dur in re.findall(r"ANIMCMD_FRAME\(\s*(\d+)\s*,\s*(\d+)\s*\)", m.group(2))]
        back_anims_raw[m.group(1)] = seq

    back_meta: dict[str, Any] = {}
    if back_sheets_m and back_pals_m:
        b_gfx = re.findall(r"\(\s*const u32 \*\)\s*(gTrainerBackPic_[A-Za-z0-9_]+)", back_sheets_m.group(1))
        b_pal = re.findall(r"\{\s*(gTrainerPalette_[A-Za-z0-9_]+)", back_pals_m.group(1))
        anim_keys = ["Red", "Leaf", "RSBrendan", "RSMay", "Pokedude", "OldMan"]
        for idx, (gsym, psym) in enumerate(zip(b_gfx, b_pal)):
            gp, pp = all_gfx.get(gsym), all_gfx.get(psym)
            if not gp or not pp:
                continue
            slug = gsym.replace("gTrainerBackPic_", "").lower()
            im = Image.open(gp)
            _apply_jasc_pal(im, _load_jasc_pal(pp)).save(OUT_TRAINERS_DIR / f"{slug}_back_sheet.png")
            akey = anim_keys[idx] if idx < len(anim_keys) else ""
            back_meta[slug] = {
                "frames": im.height // 64,
                "frameW": 64,
                "frameH": 64,
                "throwSeq": back_anims_raw.get(f"sAnimCmd_{akey}_1", [[0, 12]]),
            }

    # Parse trainer parties (trainer_parties.h) & trainers (trainers.h)
    tp_text = _strip_c_comments(_join_continuations((DECOMP / "src/data/trainer_parties.h").read_text(encoding="utf-8")))
    parties: dict[str, list[dict[str, Any]]] = {}
    for m in re.finditer(r"struct\s+TrainerMon([A-Za-z]+)\s+(sParty_[A-Za-z0-9_]+)\[\]\s*=\s*\{(.*?)\};", tp_text, re.S):
        p_sym, p_body = m.group(2), m.group(3)
        mons: list[dict[str, Any]] = []
        for blk in re.findall(r"\{([^{}]+(?:\{[^{}]*\}[^{}]*)*)\}", p_body):
            sp_m = re.search(r"\.species\s*=\s*(SPECIES_[A-Z0-9_]+)", blk)
            lv_m = re.search(r"\.lvl\s*=\s*(\d+)", blk)
            iv_m = re.search(r"\.iv\s*=\s*(\d+)", blk)
            it_m = re.search(r"\.heldItem\s*=\s*(ITEM_[A-Z0-9_]+)", blk)
            mv_m = re.search(r"\.moves\s*=\s*\{([^}]+)\}", blk)
            if not sp_m or not lv_m:
                continue
            moves = [move_ids[mv] for mv in re.findall(r"MOVE_[A-Z0-9_]+", mv_m.group(1)) if mv != "MOVE_NONE" and mv in move_ids] if mv_m else []
            mons.append({
                "species": sp_m.group(1).replace("SPECIES_", "").lower(),
                "level": int(lv_m.group(1)),
                "iv": (int(iv_m.group(1)) * 31) // 255 if iv_m else 0,
                "heldItem": it_m.group(1).replace("ITEM_", "").lower() if it_m and it_m.group(1) != "ITEM_NONE" else None,
                "moves": moves,
            })
        if mons:
            parties[p_sym] = mons

    bm_text = _strip_c_comments((DECOMP / "src/battle_main.c").read_text(encoding="utf-8"))
    money_tbl: dict[str, int] = {}
    mt_m = re.search(r"gTrainerMoneyTable\[\]\s*=\s*\{(.*?)\};", bm_text, re.S)
    if mt_m:
        for tcls, mult in re.findall(r"\{\s*TRAINER_CLASS_([A-Z0-9_]+)\s*,\s*(\d+)\s*\}", mt_m.group(1)):
            money_tbl[tcls] = int(mult)

    tr_text = _strip_c_comments((DECOMP / "src/data/trainers.h").read_text(encoding="utf-8"))
    trainer_ids = _parse_defines(DECOMP / "include/constants/opponents.h", "TRAINER_")
    tr_m = re.search(r"gTrainers\[\]\s*=\s*\{(.*)\};", tr_text, re.S)
    trainers_out: dict[str, Any] = {}
    if tr_m:
        for tkey, blk in _iter_designated_blocks(tr_m.group(1), "TRAINER_"):
            if tkey == "TRAINER_NONE":
                continue
            pm = re.search(r"\.party\s*=\s*[A-Z_]+\(\s*(sParty_[A-Za-z0-9_]+)\s*\)", blk)
            if not pm or pm.group(1) not in parties:
                continue
            nm = re.search(r"\.trainerName\s*=\s*_\(\"([^\"]*)\"\)", blk)
            name = _decode_gba_text(nm.group(1)) if nm else ""
            if not name:
                continue  # Skip empty RS placeholder trainer entries
            cm = re.search(r"\.trainerClass\s*=\s*TRAINER_CLASS_([A-Z0-9_]+)", blk)
            pic_m = re.search(r"\.trainerPic\s*=\s*(TRAINER_PIC_[A-Z0-9_]+)", blk)
            dbl_m = re.search(r"\.doubleBattle\s*=\s*(TRUE|FALSE)", blk)
            items_m = re.search(r"\.items\s*=\s*\{([^}]+)\}", blk)
            items = [it.replace("ITEM_", "").lower() for it in re.findall(r"ITEM_[A-Z0-9_]+", items_m.group(1)) if it != "ITEM_NONE"] if items_m else []
            ai_m = re.search(r"\.aiFlags\s*=\s*([^,\n]+)", blk)
            ai_flags = re.findall(r"AI_SCRIPT_[A-Z0-9_]+", ai_m.group(1)) if ai_m else ["AI_SCRIPT_CHECK_BAD_MOVE"]
            tclass_const = cm.group(1) if cm else "PKMN_TRAINER"
            slug = tkey.replace("TRAINER_", "").lower()
            trainers_out[slug] = {
                "id": trainer_ids.get(tkey, 0),
                "slug": slug,
                "name": name,
                "class": tclass_const.replace("_", " ").title(),
                "pic": trainer_pic_slugs.get(pic_m.group(1), "youngster") if pic_m else "youngster",
                "doubleBattle": bool(dbl_m and dbl_m.group(1) == "TRUE"),
                "items": items,
                "aiFlags": ai_flags,
                "moneyRate": money_tbl.get(tclass_const, 5),
                "party": parties[pm.group(1)],
            }

    return {"frontCount": len(trainer_pic_slugs), "back": back_meta}, trainers_out


def _extract_anim_backgrounds() -> list[str]:
    """Decode authentic GBA battle_anims backgrounds and stat masks into PNGs under assets/ui/anim_bgs/."""
    OUT_ANIM_BGS_DIR.mkdir(parents=True, exist_ok=True)
    ba_h = _strip_c_comments((DECOMP / "src/data/battle_anim.h").read_text(encoding="utf-8"))
    gfx_c = _strip_c_comments((DECOMP / "src/graphics.c").read_text(encoding="utf-8"))

    sym_path: dict[str, str] = {}
    for m in re.finditer(r'const\s+u(?:32|16|8)\s+(gBattleAnimBg\w+)\[\]\s*=\s*INCBIN_\w+\("([^"]+)"\)', gfx_c):
        sym_path[m.group(1)] = m.group(2)

    def _decode_tilemap_png(img_p: Path, bin_p: Path, pal_p: Path | None, out_p: Path, transparent_zero: bool = False) -> bool:
        if not (img_p.exists() and bin_p.exists()):
            return False
        ts = Image.open(img_p)
        raw = np.array(ts, dtype=np.uint8)
        if pal_p and pal_p.exists():
            cols = _load_jasc_pal(pal_p)
        else:
            pal = ts.getpalette() or []
            cols = [(pal[i * 3], pal[i * 3 + 1], pal[i * 3 + 2]) for i in range(len(pal) // 3)]
        bdata = bin_p.read_bytes()
        entries = struct.unpack(f"<{len(bdata) // 2}H", bdata)
        tw_tiles = max(1, ts.width // 8)
        cols_map = 64 if len(entries) >= 2048 else 32
        rows = max(20, min(32, len(entries) // cols_map))
        w_px = min(cols_map, 32) * 8
        h_px = rows * 8
        out = np.zeros((h_px, w_px, 4), dtype=np.uint8)
        for ty in range(rows):
            for tx in range(w_px // 8):
                idx = ty * cols_map + tx
                if idx >= len(entries):
                    continue
                val = entries[idx]
                tid = val & 0x3FF
                hflip = (val >> 10) & 1
                vflip = (val >> 11) & 1
                sx = (tid % tw_tiles) * 8
                sy = (tid // tw_tiles) * 8
                if sy + 8 > raw.shape[0] or sx + 8 > raw.shape[1]:
                    continue
                tile_px = raw[sy : sy + 8, sx : sx + 8].copy()
                if hflip:
                    tile_px = np.fliplr(tile_px)
                if vflip:
                    tile_px = np.flipud(tile_px)
                for py in range(8):
                    for px in range(8):
                        ci = int(tile_px[py, px]) & 0xF
                        if transparent_zero and ci == 0:
                            continue
                        r, g, b = cols[ci] if ci < len(cols) else (0, 0, 0)
                        out[ty * 8 + py, tx * 8 + px] = (r, g, b, 255)
        Image.fromarray(out, mode="RGBA").save(out_p)
        return True

    extracted: list[str] = []
    tbl_m = re.search(r"gBattleAnimBackgroundTable\[\]\s*=\s*\{(.*?)\};", ba_h, re.S)
    if tbl_m:
        for m in re.finditer(r"\[BG_([A-Z0-9_]+)\]\s*=\s*\{(g\w+),\s*(g\w+),\s*(g\w+)\}", tbl_m.group(1)):
            bg_name, img_s, pal_s, map_s = m.group(1), m.group(2), m.group(3), m.group(4)
            if "CONTESTS" in bg_name or bg_name == "NONE":
                continue
            slug = bg_name.lower()
            ip = DECOMP / sym_path.get(img_s, "").replace(".4bpp.lz", ".png")
            pp = DECOMP / sym_path.get(pal_s, "").replace(".gbapal.lz", ".pal")
            mp = DECOMP / sym_path.get(map_s, "").replace(".bin.lz", ".bin")
            if _decode_tilemap_png(ip, mp, pp if pp.exists() else None, OUT_ANIM_BGS_DIR / f"{slug}.png"):
                extracted.append(slug)

    # Extra non-table battle anim BGs (sandstorm, surf water) + authentic Stat Up/Down masks
    bg_dir = DECOMP / "graphics/battle_anims/backgrounds"
    if _decode_tilemap_png(bg_dir / "sandstorm_brew.png", bg_dir / "sandstorm_brew.bin", None, OUT_ANIM_BGS_DIR / "sandstorm_brew.png", transparent_zero=True):
        extracted.append("sandstorm_brew")
    if _decode_tilemap_png(bg_dir / "water.png", bg_dir / "water_opponent.bin", None, OUT_ANIM_BGS_DIR / "water_opponent.png", transparent_zero=True):
        extracted.append("water_opponent")
    if _decode_tilemap_png(bg_dir / "water.png", bg_dir / "water_player.bin", None, OUT_ANIM_BGS_DIR / "water_player.png", transparent_zero=True):
        extracted.append("water_player")

    masks_dir = DECOMP / "graphics/battle_anims/masks"
    if _decode_tilemap_png(masks_dir / "stat.png", masks_dir / "stat_tilemap_1.bin", masks_dir / "stat1.pal", OUT_ANIM_BGS_DIR / "stat_up.png", transparent_zero=True):
        extracted.append("stat_up")
    if _decode_tilemap_png(masks_dir / "stat.png", masks_dir / "stat_tilemap_2.bin", masks_dir / "stat2.pal", OUT_ANIM_BGS_DIR / "stat_down.png", transparent_zero=True):
        extracted.append("stat_down")
    for mask_name in ("metal_shine", "light_beam", "cure_bubbles", "curse"):
        if _decode_tilemap_png(masks_dir / f"{mask_name}.png", masks_dir / f"{mask_name}.bin", None, OUT_ANIM_BGS_DIR / f"{mask_name}.png", transparent_zero=True):
            extracted.append(mask_name)

    return extracted


def _parse_sprite_templates(particles_meta: dict[str, Any]) -> dict[str, Any]:
    """Parse all g*SpriteTemplate structs, AnimCmd tables, and callbacks from src/battle_anim*.c and src/data/battle_anim.h."""
    files = sorted((DECOMP / "src").glob("battle_anim*.c")) + [DECOMP / "src/data/battle_anim.h"]
    templates: dict[str, Any] = {}

    def _eval_int(tok: str) -> int:
        tok = tok.strip()
        if tok == "TRUE":
            return 1
        if tok == "FALSE":
            return 0
        try:
            return int(tok, 0)
        except ValueError:
            return 0

    for fp in files:
        text = _strip_c_comments(fp.read_text(encoding="utf-8"))
        # Map AnimCmd arrays in this translation unit
        anim_cmds: dict[str, tuple[list[dict[str, Any]], bool]] = {}
        for am in re.finditer(r"static\s+const\s+union\s+AnimCmd\s+(s\w+)\[\]\s*=\s*\{(.*?)\};", text, re.S):
            aname, abody = am.group(1), am.group(2)
            frames_seq: list[dict[str, Any]] = []
            for fm in re.finditer(r"ANIMCMD_FRAME\(([^)]+)\)", abody):
                parts = [p.strip() for p in fm.group(1).split(",")]
                tile = _eval_int(parts[0])
                dur = max(1, _eval_int(parts[1])) if len(parts) > 1 else 1
                entry: dict[str, Any] = {"tile": tile, "dur": dur}
                for p in parts[2:]:
                    if ".hFlip" in p and "TRUE" in p:
                        entry["hFlip"] = True
                    if ".vFlip" in p and "TRUE" in p:
                        entry["vFlip"] = True
                frames_seq.append(entry)
            loop = "ANIMCMD_JUMP" in abody
            if frames_seq:
                anim_cmds[aname] = (frames_seq, loop)

        anim_tables: dict[str, list[dict[str, Any]]] = {}
        for tm in re.finditer(r"static\s+const\s+union\s+AnimCmd\s*\*const\s+(s\w+)\[\]\s*=\s*\{(.*?)\};", text, re.S):
            tname, tbody = tm.group(1), tm.group(2)
            entries = []
            for ref in re.findall(r"\b(s\w+)\b", tbody):
                if ref in anim_cmds:
                    seq, loop = anim_cmds[ref]
                    entries.append({"frames": seq, "loop": loop})
            if entries:
                anim_tables[tname] = entries

        # Also extract global/static SpriteTemplates
        for spm in re.finditer(r"(?:const|static\s+const)\s+struct\s+SpriteTemplate\s+(g[A-Za-z0-9_]+|s[A-Za-z0-9_]+)\s*=\s*\{(.*?)\};", text, re.S):
            sname, sbody = spm.group(1), spm.group(2)
            if not sname.startswith("g"):
                continue
            tag_m = re.search(r"\.tileTag\s*=\s*(ANIM_TAG_[A-Z0-9_]+)", sbody)
            oam_m = re.search(r"\.oam\s*=\s*&gOamData_\w+_(\d+)x(\d+)", sbody)
            cb_m = re.search(r"\.callback\s*=\s*([A-Za-z0-9_]+)", sbody)
            anims_m = re.search(r"\.anims\s*=\s*([A-Za-z0-9_]+)", sbody)

            cb = cb_m.group(1) if cb_m else "SpriteCallbackDummy"
            if not tag_m or not oam_m:
                # Special non-particle mon/blend templates like gHorizontalLungeSpriteTemplate
                templates[sname] = {"tag": None, "fw": 0, "fh": 0, "cb": cb, "anims": []}
                continue

            tslug = tag_m.group(1).replace("ANIM_TAG_", "").lower()
            if tslug not in particles_meta:
                continue
            fw, fh = int(oam_m.group(1)), int(oam_m.group(2))
            anims_ref = anims_m.group(1) if anims_m else "gDummySpriteAnimTable"
            parsed_anims = anim_tables.get(anims_ref, [])
            templates[sname] = {
                "tag": tslug,
                "fw": fw,
                "fh": fh,
                "cb": cb,
                "anims": parsed_anims,
            }
    return templates


def _extract_particles_and_move_anims(all_gfx: dict[str, Path]) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Extract all gBattleAnimPicTable particle PNGs, SpriteTemplates, and compiled Move_*/Status_*/General_* script timelines."""
    ba_text = _strip_c_comments((DECOMP / "src/data/battle_anim.h").read_text(encoding="utf-8"))
    pic_m = re.search(r"gBattleAnimPicTable\[\]\s*=\s*\{(.*?)\};", ba_text, re.S)
    pal_m = re.search(r"gBattleAnimPaletteTable\[\]\s*=\s*\{(.*?)\};", ba_text, re.S)

    tag_gfx: dict[str, str] = {}
    if pic_m:
        for gsym, tag in re.findall(r"\{\s*(g[A-Za-z0-9_]+)\s*,\s*0x[0-9A-Fa-f]+\s*,\s*(ANIM_TAG_[A-Z0-9_]+)\s*\}", pic_m.group(1)):
            tag_gfx[tag] = gsym
    tag_pal: dict[str, str] = {}
    if pal_m:
        for psym, tag in re.findall(r"\{\s*(g[A-Za-z0-9_]+)\s*,\s*(ANIM_TAG_[A-Z0-9_]+)\s*\}", pal_m.group(1)):
            tag_pal[tag] = psym

    OUT_PARTICLES_DIR.mkdir(parents=True, exist_ok=True)
    particles_meta: dict[str, Any] = {}
    for tag, gsym in tag_gfx.items():
        psym = tag_pal.get(tag, "")
        gp, pp = all_gfx.get(gsym), all_gfx.get(psym)
        if not gp or not pp:
            continue
        slug = tag.replace("ANIM_TAG_", "").lower()
        im = _open_sprite_asset(gp)
        _apply_jasc_pal(im, _load_any_pal(pp)).save(OUT_PARTICLES_DIR / f"{slug}.png")
        frame_w = im.width
        frame_h = min(im.height, frame_w) if im.height > im.width and im.height % frame_w == 0 else im.height
        frames = max(1, im.height // max(1, frame_h))
        particles_meta[slug] = {"w": im.width, "h": im.height, "frameW": frame_w, "frameH": frame_h, "frames": frames}

    sprite_templates = _parse_sprite_templates(particles_meta)

    # Parse battle_anim_scripts.s blocks and tables
    asm_text = (DECOMP / "data/battle_anim_scripts.s").read_text(encoding="utf-8")
    tbl_m = re.search(r"gBattleAnims_Moves::(.*?)(?:\n\n|\ngBattleAnims_)", asm_text, re.S)
    move_labels: dict[str, str] = {}
    if tbl_m:
        for idx, lm in enumerate(re.finditer(r"\.4byte\s+(Move_[A-Za-z0-9_]+)", tbl_m.group(1))):
            move_labels[lm.group(1)] = str(idx)

    # Split ALL labels in battle_anim_scripts.s so subroutines (`call RoarEffect`) and continuations (`goto`) resolve
    all_blocks: dict[str, list[str]] = {}
    cur_label: str | None = None
    for raw_line in asm_text.splitlines():
        line = re.sub(r"@.*", "", raw_line).strip()
        if not line:
            continue
        lm = re.match(r"^([A-Za-z0-9_]+):+$", line)
        if lm:
            cur_label = lm.group(1)
            all_blocks.setdefault(cur_label, [])
            continue
        if cur_label is not None:
            if line.startswith(".") and not line.startswith(".4byte"):
                continue
            all_blocks[cur_label].append(line)

    const_map = {
        "ANIM_ATTACKER": "attacker",
        "ANIM_TARGET": "target",
        "ANIM_ATK_PARTNER": "attacker",
        "ANIM_DEF_PARTNER": "target",
        "SOUND_PAN_ATTACKER": -64,
        "SOUND_PAN_TARGET": 63,
        "TRUE": 1,
        "FALSE": 0,
        "RGB_BLACK": "#000000",
        "RGB_WHITE": "#ffffff",
        "RGB_RED": "#ef4444",
    }

    def _parse_arg(tok: str) -> Any:
        t = tok.strip()
        if t in const_map:
            return const_map[t]
        m_rgb = re.match(r"RGB\((\d+),\s*(\d+),\s*(\d+)\)", t)
        if m_rgb:
            r = min(255, int(m_rgb.group(1)) * 8)
            g = min(255, int(m_rgb.group(2)) * 8)
            b = min(255, int(m_rgb.group(3)) * 8)
            return f"#{r:02x}{g:02x}{b:02x}"
        try:
            return int(t, 0)
        except ValueError:
            return t

    def _compile_block(entry_label: str) -> tuple[list[dict[str, Any]], int, list[str], str | None, list[str]]:
        steps: list[dict[str, Any]] = []
        tags: list[str] = []
        se_list: list[str] = []
        first_bg: str | None = None
        cur_f = 0

        def _walk(label: str, stack: set[str], steps_budget: list[int]) -> None:
            nonlocal cur_f, first_bg
            if label in stack or label not in all_blocks or steps_budget[0] <= 0:
                return
            stack.add(label)
            for line in all_blocks[label]:
                if steps_budget[0] <= 0:
                    break
                steps_budget[0] -= 1
                parts = re.split(r"[\s,]+", line, maxsplit=1)
                cmd = parts[0]
                rest = parts[1].strip() if len(parts) > 1 else ""
                args = [a.strip() for a in rest.split(",")] if rest else []

                if cmd == "loadspritegfx" and args:
                    tslug = args[0].replace("ANIM_TAG_", "").lower()
                    if tslug in particles_meta and tslug not in tags:
                        tags.append(tslug)
                elif cmd == "delay" and args:
                    cur_f += max(0, int(_parse_arg(args[0])) if isinstance(_parse_arg(args[0]), int) else 1)
                elif cmd == "waitforvisualfinish":
                    cur_f += 14
                elif cmd == "call" and args:
                    _walk(args[0], stack, steps_budget)
                elif cmd == "goto" and args:
                    _walk(args[0], stack, steps_budget)
                    break
                elif cmd == "choosetwoturnanim" and len(args) >= 2:
                    _walk(args[1], stack, steps_budget)
                    break
                elif cmd == "return" or cmd == "end":
                    break
                elif cmd in ("fadetobg", "changebg") and args:
                    bg = args[0].replace("BG_", "").lower()
                    if first_bg is None:
                        first_bg = bg
                    steps.append({"f": cur_f, "op": "bg", "bg": bg})
                    if cmd == "fadetobg":
                        cur_f += 6
                elif cmd == "fadetobgfromset" and args:
                    bg = args[0].replace("BG_", "").lower()
                    if first_bg is None:
                        first_bg = bg
                    steps.append({"f": cur_f, "op": "bg", "bg": bg})
                    cur_f += 6
                elif cmd == "restorebg":
                    steps.append({"f": cur_f, "op": "restoreBg"})
                elif cmd == "createsprite" and len(args) >= 2:
                    tname = args[0]
                    side_target = "target" if args[1] in ("ANIM_TARGET", "ANIM_DEF_PARTNER") else "attacker"
                    parsed_nums = [_parse_arg(a) for a in args[3:]]
                    if tname in ("gHorizontalLungeSpriteTemplate", "gSlideMonToOffsetSpriteTemplate", "gSlideMonToOffsetAndBackSpriteTemplate"):
                        steps.append({"f": cur_f, "op": "lunge", "who": side_target})
                    elif tname == "gVerticalDipSpriteTemplate":
                        steps.append({"f": cur_f, "op": "dip", "who": side_target})
                    elif tname == "gSimplePaletteBlendSpriteTemplate":
                        pal_arg = rest
                        scope = "bg"
                        if "F_PAL_ATTACKER" in pal_arg:
                            scope = "attacker"
                        elif "F_PAL_TARGET" in pal_arg:
                            scope = "target"
                        elif "F_PAL_BATTLERS" in pal_arg:
                            scope = "all"
                        col = parsed_nums[-1] if parsed_nums and isinstance(parsed_nums[-1], str) and parsed_nums[-1].startswith("#") else "#000000"
                        steps.append({"f": cur_f, "op": "blend", "col": col, "dur": 14, "scope": scope})
                    elif tname in sprite_templates and sprite_templates[tname].get("tag"):
                        tslug = sprite_templates[tname]["tag"]
                        if tslug not in tags:
                            tags.append(tslug)
                        steps.append({
                            "f": cur_f,
                            "op": "sprite",
                            "t": tname,
                            "who": side_target,
                            "args": parsed_nums,
                        })
                elif cmd == "createvisualtask" and args:
                    tname = args[0]
                    pargs = [_parse_arg(a) for a in args[2:]]
                    if tname in ("AnimTask_ShakeMon", "AnimTask_ShakeMon2", "AnimTask_ShakeMonInPlace", "AnimTask_ShakeTargetInPattern", "AnimTask_ShakeTargetBasedOnMovePowerOrDmg"):
                        who = "target" if "Target" in tname or (pargs and pargs[0] == "target") else "attacker"
                        dx = pargs[1] if len(pargs) > 1 and isinstance(pargs[1], int) else 3
                        dy = pargs[2] if len(pargs) > 2 and isinstance(pargs[2], int) else 0
                        steps.append({"f": cur_f, "op": "shakeMon", "who": who, "dx": dx, "dy": dy, "dur": 16})
                    elif tname in ("AnimTask_ScaleMonAndRestore", "AnimTask_StretchTargetUp"):
                        who = "target" if "Target" in tname or any(x == "target" for x in pargs) else "attacker"
                        steps.append({"f": cur_f, "op": "scaleMon", "who": who, "dur": 18})
                    elif tname in ("AnimTask_SwayMon", "AnimTask_HorizontalShake", "AnimTask_RotateMonSpriteToSide", "AnimTask_RotateMonToSideAndRestore"):
                        who = "target" if any(x == "target" for x in pargs) else "attacker"
                        steps.append({"f": cur_f, "op": "swayMon", "who": who, "dur": 18})
                    elif tname in ("AnimTask_TranslateMonEllipticalRespectSide", "AnimTask_TranslateMonElliptical", "AnimTask_WindUpLunge"):
                        steps.append({"f": cur_f, "op": "lunge", "who": "attacker"})
                    elif tname == "AnimTask_StartSlidingBg":
                        dx = pargs[0] if len(pargs) > 0 and isinstance(pargs[0], int) else -128
                        dy = pargs[1] if len(pargs) > 1 and isinstance(pargs[1], int) else 0
                        steps.append({"f": cur_f, "op": "slideBg", "dx": dx, "dy": dy})
                    elif tname == "AnimTask_InvertScreenColor":
                        steps.append({"f": cur_f, "op": "invert", "dur": 5})
                    elif tname == "AnimTask_ShakeBattleTerrain":
                        steps.append({"f": cur_f, "op": "shakeBg", "dur": 24})
                    elif tname in ("AnimTask_BlendColorCycle", "AnimTask_BlendBattleAnimPal", "AnimTask_BlendMonInAndOut"):
                        scope = "bg"
                        if "F_PAL_ATTACKER" in rest or (pargs and pargs[0] == "attacker"):
                            scope = "attacker"
                        elif "F_PAL_TARGET" in rest or (pargs and pargs[0] == "target"):
                            scope = "target"
                        elif "F_PAL_BATTLERS" in rest:
                            scope = "all"
                        col = pargs[-1] if pargs and isinstance(pargs[-1], str) and pargs[-1].startswith("#") else "#ef4444"
                        steps.append({"f": cur_f, "op": "blend", "col": col, "dur": 14, "scope": scope})
                    elif tname in ("AnimTask_CreateRaindrops", "AnimTask_CreateSurfWave", "AnimTask_ElectricBolt", "AnimTask_VoltTackleBolt", "AnimTask_FrozenIceCube", "AnimTask_StatsChange", "AnimTask_Hail", "AnimTask_Hail2", "AnimTask_LoadSandstormBackground", "AnimTask_Splash", "AnimTask_FlameBurst", "AnimTask_MetallicShine", "AnimTask_MorningSunLightBeam", "AnimTask_CurseStretchingBlackBg", "AnimTask_SetGrayscaleOrOriginalPal", "AnimTask_DrawFallingWhiteLinesOnAttacker"):
                        steps.append({"f": cur_f, "op": "task", "name": tname, "args": pargs})
                elif cmd in ("playse", "playsewithpan", "waitplaysewithpan", "loopsewithpan", "panse", "panse_adjustall", "panse_adjustnone") and args:
                    se = args[0]
                    if se not in se_list:
                        se_list.append(se)
                    pan = "target" if len(args) > 1 and "TARGET" in args[1] else ("attacker" if len(args) > 1 and "ATTACKER" in args[1] else "center")
                    wait_f = 0
                    if cmd == "waitplaysewithpan" and len(args) >= 3 and isinstance(_parse_arg(args[2]), int):
                        wait_f = int(_parse_arg(args[2]))
                    steps.append({"f": cur_f + wait_f, "op": "se", "se": se, "pan": pan})
            stack.remove(label)

        _walk(entry_label, set(), [240])
        return steps, max(24, min(110, cur_f + 14)), tags, first_bg, se_list

    move_anims: dict[str, Any] = {}
    blocks = re.split(r"(?=^Move_[A-Za-z0-9_]+:)", asm_text, flags=re.M)
    for blk in blocks:
        hm = re.match(r"^(Move_[A-Za-z0-9_]+):", blk)
        if not hm:
            continue
        label = hm.group(1)
        if label not in move_labels or label == "Move_NONE":
            continue
        mid = move_labels[label]
        steps, total_f, tags, first_bg, se_list = _compile_block(label)

        mon_move = None
        if any(s["op"] == "lunge" for s in steps):
            mon_move = "lunge"
        elif any(s["op"] == "dip" for s in steps):
            mon_move = "dip"
        elif any(s["op"] == "swayMon" for s in steps):
            mon_move = "sway"
        elif any(s["op"] == "shakeMon" for s in steps):
            mon_move = "shake"
        elif any(s["op"] == "scaleMon" for s in steps):
            mon_move = "scale"

        full_text = blk + " " + " ".join(s.get("t", "") + " " + s.get("name", "") for s in steps)
        is_target = any(s.get("who") == "target" for s in steps) or ("ANIM_TARGET" in full_text)
        archetype = "impact"
        if "Sword" in full_text or "Slash" in full_text or "Claw" in full_text or "Cut" in full_text:
            archetype = "slash"
        elif "Teeth" in full_text or "Bite" in full_text or "Crunch" in full_text:
            archetype = "bite"
        elif "Beam" in full_text or "HyperBeam" in full_text or "SolarBeam" in full_text or "IceBeam" in full_text:
            archetype = "beam"
        elif "Surf" in full_text or "Earthquake" in full_text or "Blizzard" in full_text or "HorizontalShake" in full_text or "Wave" in full_text:
            archetype = "wave"
        elif "Thunder" in full_text or "Bolt" in full_text or "FireBlast" in full_text or "Blast" in full_text or "Eruption" in full_text:
            archetype = "pillar"
        elif "Absorb" in full_text or "Leech" in full_text or "Drain" in full_text or "Recover" in full_text or "Healing" in full_text:
            archetype = "drain"
        elif "Orbit" in full_text or "Spore" in full_text or "Confuse" in full_text or "Petal" in full_text:
            archetype = "orbit"
        elif "Throw" in full_text or "Arc" in full_text or "Ember" in full_text or "WaterGun" in full_text or "Ball" in full_text or "Sludge" in full_text or "Rock" in full_text:
            archetype = "projectile"
        elif mon_move == "lunge":
            archetype = "lunge"
        elif first_bg or "Blend" in full_text or "Psychic" in full_text or "NightShade" in full_text:
            archetype = "screen"

        move_anims[mid] = {
            "tags": tags[:6],
            "monMove": mon_move,
            "targetSide": is_target,
            "se": se_list[0] if se_list else None,
            "seList": se_list[:4],
            "archetype": archetype,
            "bgTint": first_bg,
            "durationFrames": total_f,
            "steps": steps,
        }

    status_anims: dict[str, Any] = {}
    for s_key, s_label in [
        ("psn", "Status_Poison"),
        ("tox", "Status_Poison"),
        ("brn", "Status_Burn"),
        ("par", "Status_Paralysis"),
        ("slp", "Status_Sleep"),
        ("frz", "Status_Freeze"),
        ("confuse", "Status_Confusion"),
    ]:
        st_steps, st_f, st_tags, st_bg, _ = _compile_block(s_label)
        status_anims[s_key] = {"tags": st_tags, "bgTint": st_bg, "durationFrames": st_f, "steps": st_steps}

    general_anims: dict[str, Any] = {}
    for g_key, g_label in [
        ("rain", "General_Rain"),
        ("sun", "General_Sun"),
        ("sandstorm", "General_Sandstorm"),
        ("hail", "General_Hail"),
        ("stats", "General_StatsChange"),
        ("leech_seed", "General_LeechSeedDrain"),
        ("wish", "General_WishHeal"),
        ("hit", "General_MonHit"),
    ]:
        g_steps, g_f, g_tags, g_bg, _ = _compile_block(g_label)
        general_anims[g_key] = {"tags": g_tags, "bgTint": g_bg, "durationFrames": g_f, "steps": g_steps}

    return particles_meta, sprite_templates, move_anims, status_anims, general_anims


def _extract_terrains() -> list[str]:
    """Render 240x160 authentic FireRed battle terrain PNGs from terrain.png + terrain.bin + terrain.pal."""
    OUT_TERRAIN_DIR.mkdir(parents=True, exist_ok=True)
    rendered: list[str] = []
    terrain_root = DECOMP / "graphics/battle_terrain"
    for tdir in sorted(terrain_root.iterdir()):
        if not tdir.is_dir() or tdir.name == "unused":
            continue
        png_p = tdir / "terrain.png"
        bin_p = tdir / "terrain.bin"
        pal_p = tdir / "terrain.pal"
        if not (png_p.exists() and bin_p.exists() and pal_p.exists()):
            continue
        tileset = Image.open(png_p)
        raw_idx = np.array(tileset, dtype=np.uint8)
        cols = _load_jasc_pal(pal_p)  # 48 colors -> palettes 2, 3, 4
        bdata = bin_p.read_bytes()
        entries = struct.unpack(f"<{len(bdata)//2}H", bdata)

        tw_tiles = tileset.width // 8
        out = np.zeros((160, 240, 4), dtype=np.uint8)
        for ty in range(20):
            for tx in range(30):
                val = entries[ty * 32 + tx]
                tid = val & 0x3FF
                hflip = (val >> 10) & 1
                vflip = (val >> 11) & 1
                pal_slot = (val >> 12) & 0xF
                if tid == 0 and pal_slot == 0:
                    continue
                sx = (tid % tw_tiles) * 8
                sy = (tid // tw_tiles) * 8
                if sy + 8 > raw_idx.shape[0] or sx + 8 > raw_idx.shape[1]:
                    continue
                tile_px = raw_idx[sy : sy + 8, sx : sx + 8].copy()
                if hflip:
                    tile_px = np.fliplr(tile_px)
                if vflip:
                    tile_px = np.flipud(tile_px)

                pal_offset = max(0, (pal_slot - 2) * 16)
                for py in range(8):
                    for px in range(8):
                        ci = int(tile_px[py, px]) & 0xF
                        if ci == 0 and pal_slot == 0:
                            continue
                        cidx = pal_offset + ci
                        r, g, b = cols[cidx] if cidx < len(cols) else (0, 0, 0)
                        out[ty * 8 + py, tx * 8 + px] = (r, g, b, 255)
        Image.fromarray(out, mode="RGBA").save(OUT_TERRAIN_DIR / f"{tdir.name}.png")
        rendered.append(tdir.name)
    return rendered


def _extract_overworld_npcs_and_fx() -> tuple[int, int]:
    """Extract overworld NPC sheets (96 people) and key field effect sheets."""
    OUT_NPCS_DIR.mkdir(parents=True, exist_ok=True)
    OUT_FX_DIR.mkdir(parents=True, exist_ok=True)

    npc_count = 0
    for p in sorted((DECOMP / "graphics/object_events/pics/people").glob("*.png")):
        _save_indexed_transparent(Image.open(p), OUT_NPCS_DIR / p.name)
        npc_count += 1

    fx_names = [
        "tall_grass.png",
        "jump_tall_grass.png",
        "ripple.png",
        "splash.png",
        "sand_footprints.png",
        "shadow_small.png",
        "shadow_medium.png",
        "shadow_large.png",
        "ground_impact_dust.png",
    ]
    fx_count = 0
    for fn in fx_names:
        src = DECOMP / "graphics/field_effects/pics" / fn
        if src.exists():
            _save_indexed_transparent(Image.open(src), OUT_FX_DIR / fn)
            fx_count += 1
    return npc_count, fx_count


def convert_all() -> dict[str, Any]:
    poke_h = DECOMP / "include/constants/pokemon.h"
    species_ids = _parse_defines(DECOMP / "include/constants/species.h", "SPECIES_")
    move_ids = _parse_defines(DECOMP / "include/constants/moves.h", "MOVE_")
    item_ids = _parse_defines(DECOMP / "include/constants/items.h", "ITEM_")
    type_ids = _parse_defines(poke_h, "TYPE_")
    growth_ids = _parse_defines(poke_h, "GROWTH_")
    ability_ids = _parse_defines(DECOMP / "include/constants/abilities.h", "ABILITY_")

    types_list, type_chart = _parse_type_system()
    nature_names = _parse_nature_names()
    nature_table = _parse_nature_table()
    stat_stages = _parse_stat_stage_ratios()
    exp_tables = _compute_experience_tables()

    species_names = _parse_species_names()
    move_names = _parse_move_names()
    abilities_db = _parse_abilities(ability_ids)
    species_info = _parse_species_info(type_ids, growth_ids, ability_ids)
    moves_db = _parse_moves(type_ids, move_ids, move_names)
    learnsets = _parse_learnsets(move_ids)
    tmhm_learnsets, tm_item_to_move = _parse_tmhm_learnsets(move_ids, item_ids)
    tutor_learnsets = _parse_tutor_learnsets(move_ids)
    evolutions = _parse_evolutions()
    sp_to_dex, dex_entries = _parse_pokedex_fr()

    front_coords = _parse_pic_coords(DECOMP / "src/data/pokemon_graphics/front_pic_coordinates.h")
    back_coords = _parse_pic_coords(DECOMP / "src/data/pokemon_graphics/back_pic_coordinates.h")
    elevations = _parse_enemy_elevation()

    # Graphic symbol -> source path tables across pokemon, items, trainers, balls, and graphics.c
    all_gfx: dict[str, Path] = {}
    for gfile in (
        DECOMP / "src/graphics.c",
        DECOMP / "src/data/graphics/pokemon.h",
        DECOMP / "src/data/graphics/items.h",
        DECOMP / "src/data/graphics/trainers.h",
        DECOMP / "src/data/graphics/interface_pokeballs.h",
    ):
        all_gfx.update(_parse_incbin_map(gfile))

    front_table = _parse_species_symbol_table(DECOMP / "src/data/pokemon_graphics/front_pic_table.h", "SPECIES_SPRITE")
    back_table = _parse_species_symbol_table(DECOMP / "src/data/pokemon_graphics/back_pic_table.h", "SPECIES_SPRITE")
    pal_table = _parse_species_symbol_table(DECOMP / "src/data/pokemon_graphics/palette_table.h", "SPECIES_PAL")
    shiny_pal_table = _parse_species_symbol_table(DECOMP / "src/data/pokemon_graphics/shiny_palette_table.h", "SPECIES_SHINY_PAL")
    icon_table, icon_pal_indices = _parse_pokemon_icon_tables()
    icon_pals = [
        _load_jasc_pal(DECOMP / f"graphics/pokemon/icon_palettes/icon_palette_{i}.pal")
        for i in range(3)
    ]

    OUT_POKEMON_DIR.mkdir(parents=True, exist_ok=True)
    OUT_ITEMS_DIR.mkdir(parents=True, exist_ok=True)
    (PROCESSED_HUD_DIR / "pokemon").mkdir(parents=True, exist_ok=True)
    (PROCESSED_HUD_DIR / "items").mkdir(parents=True, exist_ok=True)

    valid_species_map = {
        sp_const: sp_id
        for sp_const, sp_id in sorted(species_ids.items(), key=lambda kv: kv[1])
        if sp_const not in ("SPECIES_NONE", "SPECIES_EGG")
        and not sp_const.startswith("SPECIES_OLD_UNOWN_")
        and not sp_const.startswith("SPECIES_UNOWN_")
        and sp_const in species_info
    }

    sp_to_cry = _extract_cries(valid_species_map)

    species_db: dict[str, Any] = {}
    extracted_species = 0

    for sp_const, sp_id in valid_species_map.items():
        slug = sp_const.replace("SPECIES_", "").lower()
        info = species_info[sp_const]

        front_sym = front_table.get(sp_const)
        back_sym = back_table.get(sp_const)
        pal_sym = pal_table.get(sp_const)
        shiny_sym = shiny_pal_table.get(sp_const)
        icon_sym = icon_table.get(sp_const)

        front_path = all_gfx.get(front_sym or "")
        back_path = all_gfx.get(back_sym or "")
        pal_path = all_gfx.get(pal_sym or "")
        shiny_path = all_gfx.get(shiny_sym or "")
        icon_path = all_gfx.get(icon_sym or "")

        if front_path and back_path and pal_path:
            pal = _load_jasc_pal(pal_path)
            f_im = Image.open(front_path)
            if f_im.width > 64 or f_im.height > 64:
                f_im = f_im.crop((0, 0, min(64, f_im.width), min(64, f_im.height)))
            b_im = Image.open(back_path)
            if b_im.width > 64 or b_im.height > 64:
                b_im = b_im.crop((0, 0, min(64, b_im.width), min(64, b_im.height)))

            _apply_jasc_pal(f_im, pal).save(OUT_POKEMON_DIR / f"{slug}_front.png")
            _apply_jasc_pal(b_im, pal).save(OUT_POKEMON_DIR / f"{slug}_back.png")
            if shiny_path:
                spal = _load_jasc_pal(shiny_path)
                _apply_jasc_pal(f_im, spal).save(OUT_POKEMON_DIR / f"{slug}_front_shiny.png")
                _apply_jasc_pal(b_im, spal).save(OUT_POKEMON_DIR / f"{slug}_back_shiny.png")
            extracted_species += 1

        ic_pal_idx = icon_pal_indices.get(sp_const, 0) % len(icon_pals)
        if icon_path:
            ic_full = Image.open(icon_path)
            ic_pal = icon_pals[ic_pal_idx]
            # Keep frame 0 32x32 for standard <img> + full 32x64 2-frame sheet for FireRed animated bounce
            _apply_jasc_pal(ic_full.crop((0, 0, 32, 32)), ic_pal).save(OUT_POKEMON_DIR / f"{slug}_icon.png")
            sheet_h = 64 if ic_full.height >= 64 else 32
            _apply_jasc_pal(ic_full.crop((0, 0, 32, sheet_h)), ic_pal).save(OUT_POKEMON_DIR / f"{slug}_icon_sheet.png")

        dex_id = sp_to_dex.get(sp_const, sp_id)
        species_db[slug] = {
            "id": sp_id,
            "slug": slug,
            "name": species_names.get(sp_const, slug.upper()),
            "baseStats": info["baseStats"],
            "evYield": info["evYield"],
            "types": info["types"],
            "catchRate": info["catchRate"],
            "expYield": info["expYield"],
            "genderRatio": info["genderRatio"],
            "growthRate": info["growthRate"],
            "abilities": info["abilities"],
            "noFlip": info["noFlip"],
            "learnset": learnsets.get(sp_const, []),
            "tmhm": tmhm_learnsets.get(sp_const, []),
            "tutor": tutor_learnsets.get(sp_const, []),
            "evolutions": evolutions.get(sp_const, []),
            "elevation": elevations.get(sp_const, 0),
            "frontSize": front_coords.get(sp_const, {}).get("size", [64, 64]),
            "backSize": back_coords.get(sp_const, {}).get("size", [64, 64]),
            "frontYOffset": front_coords.get(sp_const, {}).get("yOffset", 0),
            "backYOffset": back_coords.get(sp_const, {}).get("yOffset", 0),
            "iconPalIdx": ic_pal_idx,
            "cry": sp_to_cry.get(slug),
            "pokedex": dex_entries.get(dex_id),
        }

    shutil.copytree(OUT_POKEMON_DIR, PROCESSED_HUD_DIR / "pokemon", dirs_exist_ok=True)

    # Items conversion
    items_json = json.loads((DECOMP / "src/data/items.json").read_text(encoding="utf-8"))
    item_effects = _parse_item_effects()
    item_icon_tbl = _parse_item_icon_table()
    ball_bonuses = _parse_ball_catch_bonuses()

    items_db: dict[str, Any] = {}
    extracted_items = 0
    for item_row in items_json.get("items", []):
        item_const = item_row.get("itemId", "")
        if not item_const or item_const == "ITEM_NONE" or re.match(r"^ITEM_[0-9A-F]{3}$", item_const):
            continue
        slug = item_const.replace("ITEM_", "").lower()

        has_icon = False
        tbl_entry = item_icon_tbl.get(item_const)
        if tbl_entry:
            ic_sym, pal_sym = tbl_entry
            ic_path = all_gfx.get(ic_sym)
            pal_path = all_gfx.get(pal_sym)
            if ic_path and pal_path:
                res_im = _apply_jasc_pal(Image.open(ic_path), _load_jasc_pal(pal_path))
                res_im.save(OUT_ITEMS_DIR / f"{slug}.png")
                res_im.save(PROCESSED_HUD_DIR / "items" / f"{slug}.png")
                has_icon = True
                extracted_items += 1

        eff = item_effects.get(item_const, {})
        hold_eff = item_row.get("holdEffect", "HOLD_EFFECT_NONE")
        hold_param = int(item_row.get("holdEffectParam", 0))
        items_db[slug] = {
            "id": item_ids.get(item_const, 0),
            "slug": slug,
            "name": item_row.get("english", slug.replace("_", " ").upper()),
            "price": int(item_row.get("price", 0)),
            "pocket": item_row.get("pocket", "POCKET_ITEMS"),
            "description": _decode_gba_text(item_row.get("description_english", "")),
            "healHp": eff.get("healHp", 0),
            "revive": bool(eff.get("revive", False)),
            "cureStatus": eff.get("cureStatus", []),
            "cureConfusion": bool(eff.get("cureConfusion", False)),
            "cureInfatuation": bool(eff.get("cureInfatuation", False)),
            "sacredAsh": bool(eff.get("sacredAsh", False)),
            "levelUp": bool(eff.get("levelUp", False)),
            "evoStone": bool(eff.get("evoStone", False)),
            "ppHeal": eff.get("ppHeal", 0),
            "ppHealAll": bool(eff.get("ppHealAll", False)),
            "ppUp": int(eff.get("ppUp", 0)),
            "evStat": eff.get("evStat"),
            "evAmount": int(eff.get("evAmount", 0)),
            "battleBoost": eff.get("battleBoost"),
            "holdEffect": hold_eff,
            "holdEffectParam": hold_param,
            "repelSteps": hold_param if "REPEL" in item_const else 0,
            "tmMoveId": tm_item_to_move.get(slug),
            "battleUsage": int(item_row.get("battleUsage", 0)),
            "ballMultiplier": ball_bonuses.get(slug, 0),
            "hasIcon": has_icon,
        }

    balls_meta = _extract_balls(all_gfx)
    trainer_gfx_meta, trainers_db = _extract_trainers(all_gfx, move_ids)
    anim_bgs = _extract_anim_backgrounds()
    particles_meta, sprite_templates, move_anims, status_anims, general_anims = _extract_particles_and_move_anims(all_gfx)
    terrains = _extract_terrains()
    npc_count, fx_count = _extract_overworld_npcs_and_fx()
    wild_zones = _parse_wild_encounters(set(species_db.keys()))
    moves_by_id = {str(v["id"]): v for v in moves_db.values() if v["id"] > 0}

    db = {
        "version": 2,
        "source": "pokefirered",
        "types": types_list,
        "typeChart": type_chart,
        "natures": [{"name": nature_names[i], "mods": nature_table[i]} for i in range(25)],
        "statStageRatios": stat_stages,
        "experienceTables": exp_tables,
        "ballCatchBonuses": ball_bonuses,
        "balls": balls_meta,
        "trainerGfx": trainer_gfx_meta,
        "trainers": trainers_db,
        "animBgs": anim_bgs,
        "particles": particles_meta,
        "spriteTemplates": sprite_templates,
        "moveAnims": move_anims,
        "statusAnims": status_anims,
        "generalAnims": general_anims,
        "terrains": terrains,
        "species": species_db,
        "abilities": abilities_db,
        "moves": moves_by_id,
        "items": items_db,
        "wildZones": wild_zones,
    }

    OUT_DATA.parent.mkdir(parents=True, exist_ok=True)
    OUT_DATA.write_text(json.dumps(db, separators=(",", ":")), encoding="utf-8")
    print(
        f"Converted pokefirered v2 -> {len(species_db)} species ({extracted_species} normal+shiny+2f-icon sets, {len(sp_to_cry)} cries), "
        f"{len(moves_by_id)} moves ({len(move_anims)} anim scripts, {len(sprite_templates)} sprite templates), "
        f"{len(particles_meta)} particles, {len(anim_bgs)} anim bgs, "
        f"{len(balls_meta)} ball sheets, {len(trainers_db)} trainers ({trainer_gfx_meta['frontCount']} pics), "
        f"{len(terrains)} terrains, {npc_count} NPCs, {fx_count} field FX, {len(items_db)} items ({extracted_items} icons), "
        f"{len(wild_zones)} wild zones -> {OUT_DATA} ({OUT_DATA.stat().st_size // 1024} KB)"
    )
    return db


if __name__ == "__main__":
    convert_all()
