import type { EventConfig } from '../../../shared/protocol.ts';

export const INTRO_SEEN_KEY = 'pokegrid-intro-seen';

export const TUTORIAL_STEP = {
  LEGACY_DONE: 0,
  LOOK_AND_STARTER: 1,
  INDOOR_WALK: 2,
  GUARANTEED_CATCH: 3,
  TRAINER_BATTLE: 4,
  RULE_CARD: 5,
  WAITING: 6,
  DONE: 7,
} as const;

export type TutorialStepValue = (typeof TUTORIAL_STEP)[keyof typeof TUTORIAL_STEP];

export type TutorialActionKind =
  | 'pick_starter'
  | 'complete_walk'
  | 'complete_catch'
  | 'complete_trainer'
  | 'agree_safety'
  | 'ack_release';

export const SAFETY_RULES: readonly string[] = [
  'Watch where you walk — never stare at your screen while crossing roads or stairs.',
  'Stay inside the marked campus play area and obey campus staff and traffic.',
  'Never run for encounters or gyms; play at a safe walking pace.',
  'Drink water, play in pairs if you prefer, and find an organiser if you need help.',
];

/** Formats an ISO timestamp (or cutoff string) as local HH:MM (24-hour clock). */
export function formatCutoffHHMM(isoCutoff: string): string {
  const direct = isoCutoff.match(/T(\d{2}:\d{2})/);
  if (direct) return direct[1];
  const ms = Date.parse(isoCutoff);
  if (Number.isFinite(ms)) {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return '14:40';
}

/** Exact Spec 09 rule card wording. */
export function formatRuleCardText(isoCutoff: string): string {
  const hhmm = formatCutoffHHMM(isoCutoff);
  return `Walk to tall grass to catch. Win 4 of 6 gyms before ${hhmm}. Then play in the league.`;
}

/** Starter level & ball count for normal vs late joiners (after event release). */
export function getInitialOnboardingParams(
  lateJoiner: boolean,
  config: Pick<EventConfig, 'starterLevel' | 'startBalls' | 'startPotions' | 'lateStarterLevel' | 'lateStartBalls'>
): { starterLevel: number; startBalls: number; startPotions: number } {
  if (lateJoiner) {
    return {
      starterLevel: config.lateStarterLevel ?? 12,
      startBalls: config.lateStartBalls ?? 20,
      startPotions: config.startPotions ?? 5,
    };
  }
  return {
    starterLevel: config.starterLevel ?? 8,
    startBalls: config.startBalls ?? 15,
    startPotions: config.startPotions ?? 5,
  };
}

/** Fixed Chebyshev box around playerStart for Step 9 manual indoor onboarding. */
export function isInsideTutorialArea(
  row: number,
  col: number,
  playerStart: readonly [number, number],
  radius = 4
): boolean {
  return (
    Math.abs(row - playerStart[0]) <= radius &&
    Math.abs(col - playerStart[1]) <= radius
  );
}

export function needsOnboarding(tutorialStep: number | undefined): boolean {
  return (
    typeof tutorialStep === 'number' &&
    tutorialStep >= TUTORIAL_STEP.LOOK_AND_STARTER &&
    tutorialStep < TUTORIAL_STEP.DONE
  );
}
