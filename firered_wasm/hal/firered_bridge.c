#include "global.h"
#include "gflib.h"
#include "battle.h"
#include "battle_controllers.h"
#include "battle_main.h"
#include "battle_message.h"
#include "event_data.h"
#include "load_save.h"
#include "party_menu.h"
#include "pokemon.h"
#include "pokedex.h"
#include "pokemon_storage_system.h"
#include "item.h"
#include "random.h"
#include "task.h"
#include "sprite.h"
#include "palette.h"
#include "bg.h"
#include "window.h"
#include "sound.h"
#include "dma3.h"
#include "gpu_regs.h"
#include "scanline_effect.h"
#include "text.h"
#include "m4a.h"
#include "constants/battle.h"
#include "constants/items.h"
#include "constants/trainers.h"
#include "constants/songs.h"
#include "gba_hal_exports.h"

extern void CB2_InitBattle(void);
extern void BattleMainCB2(void);
extern void ReshowBattleScreenAfterMenu(void);
extern void HandleInputChooseMove(void);
extern void SetDefaultFontsPointer(void);
extern bool8 RemoveBagItem(u16 itemId, u16 count);
extern u16 GetBagItemQuantity(u16 *ptr);
extern s8 DexScreen_GetSetPokedexFlag(u16 nationalDexNo, u8 caseId, bool8 indexIsSpecies);
extern u16 gSpecialVar_ItemId;

u32 gHostXpMultiplier = 1;
u32 gHostLevelCap = 100;
u8 gHostCustomEnemy = 0;

static u32 sFramebuffer[240 * 160];
static u32 sFrameCounter = 0;
static bool8 sInitialized = FALSE;
static u8 sHostMenuMode = 0;
static u8 sHostPvpActive = 0;
static u8 sHostPvpEnemyWaiting = 0;
static s16 sHostPvpEnemyAction = -1;
static s16 sHostPvpEnemySwitch = -1;

enum HostInputMode {
    HOST_INPUT_BUSY = 0,
    HOST_INPUT_ACTION = 1,
    HOST_INPUT_MOVE = 2,
    HOST_INPUT_SWITCH = 3,
    HOST_INPUT_BAG = 4,
    HOST_INPUT_OVER = 5,
    HOST_INPUT_ENEMY_WAIT = 6,
};

u8 FrWasm_IsPvpActive(void)
{
    return sHostPvpActive;
}

s32 FrWasm_ConsumePvpEnemyAction(s32 *outKind, s32 *outIdx)
{
    if (sHostPvpEnemyAction < 0) {
        sHostPvpEnemyWaiting = 1;
        return 0;
    }
    s32 val = sHostPvpEnemyAction;
    sHostPvpEnemyAction = -1;
    sHostPvpEnemyWaiting = 0;
    if (val >= 100) {
        *outKind = 1;
        *outIdx = val - 100;
    } else {
        *outKind = 0;
        *outIdx = val;
    }
    return 1;
}

s32 FrWasm_ConsumePvpEnemySwitch(s32 *outIdx)
{
    if (sHostPvpEnemySwitch < 0) {
        sHostPvpEnemyWaiting = 2;
        return 0;
    }
    *outIdx = sHostPvpEnemySwitch;
    sHostPvpEnemySwitch = -1;
    sHostPvpEnemyWaiting = 0;
    return 1;
}

void FrWasm_NotifyPartyMenuOpened(void)
{
    sHostMenuMode = HOST_INPUT_SWITCH;
    gMain.callback2 = NULL;
}

void FrWasm_NotifyBagMenuOpened(void)
{
    sHostMenuMode = HOST_INPUT_BAG;
    gMain.callback2 = NULL;
}

static void FrWasm_VBlankTick(void)
{
    *(vu8 *)REG_ADDR_VCOUNT = 161;
    ProcessDma3Requests();
    TransferPlttBuffer();
}

__attribute__((export_name("fr_init")))
void fr_init(u32 seed)
{
    memset(gGbaIoRegs, 0, sizeof(gGbaIoRegs));
    memset(gGbaPltt, 0, sizeof(gGbaPltt));
    memset(gGbaVram, 0, sizeof(gGbaVram));
    memset(gGbaOam, 0, sizeof(gGbaOam));
    memset(&gMain, 0, sizeof(gMain));
    memset(&gSaveBlock1, 0, sizeof(gSaveBlock1));
    memset(&gSaveBlock2, 0, sizeof(gSaveBlock2));
    memset(&gPokemonStorage, 0, sizeof(gPokemonStorage));
    gSaveBlock1Ptr = &gSaveBlock1;
    gSaveBlock2Ptr = &gSaveBlock2;
    gPokemonStoragePtr = &gPokemonStorage;

    InitHeap(gHeap, HEAP_SIZE);
    SeedRng(seed ? (u16)seed : 12345);
    gSaveBlock2Ptr->optionsTextSpeed = OPTIONS_TEXT_SPEED_FAST;
    gSaveBlock2Ptr->optionsBattleSceneOff = FALSE;
    gSaveBlock2Ptr->optionsBattleStyle = OPTIONS_BATTLE_STYLE_SHIFT;
    gSaveBlock2Ptr->encryptionKey = 0;
    StringCopy(gSaveBlock2Ptr->playerName, (const u8[]){0xCC, 0xBF, 0xBE, 0xFF}); // "RED"
    gSaveBlock2Ptr->playerGender = MALE;

    SetBagPocketsPointers();
    SetDefaultFontsPointer();
    InitGpuRegManager();
    ResetSpriteData();
    ResetPaletteFade();
    ResetTasks();
    ClearDma3Requests();
    GbaAudioClear();
    m4aSoundInit();
    InitMapMusic();
    sHostMenuMode = HOST_INPUT_BUSY;
    sFrameCounter = 0;
    gHostCustomEnemy = 0;
    sInitialized = TRUE;
}

__attribute__((export_name("fr_reset_party_and_bag")))
void fr_reset_party_and_bag(void)
{
    ZeroPlayerPartyMons();
    ZeroEnemyPartyMons();
    ClearBag();
    gPlayerPartyCount = 0;
    gEnemyPartyCount = 0;
}

__attribute__((export_name("fr_set_player_mon")))
void fr_set_player_mon(
    u32 slot, u32 species, u32 level, u32 exp, u32 hp,
    u32 status1, u32 ivPacked, u32 personality, u32 otId,
    u32 m0, u32 m1, u32 m2, u32 m3, u32 heldItem
)
{
    if (slot >= PARTY_SIZE) return;
    struct Pokemon *mon = &gPlayerParty[slot];
    CreateMon(mon, (u16)species, (u8)level, 0, TRUE, personality, OT_ID_PRESET, otId);
    u8 ivs[6] = {
        ivPacked & 31, (ivPacked >> 5) & 31, (ivPacked >> 10) & 31,
        (ivPacked >> 15) & 31, (ivPacked >> 20) & 31, (ivPacked >> 25) & 31
    };
    SetMonData(mon, MON_DATA_HP_IV, &ivs[0]);
    SetMonData(mon, MON_DATA_ATK_IV, &ivs[1]);
    SetMonData(mon, MON_DATA_DEF_IV, &ivs[2]);
    SetMonData(mon, MON_DATA_SPEED_IV, &ivs[3]);
    SetMonData(mon, MON_DATA_SPATK_IV, &ivs[4]);
    SetMonData(mon, MON_DATA_SPDEF_IV, &ivs[5]);
    if (exp > 0) SetMonData(mon, MON_DATA_EXP, &exp);
    u16 moves[4] = {(u16)m0, (u16)m1, (u16)m2, (u16)m3};
    if (moves[0]) {
        for (int i = 0; i < 4; i++) {
            SetMonMoveSlot(mon, moves[i], i);
        }
    }
    if (heldItem) SetMonData(mon, MON_DATA_HELD_ITEM, &heldItem);
    CalculateMonStats(mon);
    if (hp != 0xFFFFFFFFu) {
        u16 clamped = (u16)hp;
        SetMonData(mon, MON_DATA_HP, &clamped);
    }
    if (status1) SetMonData(mon, MON_DATA_STATUS, &status1);
    if (slot + 1 > gPlayerPartyCount) gPlayerPartyCount = (u8)(slot + 1);
}

__attribute__((export_name("fr_set_player_mon_extra")))
void fr_set_player_mon_extra(
    u32 slot, u32 ppPacked, u32 evPacked0, u32 evPacked1, u32 ppBonuses, u32 pokeball
)
{
    if (slot >= PARTY_SIZE) return;
    struct Pokemon *mon = &gPlayerParty[slot];
    if (ppPacked != 0xFFFFFFFFu) {
        for (int i = 0; i < 4; i++) {
            u8 pp = (u8)((ppPacked >> (i * 8)) & 0xFF);
            if (GetMonData(mon, MON_DATA_MOVE1 + i, NULL) != 0) {
                SetMonData(mon, MON_DATA_PP1 + i, &pp);
            }
        }
    }
    if (ppBonuses <= 0xFFu) {
        u8 b = (u8)ppBonuses;
        SetMonData(mon, MON_DATA_PP_BONUSES, &b);
    }
    u8 evs[6] = {
        (u8)(evPacked0 & 0xFF),
        (u8)((evPacked0 >> 8) & 0xFF),
        (u8)((evPacked0 >> 16) & 0xFF),
        (u8)((evPacked0 >> 24) & 0xFF),
        (u8)(evPacked1 & 0xFF),
        (u8)((evPacked1 >> 8) & 0xFF),
    };
    SetMonData(mon, MON_DATA_HP_EV, &evs[0]);
    SetMonData(mon, MON_DATA_ATK_EV, &evs[1]);
    SetMonData(mon, MON_DATA_DEF_EV, &evs[2]);
    SetMonData(mon, MON_DATA_SPEED_EV, &evs[3]);
    SetMonData(mon, MON_DATA_SPATK_EV, &evs[4]);
    SetMonData(mon, MON_DATA_SPDEF_EV, &evs[5]);
    if (pokeball > 0) {
        u8 ball = (u8)pokeball;
        SetMonData(mon, MON_DATA_POKEBALL, &ball);
    }
    CalculateMonStats(mon);
}

__attribute__((export_name("fr_set_enemy_mon")))
void fr_set_enemy_mon(
    u32 slot, u32 species, u32 level, u32 hp,
    u32 ivPacked, u32 personality,
    u32 m0, u32 m1, u32 m2, u32 m3, u32 heldItem
)
{
    if (slot >= PARTY_SIZE) return;
    struct Pokemon *mon = &gEnemyParty[slot];
    CreateMon(mon, (u16)species, (u8)level, 0, TRUE, personality, OT_ID_PLAYER_ID, 0);
    u8 ivs[6] = {
        ivPacked & 31, (ivPacked >> 5) & 31, (ivPacked >> 10) & 31,
        (ivPacked >> 15) & 31, (ivPacked >> 20) & 31, (ivPacked >> 25) & 31
    };
    SetMonData(mon, MON_DATA_HP_IV, &ivs[0]);
    SetMonData(mon, MON_DATA_ATK_IV, &ivs[1]);
    SetMonData(mon, MON_DATA_DEF_IV, &ivs[2]);
    SetMonData(mon, MON_DATA_SPEED_IV, &ivs[3]);
    SetMonData(mon, MON_DATA_SPATK_IV, &ivs[4]);
    SetMonData(mon, MON_DATA_SPDEF_IV, &ivs[5]);
    u16 moves[4] = {(u16)m0, (u16)m1, (u16)m2, (u16)m3};
    if (moves[0]) {
        for (int i = 0; i < 4; i++) {
            SetMonMoveSlot(mon, moves[i], i);
        }
    }
    if (heldItem) SetMonData(mon, MON_DATA_HELD_ITEM, &heldItem);
    CalculateMonStats(mon);
    if (hp != 0xFFFFFFFFu) {
        u16 clamped = (u16)hp;
        SetMonData(mon, MON_DATA_HP, &clamped);
    }
    if (slot + 1 > gEnemyPartyCount) gEnemyPartyCount = (u8)(slot + 1);
}

__attribute__((export_name("fr_set_bag_item")))
void fr_set_bag_item(u32 itemId, u32 qty)
{
    if (itemId && qty) AddBagItem((u16)itemId, (u16)qty);
}

static void FrWasm_ResetBattleGraphicsAndTasks(void)
{
    GbaHblankDmaClear();
    ScanlineEffect_Clear();
    memset(gGbaIoRegs, 0, sizeof(gGbaIoRegs));
    memset(gGbaPltt, 0, sizeof(gGbaPltt));
    memset(gGbaVram, 0, sizeof(gGbaVram));
    memset(gGbaOam, 0, sizeof(gGbaOam));
    gMain.callback1 = NULL;
    gMain.callback2 = NULL;
    gMain.vblankCallback = NULL;
    gMain.hblankCallback = NULL;
    gMain.inBattle = FALSE;
    gMain.heldKeys = 0;
    gMain.newKeys = 0;
    gMain.newAndRepeatedKeys = 0;
    InitHeap(gHeap, HEAP_SIZE);
    InitGpuRegManager();
    ResetSpriteData();
    ResetPaletteFade();
    ResetTasks();
    ClearDma3Requests();
    gBattleOutcome = 0;
    sHostMenuMode = HOST_INPUT_BUSY;
}

__attribute__((export_name("fr_start_wild_battle")))
void fr_start_wild_battle(u32 terrainId)
{
    if (!sInitialized) fr_init(12345);
    sHostPvpActive = 0;
    gHostCustomEnemy = 0;
    sHostPvpEnemyWaiting = 0;
    sHostPvpEnemyAction = -1;
    sHostPvpEnemySwitch = -1;
    FrWasm_ResetBattleGraphicsAndTasks();
    gBattleTypeFlags = 0;
    gBattleTerrain = (u8)terrainId;
    PlayBGM(MUS_VS_WILD);
    CB2_InitBattle();
}

__attribute__((export_name("fr_start_trainer_battle")))
void fr_start_trainer_battle(u32 trainerId, u32 terrainId)
{
    if (!sInitialized) fr_init(12345);
    sHostPvpActive = 0;
    sHostPvpEnemyWaiting = 0;
    sHostPvpEnemyAction = -1;
    sHostPvpEnemySwitch = -1;
    FrWasm_ResetBattleGraphicsAndTasks();
    gTrainerBattleOpponent_A = (u16)trainerId;
    gBattleTypeFlags = BATTLE_TYPE_TRAINER;
    gBattleTerrain = (u8)terrainId;
    PlayBGM((trainerId >= 414 && trainerId <= 420) || trainerId == 350 ? MUS_VS_GYM_LEADER : MUS_VS_TRAINER);
    CB2_InitBattle();
}

__attribute__((export_name("fr_start_pvp_battle")))
void fr_start_pvp_battle(u32 seed, u32 terrainId)
{
    if (!sInitialized) fr_init(seed ? seed : 12345);
    SeedRng((u16)(seed & 0xFFFFu));
    sHostPvpActive = 1;
    gHostCustomEnemy = 0;
    sHostPvpEnemyWaiting = 0;
    sHostPvpEnemyAction = -1;
    sHostPvpEnemySwitch = -1;
    FrWasm_ResetBattleGraphicsAndTasks();
    gTrainerBattleOpponent_A = 1;
    gBattleTypeFlags = BATTLE_TYPE_TRAINER;
    gBattleTerrain = (u8)terrainId;
    PlayBGM(MUS_VS_TRAINER);
    CB2_InitBattle();
}

__attribute__((export_name("fr_submit_enemy_action")))
void fr_submit_enemy_action(s32 kind, s32 idx)
{
    if (kind == 1) {
        sHostPvpEnemyAction = (s16)(100 + (idx % 6));
    } else if (kind == 2) {
        sHostPvpEnemySwitch = (s16)(idx % 6);
    } else {
        sHostPvpEnemyAction = (s16)(idx & 3);
    }
    sHostPvpEnemyWaiting = 0;
}

__attribute__((export_name("fr_step_frame")))
void fr_step_frame(u32 heldKeys, u32 newKeys)
{
    sFrameCounter++;
    gMain.heldKeys = (u16)heldKeys;
    gMain.newKeys = (u16)newKeys;
    gMain.newAndRepeatedKeys = (u16)newKeys;

    *(vu8 *)REG_ADDR_VCOUNT = 0;
    if (gMain.callback1) {
        gMain.callback1();
    }
    if (gMain.callback2) {
        gMain.callback2();
    }
    *(vu8 *)REG_ADDR_VCOUNT = 161;
    CopyBufferedValuesToGpuRegs();
    if (gMain.vblankCallback) {
        gMain.vblankCallback();
    }
    FrWasm_VBlankTick();
    CopyBufferedValuesToGpuRegs();
    GbaPpu_RenderFrame(sFramebuffer);
}

__attribute__((export_name("fr_get_framebuffer_ptr")))
u32 fr_get_framebuffer_ptr(void)
{
    return (u32)(uintptr_t)sFramebuffer;
}

__attribute__((export_name("fr_get_battle_outcome")))
u32 fr_get_battle_outcome(void)
{
    return (u32)gBattleOutcome;
}

__attribute__((export_name("fr_get_input_state")))
u32 fr_get_input_state(void)
{
    if (gBattleOutcome != 0 && !gPaletteFade.active) return HOST_INPUT_OVER;
    if (sHostPvpActive && sHostPvpEnemyWaiting) return HOST_INPUT_ENEMY_WAIT;
    if (sHostMenuMode == HOST_INPUT_SWITCH || sHostMenuMode == HOST_INPUT_BAG) {
        return sHostMenuMode;
    }
    if (gBattlerControllerFuncs[0] == HandleInputChooseMove) return HOST_INPUT_MOVE;
    if (gBattleBufferA[0][0] == CONTROLLER_CHOOSEACTION && (gBattleControllerExecFlags & 1u) && gBattle_BG0_Y == 160 && !IsDma3ManagerBusyWithBgCopy()) {
        return HOST_INPUT_ACTION;
    }
    return HOST_INPUT_BUSY;
}

__attribute__((export_name("fr_step_until_input")))
u32 fr_step_until_input(u32 maxFrames)
{
    u32 st = fr_get_input_state();
    if (st != HOST_INPUT_BUSY) return st;
    for (u32 i = 0; i < maxFrames; i++) {
        u32 nk = ((i % 8) == 4) ? A_BUTTON : 0;
        fr_step_frame(0, nk);
        st = fr_get_input_state();
        if (st != HOST_INPUT_BUSY) return st;
    }
    return fr_get_input_state();
}

__attribute__((export_name("fr_submit_input")))
void fr_submit_input(u32 choiceType, u32 p0, u32 p1)
{
    if (choiceType == HOST_INPUT_ACTION) {
        if (gBattle_BG0_Y != 160) fr_step_frame(0, 0);
        gActionSelectionCursor[0] = (u8)(p0 & 3);
        fr_step_frame(0, A_BUTTON);
        sHostMenuMode = HOST_INPUT_BUSY;
    } else if (choiceType == HOST_INPUT_MOVE) {
        gMoveSelectionCursor[0] = (u8)(p0 & 3);
        fr_step_frame(0, A_BUTTON);
        if ((gBattleBufferA[0][0] == CONTROLLER_CHOOSEMOVE) && (gBattleControllerExecFlags & 1u)) {
            gMultiUsePlayerCursor = (u8)p1;
            fr_step_frame(0, A_BUTTON);
        }
    } else if (choiceType == HOST_INPUT_SWITCH) {
        gSelectedMonPartyId = (u8)p0;
        gPartyMenuUseExitCallback = (p0 < PARTY_SIZE);
        sHostMenuMode = HOST_INPUT_BUSY;
        gMain.callback2 = ReshowBattleScreenAfterMenu;
    } else if (choiceType == HOST_INPUT_BAG) {
        gSpecialVar_ItemId = (u16)p0;
        gSpecialVar_Result = (u16)p1;
        if (p0 > 0 && p0 <= ITEM_PREMIER_BALL) {
            RemoveBagItem((u16)p0, 1);
        } else if (p0 == ITEM_POKE_DOLL || p0 == ITEM_FLUFFY_TAIL || p0 == ITEM_POKE_FLUTE) {
            RemoveBagItem((u16)p0, 1);
        } else if (p0 > 0) {
            u8 partyIdx = (u8)(p1 & 0xFF);
            u8 moveIdx = (u8)((p1 >> 8) & 0xFF);
            if (partyIdx < PARTY_SIZE && !ExecuteTableBasedItemEffect(&gPlayerParty[partyIdx], (u16)p0, partyIdx, moveIdx)) {
                RemoveBagItem((u16)p0, 1);
                PlaySE(SE_USE_ITEM);
                if (partyIdx == gBattlerPartyIndexes[0]) {
                    gBattleMons[0].hp = GetMonData(&gPlayerParty[partyIdx], MON_DATA_HP, NULL);
                    gBattleMons[0].status1 = GetMonData(&gPlayerParty[partyIdx], MON_DATA_STATUS, NULL);
                    for (int m = 0; m < MAX_MON_MOVES; m++) {
                        gBattleMons[0].pp[m] = (u8)GetMonData(&gPlayerParty[partyIdx], MON_DATA_PP1 + m, NULL);
                    }
                }
            } else {
                gSpecialVar_ItemId = 0;
            }
        }
        sHostMenuMode = HOST_INPUT_BUSY;
        gMain.callback2 = ReshowBattleScreenAfterMenu;
    }
}

__attribute__((export_name("fr_poll_sound_event")))
u32 fr_poll_sound_event(void)
{
    struct WasmSoundEvent ev;
    if (!GbaAudioPopEvent(&ev)) return 0;
    return ((u32)(ev.kind & 0xF))
         | (((u32)(ev.id & 0xFFF)) << 4)
         | (((u32)((u8)(ev.pan & 0xFF))) << 16)
         | (((u32)((u8)(ev.mode & 0xFF))) << 24);
}

__attribute__((export_name("fr_get_player_mon_stat")))
u32 fr_get_player_mon_stat(u32 slot, u32 fieldId)
{
    if (slot >= PARTY_SIZE) return 0;
    return GetMonData(&gPlayerParty[slot], (s32)fieldId, NULL);
}

__attribute__((export_name("fr_get_enemy_mon_stat")))
u32 fr_get_enemy_mon_stat(u32 slot, u32 fieldId)
{
    if (slot >= PARTY_SIZE) return 0;
    return GetMonData(&gEnemyParty[slot], (s32)fieldId, NULL);
}

__attribute__((export_name("fr_get_bag_qty")))
u32 fr_get_bag_qty(u32 itemId)
{
    u16 total = 0;
    for (u8 p = 0; p < NUM_BAG_POCKETS; p++) {
        for (u8 i = 0; i < gBagPockets[p].capacity; i++) {
            if (gBagPockets[p].itemSlots[i].itemId == itemId) {
                total += GetBagItemQuantity(&gBagPockets[p].itemSlots[i].quantity);
            }
        }
    }
    return total;
}

__attribute__((export_name("fr_get_money")))
u32 fr_get_money(void)
{
    return gSaveBlock1Ptr->money;
}

__attribute__((export_name("fr_set_money")))
void fr_set_money(u32 val)
{
    gSaveBlock1Ptr->money = val;
}

__attribute__((export_name("fr_get_player_party_count")))
u32 fr_get_player_party_count(void)
{
    return (u32)CalculatePlayerPartyCount();
}

__attribute__((export_name("fr_set_badges")))
void fr_set_badges(u32 mask)
{
    for (int i = 0; i < 8; i++) {
        if (mask & (1u << i)) FlagSet(FLAG_BADGE01_GET + i);
        else FlagClear(FLAG_BADGE01_GET + i);
    }
}

__attribute__((export_name("fr_set_xp_multiplier")))
void fr_set_xp_multiplier(u32 mult)
{
    gHostXpMultiplier = mult > 0 ? mult : 1;
}

__attribute__((export_name("fr_set_level_cap")))
void fr_set_level_cap(u32 cap)
{
    if (cap < 1) cap = 1;
    if (cap > 100) cap = 100;
    gHostLevelCap = cap;
}

__attribute__((export_name("fr_set_custom_enemy")))
void fr_set_custom_enemy(u32 flag)
{
    gHostCustomEnemy = flag ? 1 : 0;
}

__attribute__((export_name("fr_get_pokedex_caught")))
u32 fr_get_pokedex_caught(u32 species)
{
    return (u32)(DexScreen_GetSetPokedexFlag((u16)species, FLAG_GET_CAUGHT, TRUE) != 0);
}

__attribute__((export_name("fr_set_pokedex_caught")))
void fr_set_pokedex_caught(u32 species)
{
    if (species > 0) {
        DexScreen_GetSetPokedexFlag((u16)species, FLAG_SET_SEEN, TRUE);
        DexScreen_GetSetPokedexFlag((u16)species, FLAG_SET_CAUGHT, TRUE);
    }
}

__attribute__((export_name("fr_get_box_mon_stat")))
u32 fr_get_box_mon_stat(u32 boxId, u32 slot, u32 fieldId)
{
    if (boxId >= TOTAL_BOXES_COUNT || slot >= IN_BOX_COUNT) return 0;
    return GetBoxMonData(&gPokemonStoragePtr->boxes[boxId][slot], (s32)fieldId, NULL);
}

__attribute__((export_name("fr_is_forced_switch")))
u32 fr_is_forced_switch(void)
{
    if (sHostMenuMode != HOST_INPUT_SWITCH) return 0;
    // PARTY_ACTION_CANT_SWITCH (1) or fainted active mon means player cannot cancel switch
    if ((gBattleBufferA[0][1] & 0xF) == 1) return 1;
    if (GetMonData(&gPlayerParty[gBattlerPartyIndexes[0]], MON_DATA_HP, NULL) == 0) return 1;
    return 0;
}

__attribute__((export_name("fr_get_displayed_text_ptr")))
u32 fr_get_displayed_text_ptr(void)
{
    return (u32)(uintptr_t)gDisplayedStringBattle;
}

__attribute__((export_name("fr_get_active_mon_species")))
u32 fr_get_active_mon_species(void)
{
    return (u32)gBattleMons[0].species;
}

__attribute__((export_name("fr_get_active_move_id")))
u32 fr_get_active_move_id(u32 slot)
{
    if (slot >= MAX_MON_MOVES) return 0;
    return (u32)gBattleMons[0].moves[slot];
}

__attribute__((export_name("fr_get_active_move_pp")))
u32 fr_get_active_move_pp(u32 slot)
{
    if (slot >= MAX_MON_MOVES) return 0;
    return (u32)gBattleMons[0].pp[slot];
}

__attribute__((export_name("fr_get_active_move_max_pp")))
u32 fr_get_active_move_max_pp(u32 slot)
{
    if (slot >= MAX_MON_MOVES) return 0;
    u16 move = gBattleMons[0].moves[slot];
    if (!move) return 0;
    return (u32)CalculatePPWithBonus(move, gBattleMons[0].ppBonuses, (u8)slot);
}

__attribute__((export_name("fr_get_cursor_state")))
u32 fr_get_cursor_state(void)
{
    return ((u32)(gActionSelectionCursor[0] & 3))
         | (((u32)(gMoveSelectionCursor[0] & 3)) << 4);
}

__attribute__((export_name("fr_get_diag")))
u32 fr_get_diag(void)
{
    return sFrameCounter;
}

__attribute__((export_name("fr_get_debug")))
u32 fr_get_debug(u32 idx)
{
    switch (idx) {
    case 0: return sFrameCounter;
    case 1: return (u32)(uintptr_t)gBattlescriptCurrInstr;
    case 2: return gBattlescriptCurrInstr ? (u32)*gBattlescriptCurrInstr : 0xDEAD;
    case 3: return (u32)gCurrentMove;
    case 4: return (u32)gCurrentActionFuncId;
    case 5: return (u32)gBattleControllerExecFlags;
    case 6: return (u32)(uintptr_t)gBattleMainFunc;
    default: return 0;
    }
}
