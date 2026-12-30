import rawEventConfig from '../../../shared/eventConfig.json' with { type: 'json' };
import type { EventConfig } from '../../../shared/protocol.ts';
import type { BadgeInfo } from './gameState.ts';

export const EVENT_CONFIG: EventConfig = rawEventConfig;

/** Active level cap: levelCaps[min(badges, levelCaps.length - 1)] from shared/eventConfig.json. */
export function getLevelCap(
  badgesOrCount: number | readonly BadgeInfo[],
  levelCaps: readonly number[] = EVENT_CONFIG.levelCaps
): number {
  if (!Array.isArray(levelCaps) || levelCaps.length === 0) return 100;
  const count =
    typeof badgesOrCount === 'number'
      ? badgesOrCount
      : badgesOrCount.filter((b) => b.earned).length;
  const idx = Math.max(0, Math.min(Math.trunc(count), levelCaps.length - 1));
  return levelCaps[idx];
}
