#include "global.h"
#include "gba_hal_exports.h"

#define LCD_W 240
#define LCD_H 160

static inline u16 io_u16(u32 off)
{
    return *(const vu16 *)(gGbaIoRegs + off);
}

static inline s32 io_s32(u32 off)
{
    u32 v = *(const vu32 *)(gGbaIoRegs + off);
    // 28-bit signed fixed point BG2X/Y
    if (v & 0x08000000u) v |= 0xF0000000u;
    return (s32)v;
}

static inline u16 pltt_bg(u32 idx)
{
    return ((const u16 *)gGbaPltt)[idx & 0xFF];
}

static inline u16 pltt_obj(u32 idx)
{
    return ((const u16 *)gGbaPltt)[256 + (idx & 0xFF)];
}

static inline u32 bgr555_to_rgba(u16 c)
{
    u32 r5 = c & 0x1F;
    u32 g5 = (c >> 5) & 0x1F;
    u32 b5 = (c >> 10) & 0x1F;
    u32 r = (r5 << 3) | (r5 >> 2);
    u32 g = (g5 << 3) | (g5 >> 2);
    u32 b = (b5 << 3) | (b5 >> 2);
    return 0xFF000000u | (b << 16) | (g << 8) | r;
}

static const u8 sObjDims[3][4][2] = {
    {{8, 8}, {16, 16}, {32, 32}, {64, 64}}, // Square
    {{16, 8}, {32, 8}, {32, 16}, {64, 32}}, // Wide
    {{8, 16}, {8, 32}, {16, 32}, {32, 64}}, // Tall
};

struct BgScanPix {
    u16 color;
    u8 opaque;
};

static struct BgScanPix sBgLine[4][LCD_W];

struct ObjScanPix {
    u16 color;
    u8 opaque;
    u8 prio;
    u8 blend;
};

static struct ObjScanPix sObjLine[LCD_W];
static u8 sObjWinLine[LCD_W];

static void render_tiled_bg_line(int bgId, int y)
{
    u16 cnt = io_u16(REG_OFFSET_BG0CNT + bgId * 2);
    u32 charBase = ((cnt >> 2) & 3) * 0x4000;
    bool32 is8bpp = (cnt >> 7) & 1;
    u32 screenBase = ((cnt >> 8) & 0x1F) * 0x800;
    u32 sizeMode = (cnt >> 14) & 3;

    u32 mapW = (sizeMode & 1) ? 512 : 256;
    u32 mapH = (sizeMode & 2) ? 512 : 256;

    s32 hofs = io_u16(REG_OFFSET_BG0HOFS + bgId * 4) & 0x1FF;
    s32 vofs = io_u16(REG_OFFSET_BG0VOFS + bgId * 4) & 0x1FF;
    u32 my = (u32)(y + vofs) & (mapH - 1);
    u32 ty = my >> 3;
    u32 py = my & 7;

    for (int x = 0; x < LCD_W; x++) {
        u32 mx = (u32)(x + hofs) & (mapW - 1);
        u32 tx = mx >> 3;
        u32 px = mx & 7;

        u32 screenBlock = screenBase;
        u32 ltx = tx;
        u32 lty = ty;
        if (ltx >= 32) {
            screenBlock += 0x800;
            ltx &= 31;
        }
        if (lty >= 32) {
            screenBlock += (sizeMode == 3) ? 0x1000 : 0x800;
            lty &= 31;
        }

        u32 mapAddr = screenBlock + ((lty * 32 + ltx) * 2);
        if (mapAddr + 1 >= 0x10000) {
            sBgLine[bgId][x].opaque = 0;
            continue;
        }
        u16 entry = gGbaVram[mapAddr] | (gGbaVram[mapAddr + 1] << 8);
        u32 tid = entry & 0x3FF;
        u32 hflip = (entry >> 10) & 1;
        u32 vflip = (entry >> 11) & 1;
        u32 palBank = (entry >> 12) & 0xF;

        u32 rx = hflip ? (7 - px) : px;
        u32 ry = vflip ? (7 - py) : py;

        if (is8bpp) {
            u32 addr = charBase + tid * 64 + ry * 8 + rx;
            u8 ci = (addr < 0x10000) ? gGbaVram[addr] : 0;
            if (ci == 0) {
                sBgLine[bgId][x].opaque = 0;
            } else {
                sBgLine[bgId][x].opaque = 1;
                sBgLine[bgId][x].color = pltt_bg(ci);
            }
        } else {
            u32 addr = charBase + tid * 32 + ry * 4 + (rx >> 1);
            u8 byteVal = (addr < 0x10000) ? gGbaVram[addr] : 0;
            u8 ci = (rx & 1) ? (byteVal >> 4) : (byteVal & 0xF);
            if (ci == 0) {
                sBgLine[bgId][x].opaque = 0;
            } else {
                sBgLine[bgId][x].opaque = 1;
                sBgLine[bgId][x].color = pltt_bg(palBank * 16 + ci);
            }
        }
    }
}

static void render_affine_bg2_line(int y)
{
    u16 cnt = io_u16(REG_OFFSET_BG2CNT);
    u32 charBase = ((cnt >> 2) & 3) * 0x4000;
    u32 screenBase = ((cnt >> 8) & 0x1F) * 0x800;
    bool32 wrap = (cnt >> 13) & 1;
    u32 sizeMode = (cnt >> 14) & 3;
    u32 mapDim = 128u << sizeMode; // 128, 256, 512, 1024
    u32 tilesPerRow = mapDim >> 3;

    s16 pa = (s16)io_u16(REG_OFFSET_BG2PA);
    s16 pb = (s16)io_u16(REG_OFFSET_BG2PB);
    s16 pc = (s16)io_u16(REG_OFFSET_BG2PC);
    s16 pd = (s16)io_u16(REG_OFFSET_BG2PD);
    s32 refX = io_s32(REG_OFFSET_BG2X) + pb * y;
    s32 refY = io_s32(REG_OFFSET_BG2Y) + pd * y;

    for (int x = 0; x < LCD_W; x++) {
        s32 tx = (refX + pa * x) >> 8;
        s32 ty = (refY + pc * x) >> 8;
        if (wrap) {
            tx &= (s32)(mapDim - 1);
            ty &= (s32)(mapDim - 1);
        } else if (tx < 0 || ty < 0 || tx >= (s32)mapDim || ty >= (s32)mapDim) {
            sBgLine[2][x].opaque = 0;
            continue;
        }
        u32 tileIdx = gGbaVram[screenBase + (ty >> 3) * tilesPerRow + (tx >> 3)];
        u32 addr = charBase + tileIdx * 64 + (ty & 7) * 8 + (tx & 7);
        u8 ci = (addr < 0x10000) ? gGbaVram[addr] : 0;
        if (ci == 0) {
            sBgLine[2][x].opaque = 0;
        } else {
            sBgLine[2][x].opaque = 1;
            sBgLine[2][x].color = pltt_bg(ci);
        }
    }
}

static void render_sprites_line(int y, u16 dispcnt)
{
    for (int x = 0; x < LCD_W; x++) {
        sObjLine[x].opaque = 0;
        sObjLine[x].prio = 4;
        sObjLine[x].blend = 0;
        sObjWinLine[x] = 0;
    }
    if (!(dispcnt & DISPCNT_OBJ_ON)) return;

    bool32 obj1D = (dispcnt & DISPCNT_OBJ_1D_MAP) != 0;
    const struct OamData *oam = (const struct OamData *)gGbaOam;
    const s16 *oamRaw = (const s16 *)gGbaOam;

    for (int i = 0; i < 128; i++) {
        const struct OamData *o = &oam[i];
        if (o->affineMode == ST_OAM_AFFINE_ERASE || o->shape == 3) continue;

        int sprW = sObjDims[o->shape][o->size][0];
        int sprH = sObjDims[o->shape][o->size][1];
        bool32 isAffine = (o->affineMode == ST_OAM_AFFINE_NORMAL || o->affineMode == ST_OAM_AFFINE_DOUBLE);
        int boxW = (o->affineMode == ST_OAM_AFFINE_DOUBLE) ? sprW * 2 : sprW;
        int boxH = (o->affineMode == ST_OAM_AFFINE_DOUBLE) ? sprH * 2 : sprH;

        int sy = o->y;
        if (sy >= 160) sy -= 256;
        if (y < sy || y >= sy + boxH) continue;

        int sx = o->x;
        if (sx >= 240) sx -= 512;
        if (sx + boxW <= 0 || sx >= LCD_W) continue;

        bool32 is8bpp = (o->bpp == ST_OAM_8BPP);
        u32 baseTile = o->tileNum;
        u32 tilesPerRowTex = sprW >> 3;

        s16 pa = 256, pb = 0, pc = 0, pd = 256;
        if (isAffine) {
            u32 mIdx = o->matrixNum & 31;
            pa = oamRaw[mIdx * 16 + 3];
            pb = oamRaw[mIdx * 16 + 7];
            pc = oamRaw[mIdx * 16 + 11];
            pd = oamRaw[mIdx * 16 + 15];
        }

        int halfBoxW = boxW >> 1;
        int halfBoxH = boxH >> 1;
        int halfSprW = sprW >> 1;
        int halfSprH = sprH >> 1;
        int localY = y - sy;

        for (int lx = 0; lx < boxW; lx++) {
            int px = sx + lx;
            if (px < 0 || px >= LCD_W) continue;

            int tx, ty;
            if (isAffine) {
                int dx = lx - halfBoxW;
                int dy = localY - halfBoxH;
                tx = ((pa * dx + pb * dy) >> 8) + halfSprW;
                ty = ((pc * dx + pd * dy) >> 8) + halfSprH;
                if (tx < 0 || ty < 0 || tx >= sprW || ty >= sprH) continue;
            } else {
                bool32 hflip = (o->matrixNum & ST_OAM_HFLIP) != 0;
                bool32 vflip = (o->matrixNum & ST_OAM_VFLIP) != 0;
                tx = hflip ? (sprW - 1 - lx) : lx;
                ty = vflip ? (sprH - 1 - localY) : localY;
            }

            u32 tileX = (u32)tx >> 3;
            u32 tileY = (u32)ty >> 3;
            u32 subX = (u32)tx & 7;
            u32 subY = (u32)ty & 7;
            u32 tileIdx;
            if (is8bpp) {
                tileIdx = obj1D
                    ? (baseTile + (tileY * tilesPerRowTex + tileX) * 2)
                    : ((baseTile & ~1u) + tileY * 32 + tileX * 2);
            } else {
                tileIdx = obj1D
                    ? (baseTile + tileY * tilesPerRowTex + tileX)
                    : (baseTile + tileY * 32 + tileX);
            }
            tileIdx &= 0x3FF;

            u8 ci = 0;
            if (is8bpp) {
                u32 vaddr = 0x10000 + tileIdx * 32 + subY * 8 + subX;
                if (vaddr < 0x18000) ci = gGbaVram[vaddr];
            } else {
                u32 vaddr = 0x10000 + tileIdx * 32 + subY * 4 + (subX >> 1);
                if (vaddr < 0x18000) {
                    u8 b = gGbaVram[vaddr];
                    ci = (subX & 1) ? (b >> 4) : (b & 0xF);
                }
            }

            if (ci == 0) continue;

            if (o->objMode == ST_OAM_OBJ_WINDOW) {
                sObjWinLine[px] = 1;
                continue;
            }

            // OAM order: lowest priority wins, ties break to earlier OAM slot
            if (o->priority < sObjLine[px].prio) {
                sObjLine[px].opaque = 1;
                sObjLine[px].prio = o->priority;
                sObjLine[px].blend = (o->objMode == ST_OAM_OBJ_BLEND);
                sObjLine[px].color = is8bpp ? pltt_obj(ci) : pltt_obj(o->paletteNum * 16 + ci);
            }
        }
    }
}

static inline u16 blend_alpha_15(u16 top, u16 bot, u32 eva, u32 evb)
{
    u32 r = ((top & 0x1F) * eva + (bot & 0x1F) * evb) >> 4;
    u32 g = (((top >> 5) & 0x1F) * eva + ((bot >> 5) & 0x1F) * evb) >> 4;
    u32 b = (((top >> 10) & 0x1F) * eva + ((bot >> 10) & 0x1F) * evb) >> 4;
    if (r > 31) r = 31;
    if (g > 31) g = 31;
    if (b > 31) b = 31;
    return (u16)(r | (g << 5) | (b << 10));
}

static inline u16 blend_bright_15(u16 c, u32 evy, bool32 toWhite)
{
    u32 r = c & 0x1F;
    u32 g = (c >> 5) & 0x1F;
    u32 b = (c >> 10) & 0x1F;
    if (toWhite) {
        r += ((31 - r) * evy) >> 4;
        g += ((31 - g) * evy) >> 4;
        b += ((31 - b) * evy) >> 4;
    } else {
        r -= (r * evy) >> 4;
        g -= (g * evy) >> 4;
        b -= (b * evy) >> 4;
    }
    return (u16)(r | (g << 5) | (b << 10));
}

void GbaPpu_RenderFrame(u32 *rgbaOut)
{
    u16 dispcnt = io_u16(REG_OFFSET_DISPCNT);
    u8 bgMode = dispcnt & 7;

    if (dispcnt & DISPCNT_FORCED_BLANK) {
        for (int i = 0; i < LCD_W * LCD_H; i++) rgbaOut[i] = 0xFFFFFFFFu;
        return;
    }

    bool32 win0On = (dispcnt & DISPCNT_WIN0_ON) != 0;
    bool32 win1On = (dispcnt & DISPCNT_WIN1_ON) != 0;
    bool32 objWinOn = (dispcnt & DISPCNT_OBJWIN_ON) != 0;
    bool32 anyWin = win0On || win1On || objWinOn;

    u16 win0h = io_u16(REG_OFFSET_WIN0H);
    u16 win0v = io_u16(REG_OFFSET_WIN0V);
    u16 win1h = io_u16(REG_OFFSET_WIN1H);
    u16 win1v = io_u16(REG_OFFSET_WIN1V);
    u16 winin = io_u16(REG_OFFSET_WININ);
    u16 winout = io_u16(REG_OFFSET_WINOUT);

    u8 w0x1 = win0h >> 8, w0x2 = win0h & 0xFF;
    u8 w0y1 = win0v >> 8, w0y2 = win0v & 0xFF;
    u8 w1x1 = win1h >> 8, w1x2 = win1h & 0xFF;
    u8 w1y1 = win1v >> 8, w1y2 = win1v & 0xFF;

    u16 bldcnt = io_u16(REG_OFFSET_BLDCNT);
    u16 bldalpha = io_u16(REG_OFFSET_BLDALPHA);
    u32 eva = bldalpha & 0x1F; if (eva > 16) eva = 16;
    u32 evb = (bldalpha >> 8) & 0x1F; if (evb > 16) evb = 16;
    u32 evy = io_u16(REG_OFFSET_BLDY) & 0x1F; if (evy > 16) evy = 16;
    u32 bldMode = (bldcnt >> 6) & 3;
    u16 backdrop = pltt_bg(0);

    u8 bgPrio[4];
    for (int i = 0; i < 4; i++) bgPrio[i] = io_u16(REG_OFFSET_BG0CNT + i * 2) & 3;

    for (int y = 0; y < LCD_H; y++) {
        *(vu8 *)REG_ADDR_VCOUNT = (u8)y;
        dispcnt = io_u16(REG_OFFSET_DISPCNT);
        bgMode = dispcnt & 7;
        win0On = (dispcnt & DISPCNT_WIN0_ON) != 0;
        win1On = (dispcnt & DISPCNT_WIN1_ON) != 0;
        objWinOn = (dispcnt & DISPCNT_OBJWIN_ON) != 0;
        anyWin = win0On || win1On || objWinOn;
        win0h = io_u16(REG_OFFSET_WIN0H);
        win0v = io_u16(REG_OFFSET_WIN0V);
        win1h = io_u16(REG_OFFSET_WIN1H);
        win1v = io_u16(REG_OFFSET_WIN1V);
        winin = io_u16(REG_OFFSET_WININ);
        winout = io_u16(REG_OFFSET_WINOUT);
        w0x1 = win0h >> 8; w0x2 = win0h & 0xFF;
        w0y1 = win0v >> 8; w0y2 = win0v & 0xFF;
        w1x1 = win1h >> 8; w1x2 = win1h & 0xFF;
        w1y1 = win1v >> 8; w1y2 = win1v & 0xFF;
        bldcnt = io_u16(REG_OFFSET_BLDCNT);
        bldalpha = io_u16(REG_OFFSET_BLDALPHA);
        eva = bldalpha & 0x1F; if (eva > 16) eva = 16;
        evb = (bldalpha >> 8) & 0x1F; if (evb > 16) evb = 16;
        evy = io_u16(REG_OFFSET_BLDY) & 0x1F; if (evy > 16) evy = 16;
        bldMode = (bldcnt >> 6) & 3;
        for (int i = 0; i < 4; i++) bgPrio[i] = io_u16(REG_OFFSET_BG0CNT + i * 2) & 3;

        for (int b = 0; b < 4; b++) {
            bool32 en = (dispcnt & (DISPCNT_BG0_ON << b)) != 0;
            if (!en) {
                for (int x = 0; x < LCD_W; x++) sBgLine[b][x].opaque = 0;
            } else if (bgMode == 1 && b == 2) {
                render_affine_bg2_line(y);
            } else if (bgMode == 0 || b < 2) {
                render_tiled_bg_line(b, y);
            } else {
                for (int x = 0; x < LCD_W; x++) sBgLine[b][x].opaque = 0;
            }
        }
        render_sprites_line(y, dispcnt);

        bool32 inWin0Y = win0On && ((w0y1 <= w0y2) ? (y >= w0y1 && y < w0y2) : (y >= w0y1 || y < w0y2));
        bool32 inWin1Y = win1On && ((w1y1 <= w1y2) ? (y >= w1y1 && y < w1y2) : (y >= w1y1 || y < w1y2));

        u32 *rowOut = &rgbaOut[y * LCD_W];
        for (int x = 0; x < LCD_W; x++) {
            u8 winFlags = 0x3F;
            if (anyWin) {
                bool32 inW0 = inWin0Y && ((w0x1 <= w0x2) ? (x >= w0x1 && x < w0x2) : (x >= w0x1 || x < w0x2));
                bool32 inW1 = inWin1Y && ((w1x1 <= w1x2) ? (x >= w1x1 && x < w1x2) : (x >= w1x1 || x < w1x2));
                if (inW0) winFlags = winin & 0x3F;
                else if (inW1) winFlags = (winin >> 8) & 0x3F;
                else if (objWinOn && sObjWinLine[x]) winFlags = (winout >> 8) & 0x3F;
                else winFlags = winout & 0x3F;
            }

            // Pick top & second layers in ascending priority (lower prio first, OBJ before BG on ties)
            u8 topLayer = 5, botLayer = 5;
            u16 topCol = backdrop, botCol = backdrop;
            u8 topPrio = 9, botPrio = 9;
            bool32 topIsSemiObj = FALSE;

            for (int prio = 0; prio <= 3; prio++) {
                if ((winFlags & (1 << 4)) && sObjLine[x].opaque && sObjLine[x].prio == prio) {
                    if (topLayer == 5) {
                        topLayer = 4; topCol = sObjLine[x].color; topPrio = prio; topIsSemiObj = sObjLine[x].blend;
                    } else if (botLayer == 5) {
                        botLayer = 4; botCol = sObjLine[x].color; botPrio = prio;
                    }
                }
                for (int b = 0; b < 4; b++) {
                    if ((winFlags & (1 << b)) && sBgLine[b][x].opaque && bgPrio[b] == prio) {
                        if (topLayer == 5) {
                            topLayer = b; topCol = sBgLine[b][x].color; topPrio = prio;
                        } else if (botLayer == 5) {
                            botLayer = b; botCol = sBgLine[b][x].color; botPrio = prio;
                        }
                    }
                }
            }
            (void)topPrio;
            (void)botPrio;

            u16 finalCol = topCol;
            bool32 botInTgt2 = (bldcnt & (1 << (8 + botLayer))) != 0;
            bool32 topInTgt1 = (bldcnt & (1 << topLayer)) != 0;
            bool32 allowBlend = (winFlags & (1 << 5)) != 0;

            if (topIsSemiObj && botInTgt2) {
                finalCol = blend_alpha_15(topCol, botCol, eva, evb);
            } else if (allowBlend && topInTgt1) {
                if (bldMode == 1 && botInTgt2) {
                    finalCol = blend_alpha_15(topCol, botCol, eva, evb);
                } else if (bldMode == 2) {
                    finalCol = blend_bright_15(topCol, evy, TRUE);
                } else if (bldMode == 3) {
                    finalCol = blend_bright_15(topCol, evy, FALSE);
                }
            }

            rowOut[x] = bgr555_to_rgba(finalCol);
        }

        if (gMain.hblankCallback) {
            gMain.hblankCallback();
        }
        if (y < LCD_H - 1) {
            GbaHblankDmaStep(y);
        }
    }
    *(vu8 *)REG_ADDR_VCOUNT = 161;
}
