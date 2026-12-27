import type { MoveAnimArchetype, StatusCondition } from '../data/fireredTypes.ts';

export type BattleSide = 'player' | 'enemy';

export type WeatherKind = 'none' | 'rain' | 'sun' | 'sandstorm' | 'hail';

export type BattleVisualEvent =
  | {
      type: 'transition';
      kind: 'wild' | 'trainer';
      terrain: string;
    }
  | {
      type: 'intro';
      isTrainer: boolean;
      terrain: string;
      trainerName?: string;
      trainerClass?: string;
      trainerPic?: string;
      enemySpecies: string;
      enemyName: string;
      enemyLevel: number;
      enemyShiny: boolean;
      enemyHp: number;
      enemyMaxHp: number;
      enemyStatus: StatusCondition;
      playerSpecies: string;
      playerName: string;
      playerLevel: number;
      playerShiny: boolean;
      playerHp: number;
      playerMaxHp: number;
      playerStatus: StatusCondition;
      playerExpPct: number;
    }
  | {
      type: 'message';
      text: string;
      pauseFrames?: number;
    }
  | {
      type: 'cry';
      side: BattleSide;
      species: string;
      mode: 'normal' | 'weak' | 'faint';
    }
  | {
      type: 'ability';
      side: BattleSide;
      monName: string;
      abilityName: string;
    }
  | {
      type: 'moveAnim';
      side: BattleSide;
      moveId: number;
      moveName: string;
      moveType: number;
      archetype: MoveAnimArchetype;
      tags: string[];
      monMove: 'lunge' | 'dip' | 'sway' | 'shake' | 'scale' | null;
      targetSide: boolean;
      se: string | null;
      bgTint: string | null;
      durationFrames: number;
    }
  | {
      type: 'hit';
      side: BattleSide;
      effectiveness: number;
      isCrit: boolean;
      hitNumber: number;
      totalHits: number;
    }
  | {
      type: 'hpDrain';
      side: BattleSide;
      fromHp: number;
      toHp: number;
      maxHp: number;
    }
  | {
      type: 'heal';
      side: BattleSide;
      fromHp: number;
      toHp: number;
      maxHp: number;
    }
  | {
      type: 'statusAnim';
      side: BattleSide;
      status: 'brn' | 'psn' | 'tox' | 'par' | 'slp' | 'frz' | 'confuse';
    }
  | {
      type: 'statAnim';
      side: BattleSide;
      direction: 'up' | 'down';
      sharply: boolean;
    }
  | {
      type: 'weather';
      weather: WeatherKind;
      phase: 'start' | 'tick' | 'end';
    }
  | {
      type: 'substitute';
      side: BattleSide;
      active: boolean;
    }
  | {
      type: 'faint';
      side: BattleSide;
      species: string;
      name: string;
    }
  | {
      type: 'expFill';
      fromPct: number;
      toPct: number;
      leveledTo: number | null;
      learnedMoves: string[];
      evolvedFrom: string | null;
      evolvedTo: string | null;
      newMaxHp?: number;
      newHp?: number;
    }
  | {
      type: 'ballThrow';
      ballSlug: string;
      shakes: number;
      caught: boolean;
      species: string;
      name: string;
    }
  | {
      type: 'switchOut';
      side: BattleSide;
      species: string;
      name: string;
    }
  | {
      type: 'switchIn';
      side: BattleSide;
      species: string;
      name: string;
      level: number;
      isShiny: boolean;
      hp: number;
      maxHp: number;
      status: StatusCondition;
      isTrainerSendOut: boolean;
    };
