import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bagModalHtml,
  battleBottomHtml,
  battleOverlayHtml,
  moveInfoHtml,
  partyCardHtml,
  partyModalHtml,
  trainerModalHtml,
} from '../src/presentation/hudTemplates.ts';
import { createDefaultBag } from '../src/core/gameState.ts';
import { getPocketEntries } from '../src/core/inventory.ts';
import { createDefaultProfile } from '../src/trainerProfile.ts';
import { db, mon, moveSlot } from './helpers.ts';

test('party card and modal template reflect HP thresholds, status, lead tag and context', () => {
  const lead = mon('charmander', 12, { status: 'brn' });
  const faint = mon('pidgey', 5, { hp: 0, status: 'fnt' });
  const card = partyCardHtml(lead, 0);
  assert.match(card, /data-party-idx="0"/);
  assert.match(card, /fr-party-card v2 lead\s/);
  assert.match(card, /fr-bar-fill green" style="width:100%"/);
  assert.match(card, /ui_status_brn\.png/);
  assert.match(card, /fr-lead-tag/);
  assert.match(card, /fr-party-icon-window fast/);
  assert.match(card, /ui_party_slot_lead\.png/);

  const faintCard = partyCardHtml(faint, 1);
  assert.match(faintCard, /fainted/);
  assert.match(faintCard, /fr-bar-fill red" style="width:0%"/);
  assert.match(faintCard, /fr-party-icon-window still/);
  assert.match(faintCard, /ui_party_slot_fainted\.png/);

  const html = partyModalHtml({
    party: [lead, faint],
    promptText: 'Use POTION on which POKéMON?',
    showClose: false,
    showCancel: true,
    cancelLabel: 'BACK',
  });
  assert.match(html, /POKéMON PARTY \(2\/6\)/);
  assert.match(html, /Use POTION on which POKéMON\?/);
  assert.doesNotMatch(html, /id="fr-modal-close"/);
  assert.match(html, /id="fr-party-cancel">BACK<\/button>/);
});

test('bag modal template renders tabs, selected row, qty and disabled actions', () => {
  const bag = createDefaultBag();
  const entries = getPocketEntries(db, bag, 'items');
  const html = bagModalHtml({
    pocket: 'items',
    entries,
    selectedSlug: 'potion',
    canUseInContext: true,
    useLabel: 'USE',
  });
  assert.match(html, /ui_bag_pocket_items\.png/);
  assert.match(html, /data-pocket="items" class|class="fr-bag-tab active" data-pocket="items"/);
  assert.match(html, /data-bag-slug="potion"/);
  assert.match(html, /fr-bag-qty">x5</);
  assert.match(html, /id="fr-bag-use-selected" >USE<\/button>/);

  const disabled = bagModalHtml({
    pocket: 'balls',
    entries: getPocketEntries(db, bag, 'balls'),
    selectedSlug: 'poke_ball',
    canUseInContext: false,
    useLabel: 'BATTLE ONLY',
  });
  assert.match(disabled, /id="fr-bag-use-selected" disabled>BATTLE ONLY<\/button>/);
});

test('trainer modal template renders profile stats, card art and badge classes', () => {
  const profile = createDefaultProfile({ hasCompletedOnboarding: true });
  profile.trainerIdNo = '4242';
  profile.name = 'RED';
  const html = trainerModalHtml({
    profile,
    badges: [
      { id: 'boulder', name: 'Boulder Badge', zone: 'Gym', earned: true },
      { id: 'cascade', name: 'Cascade Badge', zone: 'Gym', earned: false },
    ],
    earnedCount: 1,
    creaturesCaught: 9,
    stepsWalked: 42,
    cardImgSrc: 'data:image/png;base64,AAA',
  });
  assert.match(html, /IDNo\. 4242/);
  assert.match(html, /NAME: RED/);
  assert.match(html, /9 SPECIES/);
  assert.match(html, /<strong>42<\/strong>/);
  assert.match(html, /<strong>1 \/ 8<\/strong>/);
  assert.match(html, /src="data:image\/png;base64,AAA"/);
  assert.match(html, /fr-badge-cell v2 earned/);
  assert.match(html, /fr-badge-cell v2 locked/);
  assert.match(html, /<span>Boulder<\/span>/);
});

test('battle templates render root/fight panels, move info, HP bars and sprites identically', () => {
  const lead = mon('charmander', 10, { status: 'par' });
  const enemy = mon('bulbasaur', 8, { hp: 2 });
  const move = moveSlot({ name: 'EMBER', type: 10, pp: 15 });

  assert.match(moveInfoHtml(), /<strong>--<\/strong>/);
  assert.match(moveInfoHtml(), /TYPE\/---/);
  assert.match(moveInfoHtml(move), /<strong>15\/15<\/strong>/);
  assert.match(moveInfoHtml(move), /TYPE\/FIRE/);

  const rootBottom = battleBottomHtml({
    mode: 'root',
    message: 'What will CHARMANDER do?',
    moves: [move],
    selectedMoveIdx: 0,
    leadName: lead.name,
  });
  assert.match(rootBottom, /fr-battle-msg">What will CHARMANDER do\?/);
  assert.match(rootBottom, /data-cmd="fight"/);
  assert.match(rootBottom, /data-cmd="run"/);

  const fightBottom = battleBottomHtml({
    mode: 'fight',
    message: '',
    moves: [move],
    selectedMoveIdx: 0,
    leadName: lead.name,
  });
  assert.match(fightBottom, /fr-battle-bottom v2 fight-split/);
  assert.match(fightBottom, /data-move="0"/);
  assert.match(fightBottom, /data-cmd="back"/);
  assert.match(fightBottom, /TYPE\/FIRE/);

  const overlay = battleOverlayHtml({
    enemy,
    lead,
    leadExpPct: 37,
    alreadyOwned: true,
    battleBallSlug: 'ultra_ball',
    particleHtml: '<div class="fr-battle-particle"></div>',
    bottomHtml: rootBottom,
  });
  assert.match(overlay, /--ball-sheet:url\('\/assets\/ui\/balls\/ultra_ball_sheet\.png'\)/);
  assert.match(overlay, /fr-battle-particle/);
  assert.match(overlay, /fr-caught-ind/);
  assert.match(overlay, /fr-hb-enemy v2[\s\S]*fr-bar-fill red" style="width:8%"/);
  assert.match(overlay, /ui_status_par\.png/);
  assert.match(overlay, /fr-hb-exp-fill" style="width:37%"/);
  assert.match(overlay, /\/assets\/ui\/pokemon\/bulbasaur_front\.png/);
  assert.match(overlay, /\/assets\/ui\/pokemon\/charmander_back\.png/);
});
