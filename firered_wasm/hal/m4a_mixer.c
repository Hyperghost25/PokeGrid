#include "global.h"
#include "gba/m4a_internal.h"
#include "m4a.h"
#include "sound.h"
#include "constants/songs.h"
#include "gba_hal_exports.h"

struct SoundInfo *gWasmSoundInfoPtr = NULL;

struct MusicPlayerTrack gMPlayTrack_BGM[10] = {0};
struct MusicPlayerTrack gMPlayTrack_SE1[3] = {0};
struct MusicPlayerTrack gMPlayTrack_SE2[9] = {0};
struct MusicPlayerTrack gMPlayTrack_SE3[1] = {0};

char SoundMainRAM[16] = {0};

extern const u8 gClockTable[];
extern const s8 gDeltaEncodingTable[];
extern const u8 gCgb3Vol[];
extern void *const gMPlayJumpTableTemplate[];

// Per-channel DPCM decode cache (64 samples per 33-byte block)
static s8 sChanDpcmBuf[MAX_DIRECTSOUND_CHANNELS][64];
static u32 sChanDpcmBlock[MAX_DIRECTSOUND_CHANNELS];
static u32 sChanCurIdx[MAX_DIRECTSOUND_CHANNELS];
static u32 sChanRemaining[MAX_DIRECTSOUND_CHANNELS];

// Output mixing buffers per GBA frame (~59.7275 Hz)
#define MAX_PCM_FRAME 768
static s32 sFrameDsL[MAX_PCM_FRAME];
static s32 sFrameDsR[MAX_PCM_FRAME];
static s32 sRevBufL[MAX_PCM_FRAME];
static s32 sRevBufR[MAX_PCM_FRAME];

// Real-time audio resampler + CGB PSG synthesizer state
static double sFramePhase = 1.0; // Force initial frame tick on first audio render

struct CgbSynthState {
    double phase;
    u16 lfsr;
    u16 nr10SweepCounter;
    u16 nr10ShadowFreq;
    u8 prevEnv[4];
};
static struct CgbSynthState sCgbSynth = {0.0, 0x7FFF, 0, 0, {0, 0, 0, 0}};
static double sCgbPhase[4] = {0.0, 0.0, 0.0, 0.0};

// ---------------------------------------------------------------------------
// Core m4a_1.s low-level primitives & sequencer
// ---------------------------------------------------------------------------

u32 umul3232H32(u32 multiplier, u32 multiplicand)
{
    return (u32)(((u64)multiplier * (u64)multiplicand) >> 32);
}

void SoundMainBTM(void *ptr)
{
    if (ptr) {
        memset(ptr, 0, 64);
    }
}

void MPlayJumpTableCopy(MPlayFunc *mplayJumpTable)
{
    for (int i = 0; i < 36; i++) {
        mplayJumpTable[i] = (MPlayFunc)gMPlayJumpTableTemplate[i];
    }
}

void RealClearChain(void *x)
{
    struct SoundChannel *chan = (struct SoundChannel *)x;
    if (!chan) return;
    struct MusicPlayerTrack *track = chan->track;
    if (!track) return;

    struct SoundChannel *next = (struct SoundChannel *)chan->nextChannelPointer;
    struct SoundChannel *prev = (struct SoundChannel *)chan->prevChannelPointer;
    if (prev) {
        prev->nextChannelPointer = next;
    } else {
        track->chan = next;
    }
    if (next) {
        next->prevChannelPointer = prev;
    }
    chan->track = NULL;
}

static void ClearModMInternal(struct MusicPlayerTrack *track)
{
    track->modM = 0;
    track->lfoSpeedC = 0;
    if (track->modT == 0) {
        track->flags |= MPT_FLG_PITCHG;
    } else {
        track->flags |= MPT_FLG_VOLCHG;
    }
}

void ChnVolSetAsm(struct MusicPlayerTrack *track, struct SoundChannel *chan)
{
    s32 vel = (s32)chan->velocity;
    s32 rpan = (s32)(s8)chan->rhythmPan;
    s32 right = ((s32)track->volMR * ((0x80 + rpan) * vel)) >> 14;
    s32 left  = ((s32)track->volML * ((0x7F - rpan) * vel)) >> 14;
    if (right < 0) right = 0;
    if (right > 0xFF) right = 0xFF;
    if (left < 0) left = 0;
    if (left > 0xFF) left = 0xFF;
    chan->rightVolume = (u8)right;
    chan->leftVolume  = (u8)left;
}

void TrackStop(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    if (!(track->flags & MPT_FLG_EXIST)) return;

    struct SoundChannel *chan = track->chan;
    while (chan) {
        if (chan->statusFlags != 0) {
            u8 cgbType = chan->type & TONEDATA_TYPE_CGB;
            if (cgbType != 0 && gWasmSoundInfoPtr && gWasmSoundInfoPtr->CgbOscOff) {
                gWasmSoundInfoPtr->CgbOscOff(cgbType);
            }
            chan->statusFlags = 0;
        }
        chan->track = NULL;
        chan = (struct SoundChannel *)chan->nextChannelPointer;
    }
    track->chan = NULL;
}

void ply_fine(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    struct SoundChannel *chan = track->chan;
    while (chan) {
        struct SoundChannel *next = (struct SoundChannel *)chan->nextChannelPointer;
        if (chan->statusFlags & SOUND_CHANNEL_SF_ON) {
            chan->statusFlags |= SOUND_CHANNEL_SF_STOP;
        }
        RealClearChain(chan);
        chan = next;
    }
    track->flags = 0;
}

static u32 ReadTrackU32(const u8 *p)
{
    return (u32)p[0] | ((u32)p[1] << 8) | ((u32)p[2] << 16) | ((u32)p[3] << 24);
}

void ply_goto(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->cmdPtr = (u8 *)(uintptr_t)ReadTrackU32(track->cmdPtr);
}

void ply_patt(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    if (track->patternLevel >= 3) {
        ply_fine(mplayInfo, track);
        return;
    }
    track->patternStack[track->patternLevel] = track->cmdPtr + 4;
    track->patternLevel++;
    ply_goto(mplayInfo, track);
}

void ply_pend(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    if (track->patternLevel == 0) return;
    track->patternLevel--;
    track->cmdPtr = track->patternStack[track->patternLevel];
}

void ply_rept(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    u8 limit = *track->cmdPtr;
    if (limit == 0) {
        track->cmdPtr++;
        track->cmdPtr = (u8 *)(uintptr_t)ReadTrackU32(track->cmdPtr);
        return;
    }
    track->repN++;
    track->cmdPtr++;
    if (track->repN < limit) {
        track->cmdPtr = (u8 *)(uintptr_t)ReadTrackU32(track->cmdPtr);
    } else {
        track->repN = 0;
        track->cmdPtr += 4;
    }
}

void ply_prio(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->priority = *track->cmdPtr++;
}

void ply_tempo(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    u16 tempoD = (u16)(*track->cmdPtr++) << 1;
    mplayInfo->tempoD = tempoD;
    mplayInfo->tempoI = (u16)(((u32)tempoD * (u32)mplayInfo->tempoU) >> 8);
}

void ply_keysh(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->keyShift = (s8)(*track->cmdPtr++);
    track->flags |= MPT_FLG_PITCHG;
}

void ply_voice(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    u8 voice = *track->cmdPtr++;
    if (mplayInfo->tone) {
        memcpy(&track->tone, &mplayInfo->tone[voice], sizeof(struct ToneData));
    }
}

void ply_vol(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->vol = *track->cmdPtr++;
    track->flags |= MPT_FLG_VOLCHG;
}

void ply_pan(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->pan = (s8)((s32)(*track->cmdPtr++) - C_V);
    track->flags |= MPT_FLG_VOLCHG;
}

void ply_bend(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->bend = (s8)((s32)(*track->cmdPtr++) - C_V);
    track->flags |= MPT_FLG_PITCHG;
}

void ply_bendr(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->bendRange = *track->cmdPtr++;
    track->flags |= MPT_FLG_PITCHG;
}

void ply_lfos(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    u8 speed = *track->cmdPtr++;
    track->lfoSpeed = speed;
    if (speed == 0) {
        ClearModMInternal(track);
    }
}

void ply_lfodl(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->lfoDelay = *track->cmdPtr++;
}

void ply_mod(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    u8 mod = *track->cmdPtr++;
    track->mod = mod;
    if (mod == 0) {
        ClearModMInternal(track);
    }
}

void ply_modt(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    u8 modT = *track->cmdPtr++;
    if (track->modT != modT) {
        track->modT = modT;
        track->flags |= (MPT_FLG_VOLCHG | MPT_FLG_PITCHG);
    }
}

void ply_tune(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    track->tune = (s8)((s32)(*track->cmdPtr++) - C_V);
    track->flags |= MPT_FLG_PITCHG;
}

void ply_port(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    u8 regOffset = *track->cmdPtr++;
    u8 val = *track->cmdPtr++;
    *(vu8 *)(REG_ADDR_SOUND1CNT_L + regOffset) = val;
}

void ply_endtie(struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    (void)mplayInfo;
    u8 key = track->key;
    if (*track->cmdPtr < 0x80) {
        key = *track->cmdPtr++;
        track->key = key;
    }
    struct SoundChannel *chan = track->chan;
    while (chan) {
        u8 st = chan->statusFlags;
        if ((st & (SOUND_CHANNEL_SF_START | SOUND_CHANNEL_SF_ENV)) && !(st & SOUND_CHANNEL_SF_STOP)) {
            if (chan->midiKey == key) {
                chan->statusFlags = st | SOUND_CHANNEL_SF_STOP;
                return;
            }
        }
        chan = (struct SoundChannel *)chan->nextChannelPointer;
    }
}

void ply_note(u32 noteCmd, struct MusicPlayerInfo *mplayInfo, struct MusicPlayerTrack *track)
{
    struct SoundInfo *soundInfo = gWasmSoundInfoPtr;
    if (!soundInfo) return;

    track->gateTime = gClockTable[noteCmd];
    if (*track->cmdPtr < 0x80) {
        track->key = *track->cmdPtr++;
        if (*track->cmdPtr < 0x80) {
            track->velocity = *track->cmdPtr++;
            if (*track->cmdPtr < 0x80) {
                track->gateTime = (u8)(track->gateTime + *track->cmdPtr++);
            }
        }
    }

    s32 rhythmPan = 0;
    const struct ToneData *tone = &track->tone;
    u8 key = track->key;

    if (tone->type & (TONEDATA_TYPE_RHY | TONEDATA_TYPE_SPL)) {
        const struct ToneData *subTable = (const struct ToneData *)tone->wav;
        if (!subTable) return;
        u8 subIdx;
        if (tone->type & TONEDATA_TYPE_SPL) {
            const u8 *ksPtr = NULL;
            memcpy(&ksPtr, &tone->attack, 4);
            subIdx = ksPtr ? ksPtr[key] : 0;
        } else {
            subIdx = key;
        }
        tone = &subTable[subIdx];
        if (tone->type & (TONEDATA_TYPE_SPL | TONEDATA_TYPE_RHY)) {
            return;
        }
        if (track->tone.type & TONEDATA_TYPE_RHY) {
            if (tone->pan_sweep & 0x80) {
                rhythmPan = ((s32)tone->pan_sweep - TONEDATA_P_S_PAN) * 2;
            }
            key = tone->key;
        }
    }

    u32 prio = (u32)mplayInfo->priority + (u32)track->priority;
    if (prio > 0xFF) prio = 0xFF;

    u8 cgbType = tone->type & TONEDATA_TYPE_CGB;
    struct SoundChannel *chan = NULL;

    if (cgbType != 0) {
        if (!soundInfo->cgbChans) return;
        struct CgbChannel *cgb = &soundInfo->cgbChans[cgbType - 1];
        if (cgb->statusFlags & SOUND_CHANNEL_SF_ON) {
            if (!(cgb->statusFlags & SOUND_CHANNEL_SF_STOP)) {
                if (cgb->priority > prio) return;
                if (cgb->priority == prio && cgb->track < track) return;
            }
        }
        chan = (struct SoundChannel *)cgb;
    } else {
        u8 bestStoppingFound = 0;
        u32 bestPrio = prio;
        struct MusicPlayerTrack *bestTrack = track;
        struct SoundChannel *bestChan = NULL;

        for (s32 i = 0; i < soundInfo->maxChans && i < MAX_DIRECTSOUND_CHANNELS; i++) {
            struct SoundChannel *cand = &soundInfo->chans[i];
            u8 st = cand->statusFlags;
            if (!(st & SOUND_CHANNEL_SF_ON)) {
                chan = cand;
                break;
            }
            if (st & SOUND_CHANNEL_SF_STOP) {
                if (!bestStoppingFound) {
                    bestStoppingFound = 1;
                    bestPrio = cand->priority;
                    bestTrack = cand->track;
                    bestChan = cand;
                    continue;
                }
            } else if (bestStoppingFound) {
                continue;
            }

            if (cand->priority < bestPrio) {
                bestPrio = cand->priority;
                bestTrack = cand->track;
                bestChan = cand;
            } else if (cand->priority == bestPrio && cand->track > bestTrack) {
                bestTrack = cand->track;
                bestChan = cand;
            }
        }
        if (!chan) chan = bestChan;
        if (!chan) return;
    }

    RealClearChain(chan);
    chan->prevChannelPointer = NULL;
    chan->nextChannelPointer = track->chan;
    if (track->chan) {
        ((struct SoundChannel *)track->chan)->prevChannelPointer = chan;
    }
    track->chan = chan;
    chan->track = track;

    track->lfoDelayC = track->lfoDelay;
    if (track->lfoDelay != 0) {
        ClearModMInternal(track);
    }
    TrkVolPitSet(mplayInfo, track);

    chan->gateTime = track->gateTime;
    chan->midiKey = track->key;
    chan->velocity = track->velocity;
    chan->priority = (u8)prio;
    chan->key = key;
    chan->rhythmPan = (u8)(s8)rhythmPan;
    chan->type = tone->type;
    chan->wav = tone->wav;
    chan->attack = tone->attack;
    chan->decay = tone->decay;
    chan->sustain = tone->sustain;
    chan->release = tone->release;
    chan->pseudoEchoVolume = track->pseudoEchoVolume;
    chan->pseudoEchoLength = track->pseudoEchoLength;

    ChnVolSetAsm(track, chan);

    s32 effKey = (s32)chan->key + (s32)track->keyM;
    if (effKey < 0) effKey = 0;
    if (effKey > 178) effKey = 178;

    if (cgbType != 0) {
        struct CgbChannel *cgb = (struct CgbChannel *)chan;
        cgb->length = tone->length;
        u8 swp = tone->pan_sweep;
        if ((swp & 0x80) || !(swp & 0x70)) {
            swp = 0x08;
        }
        cgb->sweep = swp;
        cgb->frequency = soundInfo->MidiKeyToCgbFreq(cgbType, (u8)effKey, track->pitM);
    } else {
        chan->count = track->unk_3C;
        chan->frequency = chan->wav ? MidiKeyToFreq(chan->wav, (u8)effKey, track->pitM) : 0;
    }

    chan->statusFlags = SOUND_CHANNEL_SF_START;
    track->flags &= 0xF0;
}

void MPlayMain(struct MusicPlayerInfo *mplayInfo)
{
    if (!mplayInfo || mplayInfo->ident != ID_NUMBER) return;
    mplayInfo->ident++;

    if (mplayInfo->MPlayMainNext) {
        mplayInfo->MPlayMainNext(mplayInfo->musicPlayerNext);
    }

    if ((s32)mplayInfo->status < 0) {
        mplayInfo->ident = ID_NUMBER;
        return;
    }

    struct SoundInfo *soundInfo = gWasmSoundInfoPtr;
    FadeOutBody(mplayInfo);
    if ((s32)mplayInfo->status < 0) {
        mplayInfo->ident = ID_NUMBER;
        return;
    }

    u32 tempoC = (u32)mplayInfo->tempoC + (u32)mplayInfo->tempoI;
    while (tempoC >= 150) {
        u32 statusBits = 0;
        for (u32 i = 0; i < mplayInfo->trackCount; i++) {
            struct MusicPlayerTrack *track = &mplayInfo->tracks[i];
            if (!(track->flags & MPT_FLG_EXIST)) continue;
            statusBits |= (1u << i);

            struct SoundChannel *chan = track->chan;
            while (chan) {
                struct SoundChannel *next = (struct SoundChannel *)chan->nextChannelPointer;
                if (!(chan->statusFlags & SOUND_CHANNEL_SF_ON)) {
                    RealClearChain(chan);
                } else if (chan->gateTime != 0) {
                    if (--chan->gateTime == 0) {
                        chan->statusFlags |= SOUND_CHANNEL_SF_STOP;
                    }
                }
                chan = next;
            }

            if (track->flags & MPT_FLG_START) {
                SoundMainBTM(track);
                track->flags = MPT_FLG_EXIST;
                track->bendRange = 2;
                track->volX = 64;
                track->lfoSpeed = 22;
                track->tone.type = 1;
            }

            while (track->wait == 0) {
                u8 cmd = *track->cmdPtr;
                if (cmd < 0x80) {
                    cmd = track->runningStatus;
                } else {
                    track->cmdPtr++;
                    if (cmd >= 0xBD) {
                        track->runningStatus = cmd;
                    }
                }

                if (cmd >= 0xCF) {
                    soundInfo->plynote(cmd - 0xCF, mplayInfo, track);
                } else if (cmd > 0xB0) {
                    u8 idx = cmd - 0xB1;
                    mplayInfo->cmd = idx;
                    typedef void (*CmdFn)(struct MusicPlayerInfo *, struct MusicPlayerTrack *);
                    CmdFn fn = (CmdFn)soundInfo->MPlayJumpTable[idx];
                    if (fn) {
                        fn(mplayInfo, track);
                    }
                    if (track->flags == 0) {
                        break;
                    }
                } else {
                    track->wait = gClockTable[cmd - 0x80];
                }
            }

            if (track->flags != 0 && track->wait > 0) {
                track->wait--;
                if (track->lfoSpeed != 0 && track->mod != 0) {
                    if (track->lfoDelayC != 0) {
                        track->lfoDelayC--;
                    } else {
                        track->lfoSpeedC += track->lfoSpeed;
                        s8 wave;
                        if ((s8)(track->lfoSpeedC - 0x40) < 0) {
                            wave = (s8)track->lfoSpeedC;
                        } else {
                            wave = (s8)(0x80 - track->lfoSpeedC);
                        }
                        s8 newModM = (s8)(((s32)track->mod * (s32)wave) >> 6);
                        if (newModM != track->modM) {
                            track->modM = newModM;
                            track->flags |= (track->modT == 0) ? MPT_FLG_PITCHG : MPT_FLG_VOLCHG;
                        }
                    }
                }
            }
        }

        mplayInfo->clock++;
        if (statusBits == 0) {
            mplayInfo->status = MUSICPLAYER_STATUS_PAUSE;
            tempoC = 0;
            break;
        }
        mplayInfo->status = statusBits;
        tempoC -= 150;
    }
    mplayInfo->tempoC = (u16)tempoC;

    for (u32 i = 0; i < mplayInfo->trackCount; i++) {
        struct MusicPlayerTrack *track = &mplayInfo->tracks[i];
        if (!(track->flags & MPT_FLG_EXIST)) continue;
        if (!(track->flags & (MPT_FLG_VOLCHG | MPT_FLG_PITCHG))) continue;

        TrkVolPitSet(mplayInfo, track);
        struct SoundChannel *chan = track->chan;
        while (chan) {
            struct SoundChannel *next = (struct SoundChannel *)chan->nextChannelPointer;
            if (!(chan->statusFlags & SOUND_CHANNEL_SF_ON)) {
                RealClearChain(chan);
            } else {
                u8 cgbType = chan->type & TONEDATA_TYPE_CGB;
                if (track->flags & MPT_FLG_VOLCHG) {
                    ChnVolSetAsm(track, chan);
                    if (cgbType != 0) {
                        ((struct CgbChannel *)chan)->modify |= CGB_CHANNEL_MO_VOL;
                    }
                }
                if (track->flags & MPT_FLG_PITCHG) {
                    s32 effKey = (s32)chan->key + (s32)track->keyM;
                    if (effKey < 0) effKey = 0;
                    if (effKey > 178) effKey = 178;
                    if (cgbType != 0) {
                        struct CgbChannel *cgb = (struct CgbChannel *)chan;
                        cgb->frequency = soundInfo->MidiKeyToCgbFreq(cgbType, (u8)effKey, track->pitM);
                        cgb->modify |= CGB_CHANNEL_MO_PIT;
                    } else if (chan->wav) {
                        chan->frequency = MidiKeyToFreq(chan->wav, (u8)effKey, track->pitM);
                    }
                }
            }
            chan = next;
        }
        track->flags &= 0xF0;
    }

    mplayInfo->ident = ID_NUMBER;
}

void ClearPokemonCrySongs(void)
{
    CpuFill16(0, gPokemonCrySongs, MAX_POKEMON_CRIES * sizeof(struct PokemonCrySong));
}

void m4aSoundVSync(void)
{
    // Handled natively in WebAssembly audio mixer
}

// ---------------------------------------------------------------------------
// Authentic DirectSound + Compressed DPCM + CGB PSG Software Synthesizer
// ---------------------------------------------------------------------------

static s8 ReadWaveSample(int chIdx, struct SoundChannel *chan, const struct WaveData *wav, u32 idx)
{
    if (!wav || idx >= wav->size) return 0;
    if (wav->type == 0) {
        return wav->data[idx];
    }
    // GBA m4a 4-bit DPCM compressed block decoder (64 samples per 33-byte block)
    u32 blk = idx >> 6;
    if (sChanDpcmBlock[chIdx] != blk) {
        sChanDpcmBlock[chIdx] = blk;
        const u8 *src = (const u8 *)wav->data + blk * 33u;
        s8 sample = (s8)src[0];
        s8 *dst = sChanDpcmBuf[chIdx];
        dst[0] = sample;
        sample = (s8)(sample + gDeltaEncodingTable[src[1] & 0xF]);
        dst[1] = sample;
        int k = 2;
        for (int j = 2; j < 33; j++) {
            u8 b = src[j];
            sample = (s8)(sample + gDeltaEncodingTable[(b >> 4) & 0xF]);
            dst[k++] = sample;
            sample = (s8)(sample + gDeltaEncodingTable[b & 0xF]);
            dst[k++] = sample;
        }
    }
    (void)chan;
    return sChanDpcmBuf[chIdx][idx & 63u];
}

void SoundMain(void)
{
    struct SoundInfo *soundInfo = gWasmSoundInfoPtr;
    if (!soundInfo || soundInfo->ident != ID_NUMBER) return;
    soundInfo->ident++;

    if (soundInfo->MPlayMainHead) {
        soundInfo->MPlayMainHead(soundInfo->musicPlayerHead);
    }
    if (soundInfo->CgbSound) {
        soundInfo->CgbSound();
    }

    s32 nSamples = soundInfo->pcmSamplesPerVBlank;
    if (nSamples <= 0) nSamples = 224;
    if (nSamples > MAX_PCM_FRAME) nSamples = MAX_PCM_FRAME;

    // GBA DirectSound Reverb seed from previous frame's ring buffer
    s32 rev = (s32)soundInfo->reverb;
    if (rev > 0) {
        for (s32 i = 0; i < nSamples; i++) {
            s32 nextI = (i + 1 < nSamples) ? i + 1 : 0;
            s32 rL = ((sRevBufL[i] + sRevBufL[nextI]) * rev) >> 9;
            s32 rR = ((sRevBufR[i] + sRevBufR[nextI]) * rev) >> 9;
            sFrameDsL[i] = rL;
            sFrameDsR[i] = rR;
        }
    } else {
        for (s32 i = 0; i < nSamples; i++) {
            sFrameDsL[i] = 0;
            sFrameDsR[i] = 0;
        }
    }

    u32 masterVolFactor = (u32)soundInfo->masterVolume + 1u; // 1..16
    s32 maxChans = soundInfo->maxChans;
    if (maxChans > MAX_DIRECTSOUND_CHANNELS) maxChans = MAX_DIRECTSOUND_CHANNELS;

    for (s32 ch = 0; ch < maxChans; ch++) {
        struct SoundChannel *chan = &soundInfo->chans[ch];
        const struct WaveData *wav = chan->wav;
        u8 st = chan->statusFlags;

        if (!(st & SOUND_CHANNEL_SF_ON) || !wav) {
            continue;
        }

        if (st & SOUND_CHANNEL_SF_START) {
            if (st & SOUND_CHANNEL_SF_STOP) {
                chan->statusFlags = 0;
                continue;
            }
            st = SOUND_CHANNEL_SF_ENV_ATTACK;
            u32 startOffset = chan->count;
            if (startOffset >= wav->size) {
                chan->statusFlags = 0;
                continue;
            }
            sChanRemaining[ch] = wav->size - startOffset;
            if (chan->type & TONEDATA_TYPE_REV) {
                sChanCurIdx[ch] = wav->size - 1u - startOffset;
            } else {
                sChanCurIdx[ch] = startOffset;
            }
            sChanDpcmBlock[ch] = 0xFFFFFFFFu;
            chan->envelopeVolume = 0;
            chan->fw = 0;
            if ((wav->status & 0xC000) || wav->loopStart < wav->size) {
                if (wav->status & 0xC000) {
                    st |= SOUND_CHANNEL_SF_LOOP;
                }
            }
            chan->statusFlags = st;
            // Attack step on start frame (matches m4a_1.s fallthrough to _081DCFF8)
            u32 env = (u32)chan->attack;
            if (env >= 0xFFu) {
                env = 0xFFu;
                chan->statusFlags = (u8)((chan->statusFlags & ~SOUND_CHANNEL_SF_ENV) | SOUND_CHANNEL_SF_ENV_DECAY);
            }
            chan->envelopeVolume = (u8)env;
        } else {
            u32 env = chan->envelopeVolume;
            if (st & SOUND_CHANNEL_SF_IEC) {
                if (chan->pseudoEchoLength <= 1) {
                    chan->statusFlags = 0;
                    continue;
                }
                chan->pseudoEchoLength--;
            } else if (st & SOUND_CHANNEL_SF_STOP) {
                env = (env * chan->release) >> 8;
                if (env <= chan->pseudoEchoVolume) {
                    env = chan->pseudoEchoVolume;
                    if (env == 0) {
                        chan->statusFlags = 0;
                        continue;
                    }
                    chan->statusFlags |= SOUND_CHANNEL_SF_IEC;
                }
            } else {
                u8 phase = st & SOUND_CHANNEL_SF_ENV;
                if (phase == SOUND_CHANNEL_SF_ENV_DECAY) {
                    env = (env * chan->decay) >> 8;
                    if (env <= chan->sustain) {
                        env = chan->sustain;
                        if (env == 0) {
                            env = chan->pseudoEchoVolume;
                            if (env == 0) {
                                chan->statusFlags = 0;
                                continue;
                            }
                            chan->statusFlags |= SOUND_CHANNEL_SF_IEC;
                        } else {
                            chan->statusFlags = (u8)((chan->statusFlags & ~SOUND_CHANNEL_SF_ENV) | SOUND_CHANNEL_SF_ENV_SUSTAIN);
                        }
                    }
                } else if (phase == SOUND_CHANNEL_SF_ENV_ATTACK) {
                    env += chan->attack;
                    if (env >= 0xFFu) {
                        env = 0xFFu;
                        chan->statusFlags = (u8)((chan->statusFlags & ~SOUND_CHANNEL_SF_ENV) | SOUND_CHANNEL_SF_ENV_DECAY);
                    }
                }
            }
            chan->envelopeVolume = (u8)env;
        }

        u32 scaledEnv = (masterVolFactor * (u32)chan->envelopeVolume) >> 4; // 0..255
        u32 envR = ((u32)chan->rightVolume * scaledEnv) >> 8;
        u32 envL = ((u32)chan->leftVolume  * scaledEnv) >> 8;
        chan->envelopeVolumeRight = (u8)envR;
        chan->envelopeVolumeLeft  = (u8)envL;

        bool32 isRev = (chan->type & TONEDATA_TYPE_REV) != 0;
        bool32 isLoop = ((chan->statusFlags & SOUND_CHANNEL_SF_LOOP) != 0) && !isRev;
        bool32 isNoResamp = (chan->type & TONEDATA_TYPE_FIX) != 0;
        u32 stepQ23 = isNoResamp ? (1u << 23) : (u32)((u64)soundInfo->divFreq * (u64)chan->frequency);
        u32 fw = chan->fw;
        u32 idx = sChanCurIdx[ch];
        u32 rem = sChanRemaining[ch];

        for (s32 i = 0; i < nSamples; i++) {
            if (rem == 0) {
                chan->statusFlags = 0;
                break;
            }
            s32 s0 = ReadWaveSample(ch, chan, wav, idx);
            s32 interp = s0;
            if (!isNoResamp) {
                s32 s1 = s0;
                if (!isRev) {
                    if (idx + 1 < wav->size) {
                        s1 = ReadWaveSample(ch, chan, wav, idx + 1);
                    } else if (isLoop && wav->loopStart < wav->size) {
                        s1 = ReadWaveSample(ch, chan, wav, wav->loopStart);
                    }
                } else if (idx > 0) {
                    s1 = ReadWaveSample(ch, chan, wav, idx - 1);
                }
                interp = s0 + ((((s32)fw) * (s1 - s0)) >> 23);
            }

            // Mix contribution scaled to 16-bit signed headroom (GBA 8-bit env * 8-bit sample -> 16-bit)
            sFrameDsL[i] += interp * (s32)envL;
            sFrameDsR[i] += interp * (s32)envR;

            fw += stepQ23;
            u32 adv = fw >> 23;
            fw &= 0x7FFFFFu;
            if (adv > 0) {
                if (adv < rem) {
                    rem -= adv;
                    idx = isRev ? (idx - adv) : (idx + adv);
                } else if (isLoop && wav->size > wav->loopStart) {
                    u32 loopLen = wav->size - wav->loopStart;
                    u32 over = adv - rem;
                    over %= loopLen;
                    idx = wav->loopStart + over;
                    rem = wav->size - idx;
                } else {
                    rem = 0;
                    chan->statusFlags = 0;
                    break;
                }
            }
        }

        chan->fw = fw;
        sChanCurIdx[ch] = idx;
        sChanRemaining[ch] = rem;
    }

    for (s32 i = 0; i < nSamples; i++) {
        sRevBufL[i] = sFrameDsL[i];
        sRevBufR[i] = sFrameDsR[i];
    }

    soundInfo->ident = ID_NUMBER;
}

static const u8 sSquareDuty[4][8] = {
    {0, 0, 0, 0, 0, 0, 0, 1}, // 12.5%
    {1, 0, 0, 0, 0, 0, 0, 1}, // 25%
    {1, 0, 0, 0, 0, 1, 1, 1}, // 50%
    {0, 1, 1, 1, 1, 1, 1, 0}, // 75%
};

static inline double CgbChannelFreqHz(int chIdx, const struct CgbChannel *c)
{
    if (chIdx < 3) {
        u32 period = c->frequency & 0x7FFu;
        u32 denom = 2048u - period;
        if (denom == 0) denom = 1;
        return (chIdx == 2) ? (65536.0 / (double)denom) : (131072.0 / (double)denom);
    } else {
        // Noise NR43 divisor & shift
        u32 nr43 = c->frequency;
        u32 r = nr43 & 7u;
        u32 s = (nr43 >> 4) & 0xFu;
        double base = (r == 0) ? 1048576.0 : (524288.0 / (double)r);
        return base / (double)(1u << (s + 1));
    }
}

static void MixCgbSample(u32 sampleRate, double *outL, double *outR)
{
    struct SoundInfo *soundInfo = gWasmSoundInfoPtr;
    if (!soundInfo || !soundInfo->cgbChans) return;

    u8 nr51 = *(vu8 *)REG_ADDR_NR51;
    double sumL = 0.0;
    double sumR = 0.0;

    for (int ch = 0; ch < 4; ch++) {
        const struct CgbChannel *c = &soundInfo->cgbChans[ch];
        if (!(c->statusFlags & SOUND_CHANNEL_SF_ON) || c->envelopeVolume == 0) {
            continue;
        }
        u8 rightEn = (nr51 >> ch) & 1u;
        u8 leftEn  = (nr51 >> (ch + 4)) & 1u;
        if (!rightEn && !leftEn) {
            leftEn = rightEn = 1;
        }

        double freqHz = CgbChannelFreqHz(ch, c);
        if (freqHz > (double)sampleRate * 0.45) freqHz = (double)sampleRate * 0.45;
        double amp = (double)c->envelopeVolume / 15.0;
        double sig = 0.0;

        if (ch < 2) {
            sCgbPhase[ch] += freqHz / (double)sampleRate;
            if (sCgbPhase[ch] >= 1.0) sCgbPhase[ch] -= (int)sCgbPhase[ch];
            u32 duty = (u32)(uintptr_t)c->wavePointer & 3u;
            int step = (int)(sCgbPhase[ch] * 8.0) & 7;
            sig = sSquareDuty[duty][step] ? 1.0 : -1.0;
        } else if (ch == 2) {
            sCgbPhase[2] += (freqHz * 32.0) / ((double)sampleRate * 32.0);
            if (sCgbPhase[2] >= 1.0) sCgbPhase[2] -= (int)sCgbPhase[2];
            int idx = (int)(sCgbPhase[2] * 32.0) & 31;
            const u8 *waveRam = (const u8 *)(REG_ADDR_WAVE_RAM0);
            u8 byte = waveRam[idx >> 1];
            u8 nib = (idx & 1) ? (byte & 0xF) : ((byte >> 4) & 0xF);
            sig = ((double)nib - 7.5) / 7.5;
            // Apply CgbSound's wave shift attenuation (~0x60 = 25%, 0x40 = 50%, 0x80 = 75%, 0x20 = 100%)
            u8 nr32 = gCgb3Vol[c->envelopeVolume];
            double wGain = (nr32 == 0x20) ? 1.0 : (nr32 == 0x80) ? 0.75 : (nr32 == 0x40) ? 0.5 : (nr32 == 0x60) ? 0.25 : 0.0;
            amp = wGain;
        } else {
            // LFSR Noise
            sCgbPhase[3] += freqHz / (double)sampleRate;
            int steps = (int)sCgbPhase[3];
            if (steps > 0) {
                sCgbPhase[3] -= steps;
                if (steps > 16) steps = 16;
                u8 width7 = ((u32)(uintptr_t)c->wavePointer & 1u) != 0;
                for (int s = 0; s < steps; s++) {
                    u16 xorBit = (sCgbSynth.lfsr & 1u) ^ ((sCgbSynth.lfsr >> 1) & 1u);
                    sCgbSynth.lfsr = (u16)((sCgbSynth.lfsr >> 1) | (xorBit << 14));
                    if (width7) {
                        sCgbSynth.lfsr = (u16)((sCgbSynth.lfsr & ~(1u << 6)) | (xorBit << 6));
                    }
                }
            }
            sig = (sCgbSynth.lfsr & 1u) ? -1.0 : 1.0;
        }

        double contrib = sig * amp * 0.22;
        if (leftEn) sumL += contrib;
        if (rightEn) sumR += contrib;
    }

    *outL += sumL;
    *outR += sumR;
}

// Interleaved stereo float PCM buffer handed to the Web Audio host.
#define WASM_AUDIO_MAX_FRAMES 4096
static float sWasmAudioOut[WASM_AUDIO_MAX_FRAMES * 2];

__attribute__((export_name("fr_get_audio_buffer_ptr")))
u32 fr_get_audio_buffer_ptr(void)
{
    return (u32)(uintptr_t)sWasmAudioOut;
}

void fr_render_audio(u32 outPtr, u32 sampleRate, u32 numFrames);

__attribute__((export_name("fr_render_audio_samples")))
u32 fr_render_audio_samples(u32 sampleRate, u32 numFrames)
{
    if (numFrames > WASM_AUDIO_MAX_FRAMES) numFrames = WASM_AUDIO_MAX_FRAMES;
    fr_render_audio((u32)(uintptr_t)sWasmAudioOut, sampleRate, numFrames);
    return numFrames;
}

__attribute__((export_name("fr_render_audio")))
void fr_render_audio(u32 outPtr, u32 sampleRate, u32 numFrames)
{
    float *out = outPtr ? (float *)(uintptr_t)outPtr : sWasmAudioOut;
    if (!outPtr && numFrames > WASM_AUDIO_MAX_FRAMES) {
        numFrames = WASM_AUDIO_MAX_FRAMES;
    }
    if (numFrames == 0) return;
    if (sampleRate < 8000) sampleRate = 48000;

    if (!gWasmSoundInfoPtr) {
        for (u32 i = 0; i < numFrames * 2; i++) out[i] = 0.0f;
        return;
    }

    double frameRate = 59.7275;
    double stepPhase = frameRate / (double)sampleRate;
    s32 nSamples = gWasmSoundInfoPtr->pcmSamplesPerVBlank;
    if (nSamples <= 0) nSamples = 224;
    if (nSamples > MAX_PCM_FRAME) nSamples = MAX_PCM_FRAME;

    for (u32 i = 0; i < numFrames; i++) {
        sFramePhase += stepPhase;
        if (sFramePhase >= 1.0) {
            sFramePhase -= 1.0;
            if (sFramePhase >= 1.0) sFramePhase = 0.0;
            u32 bgmBefore = gMPlayInfo_BGM.status;
            SoundMain();
            if ((bgmBefore & 0xFFFFu) && !(gMPlayInfo_BGM.status & 0xFFFFu)) {
                GbaAudioPushEvent(99, (u16)(bgmBefore & 0xFFFFu), (s16)(bgmBefore >> 16), (s16)(gMPlayInfo_BGM.status >> 16));
            }
            nSamples = gWasmSoundInfoPtr->pcmSamplesPerVBlank;
            if (nSamples <= 0) nSamples = 224;
            if (nSamples > MAX_PCM_FRAME) nSamples = MAX_PCM_FRAME;
        }

        double dsPos = sFramePhase * (double)nSamples;
        int i0 = (int)dsPos;
        if (i0 >= nSamples) i0 = nSamples - 1;
        int i1 = (i0 + 1 < nSamples) ? i0 + 1 : i0;
        double frac = dsPos - (double)i0;

        double dsL = ((double)sFrameDsL[i0] + frac * (double)(sFrameDsL[i1] - sFrameDsL[i0])) / 32768.0;
        double dsR = ((double)sFrameDsR[i0] + frac * (double)(sFrameDsR[i1] - sFrameDsR[i0])) / 32768.0;

        // DirectSound mixes ~2.2x louder relative to normalized 8*env channels cleanly into headroom
        double outL = dsL * 1.45;
        double outR = dsR * 1.45;

        MixCgbSample(sampleRate, &outL, &outR);

        // Soft limiter to keep multi-channel bursts crisp without clipping
        if (outL > 0.95) outL = 0.95;
        if (outL < -0.95) outL = -0.95;
        if (outR > 0.95) outR = 0.95;
        if (outR < -0.95) outR = -0.95;

        out[i * 2]     = (float)outL;
        out[i * 2 + 1] = (float)outR;
    }
}

__attribute__((export_name("fr_play_bgm")))
void fr_play_bgm(u32 songId)
{
    if (!gWasmSoundInfoPtr) return;
    PlayBGM((u16)songId);
}

__attribute__((export_name("fr_stop_bgm")))
void fr_stop_bgm(void)
{
    if (!gWasmSoundInfoPtr) return;
    m4aMPlayStop(&gMPlayInfo_BGM);
}

__attribute__((export_name("fr_play_se")))
void fr_play_se(u32 songId)
{
    if (!gWasmSoundInfoPtr) return;
    m4aSongNumStart((u16)songId);
}

__attribute__((export_name("fr_play_fanfare")))
void fr_play_fanfare(u32 songId)
{
    if (!gWasmSoundInfoPtr) return;
    PlayFanfare((u16)songId);
}

__attribute__((export_name("fr_play_cry")))
void fr_play_cry(u32 species, s32 pan, u32 mode)
{
    if (!gWasmSoundInfoPtr || species == 0) return;
    PlayCry_ByMode((u16)species, (s8)pan, (u8)mode);
}

__attribute__((export_name("fr_stop_all_sound")))
void fr_stop_all_sound(void)
{
    if (!gWasmSoundInfoPtr) return;
    m4aMPlayAllStop();
}

__attribute__((export_name("fr_get_bgm_status")))
u32 fr_get_bgm_status(void)
{
    return (u32)gMPlayInfo_BGM.status;
}
