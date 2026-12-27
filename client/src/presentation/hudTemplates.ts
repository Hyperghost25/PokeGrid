/**
 * Pure presentation templates: view-model data -> HTML strings.
 * No DOM or browser globals so markup can be verified deterministically.
 */
import { getSpriteUrl } from '../data/database.ts';
import type { MonInstance, MonMoveSlot, SpeciesRecord } from '../data/fireredTypes.ts';
import type { BadgeInfo } from '../core/gameState.ts';
import type { BagEntry, BagPocket } from '../core/inventory.ts';
import type { TrainerProfile } from '../trainerProfile.ts';
import {
  battleHpBarClass,
  genderIcon,
  hpBarClass,
  hpPercent,
  iconCadence,
  partySlotBackground,
} from './hudFormat.ts';

export interface PartyModalView {
  party: MonInstance[];
  promptText: string;
  showClose: boolean;
  showCancel: boolean;
  cancelLabel: string;
}

export interface BagModalView {
  pocket: BagPocket;
  entries: BagEntry[];
  selectedSlug: string;
  canUseInContext: boolean;
  useLabel: string;
}

export interface TrainerModalView {
  profile: TrainerProfile;
  badges: BadgeInfo[];
  earnedCount: number;
  creaturesCaught: number;
  stepsWalked: number;
  cardImgSrc: string;
}

export interface BattleBottomView {
  mode: 'root' | 'fight' | 'busy';
  message: string;
  moves: MonMoveSlot[];
  selectedMoveIdx: number;
  leadName: string;
}

export interface BattleOverlayView {
  enemy: MonInstance;
  lead: MonInstance;
  leadExpPct: number;
  enemySpecies?: SpeciesRecord;
  leadSpecies?: SpeciesRecord;
  alreadyOwned: boolean;
  battleBallSlug: string | null;
  particleHtml: string;
  bottomHtml: string;
}

/** Single party card used by the party modal. */
export function partyCardHtml(m: MonInstance, idx: number): string {
  const hpPct = hpPercent(m);
  const hpCls = hpBarClass(m, hpPct);
  const isLead = idx === 0;
  const slotBg = partySlotBackground(m, isLead);
  const gender = genderIcon(m);
  const cadence = iconCadence(m, hpPct);
  return `
                  <div class="fr-party-card v2 ${isLead ? 'lead' : ''} ${m.hp <= 0 ? 'fainted' : ''}" data-party-idx="${idx}" style="background-image:url('${slotBg}')">
                    <span class="fr-party-icon-window ${cadence}" aria-hidden="true"><img class="fr-party-mon-icon" src="/assets/ui/pokemon/${m.species}_icon_sheet.png" alt="" /></span>
                    <div class="fr-party-meta v2">
                      <div class="fr-party-row1">
                        <span class="fr-party-name">${m.name}</span>
                        <span class="fr-party-lvl">Lv${m.level} ${gender}</span>
                        ${m.status !== 'ok' ? `<img class="fr-status-pill" src="/assets/ui/ui_status_${m.status}.png" alt="${m.status}" />` : ''}
                        ${isLead ? '<span class="fr-lead-tag">LEAD</span>' : ''}
                      </div>
                      <div class="fr-party-row2 v2">
                        <div class="fr-bar-track v2"><div class="fr-bar-fill ${hpCls}" style="width:${hpPct}%"></div></div>
                        <span class="fr-hp-num">${m.hp}/${m.maxHp}</span>
                      </div>
                    </div>
                  </div>
                `;
}

export function partyModalHtml(view: PartyModalView): string {
  return `
        <div class="fr-party-screen">
          <div class="fr-party-header">
            <span>POKéMON PARTY (${view.party.length}/6)</span>
            ${view.showClose ? '<button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>' : ''}
          </div>
          <div class="fr-party-list v2">
            ${view.party.map(partyCardHtml).join('')}
          </div>
          <div class="fr-party-footer">
            <div class="fr-party-prompt">${view.promptText}</div>
            ${
              view.showCancel
                ? `<button class="fr-party-cancel" id="fr-party-cancel">${view.cancelLabel}</button>`
                : ''
            }
          </div>
        </div>
      `;
}

const BAG_POCKETS: BagPocket[] = ['items', 'balls', 'key'];

export function bagModalHtml(view: BagModalView): string {
  const activeEntry = view.entries.find((e) => e.slug === view.selectedSlug) ?? view.entries[0];
  const pocketTitle = view.pocket === 'items' ? 'ITEMS POCKET' : view.pocket === 'balls' ? 'POKé BALLS' : 'KEY ITEMS';
  return `
        <div class="fr-bag-shell">
          <div class="fr-bag-topframe">
            <div class="fr-bag-header">
              <span>${pocketTitle}</span>
              <button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>
            </div>
            <div class="fr-bag-columns">
              <div class="fr-bag-sidebar">
                <img class="fr-bag-backpack" src="/assets/ui/v2/ui_bag_pocket_${view.pocket}.png" alt="Bag" />
                <div class="fr-bag-tabs">
                  ${BAG_POCKETS.map((pocket) => `<button class="fr-bag-tab ${view.pocket === pocket ? 'active' : ''}" data-pocket="${pocket}">${pocket === 'items' ? 'ITEMS' : pocket === 'balls' ? 'POKé BALLS' : 'KEY ITEMS'}</button>`).join('')}
                </div>
                <div class="fr-bag-dots" aria-hidden="true">
                  ${BAG_POCKETS.map((pocket) => `<span class="${view.pocket === pocket ? 'active' : ''}"></span>`).join('')}
                </div>
              </div>
              <div class="fr-bag-list">
                ${view.entries
                  .map(
                    (item) => `
                  <button class="fr-bag-row ${item.slug === activeEntry?.slug ? 'selected' : ''} ${item.count <= 0 ? 'empty' : ''}" data-bag-slug="${item.slug}">
                    <span class="fr-bag-row-left">
                      <span class="fr-bag-cursor">${item.slug === activeEntry?.slug ? '▶' : ''}</span>
                      <img src="${item.icon}" alt="" />
                      <span>${item.name}</span>
                    </span>
                    <span class="fr-bag-qty">${item.kind === 'key' ? 'KEY' : `x${item.count}`}</span>
                  </button>
                `
                  )
                  .join('')}
              </div>
            </div>
          </div>
          <div class="fr-bag-footer">
            <div class="fr-bag-footer-icon">
              ${activeEntry ? `<img src="${activeEntry.icon}" alt="" />` : ''}
            </div>
            <div class="fr-bag-footer-text">${activeEntry?.desc ?? 'Choose an item from your Bag.'}</div>
            <div class="fr-bag-footer-actions">
              <button class="fr-cmd-btn primary" id="fr-bag-use-selected" ${view.canUseInContext || activeEntry?.kind === 'key' ? '' : 'disabled'}>${view.useLabel}</button>
            </div>
          </div>
        </div>
      `;
}

export function trainerModalHtml(view: TrainerModalView): string {
  return `
        <div class="fr-trainer-card-shell">
          <div class="fr-trainer-head">
            <span>TRAINER CARD</span>
            <div class="fr-trainer-head-btns">
              <button class="fr-pill-btn-mini" id="fr-open-customizer">STYLE ✎</button>
              <button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>
            </div>
          </div>
          <div class="fr-trainer-body">
            <div class="fr-trainer-left">
              <div class="fr-trainer-idno">IDNo. ${view.profile.trainerIdNo}</div>
              <div class="fr-trainer-row"><span>NAME: ${view.profile.name}</span><strong>${view.profile.title}</strong></div>
              <div class="fr-trainer-row"><span>CAUGHT:</span><strong>${view.creaturesCaught} SPECIES</strong></div>
              <div class="fr-trainer-row"><span>STEPS:</span><strong>${view.stepsWalked}</strong></div>
              <div class="fr-trainer-row"><span>BADGES:</span><strong>${view.earnedCount} / 8</strong></div>
            </div>
            <div class="fr-trainer-portrait">
              <img src="${view.cardImgSrc}" alt="Trainer ${view.profile.name}" style="image-rendering:pixelated;" />
            </div>
          </div>
          <div class="fr-badges-title">CAMPUS GYM BADGES</div>
          <div class="fr-badges-grid v2">
            ${view.badges
              .map(
                (b) => `
              <div class="fr-badge-cell v2 ${b.earned ? 'earned' : 'locked'}" title="${b.name} (${b.zone})">
                <img src="/assets/ui/ui_badge_${b.id}.png" alt="${b.name}" />
                <span>${b.name.split(' ')[0]}</span>
              </div>
            `
              )
              .join('')}
          </div>
        </div>
      `;
}

/** Move-info panel shared by the fight-split footer and hover updates. */
export function moveInfoHtml(mv?: MonMoveSlot): string {
  return `
            <div class="fr-move-info-row"><span>PP</span><strong>${mv ? `${mv.pp}/${mv.maxPp}` : '--'}</strong></div>
            <div class="fr-move-info-row"><span>TYPE/${mv ? mv.typeName.toUpperCase() : '---'}</span></div>
          `;
}

export function battleBottomHtml(view: BattleBottomView): string {
  if (view.mode === 'fight') {
    const activeMove = view.moves[view.selectedMoveIdx] ?? view.moves[0];
    return `
        <div class="fr-battle-bottom v2 fight-split">
          <div class="fr-battle-moves-box">
            <div class="fr-battle-cmd-grid fight">
              ${view.moves
                .map(
                  (mv, i) =>
                    `<button class="fr-battle-choice ${i === view.selectedMoveIdx ? 'focused' : ''}" data-move="${i}" title="${mv.typeName} · PWR ${mv.power} · PP ${mv.pp}/${mv.maxPp}"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />${mv.name}</button>`
                )
                .join('')}
              <button class="fr-battle-choice" data-cmd="back">BACK</button>
            </div>
          </div>
          <div class="fr-battle-move-info">
            ${moveInfoHtml(activeMove)}
          </div>
        </div>
      `;
  }
  return `
        <div class="fr-battle-bottom v2">
          <div class="fr-battle-msg-box">
            <div class="fr-battle-msg">${view.message}</div>
          </div>
          <div class="fr-battle-cmds">
            <div class="fr-battle-cmd-grid">
              <button class="fr-battle-choice" data-cmd="fight"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />FIGHT</button>
              <button class="fr-battle-choice" data-cmd="bag"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />BAG</button>
              <button class="fr-battle-choice" data-cmd="party"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />POKéMON</button>
              <button class="fr-battle-choice" data-cmd="run"><img src="/assets/ui/ui_widget_arrow_right.png" alt="" />RUN</button>
            </div>
          </div>
        </div>
      `;
}

export function battleOverlayHtml(view: BattleOverlayView): string {
  const ePct = hpPercent(view.enemy);
  const pPct = hpPercent(view.lead);
  const eCls = battleHpBarClass(ePct);
  const pCls = battleHpBarClass(pPct);
  return `
      <div class="fr-battle-stage v2">
        <div class="fr-battle-arena v2">
          ${view.battleBallSlug ? `<div class="fr-battle-ball" style="--ball-sheet:url('/assets/ui/balls/${view.battleBallSlug}_sheet.png')" aria-hidden="true"></div>` : ''}
          ${view.particleHtml}
          <div class="fr-hb-enemy v2">
            <div class="fr-hb-top">
              <span>${view.enemy.name}</span>
              <span>Lv${view.enemy.level}</span>
            </div>
            <div class="fr-hb-bar-row">
              ${view.alreadyOwned ? '<img class="fr-caught-ind" src="/assets/ui/ui_hpstate_caught_ball.png" alt="Caught" />' : ''}
              <div class="fr-bar-track battle"><div class="fr-bar-fill ${eCls}" style="width:${ePct}%"></div></div>
            </div>
          </div>

          <div class="fr-mon-enemy-spot">
            <img class="fr-grass-pad-img enemy" src="/assets/ui/v2/ui_battle_pad_enemy.png" alt="" />
            <img class="fr-mon-sprite" src="${getSpriteUrl(view.enemy.species, 'front', view.enemy.isShiny)}" style="--sprite-offset-y:${view.enemySpecies?.frontYOffset ?? 0}px;--sprite-elevation:${view.enemySpecies?.elevation ?? 0}px" alt="${view.enemy.name}" />
          </div>

          <div class="fr-mon-player-spot">
            <img class="fr-grass-pad-img player" src="/assets/ui/v2/ui_battle_pad_player.png" alt="" />
            <img class="fr-mon-sprite" src="${getSpriteUrl(view.lead.species, 'back', view.lead.isShiny)}" style="--sprite-offset-y:${view.leadSpecies?.backYOffset ?? 0}px;--sprite-elevation:0px" alt="${view.lead.name}" />
          </div>

          <div class="fr-hb-player v2">
            <div class="fr-hb-top">
              <span>${view.lead.name}</span>
              <span>Lv${view.lead.level}</span>
            </div>
            <div class="fr-hb-bar-row">
              ${view.lead.status !== 'ok' ? `<img class="fr-status-pill" src="/assets/ui/ui_status_${view.lead.status}.png" alt="${view.lead.status}" />` : ''}
              <div class="fr-bar-track battle"><div class="fr-bar-fill ${pCls}" style="width:${pPct}%"></div></div>
            </div>
            <div class="fr-hb-hp-line">${view.lead.hp}/${view.lead.maxHp}</div>
            <div class="fr-hb-exp-wrap"><div class="fr-hb-exp-fill" style="width:${view.leadExpPct}%"></div></div>
          </div>
        </div>
        ${view.bottomHtml}
      </div>
    `;
}

export type SummaryPage = 'info' | 'skills' | 'moves';

export interface SummaryModalView {
  mon: MonInstance;
  page: SummaryPage;
  dexId: number;
  typeNames: string[];
  natureName: string;
  abilityName: string;
  abilityDesc: string;
  expToNext: number;
  expPct: number;
  trainerName: string;
  trainerIdNo: string;
  heldItemName: string;
  selectedMoveIdx: number;
  moveDescriptions: string[];
}

export function summaryModalHtml(view: SummaryModalView): string {
  const { mon, page } = view;
  const hpPct = hpPercent(mon);
  const hpCls = battleHpBarClass(hpPct);
  const gender = genderIcon(mon);

  let bodyHtml = '';
  if (page === 'info') {
    bodyHtml = `
      <div class="fr-sum-pane">
        <div class="fr-sum-row"><span>POKéDEX No.</span><strong>#${String(view.dexId).padStart(3, '0')}</strong></div>
        <div class="fr-sum-row"><span>SPECIES</span><strong>${mon.name}</strong></div>
        <div class="fr-sum-row"><span>TYPE</span><strong>${view.typeNames.join(' / ')}</strong></div>
        <div class="fr-sum-row"><span>OT / IDNo.</span><strong>${view.trainerName} · ${view.trainerIdNo}</strong></div>
        <div class="fr-sum-row"><span>NATURE</span><strong>${view.natureName.toUpperCase()}</strong></div>
        <div class="fr-sum-row"><span>HELD ITEM</span><strong>${view.heldItemName}</strong></div>
        <div class="fr-sum-memo">${view.natureName} nature · Met at Lv${mon.metLevel ?? mon.level} (${mon.metLocation ?? 'Campus Route'}).</div>
      </div>
    `;
  } else if (page === 'skills') {
    bodyHtml = `
      <div class="fr-sum-pane">
        <div class="fr-sum-stats-grid">
          <div class="fr-sum-stat"><span>HP</span><strong>${mon.hp}/${mon.maxHp}</strong></div>
          <div class="fr-sum-stat"><span>ATTACK</span><strong>${mon.atk}</strong></div>
          <div class="fr-sum-stat"><span>DEFENSE</span><strong>${mon.def}</strong></div>
          <div class="fr-sum-stat"><span>SP. ATK</span><strong>${mon.spAtk}</strong></div>
          <div class="fr-sum-stat"><span>SP. DEF</span><strong>${mon.spDef}</strong></div>
          <div class="fr-sum-stat"><span>SPEED</span><strong>${mon.spd}</strong></div>
        </div>
        <div class="fr-sum-row"><span>EXP. POINTS</span><strong>${mon.exp}</strong></div>
        <div class="fr-sum-row"><span>NEXT LV.</span><strong>${view.expToNext}</strong></div>
        <div class="fr-hb-exp-wrap" style="margin-left:0"><div class="fr-hb-exp-fill" style="width:${view.expPct}%"></div></div>
        <div class="fr-sum-ability">
          <strong>ABILITY: ${view.abilityName}</strong>
          <p>${view.abilityDesc}</p>
        </div>
      </div>
    `;
  } else {
    const activeMv = mon.moves[view.selectedMoveIdx] ?? mon.moves[0];
    const activeDesc = view.moveDescriptions[view.selectedMoveIdx] ?? '';
    bodyHtml = `
      <div class="fr-sum-pane">
        <div class="fr-sum-moves-list">
          ${mon.moves
            .map(
              (mv, i) => `
            <button class="fr-sum-move-row ${i === view.selectedMoveIdx ? 'selected' : ''}" data-sum-move="${i}">
              <span class="fr-sum-move-type">${mv.typeName}</span>
              <span class="fr-sum-move-name">${mv.name}</span>
              <span class="fr-sum-move-pp">PP ${mv.pp}/${mv.maxPp}</span>
            </button>
          `
            )
            .join('')}
        </div>
        <div class="fr-sum-move-detail">
          <div class="fr-sum-row">
            <span>POWER: <strong>${activeMv && activeMv.power > 1 ? activeMv.power : '---'}</strong></span>
            <span>ACCURACY: <strong>${activeMv && activeMv.accuracy > 0 ? activeMv.accuracy : '---'}</strong></span>
          </div>
          <p>${activeDesc || 'No description available.'}</p>
        </div>
      </div>
    `;
  }

  return `
    <div class="fr-summary-shell">
      <div class="fr-summary-header">
        <span>POKéMON SUMMARY</span>
        <div class="fr-summary-tabs">
          <button class="fr-pill-btn-mini ${page === 'info' ? 'active' : ''}" data-sum-page="info">INFO</button>
          <button class="fr-pill-btn-mini ${page === 'skills' ? 'active' : ''}" data-sum-page="skills">SKILLS</button>
          <button class="fr-pill-btn-mini ${page === 'moves' ? 'active' : ''}" data-sum-page="moves">MOVES</button>
          <button class="fr-pill-btn-mini" id="fr-sum-back">BACK [B]</button>
        </div>
      </div>
      <div class="fr-summary-layout">
        <div class="fr-summary-portrait">
          <div class="fr-sum-title-bar">
            <span>${mon.name} ${gender}</span>
            <span>Lv${mon.level}</span>
          </div>
          <img class="fr-sum-sprite" src="${getSpriteUrl(mon.species, 'front', mon.isShiny)}" alt="${mon.name}" />
          <div class="fr-bar-track battle" style="width:100%"><div class="fr-bar-fill ${hpCls}" style="width:${hpPct}%"></div></div>
          <div class="fr-sum-submeta">
            ${mon.isShiny ? '<span class="fr-shiny-star">★ SHINY</span>' : ''}
            ${mon.status !== 'ok' ? `<img class="fr-status-pill" src="/assets/ui/ui_status_${mon.status}.png" alt="${mon.status}" />` : '<span>OK</span>'}
          </div>
        </div>
        ${bodyHtml}
      </div>
    </div>
  `;
}

export interface MartModalView {
  money: number;
  selectedSlug: string;
  entries: Array<{ slug: string; name: string; price: number; desc: string; icon: string; owned: number }>;
}

export function martModalHtml(view: MartModalView): string {
  const active = view.entries.find((e) => e.slug === view.selectedSlug) ?? view.entries[0];
  return `
    <div class="fr-bag-shell">
      <div class="fr-bag-topframe">
        <div class="fr-bag-header">
          <span>POKé MART · MONEY: $${view.money}</span>
          <button class="fr-pill-btn-mini" id="fr-modal-close">LEAVE [B]</button>
        </div>
        <div class="fr-mart-list">
          ${view.entries
            .map(
              (it) => `
            <button class="fr-bag-row ${it.slug === active?.slug ? 'selected' : ''}" data-mart-slug="${it.slug}">
              <span class="fr-bag-row-left">
                <img src="${it.icon}" alt="" />
                <span>${it.name}</span>
              </span>
              <span class="fr-bag-qty">$${it.price} (Bag: ${it.owned})</span>
            </button>
          `
            )
            .join('')}
        </div>
      </div>
      <div class="fr-bag-footer">
        <div class="fr-bag-footer-icon">${active ? `<img src="${active.icon}" alt="" />` : ''}</div>
        <div class="fr-bag-footer-text">${active?.desc ?? 'Welcome to the Poké Mart!'}</div>
        <div class="fr-bag-footer-actions">
          <button class="fr-cmd-btn primary" id="fr-mart-buy" ${active && view.money >= active.price ? '' : 'disabled'}>BUY</button>
        </div>
      </div>
    </div>
  `;
}

export interface PcBoxModalView {
  party: MonInstance[];
  box: MonInstance[];
}

export function pcBoxModalHtml(view: PcBoxModalView): string {
  return `
    <div class="fr-party-screen">
      <div class="fr-party-header">
        <span>BILL'S PC STORAGE (BOX: ${view.box.length})</span>
        <button class="fr-pill-btn-mini" id="fr-modal-close">LOG OFF [B]</button>
      </div>
      <div class="fr-pc-columns">
        <div class="fr-pc-col">
          <div class="fr-pc-col-title">PARTY (${view.party.length}/6) · Tap to Deposit</div>
          ${view.party
            .map(
              (m, i) => `
            <button class="fr-bag-row" data-pc-deposit="${i}" ${view.party.length <= 1 ? 'disabled' : ''}>
              <span class="fr-bag-row-left"><img src="/assets/ui/pokemon/${m.species}_icon.png" alt="" /><span>${m.name} Lv${m.level}</span></span>
              <span class="fr-bag-qty">${m.hp}/${m.maxHp}</span>
            </button>
          `
            )
            .join('')}
        </div>
        <div class="fr-pc-col">
          <div class="fr-pc-col-title">PC BOX 1 · Tap to Withdraw</div>
          ${
            view.box.length === 0
              ? '<div class="fr-pc-empty">Box is empty. Caught Pokémon beyond 6 go here!</div>'
              : view.box
                  .map(
                    (m, i) => `
                  <button class="fr-bag-row" data-pc-withdraw="${i}" ${view.party.length >= 6 ? 'disabled' : ''}>
                    <span class="fr-bag-row-left"><img src="/assets/ui/pokemon/${m.species}_icon.png" alt="" /><span>${m.name} Lv${m.level}</span></span>
                    <span class="fr-bag-qty">Lv${m.level}</span>
                  </button>
                `
                  )
                  .join('')
          }
        </div>
      </div>
    </div>
  `;
}
