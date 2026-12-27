#include "global.h"
#include "gflib.h"
#include "battle.h"
#include "battle_controllers.h"
#include "battle_main.h"
#include "battle_setup.h"
#include "battle_tower.h"
#include "cable_club.h"
#include "event_data.h"
#include "evolution_scene.h"
#include "field_specials.h"
#include "field_weather.h"
#include "gba/isagbprint.h"
#include "global.fieldmap.h"
#include "help_system.h"
#include "item_menu.h"
#include "item_use.h"
#include "link.h"
#include "link_rfu.h"
#include "load_save.h"
#include "menu.h"
#include "naming_screen.h"
#include "overworld.h"
#include "party_menu.h"
#include "pokedex.h"
#include "pokedex_screen.h"
#include "pokemon.h"
#include "pokemon_special_anim.h"
#include "pokemon_storage_system.h"
#include "pokemon_summary_screen.h"
#include "quest_log.h"
#include "quest_log_battle.h"
#include "roamer.h"
#include "safari_zone.h"
#include "sound.h"
#include "string_util.h"
#include "strings.h"
#include "trainer_tower.h"
#include "vs_seeker.h"
#include "constants/maps.h"
#include "constants/songs.h"
#include "constants/weather.h"
#include "gba_hal_exports.h"

extern void BattleMainCB2(void);
extern u16 gSpecialVar_0x8014;

// ---------------------------------------------------------------------------
// Globals required by battle & event modules
// ---------------------------------------------------------------------------
u16 gTrainerBattleOpponent_A = 0;
u8 gNumSafariBalls = 0;
bool8 gPartyMenuUseExitCallback = FALSE;
u8 gSelectedMonPartyId = 0;
u16 gSpecialVar_ItemId = 0;
u8 gBattlePartyCurrentOrder[PARTY_SIZE / 2] = { 0x01, 0x23, 0x45 };
struct PokedudeBattlerState *gPokedudeBattlerStates[MAX_BATTLERS_COUNT] = { NULL };
void (*gCB2_AfterEvolution)(void) = NULL;
struct LinkPlayer gLinkPlayers[MAX_RFU_PLAYERS] = { {0} };
u16 gBlockRecvBuffer[MAX_RFU_PLAYERS][BLOCK_BUFFER_SIZE / 2] = { {0} };
bool8 gReceivedRemoteLinkPlayers = FALSE;
u8 gWirelessCommType = 0;
u8 gQuestLogState = 0;
u8 gQuestLogPlaybackState = 0;
struct MapHeader gMapHeader = { 0 };

u16 *const gSpecialVars[] = {
    &gSpecialVar_0x8000,
    &gSpecialVar_0x8001,
    &gSpecialVar_0x8002,
    &gSpecialVar_0x8003,
    &gSpecialVar_0x8004,
    &gSpecialVar_0x8005,
    &gSpecialVar_0x8006,
    &gSpecialVar_0x8007,
    &gSpecialVar_0x8008,
    &gSpecialVar_0x8009,
    &gSpecialVar_0x800A,
    &gSpecialVar_0x800B,
    &gSpecialVar_Facing,
    &gSpecialVar_Result,
    &gSpecialVar_ItemId,
    &gSpecialVar_LastTalked,
    &gSpecialVar_MonBoxId,
    &gSpecialVar_MonBoxPos,
    &gSpecialVar_TextColor,
    &gSpecialVar_PrevTextColor,
    &gSpecialVar_0x8014,
};

// ---------------------------------------------------------------------------
// Core utilities & authentic battle-adjacent helpers
// ---------------------------------------------------------------------------
void AGBAssert(const char *pFile, int nLine, const char *pExpression, int nStopProgram)
{
    (void)pFile; (void)nLine; (void)pExpression; (void)nStopProgram;
}

void ApplyNewEncryptionKeyToHword(u16 *hword, u32 encryptionKey)
{
    *hword ^= encryptionKey;
}

u8 *GetMonNickname(struct Pokemon *mon, u8 *dest)
{
    GetMonData(mon, MON_DATA_NICKNAME, dest);
    return StringGet_Nickname(dest);
}

static u8 GetPartyIdFromBattleSlot(u8 slot)
{
    u8 val = gBattlePartyCurrentOrder[slot / 2];
    return (slot & 1) ? (val & 0xF) : (val >> 4);
}

static void SetPartyIdAtBattleSlot(u8 slot, u8 partyId)
{
    u8 val = gBattlePartyCurrentOrder[slot / 2];
    if (slot & 1)
        gBattlePartyCurrentOrder[slot / 2] = (val & 0xF0) | (partyId & 0xF);
    else
        gBattlePartyCurrentOrder[slot / 2] = ((partyId & 0xF) << 4) | (val & 0x0F);
}

void BufferBattlePartyCurrentOrder(void)
{
    u8 partyIds[PARTY_SIZE];
    s32 i, j = 1;
    partyIds[0] = gBattlerPartyIndexes[0];
    for (i = 0; i < PARTY_SIZE; ++i) {
        if (i != partyIds[0]) {
            partyIds[j++] = i;
        }
    }
    for (i = 0; i < PARTY_SIZE / 2; ++i) {
        gBattlePartyCurrentOrder[i] = ((partyIds[i * 2] & 0xF) << 4) | (partyIds[i * 2 + 1] & 0xF);
    }
}

void BufferBattlePartyCurrentOrderBySide(u8 battlerId, u8 flankId)
{
    (void)battlerId; (void)flankId;
    BufferBattlePartyCurrentOrder();
}

void SwitchPartyMonSlots(u8 slot, u8 slot2)
{
    u8 partyId = GetPartyIdFromBattleSlot(slot);
    SetPartyIdAtBattleSlot(slot, GetPartyIdFromBattleSlot(slot2));
    SetPartyIdAtBattleSlot(slot2, partyId);
}

u8 GetPartyIdFromBattlePartyId(u8 battlePartyId)
{
    for (u8 slot = 0; slot < PARTY_SIZE; slot++) {
        if (GetPartyIdFromBattleSlot(slot) == battlePartyId)
            return slot;
    }
    return battlePartyId < PARTY_SIZE ? battlePartyId : 0;
}

s8 DexScreen_GetSetPokedexFlag(u16 nationalDexNo, u8 caseId, bool8 indexIsSpecies)
{
    if (indexIsSpecies)
        nationalDexNo = SpeciesToNationalPokedexNum(nationalDexNo);
    if (nationalDexNo == 0 || nationalDexNo > NATIONAL_DEX_COUNT)
        return 0;
    nationalDexNo--;
    u8 index = nationalDexNo / 8;
    u8 mask = 1 << (nationalDexNo % 8);
    switch (caseId) {
    case FLAG_GET_SEEN:
        return (gSaveBlock2Ptr->pokedex.seen[index] & mask) != 0;
    case FLAG_GET_CAUGHT:
        return (gSaveBlock2Ptr->pokedex.owned[index] & mask) != 0;
    case FLAG_SET_SEEN:
        gSaveBlock2Ptr->pokedex.seen[index] |= mask;
        gSaveBlock1Ptr->seen1[index] |= mask;
        gSaveBlock1Ptr->seen2[index] |= mask;
        return 1;
    case FLAG_SET_CAUGHT:
        gSaveBlock2Ptr->pokedex.owned[index] |= mask;
        return 1;
    }
    return 0;
}

static void Task_DummyDexDone(u8 taskId)
{
    DestroyTask(taskId);
}

u8 DexScreen_RegisterMonToPokedex(u16 species)
{
    DexScreen_GetSetPokedexFlag(species, FLAG_SET_SEEN, TRUE);
    DexScreen_GetSetPokedexFlag(species, FLAG_SET_CAUGHT, TRUE);
    return CreateTask(Task_DummyDexDone, 0);
}

u32 ComputeWhiteOutMoneyLoss(void)
{
    u8 topLevel = 1;
    for (int i = 0; i < PARTY_SIZE; i++) {
        if (GetMonData(&gPlayerParty[i], MON_DATA_SPECIES) != SPECIES_NONE && !GetMonData(&gPlayerParty[i], MON_DATA_IS_EGG)) {
            u8 lvl = (u8)GetMonData(&gPlayerParty[i], MON_DATA_LEVEL);
            if (lvl > topLevel) topLevel = lvl;
        }
    }
    u32 losings = (u32)topLevel * 8;
    u32 money = gSaveBlock1Ptr->money;
    return losings > money ? money : losings;
}

void GetMonLevelUpWindowStats(struct Pokemon *mon, u16 *currStats)
{
    currStats[0] = GetMonData(mon, MON_DATA_MAX_HP);
    currStats[1] = GetMonData(mon, MON_DATA_ATK);
    currStats[2] = GetMonData(mon, MON_DATA_DEF);
    currStats[3] = GetMonData(mon, MON_DATA_SPEED);
    currStats[4] = GetMonData(mon, MON_DATA_SPATK);
    currStats[5] = GetMonData(mon, MON_DATA_SPDEF);
}

static const u8 *const sLevelUpWindowStatNames[] = {
    gText_LevelUp_MaxHP,
    gText_LevelUp_Attack,
    gText_LevelUp_Defense,
    gText_LevelUp_SpAtk,
    gText_LevelUp_SpDef,
    gText_LevelUp_Speed,
};

void DrawLevelUpWindowPg1(u16 windowId, u16 *beforeStats, u16 *afterStats, u8 bgColor, u8 fgColor, u8 shadowColor)
{
    s16 diffStats[6];
    u8 textbuf[12];
    u8 textColor[3];
    FillWindowPixelBuffer((u8)windowId, PIXEL_FILL(bgColor));
    diffStats[0] = afterStats[0] - beforeStats[0];
    diffStats[1] = afterStats[1] - beforeStats[1];
    diffStats[2] = afterStats[2] - beforeStats[2];
    diffStats[3] = afterStats[4] - beforeStats[4];
    diffStats[4] = afterStats[5] - beforeStats[5];
    diffStats[5] = afterStats[3] - beforeStats[3];
    textColor[0] = bgColor;
    textColor[1] = fgColor;
    textColor[2] = shadowColor;
    for (u16 i = 0; i < 6; i++) {
        AddTextPrinterParameterized3((u8)windowId, FONT_NORMAL, 0, i * 15, textColor, TEXT_SKIP_DRAW, sLevelUpWindowStatNames[i]);
        StringCopy(textbuf, diffStats[i] >= 0 ? gText_LevelUp_Plus : gText_LevelUp_Minus);
        AddTextPrinterParameterized3((u8)windowId, FONT_NORMAL, 56, i * 15, textColor, TEXT_SKIP_DRAW, textbuf);
        textbuf[0] = CHAR_SPACE;
        u8 x = abs(diffStats[i]) < 10 ? 12 : 6;
        ConvertIntToDecimalStringN(textbuf + 1, abs(diffStats[i]), STR_CONV_MODE_LEFT_ALIGN, 2);
        AddTextPrinterParameterized3((u8)windowId, FONT_NORMAL, x + 56, i * 15, textColor, TEXT_SKIP_DRAW, textbuf);
    }
}

void DrawLevelUpWindowPg2(u16 windowId, u16 *currStats, u8 bgColor, u8 fgColor, u8 shadowColor)
{
    s16 statsRearrange[6];
    u8 textbuf[12];
    u8 textColor[3];
    FillWindowPixelBuffer((u8)windowId, PIXEL_FILL(bgColor));
    statsRearrange[0] = currStats[0];
    statsRearrange[1] = currStats[1];
    statsRearrange[2] = currStats[2];
    statsRearrange[3] = currStats[4];
    statsRearrange[4] = currStats[5];
    statsRearrange[5] = currStats[3];
    textColor[0] = bgColor;
    textColor[1] = fgColor;
    textColor[2] = shadowColor;
    for (u16 i = 0; i < 6; i++) {
        u8 ndigits = statsRearrange[i] >= 100 ? 3 : (statsRearrange[i] >= 10 ? 2 : 1);
        ConvertIntToDecimalStringN(textbuf, statsRearrange[i], STR_CONV_MODE_LEFT_ALIGN, ndigits);
        u16 x = 6 * (4 - ndigits);
        AddTextPrinterParameterized3((u8)windowId, FONT_NORMAL, 0, i * 15, textColor, TEXT_SKIP_DRAW, sLevelUpWindowStatNames[i]);
        AddTextPrinterParameterized3((u8)windowId, FONT_NORMAL, 56 + x, i * 15, textColor, TEXT_SKIP_DRAW, textbuf);
    }
}

void CreateLevelUpVerticalSpritesTask(u16 x, u16 y, u16 tileTag, u16 paletteTag, u16 priority, u16 subpriority)
{
    (void)x; (void)y; (void)tileTag; (void)paletteTag; (void)priority; (void)subpriority;
}

bool8 LevelUpVerticalSpritesTaskIsRunning(void) { return FALSE; }

// ---------------------------------------------------------------------------
// Host UI bridges (Bag / Party Switch / Move Replace / Naming / Evolution)
// ---------------------------------------------------------------------------
void CB2_BagMenuFromBattle(void)
{
    FrWasm_NotifyBagMenuOpened();
}

void OpenPartyMenuInTutorialBattle(u8 partyAction)
{
    (void)partyAction;
    FrWasm_NotifyPartyMenuOpened();
}

void ShowPartyMenuToShowcaseMultiBattleParty(void)
{
    SetMainCallback2(BattleMainCB2);
}

void ShowSelectMovePokemonSummaryScreen(struct Pokemon *mons, u8 monIndex, u8 maxMonIndex, MainCallback callback, u16 newMove)
{
    (void)mons; (void)monIndex; (void)maxMonIndex; (void)newMove;
    if (callback)
        callback();
    else
        SetMainCallback2(BattleMainCB2);
}

u8 GetMoveSlotToReplace(void)
{
    return MAX_MON_MOVES;
}

void DoNamingScreen(u8 templateNum, u8 *destBuffer, u16 monSpecies, u16 monGender, u32 monPersonality, MainCallback returnCallback)
{
    (void)templateNum; (void)destBuffer; (void)monSpecies; (void)monGender; (void)monPersonality;
    if (returnCallback)
        returnCallback();
    else
        SetMainCallback2(BattleMainCB2);
}

void BeginEvolutionScene(struct Pokemon *mon, u16 speciesToEvolve, u8 canStopEvo, u8 partyId)
{
    (void)mon; (void)speciesToEvolve; (void)canStopEvo; (void)partyId;
    if (gCB2_AfterEvolution) gCB2_AfterEvolution();
}

void EvolutionScene(struct Pokemon *mon, u16 speciesToEvolve, u8 canStopEvo, u8 partyId)
{
    (void)mon; (void)speciesToEvolve; (void)canStopEvo; (void)partyId;
    if (gCB2_AfterEvolution) gCB2_AfterEvolution();
}

// ---------------------------------------------------------------------------
// PC Storage Boxes & Overworld Map State
// ---------------------------------------------------------------------------
u8 StorageGetCurrentBox(void) { return gPokemonStoragePtr->currentBox; }

u8 *GetBoxNamePtr(u8 boxNumber)
{
    return gPokemonStoragePtr->boxNames[boxNumber < TOTAL_BOXES_COUNT ? boxNumber : 0];
}

struct BoxPokemon *GetBoxedMonPtr(u8 boxId, u8 monPosition)
{
    return &gPokemonStoragePtr->boxes[boxId][monPosition];
}

u32 GetBoxMonDataAt(u8 boxId, u8 monPosition, s32 request)
{
    return GetBoxMonData(&gPokemonStoragePtr->boxes[boxId][monPosition], request, NULL);
}

void SetPCBoxToSendMon(u8 boxId) { (void)boxId; }
u16 GetPCBoxToSendMon(void) { return StorageGetCurrentBox(); }
bool8 ShouldShowBoxWasFullMessage(void) { return FALSE; }

u8 BattleSetup_GetTerrainId(void) { return gBattleTerrain; }
u8 GetCurrentMapBattleScene(void) { return MAP_BATTLE_SCENE_NORMAL; }
u8 GetCurrentMapType(void) { return MAP_TYPE_ROUTE; }
u8 GetCurrentRegionMapSectionId(void) { return 0; }
u8 GetCurrentWeather(void) { return WEATHER_NONE; }
u8 ContextNpcGetTextColor(void) { return 0; }
void SetHelpContext(u8 contextId) { (void)contextId; }
void MoveSaveBlocks_ResetHeap(void) {}
void IncrementGameStat(u8 index) { (void)index; }
void SetRoamerInactive(void) {}
void UpdateRoamerHPStatus(struct Pokemon *mon) { (void)mon; }
void ClearRematchStateByTrainerId(void) {}
u8 GetTrainerBattleMode(void) { return 0; }
u16 GetRivalBattleFlags(void) { return 0; }
const u8 *GetTrainerALoseText(void) { return gText_EmptyString3; }
const u8 *GetTrainerWonSpeech(void) { return gText_EmptyString3; }
bool8 gDisableMapMusicChangeOnMapLoad = FALSE;
bool8 gDisableHelpSystemVolumeReduce = FALSE;

// ---------------------------------------------------------------------------
// Unused Item Use Callbacks (battle items driven by host via fr_submit_input)
// ---------------------------------------------------------------------------
#define STUB_TASK_FN(name) void name(u8 taskId) { DestroyTask(taskId); }
STUB_TASK_FN(BattleUseFunc_BerryPouch)
STUB_TASK_FN(BattleUseFunc_Ether)
STUB_TASK_FN(BattleUseFunc_Medicine)
STUB_TASK_FN(BattleUseFunc_PokeBallEtc)
STUB_TASK_FN(BattleUseFunc_PokeDoll)
STUB_TASK_FN(BattleUseFunc_PokeFlute)
STUB_TASK_FN(BattleUseFunc_StatBooster)
STUB_TASK_FN(FieldUseFunc_BerryPouch)
STUB_TASK_FN(FieldUseFunc_Bike)
STUB_TASK_FN(FieldUseFunc_BlackWhiteFlute)
STUB_TASK_FN(FieldUseFunc_CoinCase)
STUB_TASK_FN(FieldUseFunc_Ether)
STUB_TASK_FN(FieldUseFunc_EvoItem)
STUB_TASK_FN(FieldUseFunc_FameChecker)
STUB_TASK_FN(FieldUseFunc_Mail)
STUB_TASK_FN(FieldUseFunc_Medicine)
STUB_TASK_FN(FieldUseFunc_OakStopsYou)
STUB_TASK_FN(FieldUseFunc_PokeFlute)
STUB_TASK_FN(FieldUseFunc_PowderJar)
STUB_TASK_FN(FieldUseFunc_PpUp)
STUB_TASK_FN(FieldUseFunc_RareCandy)
STUB_TASK_FN(FieldUseFunc_Repel)
STUB_TASK_FN(FieldUseFunc_Rod)
STUB_TASK_FN(FieldUseFunc_SacredAsh)
STUB_TASK_FN(FieldUseFunc_TeachyTv)
STUB_TASK_FN(FieldUseFunc_TmCase)
STUB_TASK_FN(FieldUseFunc_TownMap)
STUB_TASK_FN(FieldUseFunc_VsSeeker)
STUB_TASK_FN(ItemUseInBattle_EnigmaBerry)
STUB_TASK_FN(ItemUseOutOfBattle_EnigmaBerry)
STUB_TASK_FN(ItemUseOutOfBattle_EscapeRope)
STUB_TASK_FN(ItemUseOutOfBattle_Itemfinder)
STUB_TASK_FN(Task_WaitForLinkPlayerConnection)

// ---------------------------------------------------------------------------
// Unused Controllers, Link Cable, Wireless RFU, Trainer Tower, Quest Log
// ---------------------------------------------------------------------------
void SetControllerToSafari(void) { SetControllerToPlayer(); }
void SetControllerToPokedude(void) { SetControllerToOpponent(); }
void SetControllerToOakOrOldMan(void) { SetControllerToPlayer(); }
void SetControllerToLinkOpponent(void) { SetControllerToOpponent(); }
void SetControllerToLinkPartner(void) { SetControllerToPlayer(); }
bool8 BtlCtrl_OakOldMan_TestState2Flag(u8 mask) { (void)mask; return FALSE; }
void BtlCtrl_OakOldMan_SetState2Flag(u8 mask) { (void)mask; }
void OakOldManHandleInputChooseMove(void) {}
void PrintOakText_InflictingDamageIsKey(void) {}
void PrintOakText_HowDisappointing(void) {}
void PrintOakText_OakNoRunningFromATrainer(void) {}

void OpenLink(void) {}
u8 GetLinkPlayerCount(void) { return 1; }
u8 GetLinkPlayerCount_2(void) { return 1; }
u8 GetMultiplayerId(void) { return 0; }
u8 BitmaskAllOtherLinkPlayers(void) { return 0; }
bool8 SendBlock(u8 a, const void *b, u16 c) { (void)a; (void)b; (void)c; return TRUE; }
u8 GetBlockReceivedStatus(void) { return 0; }
void ResetBlockReceivedFlags(void) {}
bool8 IsLinkMaster(void) { return TRUE; }
bool8 IsLinkRfuTaskFinished(void) { return TRUE; }
bool8 IsLinkTaskFinished(void) { return TRUE; }
void CheckShouldAdvanceLinkState(void) {}
void SetCloseLinkCallback(void) {}
void SetLinkStandbyCallback(void) {}
void SetWirelessCommType1(void) {}
void LoadWirelessStatusIndicatorSpriteGfx(void) {}
void CreateWirelessStatusIndicatorSprite(u8 x, u8 y) { (void)x; (void)y; }
bool8 IsMultiBattle(void) { return FALSE; }
void SwitchPartyOrderLinkMulti(u8 battlerId, u8 slot, u8 slot2) { (void)battlerId; (void)slot; (void)slot2; }

void InitTrainerTowerBattleStruct(void) {}
void FreeTrainerTowerBattleStruct(void) {}
u8 GetTrainerTowerTrainerFrontSpriteId(void) { return 0; }
void GetTrainerTowerOpponentWinText(u8 *dest, u8 opponentIdx) { (void)opponentIdx; dest[0] = EOS; }
void GetTrainerTowerOpponentLoseText(u8 *dest, u8 opponentIdx) { (void)opponentIdx; dest[0] = EOS; }
void GetTrainerTowerOpponentName(u8 *text) { text[0] = EOS; }
u8 GetTrainerTowerOpponentClass(void) { return 0; }
u8 GetBattleTowerTrainerFrontSpriteId(void) { return 0; }
u8 GetEreaderTrainerFrontSpriteId(void) { return 0; }
void CopyEReaderTrainerName5(u8 *dest) { dest[0] = EOS; }
void GetBattleTowerTrainerName(u8 *text) { text[0] = EOS; }
u8 GetEreaderTrainerClassId(void) { return 0; }
u8 GetBattleTowerTrainerClassNameId(void) { return 0; }

void SetQuestLogEvent(u16 a, const u16 *b) { (void)a; (void)b; }
void *QuestLogGetFlagOrVarPtr(bool8 isFlag, u16 idx) { (void)isFlag; (void)idx; return NULL; }
void QuestLogSetFlagOrVar(bool8 isFlag, u16 idx, u16 value) { (void)isFlag; (void)idx; (void)value; }
void TrySetQuestLogBattleEvent(void) {}
void TrySetQuestLogLinkBattleEvent(void) {}
