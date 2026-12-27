export const SEM_OPEN_GROUND = 0;
export const SEM_WATER = 1;
export const SEM_TALL_GRASS = 2;
export const SEM_TREE = 3;
export const SEM_ROAD_RESIDENTIAL = 4;
export const SEM_ROAD_MAIN = 5;
export const SEM_BUILDING = 6;
export const SEM_ROAD_PATH = 7;

export type Direction = 'down' | 'up' | 'left' | 'right';

export interface GpsMeta {
  homeLat: number;
  homeLon: number;
  epsgCode: number;
  originEasting: number;
  originNorthing: number;
  minEasting: number;
  maxNorthing: number;
  metersPerTile: number;
  rotationDeg: number;
}

export interface BuildingSpec {
  id: number;
  name: string;
  kind: string;
  row0: number;
  col0: number;
  height: number;
  width: number;
  doorRow: number;
  doorCol: number;
  hasMailbox: boolean;
}

export interface GridPoint {
  row: number;
  col: number;
}

export interface SignSpec extends GridPoint {
  label: string;
}

export interface NpcSpec extends GridPoint {
  id: string;
  name: string;
  sprite: string;
  role: 'trainer' | 'healer' | 'guide';
  dialogue: string;
  defeatedDialogue?: string;
  trainerSlug?: string;
  rewardMoney?: number;
}

export interface WorldData {
  width: number;
  height: number;
  gps: GpsMeta;
  playerStart: [number, number];
  semanticIds: Record<string, number>;
  realMapOverlay?: string | null;
  grid: number[];
  collision: number[];
  buildings: BuildingSpec[];
  trees: GridPoint[];
  fences: GridPoint[];
  signs: SignSpec[];
  npcs?: NpcSpec[];
}
