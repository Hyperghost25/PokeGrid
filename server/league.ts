import type { ServerMessage } from '../shared/protocol.ts';

/**
 * Automated league bracket manager scaffold (Step 1).
 * Full bracket/check-in flow is built in Step 7 (07_league.md).
 */
export class LeagueManager {
  public notImplemented(): ServerMessage {
    return {
      type: 'error',
      code: 'not_implemented',
      message: 'League bracket is not implemented until Step 7.',
    };
  }
}
