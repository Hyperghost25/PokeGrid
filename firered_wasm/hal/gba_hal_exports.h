#pragma once
#include "global.h"

extern u8 gGbaIoRegs[0x400];
extern u8 gGbaPltt[0x400];
extern u8 gGbaVram[0x18000];
extern u8 gGbaOam[0x400];

#define SOUND_EVENT_CAP 128

enum WasmSoundKind {
    WASM_SND_SE = 1,
    WASM_SND_CRY = 2,
    WASM_SND_FANFARE = 3,
    WASM_SND_BGM = 4,
    WASM_SND_STOP = 5,
};

struct WasmSoundEvent {
    u16 kind;
    u16 id;
    s16 pan;
    s16 mode;
};

void GbaAudioPushEvent(u16 kind, u16 id, s16 pan, s16 mode);
int GbaAudioPopEvent(struct WasmSoundEvent *out);
void GbaAudioClear(void);
void GbaHblankDmaStep(int scanline);
void GbaHblankDmaClear(void);
void GbaPpu_RenderFrame(u32 *rgbaOut);
void FrWasm_NotifyPartyMenuOpened(void);
void FrWasm_NotifyBagMenuOpened(void);
