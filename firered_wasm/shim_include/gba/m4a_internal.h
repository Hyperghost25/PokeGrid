#pragma once
#define SoundMainBTM _orig_SoundMainBTM
#include_next "gba/m4a_internal.h"
#undef SoundMainBTM

void SoundMainBTM(void *ptr);
u32 MidiKeyToFreq(struct WaveData *wav, u8 key, u8 fineAdjust);

#ifndef TONEDATA_TYPE_REV
#define TONEDATA_TYPE_REV 0x10
#endif
#ifndef TONEDATA_TYPE_CMP
#define TONEDATA_TYPE_CMP 0x20
#endif

#undef NUM_MUSIC_PLAYERS
#define NUM_MUSIC_PLAYERS 4

#undef MAX_LINES
#define MAX_LINES 0
