import type { ServerMessage } from '../shared/protocol.ts';

/**
 * Server-authoritative PvP match manager scaffold (Step 1).
 * Full match resolution using client/src/pvp/pvpSession.ts
 * (createPvpSession, resolvePvpTurn, applyPvpForcedSwitch) is built in Step 6 (06_pvp.md).
 */
export class PvpManager {
  public getActiveMatchId(_playerId: string): string | null {
    return null;
  }

  public notImplemented(): ServerMessage {
    return {
      type: 'error',
      code: 'not_implemented',
      message: 'Server PvP matches are not implemented until Step 6.',
    };
  }
}
