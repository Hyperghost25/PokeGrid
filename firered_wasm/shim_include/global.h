#ifndef GUARD_SHIM_GLOBAL_H
#define GUARD_SHIM_GLOBAL_H

#include_next "global.h"

#ifndef __GBA_WASM_VIRTUAL_REGS__
#define __GBA_WASM_VIRTUAL_REGS__
#include <stdint.h>

extern u8 gGbaIoRegs[0x400];
extern u8 gGbaPltt[0x400];
extern u8 gGbaVram[0x18000];
extern u8 gGbaOam[0x400];

void GbaDmaTransfer(int dmaNum, const void *src, void *dest, u32 control);

/* All REG_ADDR_* macros expand REG_BASE, so redirecting REG_BASE maps every
 * GBA MMIO access into the virtual IO buffer (no absolute 0x04000xxx stores). */
#undef REG_BASE
#define REG_BASE ((uintptr_t)gGbaIoRegs)

#undef PLTT
#define PLTT ((uintptr_t)gGbaPltt)
#undef BG_PLTT
#define BG_PLTT PLTT
#undef OBJ_PLTT
#define OBJ_PLTT (PLTT + BG_PLTT_SIZE)

#undef VRAM
#define VRAM ((uintptr_t)gGbaVram)
#undef BG_VRAM
#define BG_VRAM VRAM
#undef OBJ_VRAM0
#define OBJ_VRAM0 ((void *)(VRAM + 0x10000))
#undef OBJ_VRAM1
#define OBJ_VRAM1 ((void *)(VRAM + 0x14000))

#undef OAM
#define OAM ((uintptr_t)gGbaOam)

#undef DmaSet
#define DmaSet(dmaNum, src, dest, control) \
    GbaDmaTransfer((dmaNum), (const void *)(uintptr_t)(src), (void *)(uintptr_t)(dest), (u32)(control))

/* The decomp keeps its active SoundInfo pointer at 0x3007FF0 (GBA EWRAM).
 * In WASM that address is out of bounds; store it in a normal global instead. */
struct SoundInfo;
extern struct SoundInfo *gWasmSoundInfoPtr;
#undef SOUND_INFO_PTR
#define SOUND_INFO_PTR gWasmSoundInfoPtr

#endif // __GBA_WASM_VIRTUAL_REGS__
#endif // GUARD_SHIM_GLOBAL_H
