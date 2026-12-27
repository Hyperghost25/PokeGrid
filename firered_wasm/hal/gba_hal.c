#include "global.h"
#include "gflib.h"
#include "load_save.h"
#include "pokemon.h"
#include "pokemon_storage_system.h"
#include "trig.h"
#include "malloc.h"
#include "decompress.h"
#include "gba_hal_exports.h"

__attribute__((aligned(16))) u8 gGbaIoRegs[0x400];
__attribute__((aligned(16))) u8 gGbaPltt[0x400];
__attribute__((aligned(16))) u8 gGbaVram[0x18000];
__attribute__((aligned(16))) u8 gGbaOam[0x400];

const u8 gGameVersion = GAME_VERSION;
const u8 gGameLanguage = GAME_LANGUAGE;

EWRAM_DATA u8 gHeap[HEAP_SIZE] = {0};
EWRAM_DATA u8 gDecompressionBuffer[0x4000] = {0};

struct Main gMain;
u16 gKeyRepeatStartDelay = 20;

void SetMainCallback2(MainCallback callback) { gMain.callback2 = callback; }
void SetVBlankCallback(IntrCallback callback) { gMain.vblankCallback = callback; }
void SetHBlankCallback(IntrCallback callback) { gMain.hblankCallback = callback; }

EWRAM_DATA struct SaveBlock2 gSaveBlock2 = {0};
EWRAM_DATA struct SaveBlock1 gSaveBlock1 = {0};
EWRAM_DATA struct PokemonStorage gPokemonStorage = {0};

struct SaveBlock1 *gSaveBlock1Ptr = &gSaveBlock1;
struct SaveBlock2 *gSaveBlock2Ptr = &gSaveBlock2;
struct PokemonStorage *gPokemonStoragePtr = &gPokemonStorage;

// ---------------------------------------------------------------------------
// Standard C memory & string primitives (-nostdlib)
// ---------------------------------------------------------------------------
void *memcpy(void *dst, const void *src, size_t n)
{
    u8 *d = (u8 *)dst;
    const u8 *s = (const u8 *)src;
    while (n--) *d++ = *s++;
    return dst;
}

void *memmove(void *dst, const void *src, size_t n)
{
    u8 *d = (u8 *)dst;
    const u8 *s = (const u8 *)src;
    if (d < s) {
        while (n--) *d++ = *s++;
    } else if (d > s) {
        d += n;
        s += n;
        while (n--) *--d = *--s;
    }
    return dst;
}

void *memset(void *dst, int c, size_t n)
{
    u8 *d = (u8 *)dst;
    u8 v = (u8)c;
    while (n--) *d++ = v;
    return dst;
}

int memcmp(const void *a, const void *b, size_t n)
{
    const u8 *pa = (const u8 *)a;
    const u8 *pb = (const u8 *)b;
    for (size_t i = 0; i < n; i++) {
        if (pa[i] != pb[i]) return (int)pa[i] - (int)pb[i];
    }
    return 0;
}

size_t strlen(const char *s)
{
    size_t n = 0;
    while (s[n]) n++;
    return n;
}

int strcmp(const char *a, const char *b)
{
    while (*a && (*a == *b)) { a++; b++; }
    return (int)(unsigned char)*a - (int)(unsigned char)*b;
}

char *strcpy(char *dst, const char *src)
{
    char *r = dst;
    while ((*dst++ = *src++)) {}
    return r;
}

// ---------------------------------------------------------------------------
// GBA DMA / BIOS syscalls
// ---------------------------------------------------------------------------
static const u8 *sHblankDmaSrc = NULL;
static u8 *sHblankDmaDest = NULL;
static u32 sHblankDmaControl = 0;

void GbaHblankDmaClear(void)
{
    sHblankDmaSrc = NULL;
    sHblankDmaDest = NULL;
    sHblankDmaControl = 0;
    *(vu16 *)(gGbaIoRegs + REG_OFFSET_DMA0CNT_H) = 0;
}

void GbaHblankDmaStep(int scanline)
{
    if (!sHblankDmaSrc || !sHblankDmaDest) return;
    u16 cntH = *(const vu16 *)(gGbaIoRegs + REG_OFFSET_DMA0CNT_H);
    if ((cntH & (DMA_ENABLE | DMA_START_HBLANK)) != (DMA_ENABLE | DMA_START_HBLANK)) return;

    u32 count = sHblankDmaControl & 0xFFFF;
    if (count == 0) count = 1;
    bool32 is32 = (sHblankDmaControl & (DMA_32BIT << 16)) != 0;
    u32 stride = is32 ? (count * 4) : (count * 2);
    const u8 *srcLine = sHblankDmaSrc + (u32)scanline * stride;

    if (is32) {
        const u32 *s32 = (const u32 *)srcLine;
        u32 *d32 = (u32 *)sHblankDmaDest;
        for (u32 i = 0; i < count; i++) d32[i] = s32[i];
    } else {
        const u16 *s16 = (const u16 *)srcLine;
        u16 *d16 = (u16 *)sHblankDmaDest;
        for (u32 i = 0; i < count; i++) d16[i] = s16[i];
    }
}

void GbaDmaTransfer(int dmaNum, const void *src, void *dest, u32 control)
{
    u16 cntH = (u16)(control >> 16);
    if (dmaNum == 0) {
        *(vu16 *)(gGbaIoRegs + REG_OFFSET_DMA0CNT_H) = cntH;
        if ((cntH & (DMA_ENABLE | DMA_START_HBLANK)) == (DMA_ENABLE | DMA_START_HBLANK)) {
            sHblankDmaSrc = (const u8 *)src;
            sHblankDmaDest = (u8 *)dest;
            sHblankDmaControl = control;
            return;
        }
    }
    if (!(control & (DMA_ENABLE << 16)))
        return;
    u32 count = control & 0xFFFF;
    if (count == 0) count = 0x10000;
    bool32 is32 = (control & (DMA_32BIT << 16)) != 0;
    bool32 srcFixed = (control & (DMA_SRC_FIXED << 16)) != 0;

    if (is32) {
        const u32 *s32 = (const u32 *)src;
        u32 *d32 = (u32 *)dest;
        if (srcFixed) {
            u32 val = *s32;
            for (u32 i = 0; i < count; i++) d32[i] = val;
        } else {
            for (u32 i = 0; i < count; i++) d32[i] = s32[i];
        }
    } else {
        const u16 *s16 = (const u16 *)src;
        u16 *d16 = (u16 *)dest;
        if (srcFixed) {
            u16 val = *s16;
            for (u32 i = 0; i < count; i++) d16[i] = val;
        } else {
            for (u32 i = 0; i < count; i++) d16[i] = s16[i];
        }
    }
}

void CpuSet(const void *src, void *dest, u32 control)
{
    u32 count = control & 0x1FFFFF;
    bool32 fixed = (control & CPU_SET_SRC_FIXED) != 0;
    bool32 is32 = (control & CPU_SET_32BIT) != 0;
    if (!src || !dest || count == 0) return;
    if (is32) {
        const u32 *s = (const u32 *)src;
        u32 *d = (u32 *)dest;
        if (fixed) {
            u32 v = *s;
            for (u32 i = 0; i < count; i++) d[i] = v;
        } else {
            for (u32 i = 0; i < count; i++) d[i] = s[i];
        }
    } else {
        const u16 *s = (const u16 *)src;
        u16 *d = (u16 *)dest;
        if (fixed) {
            u16 v = *s;
            for (u32 i = 0; i < count; i++) d[i] = v;
        } else {
            for (u32 i = 0; i < count; i++) d[i] = s[i];
        }
    }
}

void CpuFastSet(const void *src, void *dest, u32 control)
{
    u32 count = (control & 0x1FFFFF);
    count = (count + 7) & ~7U;
    bool32 fixed = (control & CPU_FAST_SET_SRC_FIXED) != 0;
    if (!src || !dest || count == 0) return;
    const u32 *s = (const u32 *)src;
    u32 *d = (u32 *)dest;
    if (fixed) {
        u32 v = *s;
        for (u32 i = 0; i < count; i++) d[i] = v;
    } else {
        for (u32 i = 0; i < count; i++) d[i] = s[i];
    }
}

void LZ77UnCompWram(const void *src, void *dest)
{
    const u8 *s = (const u8 *)src;
    u8 *d = (u8 *)dest;
    if (!s || !d) return;
    u32 header = s[0] | (s[1] << 8) | (s[2] << 16) | (s[3] << 24);
    if ((header & 0xF0) != 0x10) {
        // Fallback if stubbed empty array
        return;
    }
    u32 destSize = header >> 8;
    u32 srcPos = 4;
    u32 destPos = 0;
    while (destPos < destSize) {
        u8 flags = s[srcPos++];
        for (int i = 0; i < 8 && destPos < destSize; i++) {
            if (flags & 0x80) {
                u8 b1 = s[srcPos++];
                u8 b2 = s[srcPos++];
                u32 len = (b1 >> 4) + 3;
                u32 disp = (((b1 & 0x0F) << 8) | b2) + 1;
                for (u32 j = 0; j < len && destPos < destSize; j++) {
                    d[destPos] = (destPos >= disp) ? d[destPos - disp] : 0;
                    destPos++;
                }
            } else {
                d[destPos++] = s[srcPos++];
            }
            flags <<= 1;
        }
    }
}

void LZ77UnCompVram(const void *src, void *dest)
{
    LZ77UnCompWram(src, dest);
}

void RLUnCompWram(const void *src, void *dest)
{
    (void)src; (void)dest;
}

void RLUnCompVram(const void *src, void *dest)
{
    (void)src; (void)dest;
}

u16 Sqrt(u32 num)
{
    u32 res = 0;
    u32 bit = 1u << 30;
    while (bit > num) bit >>= 2;
    while (bit != 0) {
        if (num >= res + bit) {
            num -= res + bit;
            res = (res >> 1) + bit;
        } else {
            res >>= 1;
        }
        bit >>= 2;
    }
    return (u16)res;
}

s32 Div(s32 num, s32 denom)
{
    return denom ? (num / denom) : 0;
}

extern u16 ArcTan2Neg(s16 x, s16 y);
u16 ArcTan2(s16 x, s16 y)
{
    return ArcTan2Neg(x, y);
}

void ObjAffineSet(struct ObjAffineSrcData *src, void *dest, s32 count, s32 offset)
{
    u8 *d = (u8 *)dest;
    for (s32 i = 0; i < count; i++) {
        // gSineTable maps 0..255 (2*pi) -> Q8 fixed point (-256..256)
        u8 ang = (u8)(src[i].rotation >> 8);
        s32 s = Sin(ang, 256);
        s32 c = Cos(ang, 256);
        s16 pa = (s16)((c * src[i].xScale) >> 8);
        s16 pb = (s16)((-s * src[i].xScale) >> 8);
        s16 pc = (s16)((s * src[i].yScale) >> 8);
        s16 pd = (s16)((c * src[i].yScale) >> 8);
        *(s16 *)d = pa; d += offset;
        *(s16 *)d = pb; d += offset;
        *(s16 *)d = pc; d += offset;
        *(s16 *)d = pd; d += offset;
    }
}

void BgAffineSet(struct BgAffineSrcData *src, struct BgAffineDstData *dest, s32 count)
{
    for (s32 i = 0; i < count; i++) {
        u8 ang = (u8)(src[i].alpha >> 8);
        s32 s = Sin(ang, 256);
        s32 c = Cos(ang, 256);
        s16 pa = (s16)((c * src[i].sx) >> 8);
        s16 pb = (s16)((-s * src[i].sx) >> 8);
        s16 pc = (s16)((s * src[i].sy) >> 8);
        s16 pd = (s16)((c * src[i].sy) >> 8);
        dest[i].pa = pa;
        dest[i].pb = pb;
        dest[i].pc = pc;
        dest[i].pd = pd;
        dest[i].dx = src[i].texX - (pa * src[i].scrX + pb * src[i].scrY);
        dest[i].dy = src[i].texY - (pc * src[i].scrX + pd * src[i].scrY);
    }
}

void VBlankIntrWait(void) {}
void RegisterRamReset(u32 flags) { (void)flags; }

// ---------------------------------------------------------------------------
// Sound Event Queue
// ---------------------------------------------------------------------------
static struct WasmSoundEvent sSoundRing[SOUND_EVENT_CAP];
static int sSoundHead = 0;
static int sSoundTail = 0;

void GbaAudioPushEvent(u16 kind, u16 id, s16 pan, s16 mode)
{
    int next = (sSoundHead + 1) % SOUND_EVENT_CAP;
    if (next == sSoundTail) {
        sSoundTail = (sSoundTail + 1) % SOUND_EVENT_CAP;
    }
    sSoundRing[sSoundHead].kind = kind;
    sSoundRing[sSoundHead].id = id;
    sSoundRing[sSoundHead].pan = pan;
    sSoundRing[sSoundHead].mode = mode;
    sSoundHead = next;
}

int GbaAudioPopEvent(struct WasmSoundEvent *out)
{
    if (sSoundTail == sSoundHead) return 0;
    *out = sSoundRing[sSoundTail];
    sSoundTail = (sSoundTail + 1) % SOUND_EVENT_CAP;
    return 1;
}

void GbaAudioClear(void)
{
    sSoundHead = 0;
    sSoundTail = 0;
}
