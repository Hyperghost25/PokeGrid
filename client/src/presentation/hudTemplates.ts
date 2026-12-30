/**
 * Pure presentation templates: view-model data -> HTML strings.
 * No DOM or browser globals so markup can be verified deterministically.
 */
import { getSpriteUrl } from '../data/database.ts';
import type { MonInstance, MonMoveSlot, SpeciesRecord } from '../data/fireredTypes.ts';
import type { BadgeInfo } from '../core/gameState.ts';
import type { BagEntry, BagPocket } from '../core/inventory.ts';
import type { TrainerProfile } from '../trainerProfile.ts';
import type {
  GymLossHint,
  LeagueMatchEntry,
  LeagueMyState,
  LeaguePublicSnapshot,
  LeagueTeamPick,
} from '../../../shared/protocol.ts';
import { formatShortCooldown, type CampusMapData } from '../core/playerHud.ts';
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

export interface PvpBottomView {
  turn: number;
  countdownSec: number;
  message: string;
  moves: MonMoveSlot[];
  effectivenessHints: string[];
  team: MonInstance[];
  activeIdx: number;
  mode: 'moves' | 'switch';
  forcedSwitch?: boolean;
  waiting: boolean;
  disabled: boolean;
  confirmingForfeit: boolean;
  statusBanner?: string | null;
  weather?: string;
}

export interface BattleBottomView {
  mode: 'root' | 'fight' | 'busy';
  message: string;
  moves: MonMoveSlot[];
  selectedMoveIdx: number;
  leadName: string;
  pvp?: PvpBottomView;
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

export function pvpMoveEffectivenessLabel(mult: number, power: number): string {
  if (power <= 0) return 'STATUS';
  if (mult === 0) return '0x';
  if (mult >= 4) return '4x';
  if (mult >= 2) return '2x';
  if (mult <= 0.25) return '1/4x';
  if (mult < 1) return '1/2x';
  return '1x';
}

export function pvpBottomHtml(view: PvpBottomView): string {
  const locked = view.disabled || view.waiting;
  const allOutOfPp = view.moves.length > 0 && view.moves.every((m) => m.pp <= 0);
  const bannerText =
    view.statusBanner ?? (view.waiting ? 'Waiting for opponent...' : null);
  const weatherTag =
    view.weather && view.weather !== 'none'
      ? `<span class="pg-pvp-weather-tag">${view.weather.toUpperCase()}</span>`
      : '';

  const moveButtons = allOutOfPp
    ? `<button type="button" class="pg-pvp-move-btn pg-pvp-struggle" data-move="0" ${locked ? 'disabled' : ''}>
        <span class="pg-pvp-mv-top"><strong>STRUGGLE</strong><span class="pg-pvp-mv-eff">1x</span></span>
        <span class="pg-pvp-mv-sub"><span>NORMAL</span><span>PP --</span></span>
      </button>`
    : view.moves
        .slice(0, 4)
        .map((mv, i) => {
          const hint = view.effectivenessHints[i] ?? (mv.power > 0 ? '1x' : 'STATUS');
          const effCls =
            hint === '2x' || hint === '4x'
              ? 'eff-se'
              : hint === '0x'
                ? 'eff-imm'
                : hint === '1/2x' || hint === '1/4x'
                  ? 'eff-nve'
                  : '';
          const dis = locked || mv.pp <= 0;
          return `<button type="button" class="pg-pvp-move-btn ${effCls}" data-move="${i}" ${dis ? 'disabled' : ''}>
            <span class="pg-pvp-mv-top"><strong>${mv.name}</strong><span class="pg-pvp-mv-eff">${hint}</span></span>
            <span class="pg-pvp-mv-sub"><span>${mv.typeName.toUpperCase()}</span><span>PP ${mv.pp}/${mv.maxPp}</span></span>
          </button>`;
        })
        .join('');

  const switchButtons = view.team
    .map((mon, idx) => {
      const isActive = idx === view.activeIdx;
      const isFainted = mon.hp <= 0;
      const dis = locked || isActive || isFainted;
      const st = mon.status !== 'ok' && mon.status !== 'fnt' ? ` · ${mon.status.toUpperCase()}` : '';
      return `<button type="button" class="pg-pvp-move-btn pg-pvp-switch-btn ${isActive ? 'active' : ''} ${isFainted ? 'fainted' : ''}" data-pvp-switch="${idx}" ${dis ? 'disabled' : ''}>
        <span class="pg-pvp-mv-top"><strong>${mon.name}</strong><span>Lv${mon.level}</span></span>
        <span class="pg-pvp-mv-sub"><span>HP ${mon.hp}/${mon.maxHp}${st}</span><span>${isActive ? 'ACTIVE' : isFainted ? 'FAINTED' : 'SEND'}</span></span>
      </button>`;
    })
    .join('');

  const bodyHtml =
    view.mode === 'switch' || view.forcedSwitch
      ? `<div class="pg-pvp-switch-grid">${switchButtons}</div>`
      : `<div class="pg-pvp-moves-grid">${moveButtons}</div>`;

  const forfeitControls = view.confirmingForfeit
    ? `<span class="pg-pvp-confirm-label">Forfeit match?</span>
       <button type="button" class="fr-cmd-btn pg-pvp-danger" data-pvp-forfeit-confirm>YES, FORFEIT</button>
       <button type="button" class="fr-cmd-btn" data-pvp-forfeit-cancel>CANCEL</button>`
    : `<button type="button" class="fr-cmd-btn pg-pvp-danger" data-pvp-forfeit-req>FORFEIT</button>`;

  const toggleBtn = view.forcedSwitch
    ? ''
    : view.mode === 'switch'
      ? `<button type="button" class="fr-cmd-btn" data-pvp-mode="moves" ${locked ? 'disabled' : ''}>MOVES</button>`
      : `<button type="button" class="fr-cmd-btn" data-pvp-mode="switch" ${locked ? 'disabled' : ''}>SWITCH</button>`;

  return `
    <div class="fr-battle-bottom v2 pg-pvp-cmd-panel">
      <div class="pg-pvp-topbar">
        <span class="pg-pvp-turn-label">TURN ${view.turn} ${weatherTag}</span>
        <span class="pg-pvp-msg">${view.message}</span>
        <span class="pg-pvp-timer">${Math.max(0, Math.ceil(view.countdownSec))}s</span>
      </div>
      ${bannerText ? `<div class="pg-pvp-wait" role="status">${bannerText}</div>` : ''}
      ${bodyHtml}
      <div class="pg-pvp-foot-btns">
        <div class="pg-pvp-foot-left">${toggleBtn}</div>
        <div class="pg-pvp-foot-right">${forfeitControls}</div>
      </div>
    </div>
  `;
}

export function battleBottomHtml(view: BattleBottomView): string {
  if (view.pvp) {
    return pvpBottomHtml(view.pvp);
  }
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

export interface MoveLearnModalView {
  mon: MonInstance;
  newMove: {
    moveId: number;
    name: string;
    typeName: string;
    power: number;
    accuracy: number;
    pp: number;
    description: string;
  };
}

export function moveLearnModalHtml(view: MoveLearnModalView): string {
  const { mon, newMove } = view;
  const hasRoom = mon.moves.length < 4;
  const pwrText = newMove.power > 1 ? String(newMove.power) : '---';
  const accText = newMove.accuracy > 0 ? String(newMove.accuracy) : '---';
  const slotButtons = hasRoom
    ? `<button class="fr-cmd-btn primary" id="fr-learn-add">LEARN ${newMove.name}</button>`
    : mon.moves
        .map(
          (mv, idx) => `
          <button class="fr-bag-row" data-replace-move="${idx}">
            <span class="fr-bag-row-left">
              <span>${mv.name}</span>
              <span class="fr-sum-move-type">${mv.typeName}</span>
            </span>
            <span class="fr-bag-qty">PP ${mv.pp}/${mv.maxPp}</span>
          </button>
        `
        )
        .join('');

  return `
    <div class="fr-party-screen">
      <div class="fr-party-header">
        <span>${mon.name} (Lv${mon.level}) · NEW MOVE</span>
      </div>
      <div class="fr-sum-move-detail" style="margin:8px 0;">
        <div class="fr-sum-row">
          <strong>${newMove.name} (${newMove.typeName})</strong>
          <span>PP ${newMove.pp}</span>
        </div>
        <div class="fr-sum-row">
          <span>POWER: <strong>${pwrText}</strong></span>
          <span>ACCURACY: <strong>${accText}</strong></span>
        </div>
        <p>${newMove.description || 'Teach this move?'}</p>
      </div>
      <div class="fr-party-prompt">
        ${
          hasRoom
            ? `Teach ${newMove.name} to ${mon.name}?`
            : `${mon.name} already knows 4 moves. Pick one to replace with ${newMove.name}:`
        }
      </div>
      <div class="fr-mart-list" style="margin-top:8px;">
        ${slotButtons}
      </div>
      <div class="fr-party-footer">
        <button class="fr-party-cancel" id="fr-learn-skip">SKIP ${newMove.name}</button>
      </div>
    </div>
  `;
}

export interface BoxSwapModalView {
  party: MonInstance[];
  newMon: MonInstance;
}

export function boxSwapModalHtml(view: BoxSwapModalView): string {
  return `
    <div class="fr-party-screen">
      <div class="fr-party-header">
        <span>BOX SWAP · ${view.newMon.name} (Lv${view.newMon.level})</span>
      </div>
      <div class="fr-party-prompt">Party is full! ${view.newMon.name} was sent to Box 1. Tap a party member to swap it in:</div>
      <div class="fr-party-list v2">
        ${view.party
          .map(
            (m, i) => `
          <button class="fr-bag-row" data-swap-party="${i}">
            <span class="fr-bag-row-left"><img src="/assets/ui/pokemon/${m.species}_icon.png" alt="" /><span>${m.name} Lv${m.level}</span></span>
            <span class="fr-bag-qty">${m.hp}/${m.maxHp}</span>
          </button>
        `
          )
          .join('')}
      </div>
      <div class="fr-party-footer">
        <button class="fr-party-cancel" id="fr-box-swap-keep">KEEP IN BOX</button>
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

export interface GymEntryModalView {
  gymName: string;
  status: 'ready' | 'earned' | 'cooldown' | 'offline';
  message: string;
  isOnline: boolean;
  cooldownSec: number;
  scanning?: boolean;
}

export function gymEntryModalHtml(view: GymEntryModalView): string {
  const showEntryForm = view.status === 'ready' && view.isOnline;
  return `
    <div class="fr-party-screen pg-gym-entry">
      <div class="fr-party-header">
        <span>${view.gymName}</span>
        <button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>
      </div>
      <div class="pg-gym-body">
        <p class="pg-gym-status" id="pg-gym-status">${view.message}</p>
        ${
          view.status === 'cooldown'
            ? `<div class="pg-gym-badge-note">Cooldown remaining: ${view.cooldownSec}s</div>`
            : view.status === 'earned'
              ? `<div class="pg-gym-badge-note earned">Badge already earned!</div>`
              : !view.isOnline
                ? `<div class="pg-gym-badge-note">Reconnect to enter this gym.</div>`
                : ''
        }
        ${
          showEntryForm
            ? `
          <div class="pg-gym-qr-wrap" id="pg-gym-qr-wrap" style="display:${view.scanning ? 'flex' : 'none'};">
            <video id="pg-gym-qr-video" playsinline muted class="pg-gym-qr-video"></video>
            <button type="button" class="fr-cmd-btn" id="pg-gym-qr-stop">STOP CAMERA</button>
          </div>
          <div class="pg-gym-actions-row">
            <button type="button" class="fr-cmd-btn primary" id="pg-gym-scan-qr">SCAN QR</button>
          </div>
          <form class="pg-gym-code-form" id="pg-gym-code-form" autocomplete="off">
            <label class="pg-join-label" for="pg-gym-code-input">OR TYPE PRINTED GYM CODE</label>
            <input id="pg-gym-code-input" class="pg-join-input pg-join-code" type="text" maxlength="12" placeholder="K7QMPD" required />
            <button type="submit" class="pg-join-submit" id="pg-gym-submit">ENTER GYM</button>
          </form>
        `
            : ''
        }
        <div class="pg-join-error" id="pg-gym-error" role="alert"></div>
      </div>
    </div>
  `;
}

export interface GymLossModalView {
  hint: GymLossHint;
  cooldownSec: number;
}

export function gymLossModalHtml(view: GymLossModalView): string {
  const examples = view.hint.examples.length > 0 ? ` (${view.hint.examples.join(', ')})` : '';
  const mins = Math.floor(view.cooldownSec / 60);
  const secs = view.cooldownSec % 60;
  const cdLabel = view.cooldownSec > 0 ? `${mins}:${String(secs).padStart(2, '0')}` : 'none';
  return `
    <div class="fr-party-screen pg-gym-loss">
      <div class="fr-party-header">
        <span>${view.hint.name} — DEFEAT</span>
        <button class="fr-pill-btn-mini" id="fr-modal-close">CLOSE [B]</button>
      </div>
      <div class="pg-gym-body">
        <div class="pg-gym-hint-card">
          <div class="pg-gym-hint-row"><span>GYM TYPE</span><strong>${view.hint.type}</strong></div>
          <div class="pg-gym-hint-row"><span>BEATEN BY</span><strong>${view.hint.counteredBy}</strong></div>
          <div class="pg-gym-hint-row"><span>FIND THEM IN</span><strong>${view.hint.zoneName}${examples}</strong></div>
          <div class="pg-gym-hint-row"><span>COOLDOWN</span><strong id="pg-gym-loss-cd">${cdLabel}</strong></div>
        </div>
        <p class="pg-gym-status">Your team has been healed for free. Train up in ${view.hint.zoneName} and try again!</p>
        <div class="pg-gym-actions-row">
          <button type="button" class="fr-cmd-btn primary" id="pg-gym-loss-ok">GOT IT</button>
        </div>
      </div>
    </div>
  `;
}

export interface PvpNearbyEntry {
  playerId: string;
  name: string;
  distTiles: number;
  inRange: boolean;
  busy: boolean;
}

export function pvpNearbyModalHtml(view: {
  isOnline: boolean;
  party: MonInstance[];
  nearby: PvpNearbyEntry[];
  challengeRadius: number;
  statusText?: string | null;
}): string {
  const partyPills = view.party
    .map((m) => `<span class="pg-pvp-mon-chip">${m.name} Lv${m.level}</span>`)
    .join('');

  const rows =
    view.nearby.length === 0
      ? `<div class="pg-pvp-empty">No other trainers nearby yet. Walk within ${view.challengeRadius} tiles of a friend!</div>`
      : view.nearby
          .map((p) => {
            const dis = !view.isOnline || !p.inRange || p.busy;
            const label = p.busy
              ? 'BUSY'
              : !p.inRange
                ? `${p.distTiles} TILES`
                : 'CHALLENGE';
            return `<div class="pg-pvp-nearby-row">
              <div class="pg-pvp-nearby-meta">
                <strong>${p.name}</strong>
                <span>${p.distTiles} tile${p.distTiles === 1 ? '' : 's'} away${p.busy ? ' · In battle' : ''}</span>
              </div>
              <button type="button" class="fr-cmd-btn ${!dis ? 'primary' : ''}" data-pvp-challenge="${p.playerId}" ${dis ? 'disabled' : ''}>${label}</button>
            </div>`;
          })
          .join('');

  return `
    <div class="pg-pvp-lobby">
      <div class="pg-pvp-head">
        <strong>LINK PVP (LV.30 · PICK 3)</strong>
        <button type="button" class="fr-cmd-btn" id="pg-pvp-close">CLOSE</button>
      </div>
      <div class="pg-pvp-sub">${
        view.isOnline
          ? `Challenge any idle trainer within ${view.challengeRadius} tiles. Saved party & badges are untouched.`
          : 'Connect to the game server to challenge nearby trainers.'
      }</div>
      <div class="pg-pvp-party-strip">${partyPills}</div>
      <div class="pg-pvp-nearby-list">${rows}</div>
      ${view.statusText ? `<div class="pg-pvp-status" id="pg-pvp-status">${view.statusText}</div>` : ''}
    </div>
  `;
}

export function pvpTeamSelectModalHtml(view: {
  opponentName: string;
  battleLevel: number;
  requiredCount: number;
  team: MonInstance[];
  selected: number[];
  countdownSec: number;
  waiting: boolean;
}): string {
  const ready = view.selected.length === view.requiredCount && !view.waiting;
  const rows = view.team
    .map((mon, idx) => {
      const order = view.selected.indexOf(idx);
      const isPicked = order >= 0;
      return `<button type="button" class="pg-pvp-move-btn pg-pvp-pick-btn ${isPicked ? 'selected' : ''}" data-pvp-pick="${idx}" ${view.waiting ? 'disabled' : ''}>
        <span class="pg-pvp-mv-top"><strong>${mon.name}</strong><span>${isPicked ? `#${order + 1}` : `Lv${view.battleLevel}`}</span></span>
        <span class="pg-pvp-mv-sub"><span>HP ${mon.maxHp}/${mon.maxHp}</span><span>${mon.moves.map((m) => m.name).slice(0, 2).join(', ')}</span></span>
      </button>`;
    })
    .join('');

  return `
    <div class="pg-pvp-lobby">
      <div class="pg-pvp-head">
        <strong>VS ${view.opponentName} — PICK ${view.requiredCount}</strong>
        <span class="pg-pvp-timer">${Math.max(0, Math.ceil(view.countdownSec))}s</span>
      </div>
      <div class="pg-pvp-sub">All creatures set to Lv.${view.battleLevel} with full HP, PP & status. Order matters: #1 leads!</div>
      ${view.waiting ? '<div class="pg-pvp-wait" role="status">Waiting for opponent to pick their team...</div>' : ''}
      <div class="pg-pvp-moves-grid">${rows}</div>
      <div class="pg-pvp-actions">
        <button type="button" class="fr-cmd-btn primary" id="pg-pvp-team-lock" ${ready ? '' : 'disabled'}>LOCK TEAM (${view.selected.length}/${view.requiredCount})</button>
      </div>
    </div>
  `;
}

export function pvpResultCardHtml(view: {
  winner: 'me' | 'peer' | 'draw';
  opponentName: string;
  events: string[];
  reason?: string;
}): string {
  const headline =
    view.winner === 'me'
      ? 'VICTORY!'
      : view.winner === 'peer'
        ? 'DEFEAT'
        : 'DRAW';
  const lastLine = view.events[view.events.length - 1] ?? '';
  return `
    <div class="pg-pvp-result-overlay" role="dialog" aria-label="PvP Match Result">
      <div class="pg-pvp-result-card">
        <h2 class="pg-pvp-result-title ${view.winner}">${headline}</h2>
        <div class="pg-pvp-result-opp">vs ${view.opponentName}</div>
        ${view.reason ? `<div class="pg-pvp-result-reason">${view.reason}</div>` : ''}
        ${lastLine ? `<p class="pg-pvp-result-msg">${lastLine}</p>` : ''}
        <div class="pg-pvp-sub">Casual match — no XP, items, or badges changed.</div>
        <button type="button" class="fr-cmd-btn primary" id="pg-pvp-result-close">CLOSE</button>
      </div>
    </div>
  `;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCountdown(targetMs: number | null, nowMs: number, paused: boolean): string {
  if (paused) return 'PAUSED';
  if (targetMs === null) return '--:--';
  const totalSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function phaseBadgeText(snap: LeaguePublicSnapshot): string {
  if (snap.paused) return 'PAUSED';
  switch (snap.phase) {
    case 'idle':
      return 'WAITING FOR CUTOFF';
    case 'checkin':
      return 'CHECK-IN OPEN';
    case 'team_select':
      return 'LOCKING LV.30 TEAMS';
    case 'draw_ready':
      return `READY: ROUND ${snap.currentRound}`;
    case 'final_ready':
      return 'FINAL READY';
    case 'round_active':
      return snap.currentRound === snap.totalRounds && snap.totalRounds > 0
        ? 'FINAL LIVE'
        : `ROUND ${snap.currentRound} LIVE`;
    case 'complete':
      return snap.soleQualifier ? 'CHAMPION (SOLE QUALIFIER)' : 'CHAMPION CROWNED';
  }
}

function matchHpBarHtml(pct: number, alive: number, total: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  const cls = clamped > 50 ? 'green' : clamped > 20 ? 'yellow' : 'red';
  return `<div class="pg-lg-hp-wrap">
    <div class="pg-lg-hp-track"><div class="pg-lg-hp-fill ${cls}" style="width:${clamped}%"></div></div>
    <span class="pg-lg-hp-text">${clamped}% · ${alive}/${total}</span>
  </div>`;
}

function renderBracketColumnsHtml(snap: LeaguePublicSnapshot): string {
  if (snap.totalRounds <= 0 || snap.matches.length === 0) {
    if (snap.soleQualifier && snap.championName) {
      return `<div class="pg-lg-empty">Sole qualifier: <strong>${escapeHtml(snap.championName)}</strong> is Champion!</div>`;
    }
    return `<div class="pg-lg-empty">Bracket will appear once the draw is complete.</div>`;
  }

  const cols: string[] = [];
  for (let r = 1; r <= snap.totalRounds; r += 1) {
    const rMatches = snap.matches.filter((m) => m.round === r);
    const title = rMatches[0]?.roundLabel ?? `Round ${r}`;
    const cards = rMatches
      .map((m) => renderBracketMatchCard(m))
      .join('');
    cols.push(`<div class="pg-lg-round-col ${r === snap.totalRounds ? 'final' : ''}">
      <div class="pg-lg-round-title">${escapeHtml(title)}</div>
      <div class="pg-lg-round-matches">${cards}</div>
    </div>`);
  }
  return `<div class="pg-lg-bracket">${cols.join('')}</div>`;
}

function renderBracketMatchCard(m: LeagueMatchEntry): string {
  const aWin = Boolean(m.winnerId && m.winnerId === m.playerAId);
  const bWin = Boolean(m.winnerId && m.winnerId === m.playerBId);
  const nameA = m.playerAName ? escapeHtml(m.playerAName) : m.isBye ? 'BYE' : 'TBD';
  const nameB = m.playerBName ? escapeHtml(m.playerBName) : m.isBye ? 'BYE' : 'TBD';
  const live = m.live;
  const statusTag = m.isBye
    ? 'BYE'
    : m.status === 'active'
      ? `LIVE · T${live?.turn ?? 1}${live?.paused ? ' (PAUSED)' : ''}`
      : m.status === 'finished'
        ? m.overridden
          ? 'OVERRIDE'
          : 'DONE'
        : 'PENDING';

  return `<div class="pg-lg-match ${m.status} ${m.isFinal ? 'is-final' : ''}" data-match-id="${escapeHtml(m.matchId)}">
    <div class="pg-lg-match-meta"><span>${escapeHtml(m.roundLabel)}</span><span class="pg-lg-badge ${m.status}">${statusTag}</span></div>
    <div class="pg-lg-slot ${aWin ? 'winner' : ''}">
      <span class="pg-lg-seed">${m.seedA ?? '-'}</span>
      <span class="pg-lg-name">${nameA}</span>
      ${live ? matchHpBarHtml(live.sideAHpPct, live.sideAAlive, Math.max(live.sideAMons.length, live.sideAAlive, 1)) : ''}
    </div>
    <div class="pg-lg-slot ${bWin ? 'winner' : ''}">
      <span class="pg-lg-seed">${m.seedB ?? '-'}</span>
      <span class="pg-lg-name">${nameB}</span>
      ${live ? matchHpBarHtml(live.sideBHpPct, live.sideBAlive, Math.max(live.sideBMons.length, live.sideBAlive, 1)) : ''}
    </div>
    ${m.winReason ? `<div class="pg-lg-reason">${escapeHtml(m.winReason.replace(/_/g, ' '))}</div>` : ''}
  </div>`;
}

export function leagueModalHtml(view: {
  snapshot: LeaguePublicSnapshot | null;
  myState: LeagueMyState | null;
  selectedPicks: LeagueTeamPick[];
  isOnline: boolean;
  nowMs: number;
  statusMessage?: string | null;
}): string {
  const snap = view.snapshot;
  const me = view.myState;
  const timer = snap ? formatCountdown(snap.roundEndsAt, view.nowMs, snap.paused) : '--:--';
  const phaseLabel = snap ? phaseBadgeText(snap) : view.isOnline ? 'LOADING...' : 'OFFLINE';

  const noticeHtml = me?.notice
    ? `<div class="pg-lg-notice ${me.isQualifier ? 'qual' : 'keep'}">${escapeHtml(me.notice)}</div>`
    : '';

  const championHtml =
    snap?.phase === 'complete' && snap.championName
      ? `<div class="pg-lg-champion">
          <div class="pg-lg-champ-kicker">${snap.soleQualifier ? 'SOLE QUALIFIER CHAMPION' : 'LEAGUE CHAMPION'}</div>
          <div class="pg-lg-champ-name">${escapeHtml(snap.championName)}</div>
          <a class="fr-cmd-btn primary" href="/api/league/standings.csv" download="league-standings.csv">EXPORT STANDINGS CSV</a>
        </div>`
      : '';

  let bodySection = '';
  if (!view.isOnline) {
    bodySection = `<div class="pg-lg-empty">Connect to the server to view League status and check in.</div>`;
  } else if (snap?.phase === 'checkin' && me?.isQualifier && !me.checkedIn) {
    bodySection = `<form id="pg-league-checkin-form" class="pg-lg-form" autocomplete="off">
      <div class="pg-lg-sub">Check in at <strong>${escapeHtml(snap.venue)}</strong> before the timer ends.</div>
      <input id="pg-league-venue-code" class="pg-join-input pg-join-code" type="text" maxlength="16" placeholder="VENUE CODE" required />
      <button type="submit" class="pg-join-submit">CHECK IN</button>
    </form>`;
  } else if (snap?.phase === 'checkin' && me?.isQualifier && me.checkedIn) {
    bodySection = `<div class="pg-lg-notice qual">Checked in! Wait for team lock to open.</div>`;
  } else if (snap?.phase === 'team_select' && me?.isQualifier && me.checkedIn && !me.teamLocked && me.pool) {
    const selectedSet = new Set(view.selectedPicks.map((p) => `${p.source}:${p.idx}`));
    const cards = me.pool
      .map((opt) => {
        const key = `${opt.source}:${opt.idx}`;
        const picked = selectedSet.has(key);
        const order = picked ? view.selectedPicks.findIndex((p) => `${p.source}:${p.idx}` === key) + 1 : 0;
        return `<button type="button" class="pg-pvp-move-btn pg-pvp-pick-btn ${picked ? 'selected' : ''}" data-league-pick="${escapeHtml(key)}">
          <span class="pg-pvp-mv-top"><strong>${escapeHtml(opt.name)}</strong><span>${picked ? `#${order}` : `${opt.source.toUpperCase()} Lv${opt.level}`}</span></span>
          <span class="pg-pvp-mv-sub"><span>Lv${opt.level} → Lv30</span><span>${escapeHtml(opt.moves.slice(0, 2).join(', '))}</span></span>
        </button>`;
      })
      .join('');
    const ready = view.selectedPicks.length === me.requiredCount;
    bodySection = `<div class="pg-lg-team-box">
      <div class="pg-lg-sub">Pick ${me.requiredCount} from Party or Box (auto-scaled to Lv.30 and locked permanently). Timeout picks your 3 highest levels.</div>
      <div class="pg-pvp-moves-grid">${cards}</div>
      <div class="pg-pvp-actions">
        <button type="button" class="fr-cmd-btn primary" id="pg-league-team-lock" ${ready ? '' : 'disabled'}>LOCK TEAM (${view.selectedPicks.length}/${me.requiredCount})</button>
      </div>
    </div>`;
  } else if (me?.teamLocked && me.lockedTeam) {
    const chips = me.lockedTeam
      .map((m) => `<span class="pg-pvp-mon-chip">${escapeHtml(m.name)} Lv${m.level}</span>`)
      .join('');
    bodySection = `<div class="pg-lg-locked">
      <div class="pg-lg-sub"><strong>Team Locked (Lv.30)</strong> — cannot be changed.</div>
      <div class="pg-pvp-party-strip">${chips}</div>
    </div>`;
  }

  const myMatchHtml = me?.activeMatch
    ? `<div class="pg-lg-mymatch">
        <strong>${escapeHtml(me.activeMatch.roundLabel)}</strong> vs <strong>${escapeHtml(me.activeMatch.opponentName)}</strong>
        <span class="pg-lg-badge ${escapeHtml(me.activeMatch.status)}">${escapeHtml(me.activeMatch.status.toUpperCase())}</span>
      </div>`
    : '';

  const bracketHtml = snap ? renderBracketColumnsHtml(snap) : '';

  return `<div class="pg-lg-modal">
    <div class="pg-pvp-head">
      <strong>LEAGUE · ${escapeHtml(phaseLabel)}</strong>
      <div class="pg-lg-head-right">
        <span class="pg-league-timer">${escapeHtml(timer)}</span>
        <button type="button" class="fr-cmd-btn" id="pg-league-close">CLOSE</button>
      </div>
    </div>
    ${noticeHtml}
    ${view.statusMessage ? `<div class="pg-pvp-status">${escapeHtml(view.statusMessage)}</div>` : ''}
    ${championHtml}
    ${myMatchHtml}
    ${bodySection}
    <div class="pg-lg-sub-links">
      <a href="/league" target="_blank" rel="noopener" class="fr-cmd-btn">OPEN PROJECTOR</a>
      ${snap?.standings.length ? `<a href="/api/league/standings.csv" download="league-standings.csv" class="fr-cmd-btn">CSV STANDINGS</a>` : ''}
    </div>
    <div class="pg-lg-scroll">${bracketHtml}</div>
  </div>`;
}

/**
 * Strictly read-only live projector template for /league.
 * Contains no admin controls or auth prompts.
 */
export function leagueProjectorHtml(snap: LeaguePublicSnapshot, nowMs: number): string {
  const timer = formatCountdown(snap.roundEndsAt, nowMs, snap.paused);
  const activeMatches = snap.matches.filter((m) => m.status === 'active');
  const activeHtml =
    activeMatches.length > 0
      ? `<section class="pg-lg-proj-section">
          <h2>LIVE MATCHES (${activeMatches.length})</h2>
          <div class="pg-lg-live-grid">${activeMatches.map(renderBracketMatchCard).join('')}</div>
        </section>`
      : '';

  const championHtml =
    snap.phase === 'complete' && snap.championName
      ? `<section class="pg-lg-champion large">
          <div class="pg-lg-champ-kicker">${snap.soleQualifier ? 'SOLE QUALIFIER CHAMPION' : 'CHAMPION'}</div>
          <div class="pg-lg-champ-name">${escapeHtml(snap.championName)}</div>
          <a class="fr-cmd-btn primary" href="/api/league/standings.csv" download="league-standings.csv">DOWNLOAD STANDINGS CSV</a>
        </section>`
      : '';

  const standingsHtml =
    snap.phase === 'complete' && snap.standings.length > 0
      ? `<section class="pg-lg-proj-section">
          <h2>FINAL STANDINGS</h2>
          <table class="pg-lg-table">
            <thead><tr><th>#</th><th>Trainer</th><th>Seed</th><th>Badges</th><th>Status</th></tr></thead>
            <tbody>${snap.standings
              .slice(0, 128)
              .map(
                (r) => `<tr><td>${r.rank}</td><td>${escapeHtml(r.name)}</td><td>${r.seed ?? '-'}</td><td>${r.badges}</td><td>${escapeHtml(r.status)}</td></tr>`
              )
              .join('')}</tbody>
          </table>
        </section>`
      : '';

  return `<div class="pg-lg-projector">
    <header class="pg-lg-proj-head">
      <div>
        <h1>POKEGRID LEAGUE</h1>
        <div class="pg-lg-proj-sub">${escapeHtml(snap.venue)} · ${escapeHtml(phaseBadgeText(snap))} · ${snap.players.filter((p) => !p.removed).length} players</div>
      </div>
      <div class="pg-lg-proj-timer-box">
        <div class="pg-lg-proj-timer-lbl">${snap.paused ? 'PAUSED' : 'TIMER'}</div>
        <div class="pg-league-timer">${escapeHtml(timer)}</div>
      </div>
    </header>
    ${championHtml}
    ${activeHtml}
    <section class="pg-lg-proj-section">
      <h2>BRACKET</h2>
      ${renderBracketColumnsHtml(snap)}
    </section>
    ${standingsHtml}
  </div>`;
}

export function leagueAdminHtml(
  snap: LeaguePublicSnapshot,
  nowMs: number,
  allPlayers: Array<{ playerId: string; name: string; badges: number; qualifiedAt: number | null }> = [],
  feedback?: string | null
): string {
  const timer = formatCountdown(snap.roundEndsAt, nowMs, snap.paused);
  const startLabel = snap.phase === 'final_ready' ? 'START FINAL' : `START ROUND ${snap.currentRound || 1}`;
  const canStart = snap.phase === 'draw_ready' || snap.phase === 'final_ready';
  const matchRows = snap.matches
    .filter((m) => !m.isBye && (m.playerAId || m.playerBId))
    .map((m) => {
      const aBtn = m.playerAId
        ? `<button type="button" class="fr-cmd-btn" data-admin-action="set-winner" data-match-id="${escapeHtml(m.matchId)}" data-winner-id="${escapeHtml(m.playerAId)}">WIN: ${escapeHtml(m.playerAName ?? m.playerAId)}</button>`
        : '';
      const bBtn = m.playerBId
        ? `<button type="button" class="fr-cmd-btn" data-admin-action="set-winner" data-match-id="${escapeHtml(m.matchId)}" data-winner-id="${escapeHtml(m.playerBId)}">WIN: ${escapeHtml(m.playerBName ?? m.playerBId)}</button>`
        : '';
      const restartBtn =
        m.playerAId && m.playerBId
          ? `<button type="button" class="fr-cmd-btn" data-admin-action="restart-match" data-match-id="${escapeHtml(m.matchId)}">RESTART</button>`
          : '';
      return `<div class="pg-lg-admin-row">
        <div><strong>${escapeHtml(m.roundLabel)} #${m.slot + 1}</strong> · ${escapeHtml(m.playerAName ?? 'TBD')} vs ${escapeHtml(m.playerBName ?? 'TBD')} <span class="pg-lg-badge ${m.status}">${escapeHtml(m.status.toUpperCase())}</span></div>
        <div class="pg-lg-admin-btns">${aBtn}${bBtn}${restartBtn}</div>
      </div>`;
    })
    .join('');

  const playerRows = snap.players
    .filter((p) => !p.removed)
    .map(
      (p) => `<div class="pg-lg-admin-row">
        <div>#${p.seed ?? '-'} <strong>${escapeHtml(p.name)}</strong> · ${p.badgeCount} badges · ${p.checkedIn ? 'checked in' : 'no-show'} · ${p.teamLocked ? 'locked' : 'unlocked'}</div>
        <button type="button" class="fr-cmd-btn pg-pvp-danger" data-admin-action="remove-player" data-player-id="${escapeHtml(p.playerId)}">REMOVE</button>
      </div>`
    )
    .join('');

  const lateOptions = allPlayers
    .map(
      (p) => `<option value="${escapeHtml(p.playerId)}">${escapeHtml(p.name)} (${p.badges} badges)</option>`
    )
    .join('');

  const auditRows = [...snap.auditLog]
    .reverse()
    .slice(0, 40)
    .map(
      (a) => `<div class="pg-lg-audit-row"><span>${new Date(a.at).toLocaleTimeString()}</span><strong>${escapeHtml(a.action)}</strong><span>${escapeHtml(a.details)}</span></div>`
    )
    .join('');

  return `<div class="pg-lg-projector pg-lg-admin">
    <header class="pg-lg-proj-head">
      <div>
        <h1>LEAGUE ORGANISER CONTROLS</h1>
        <div class="pg-lg-proj-sub">${escapeHtml(snap.venue)} · ${escapeHtml(phaseBadgeText(snap))}</div>
      </div>
      <div class="pg-lg-proj-timer-box">
        <div class="pg-league-timer">${escapeHtml(timer)}</div>
      </div>
    </header>
    ${feedback ? `<div class="pg-lg-notice qual">${escapeHtml(feedback)}</div>` : ''}
    <section class="pg-lg-proj-section">
      <h2>FLOW CONTROLS</h2>
      <div class="pg-lg-admin-btns">
        <button type="button" class="fr-cmd-btn primary" data-admin-action="cutoff" ${snap.phase === 'idle' ? '' : 'disabled'}>FREEZE CUTOFF</button>
        <button type="button" class="fr-cmd-btn" data-admin-action="add-next-best" ${snap.phase === 'checkin' || snap.phase === 'team_select' ? '' : 'disabled'}>ADD NEXT BEST</button>
        <button type="button" class="fr-cmd-btn" data-admin-action="open-team-select" ${snap.phase === 'checkin' ? '' : 'disabled'}>OPEN TEAM LOCK</button>
        <button type="button" class="fr-cmd-btn" data-admin-action="draw" ${snap.phase === 'checkin' || snap.phase === 'team_select' ? '' : 'disabled'}>DRAW BRACKET</button>
        <button type="button" class="fr-cmd-btn primary" data-admin-action="start-round" ${canStart ? '' : 'disabled'}>${escapeHtml(startLabel)}</button>
        <button type="button" class="fr-cmd-btn" data-admin-action="${snap.paused ? 'resume' : 'pause'}">${snap.paused ? 'RESUME' : 'PAUSE'}</button>
        <a class="fr-cmd-btn" href="/league" target="_blank" rel="noopener">PROJECTOR</a>
        <a class="fr-cmd-btn" href="/api/league/standings.csv" download="league-standings.csv">CSV EXPORT</a>
      </div>
      <div class="pg-lg-admin-late">
        <select id="pg-lg-late-select" class="pg-join-input">${lateOptions || '<option value="">Load players first</option>'}</select>
        <button type="button" class="fr-cmd-btn" data-admin-action="add-late">ADD LATE PLAYER</button>
      </div>
    </section>
    <section class="pg-lg-proj-section">
      <h2>MATCHES</h2>
      ${matchRows || '<div class="pg-lg-empty">No drawn matches yet.</div>'}
    </section>
    <section class="pg-lg-proj-section">
      <h2>PLAYERS (${snap.players.filter((p) => !p.removed).length})</h2>
      ${playerRows || '<div class="pg-lg-empty">No league entrants yet.</div>'}
    </section>
    <section class="pg-lg-proj-section">
      <h2>AUDIT LOG</h2>
      <div class="pg-lg-audit-list">${auditRows || '<div class="pg-lg-empty">No actions logged yet.</div>'}</div>
    </section>
  </div>`;
}

export function menuModalHtml(view: {
  badgesEarned: number;
  badgesRequired: number;
  leagueQualified: boolean;
  pocketActive: boolean;
  gpsLabel?: string;
}): string {
  const leagueHint = view.leagueQualified
    ? 'Qualified — check in / bracket'
    : `${view.badgesEarned}/${view.badgesRequired} badges to qualify`;
  return `
    <div class="pg-sheet-modal">
      <div class="pg-pvp-head">
        <strong>MENU</strong>
        <button type="button" class="fr-cmd-btn pg-tap-target" id="fr-modal-close">CLOSE</button>
      </div>
      <div class="pg-menu-grid">
        <button type="button" class="pg-menu-item" data-menu-action="party">
          <strong>Team</strong>
          <span>Reorder, summary &amp; moves</span>
        </button>
        <button type="button" class="pg-menu-item" data-menu-action="bag">
          <strong>Bag</strong>
          <span>Potions, revives &amp; balls</span>
        </button>
        <button type="button" class="pg-menu-item" data-menu-action="map">
          <strong>Map</strong>
          <span>Gyms, centres &amp; your location</span>
        </button>
        <button type="button" class="pg-menu-item" data-menu-action="pvp">
          <strong>Nearby players</strong>
          <span>Challenge trainers near you</span>
        </button>
        <button type="button" class="pg-menu-item" data-menu-action="trainer">
          <strong>Trainer card</strong>
          <span>Badges &amp; trainer style</span>
        </button>
        <button type="button" class="pg-menu-item ${view.leagueQualified ? 'highlight' : ''}" data-menu-action="league">
          <strong>League</strong>
          <span>${escapeHtml(leagueHint)}</span>
        </button>
        <button type="button" class="pg-menu-item" data-menu-action="pocket">
          <strong>${view.pocketActive ? 'Exit pocket mode' : 'Pocket mode'}</strong>
          <span>${view.gpsLabel ? escapeHtml(view.gpsLabel) : 'Dim screen & keep GPS awake'}</span>
        </button>
        <button type="button" class="pg-menu-item" data-menu-action="help">
          <strong>Help</strong>
          <span>Name, code, helpdesk &amp; fix stuck game</span>
        </button>
      </div>
    </div>
  `;
}

export function mapModalHtml(view: { points: CampusMapData }): string {
  const { points } = view;
  const grassSvg = points.grassCells
    .map(
      (c) => `<rect x="${c.x.toFixed(1)}" y="${c.y.toFixed(1)}" width="${c.w.toFixed(1)}" height="${c.h.toFixed(1)}" fill="#86efac" />`
    )
    .join('');

  const centresSvg = points.centres
    .map(
      (c) => `<g class="pg-map-centre" transform="translate(${c.x.toFixed(1)}, ${c.y.toFixed(1)})">
        <circle r="4.2" fill="#dc2626" stroke="#111827" stroke-width="0.9" />
        <path d="M-2,0 H2 M0,-2 V2" stroke="#ffffff" stroke-width="1.4" stroke-linecap="round" />
      </g>`
    )
    .join('');

  const gymsSvg = points.gyms
    .map((g) => {
      const fill = g.state === 'done' ? '#15803d' : g.state === 'cooldown' ? '#d97706' : '#1d4ed8';
      const glyph = g.state === 'done' ? '✓' : g.state === 'cooldown' ? '!' : 'G';
      return `<g class="pg-map-gym ${g.state}" transform="translate(${g.x.toFixed(1)}, ${g.y.toFixed(1)})">
        <rect x="-4.2" y="-4.2" width="8.4" height="8.4" rx="1.8" fill="${fill}" stroke="#111827" stroke-width="0.9" />
        <text y="1.7" text-anchor="middle" fill="#ffffff" font-size="4.8" font-weight="900">${glyph}</text>
      </g>`;
    })
    .join('');

  const playerSvg = `<g class="pg-map-you" transform="translate(${points.player.x.toFixed(1)}, ${points.player.y.toFixed(1)}) rotate(${points.player.facingDeg})">
    <circle r="4.8" fill="#fef08a" stroke="#111827" stroke-width="1.1" />
    <path d="M0,-3.4 L2.6,2.4 L0,1.2 L-2.6,2.4 Z" fill="#111827" />
  </g>`;

  const gymRows = points.gyms
    .map((g) => {
      const badgeText =
        g.state === 'done' ? 'DONE' : g.state === 'cooldown' ? formatShortCooldown(g.cooldownSec) : 'READY';
      return `<div class="pg-map-row">
        <div class="pg-map-row-main">
          <strong>${escapeHtml(g.name)}</strong>
          <span>${g.distM}m away</span>
        </div>
        <span class="pg-map-pill ${g.state}">${badgeText}</span>
      </div>`;
    })
    .join('');

  const centreRows = points.centres
    .map(
      (c) => `<div class="pg-map-row">
        <div class="pg-map-row-main">
          <strong>${escapeHtml(c.name)}</strong>
          <span>${c.distM}m away</span>
        </div>
        <span class="pg-map-pill centre">CENTRE</span>
      </div>`
    )
    .join('');

  return `
    <div class="pg-sheet-modal pg-map-modal">
      <div class="pg-pvp-head">
        <strong>CAMPUS MAP</strong>
        <button type="button" class="fr-cmd-btn pg-tap-target" id="fr-modal-close">CLOSE</button>
      </div>
      <div class="pg-map-svg-wrap">
        <svg viewBox="0 0 100 100" class="pg-map-svg" role="img" aria-label="Campus map showing gyms, centres, and your position">
          <rect x="0" y="0" width="100" height="100" fill="#fef9c3" />
          ${grassSvg}
          ${centresSvg}
          ${gymsSvg}
          ${playerSvg}
        </svg>
      </div>
      <div class="pg-map-legend">
        <span class="pg-map-pill ready">G READY</span>
        <span class="pg-map-pill cooldown">! COOLDOWN</span>
        <span class="pg-map-pill done">✓ DONE</span>
        <span class="pg-map-pill centre">+ CENTRE</span>
        <span class="pg-map-pill you">▲ YOU</span>
      </div>
      <div class="pg-map-list">
        ${gymRows}
        ${centreRows}
      </div>
    </div>
  `;
}

export function helpModalHtml(view: {
  playerName: string;
  eventCode: string | null;
  helpdeskLocation: string;
  online: boolean;
  badgesEarned: number;
  badgesRequired: number;
}): string {
  const codeText = view.eventCode && view.eventCode.trim().length > 0 ? view.eventCode.trim().toUpperCase() : 'Unavailable';
  return `
    <div class="pg-sheet-modal pg-help-modal">
      <div class="pg-pvp-head">
        <strong>HELP</strong>
        <button type="button" class="fr-cmd-btn pg-tap-target" id="fr-modal-close">CLOSE</button>
      </div>
      <div class="pg-help-cards">
        <div class="pg-help-row"><span>TRAINER NAME</span><strong>${escapeHtml(view.playerName)}</strong></div>
        <div class="pg-help-row"><span>YOUR CODE</span><strong class="pg-help-code">${escapeHtml(codeText)}</strong></div>
        <div class="pg-help-row"><span>HELPDESK</span><strong>${escapeHtml(view.helpdeskLocation)}</strong></div>
        <div class="pg-help-row"><span>STATUS</span><strong>${view.online ? 'Online' : 'Offline'} · ${view.badgesEarned}/${view.badgesRequired} badges</strong></div>
      </div>
      <p class="pg-help-note">Keep this code private so only you can recover your save on a new phone.</p>
      <div class="pg-help-actions">
        <button type="button" class="fr-cmd-btn primary pg-tap-target pg-help-stuck-btn" id="pg-help-stuck-btn">My game is stuck</button>
      </div>
    </div>
  `;
}
