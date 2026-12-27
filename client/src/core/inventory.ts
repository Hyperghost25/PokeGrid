import type { FireRedDatabase, ItemRecord } from '../data/fireredTypes.ts';
import type { BagInventory } from './gameState.ts';

export type BagPocket = 'items' | 'balls' | 'key';

export interface BagEntry {
  slug: string;
  name: string;
  count: number;
  desc: string;
  icon: string;
  kind: BagPocket;
}

/** Static pocket registries replacing repeated slug/description branches in the HUD. */
export const POCKET_SLUGS: Record<'items' | 'balls', Array<keyof BagInventory['items'] | keyof BagInventory['capsules']>> = {
  items: ['potion', 'soda_pop', 'full_restore', 'revive'],
  balls: ['poke_ball', 'great_ball', 'ultra_ball', 'master_ball'],
};

export const ITEM_FALLBACK_DESC: Record<string, string> = {
  potion: 'Restores 20 HP to one Pokémon.',
  soda_pop: 'Restores 60 HP to one Pokémon.',
  full_restore: 'Restores full HP and cures any status.',
  revive: 'Revives a fainted Pokémon to half HP.',
};

export const BALL_FALLBACK_DESC = 'A device used for catching wild Pokémon.';
export const KEY_FALLBACK_DESC = 'A handy explorer tool for campus routes.';

function itemInfo(dbItems: Record<string, ItemRecord>, slug: string, fallbackName?: string): { name: string; desc: string; icon: string } {
  const rec = dbItems[slug];
  return {
    name: rec?.name ?? fallbackName ?? slug.replace('_', ' ').toUpperCase(),
    desc: rec?.description || '',
    icon: `/assets/ui/items/${slug}.png`,
  };
}

/** Shared display-name fallback for bag entries and item prompts. */
export function itemDisplayName(db: FireRedDatabase, slug: string | null | undefined, fallback = 'ITEM'): string {
  return slug ? itemInfo(db.items ?? {}, slug).name : fallback;
}

export function getPocketEntries(db: FireRedDatabase, bag: BagInventory, pocket: BagPocket): BagEntry[] {
  const dbItems = db.items ?? {};
  if (pocket === 'items') {
    const orderedSlugs = [...POCKET_SLUGS.items] as string[];
    for (const extraSlug of Object.keys(bag.items)) {
      if (!orderedSlugs.includes(extraSlug) && (bag.items[extraSlug] ?? 0) > 0) {
        orderedSlugs.push(extraSlug);
      }
    }
    return orderedSlugs.map((slug) => {
      const info = itemInfo(dbItems, slug);
      return {
        slug,
        name: info.name,
        count: bag.items[slug] ?? 0,
        desc: info.desc || ITEM_FALLBACK_DESC[slug] || 'A useful item.',
        icon: info.icon,
        kind: 'items',
      };
    });
  }
  if (pocket === 'balls') {
    const orderedSlugs = [...POCKET_SLUGS.balls] as string[];
    for (const extraSlug of Object.keys(bag.capsules)) {
      if (!orderedSlugs.includes(extraSlug) && (bag.capsules[extraSlug] ?? 0) > 0) {
        orderedSlugs.push(extraSlug);
      }
    }
    return orderedSlugs.map((slug) => {
      const info = itemInfo(dbItems, slug);
      return {
        slug,
        name: info.name,
        count: bag.capsules[slug] ?? 0,
        desc: info.desc || BALL_FALLBACK_DESC,
        icon: info.icon,
        kind: 'balls',
      };
    });
  }
  return bag.keyItems.map((slug) => {
    const info = itemInfo(dbItems, slug);
    return {
      slug,
      name: info.name,
      count: 1,
      desc: info.desc || KEY_FALLBACK_DESC,
      icon: dbItems[slug]?.hasIcon ? info.icon : '/assets/ui/items/bag_male.png',
      kind: 'key',
    };
  });
}

export interface MartListing {
  slug: string;
  price: number;
  pocket: 'items' | 'balls';
}

export const POKEMART_STOCK: ReadonlyArray<MartListing> = [
  { slug: 'poke_ball', price: 200, pocket: 'balls' },
  { slug: 'great_ball', price: 600, pocket: 'balls' },
  { slug: 'ultra_ball', price: 1200, pocket: 'balls' },
  { slug: 'potion', price: 300, pocket: 'items' },
  { slug: 'super_potion', price: 700, pocket: 'items' },
  { slug: 'hyper_potion', price: 1200, pocket: 'items' },
  { slug: 'antidote', price: 100, pocket: 'items' },
  { slug: 'paralyze_heal', price: 200, pocket: 'items' },
  { slug: 'awakening', price: 250, pocket: 'items' },
  { slug: 'burn_heal', price: 250, pocket: 'items' },
  { slug: 'ice_heal', price: 250, pocket: 'items' },
  { slug: 'full_heal', price: 600, pocket: 'items' },
  { slug: 'revive', price: 1500, pocket: 'items' },
  { slug: 'repel', price: 350, pocket: 'items' },
  { slug: 'super_repel', price: 500, pocket: 'items' },
  { slug: 'x_attack', price: 500, pocket: 'items' },
  { slug: 'poke_doll', price: 1000, pocket: 'items' },
];
