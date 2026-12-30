import { localStorageAdapter, type StorageAdapter } from './storage/browserStorage.ts';

export type TrainerGender = 'boy' | 'girl';
export type TrainerArchetype = 'ace' | 'trailblazer' | 'ranger' | 'skater' | 'scholar' | 'camper';
export type TopStyleId = 'tshirt' | 'hoodie' | 'jacket' | 'vest';
export type BottomStyleId = 'jeans' | 'shorts' | 'skirt' | 'cargo';
export type HairStyleId = 'spiky' | 'bob' | 'wavy' | 'ponytail';
export type HeadgearId =
  | 'cap'
  | 'beanie'
  | 'beret'
  | 'visor'
  | 'glasses'
  | 'shades'
  | 'headphones'
  | 'bandana'
  | 'scarf'
  | 'backpack'
  | 'halo'
  | 'horns'
  | 'cone'
  | 'tophat'
  | 'banana'
  | 'crown'
  | 'propeller'
  | 'magikarp'
  | 'frog'
  | 'tinfoil'
  | 'none';
export type MiscItemId = HeadgearId;
export type StarterSlug = 'charmander' | 'squirtle' | 'bulbasaur' | 'pikachu';

export interface ColorRamp {
  id: string;
  label: string;
  highlight: string;
  base: string;
  shadow: string;
}

export interface TrainerColorRamps {
  skin: ColorRamp;
  hair: ColorRamp;
  headgear: ColorRamp;
  jacket: ColorRamp;
  pants: ColorRamp;
  backpack: ColorRamp;
}

export interface TrainerProfile {
  hasCompletedOnboarding: boolean;
  name: string;
  title: string;
  gender: TrainerGender;
  archetype: TrainerArchetype;
  topId?: TopStyleId;
  bottomId?: BottomStyleId;
  hairId: HairStyleId;
  headgearId: HeadgearId;
  miscId?: MiscItemId;
  ramps: TrainerColorRamps;
  starterSpecies: StarterSlug;
  trainerIdNo: string;
  createdAt: number;
}

export const TOP_OPTIONS: Array<{ id: TopStyleId; label: string }> = [
  { id: 'tshirt', label: 'T-Shirt' },
  { id: 'hoodie', label: 'Hoodie' },
  { id: 'jacket', label: 'Jacket' },
  { id: 'vest', label: 'Vest' },
];

export const BOTTOM_OPTIONS: Array<{ id: BottomStyleId; label: string }> = [
  { id: 'jeans', label: 'Jeans' },
  { id: 'shorts', label: 'Shorts' },
  { id: 'skirt', label: 'Skirt' },
  { id: 'cargo', label: 'Cargo' },
];

export const HAIR_OPTIONS: Array<{ id: HairStyleId; label: string }> = [
  { id: 'spiky', label: 'Spiky' },
  { id: 'bob', label: 'Side Bob' },
  { id: 'wavy', label: 'Long Wave' },
  { id: 'ponytail', label: 'Ponytail' },
];

export const HEADGEAR_OPTIONS: Array<{ id: HeadgearId; label: string; group: 'std' | 'funny' }> = [
  { id: 'cap', label: 'Cap', group: 'std' },
  { id: 'beanie', label: 'Beanie', group: 'std' },
  { id: 'visor', label: 'Visor', group: 'std' },
  { id: 'bandana', label: 'Bandana', group: 'std' },
  { id: 'glasses', label: 'Glasses', group: 'std' },
  { id: 'shades', label: 'Shades', group: 'std' },
  { id: 'headphones', label: 'Phones', group: 'std' },
  { id: 'scarf', label: 'Scarf', group: 'std' },
  { id: 'backpack', label: 'Backpack', group: 'std' },
  { id: 'crown', label: 'Crown', group: 'std' },
  { id: 'halo', label: 'Halo', group: 'std' },
  { id: 'horns', label: 'Horns', group: 'std' },
  { id: 'none', label: 'None', group: 'std' },
  { id: 'beret', label: 'Safari', group: 'funny' },
  { id: 'cone', label: 'Cone Head', group: 'funny' },
  { id: 'tophat', label: 'Top Hat', group: 'funny' },
  { id: 'banana', label: 'Banana', group: 'funny' },
  { id: 'propeller', label: 'Propeller', group: 'funny' },
  { id: 'magikarp', label: 'Magikarp', group: 'funny' },
  { id: 'frog', label: 'Frog Hat', group: 'funny' },
  { id: 'tinfoil', label: 'Tin Foil', group: 'funny' },
];

export const FIXED_COLOR_HEADGEAR = new Set<HeadgearId>([
  'cone',
  'tophat',
  'banana',
  'propeller',
  'magikarp',
  'frog',
  'tinfoil',
]);

export const SKIN_RAMPS: ColorRamp[] = [
  { id: 'porcelain', label: 'Porcelain', highlight: '#ffe2cc', base: '#fbd2b4', shadow: '#d79e7a' },
  { id: 'warm', label: 'Warm Sand', highlight: '#fbd0a6', base: '#f0b681', shadow: '#c28353' },
  { id: 'tan', label: 'Sunlit Tan', highlight: '#e7ac7a', base: '#d58f57', shadow: '#a46438' },
  { id: 'chestnut', label: 'Chestnut', highlight: '#c48356', base: '#a9673c', shadow: '#7b4523' },
  { id: 'espresso', label: 'Espresso', highlight: '#8e5a3b', base: '#704126', shadow: '#4b2916' },
];

export const HAIR_RAMPS: ColorRamp[] = [
  { id: 'chestnut', label: 'Chestnut', highlight: '#9e663f', base: '#754629', shadow: '#4d2b16' },
  { id: 'onyx', label: 'Onyx', highlight: '#4b5267', base: '#2c3140', shadow: '#181b26' },
  { id: 'amber', label: 'Golden', highlight: '#f5be58', base: '#d99b38', shadow: '#9d6a1a' },
  { id: 'crimson', label: 'Auburn', highlight: '#d9584f', base: '#b33c34', shadow: '#7d221c' },
  { id: 'cobalt', label: 'Cobalt', highlight: '#528fe6', base: '#2d68c4', shadow: '#1b4386' },
  { id: 'silver', label: 'Silver', highlight: '#dde7f2', base: '#b4c2d4', shadow: '#7b8a9e' },
];

export const HEADGEAR_RAMPS: ColorRamp[] = [
  { id: 'crimson', label: 'League Red', highlight: '#ff6961', base: '#e53935', shadow: '#a61c1a' },
  { id: 'cobalt', label: 'Azure Blue', highlight: '#5ea4ff', base: '#2c7be5', shadow: '#184e9e' },
  { id: 'emerald', label: 'Viridian', highlight: '#4dd692', base: '#1fa968', shadow: '#117042' },
  { id: 'violet', label: 'Indigo', highlight: '#a580ff', base: '#7c4dff', shadow: '#4f27b8' },
  { id: 'amber', label: 'Volt Gold', highlight: '#ffd149', base: '#f59e0b', shadow: '#b46904' },
  { id: 'slate', label: 'Charcoal', highlight: '#6b7280', base: '#374151', shadow: '#1f2937' },
];

export const JACKET_RAMPS: ColorRamp[] = [
  { id: 'flame', label: 'Flame Red', highlight: '#ff6f61', base: '#e2463a', shadow: '#9f231b' },
  { id: 'sky', label: 'Sky Blue', highlight: '#5eb0ff', base: '#2589e6', shadow: '#14559c' },
  { id: 'mint', label: 'Forest Green', highlight: '#4fd195', base: '#219b65', shadow: '#11633e' },
  { id: 'plum', label: 'Dusk Violet', highlight: '#a879f5', base: '#8149d6', shadow: '#512496' },
  { id: 'charcoal', label: 'Night Tech', highlight: '#667085', base: '#3d4558', shadow: '#222733' },
  { id: 'sand', label: 'Field Khaki', highlight: '#e5ad6e', base: '#c88a4b', shadow: '#8c5a27' },
];

export const PANTS_RAMPS: ColorRamp[] = [
  { id: 'denim', label: 'Classic Denim', highlight: '#6395e8', base: '#396ec6', shadow: '#214585' },
  { id: 'indigo', label: 'Dark Indigo', highlight: '#4a5c94', base: '#2b3a67', shadow: '#19223f' },
  { id: 'graphite', label: 'Slate Cargo', highlight: '#667085', base: '#434b5c', shadow: '#262b36' },
  { id: 'khaki', label: 'Trail Khaki', highlight: '#bfa476', base: '#9f8358', shadow: '#6b5534' },
  { id: 'crimson', label: 'Track Red', highlight: '#c95668', base: '#9b3545', shadow: '#661d29' },
];

export const BACKPACK_RAMPS: ColorRamp[] = [
  { id: 'gold', label: 'Safari Gold', highlight: '#ffd562', base: '#ebb534', shadow: '#ad7c14' },
  { id: 'coral', label: 'Coral Pack', highlight: '#ff857b', base: '#e35d52', shadow: '#9e332a' },
  { id: 'teal', label: 'Aqua Pack', highlight: '#52d1c4', base: '#26a69a', shadow: '#136e65' },
  { id: 'slate', label: 'Stealth Pack', highlight: '#768091', base: '#4b5563', shadow: '#282f38' },
  { id: 'violet', label: 'Arcane Pack', highlight: '#b08bff', base: '#8b5cf6', shadow: '#5b31ba' },
];

export const ARCHETYPE_PRESETS: Record<
  TrainerArchetype,
  {
    label: string;
    shortLabel: string;
    cardUrl: string;
    defaultTitle: string;
    defaultHeadgear: HeadgearId;
    ramps: Pick<TrainerColorRamps, 'hair' | 'headgear' | 'jacket' | 'pants' | 'backpack'>;
  }
> = {
  ace: {
    label: 'ACE EXPLORER',
    shortLabel: 'ACE',
    cardUrl: '/assets/ui/v2/layers/card_base_ace.png',
    defaultTitle: 'EXPLORER',
    defaultHeadgear: 'cap',
    ramps: {
      hair: HAIR_RAMPS[1],
      headgear: HEADGEAR_RAMPS[0],
      jacket: JACKET_RAMPS[0],
      pants: PANTS_RAMPS[0],
      backpack: BACKPACK_RAMPS[2],
    },
  },
  trailblazer: {
    label: 'TRAILBLAZER',
    shortLabel: 'TRAIL',
    cardUrl: '/assets/ui/v2/layers/card_base_trailblazer.png',
    defaultTitle: 'TRAILBLAZER',
    defaultHeadgear: 'beret',
    ramps: {
      hair: HAIR_RAMPS[0],
      headgear: HEADGEAR_RAMPS[1],
      jacket: JACKET_RAMPS[1],
      pants: PANTS_RAMPS[1],
      backpack: BACKPACK_RAMPS[2],
    },
  },
  ranger: {
    label: 'FIELD RANGER',
    shortLabel: 'RANGER',
    cardUrl: '/assets/ui/v2/layers/card_base_ranger.png',
    defaultTitle: 'RANGER',
    defaultHeadgear: 'visor',
    ramps: {
      hair: HAIR_RAMPS[0],
      headgear: HEADGEAR_RAMPS[2],
      jacket: JACKET_RAMPS[2],
      pants: PANTS_RAMPS[3],
      backpack: BACKPACK_RAMPS[0],
    },
  },
  skater: {
    label: 'STREET SKATER',
    shortLabel: 'SKATER',
    cardUrl: '/assets/ui/v2/layers/card_base_skater.png',
    defaultTitle: 'SKATER',
    defaultHeadgear: 'beanie',
    ramps: {
      hair: HAIR_RAMPS[4],
      headgear: HEADGEAR_RAMPS[3],
      jacket: JACKET_RAMPS[3],
      pants: PANTS_RAMPS[2],
      backpack: BACKPACK_RAMPS[4],
    },
  },
  scholar: {
    label: 'SCHOLAR',
    shortLabel: 'SCHOLAR',
    cardUrl: '/assets/ui/v2/layers/card_base_scholar.png',
    defaultTitle: 'SCHOLAR',
    defaultHeadgear: 'none',
    ramps: {
      hair: HAIR_RAMPS[5],
      headgear: HEADGEAR_RAMPS[5],
      jacket: JACKET_RAMPS[4],
      pants: PANTS_RAMPS[1],
      backpack: BACKPACK_RAMPS[3],
    },
  },
  camper: {
    label: 'CAMPER',
    shortLabel: 'CAMPER',
    cardUrl: '/assets/ui/v2/layers/card_base_camper.png',
    defaultTitle: 'CAMPER',
    defaultHeadgear: 'beret',
    ramps: {
      hair: HAIR_RAMPS[2],
      headgear: HEADGEAR_RAMPS[4],
      jacket: JACKET_RAMPS[5],
      pants: PANTS_RAMPS[3],
      backpack: BACKPACK_RAMPS[0],
    },
  },
};

const STORAGE_KEY = 'pokegrid_trainer_profile_v1';

export function createDefaultProfile(overrides?: Partial<TrainerProfile>): TrainerProfile {
  return {
    hasCompletedOnboarding: false,
    name: 'RED',
    title: 'TRAINER',
    gender: 'boy',
    archetype: 'ace',
    topId: 'jacket',
    bottomId: 'jeans',
    hairId: 'spiky',
    headgearId: 'cap',
    miscId: 'cap',
    ramps: {
      skin: SKIN_RAMPS[0],
      hair: HAIR_RAMPS[1],
      headgear: HEADGEAR_RAMPS[0],
      jacket: JACKET_RAMPS[0],
      pants: PANTS_RAMPS[0],
      backpack: BACKPACK_RAMPS[2],
    },
    starterSpecies: 'charmander',
    trainerIdNo: String(Math.floor(10000 + Math.random() * 89999)),
    createdAt: Date.now(),
    ...overrides,
  };
}

function findNearestRamp(list: ColorRamp[], legacyHex?: string): ColorRamp {
  if (!legacyHex) return list[0];
  const lower = legacyHex.toLowerCase();
  return list.find((r) => r.base.toLowerCase() === lower) ?? list[0];
}

export function loadTrainerProfile(storage: StorageAdapter = localStorageAdapter): TrainerProfile {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultProfile();
    const parsed = JSON.parse(raw) as Partial<TrainerProfile> & {
      bodyStyle?: string;
      skinColor?: string;
      hairColor?: string;
      capColor?: string;
      outfitColor?: string;
      pantsColor?: string;
      bagColor?: string;
    };

    const base = createDefaultProfile();
    const archetype: TrainerArchetype =
      parsed.archetype && parsed.archetype in ARCHETYPE_PRESETS
        ? parsed.archetype
        : parsed.bodyStyle === 'leaf'
          ? 'trailblazer'
          : parsed.bodyStyle === 'ranger'
            ? 'ranger'
            : 'ace';

    const ramps: TrainerColorRamps = parsed.ramps?.skin?.base
      ? parsed.ramps
      : {
          skin: findNearestRamp(SKIN_RAMPS, parsed.skinColor),
          hair: findNearestRamp(HAIR_RAMPS, parsed.hairColor),
          headgear: findNearestRamp(HEADGEAR_RAMPS, parsed.capColor),
          jacket: findNearestRamp(JACKET_RAMPS, parsed.outfitColor),
          pants: findNearestRamp(PANTS_RAMPS, parsed.pantsColor),
          backpack: findNearestRamp(BACKPACK_RAMPS, parsed.bagColor),
        };

    const miscId: MiscItemId = parsed.miscId ?? parsed.headgearId ?? base.headgearId;
    return {
      ...base,
      ...parsed,
      gender: parsed.gender === 'girl' ? 'girl' : 'boy',
      archetype,
      topId: parsed.topId ?? base.topId,
      bottomId: parsed.bottomId ?? (parsed.gender === 'girl' ? 'skirt' : base.bottomId),
      hairId: parsed.hairId ?? base.hairId,
      headgearId: miscId,
      miscId,
      ramps,
    };
  } catch {
    return createDefaultProfile();
  }
}

export function saveTrainerProfile(profile: TrainerProfile, storage: StorageAdapter = localStorageAdapter): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore private-mode / quota errors
  }
}
