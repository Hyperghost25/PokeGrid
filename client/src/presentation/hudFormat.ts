import type { MonInstance } from '../data/fireredTypes.ts';

export function hpPercent(mon: MonInstance): number {
  return Math.max(0, Math.min(100, Math.round((mon.hp / Math.max(1, mon.maxHp)) * 100)));
}

/** Party-card HP color: fainted/low (<=20%) = red, mid (<=50%) = yellow, healthy (>50%) = green. */
export function hpBarClass(mon: MonInstance, pct = hpPercent(mon)): 'red' | 'yellow' | 'green' {
  return mon.hp <= 0 || pct <= 20 ? 'red' : pct <= 50 ? 'yellow' : 'green';
}

export function battleHpBarClass(pct: number): 'red' | 'yellow' | 'green' {
  return pct <= 20 ? 'red' : pct <= 50 ? 'yellow' : 'green';
}

export function partySlotBackground(mon: MonInstance, isLead: boolean): string {
  if (mon.hp <= 0) return '/assets/ui/v2/ui_party_slot_fainted.png';
  return isLead ? '/assets/ui/v2/ui_party_slot_lead.png' : '/assets/ui/v2/ui_party_slot_normal.png';
}

export function iconCadence(mon: MonInstance, pct = hpPercent(mon)): 'still' | 'fast' | 'medium-fast' | 'medium-slow' | 'slow' {
  if (mon.hp <= 0) return 'still';
  if (pct > 50) return 'fast';
  if (pct > 25) return 'medium-fast';
  if (pct > 12) return 'medium-slow';
  return 'slow';
}

export function genderIcon(mon: MonInstance): string {
  return mon.gender === '-' ? '' : mon.gender === 'M' ? '♂' : '♀';
}
