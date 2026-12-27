import type {
  AbilityRecord,
  AnimSpriteTemplate,
  CompiledBattleAnim,
  FireRedDatabase,
  ItemRecord,
  MoveAnimHint,
  MoveRecord,
  ParticleMeta,
  SpeciesRecord,
  TrainerRecord,
  WildZoneRecord,
} from './fireredTypes.ts';

/** Read-only registry over the static FireRed database; no simulation state or DOM access. */
export class GameDatabase {
  public readonly raw: FireRedDatabase;
  private readonly speciesList: SpeciesRecord[];

  constructor(raw: FireRedDatabase) {
    this.raw = raw;
    this.speciesList = Object.values(raw.species);
  }

  public getSpecies(slug: string): SpeciesRecord | undefined {
    return this.raw.species[slug];
  }

  public getAbility(abilityId: number): AbilityRecord | undefined {
    return this.raw.abilities?.[String(abilityId)];
  }

  public getAllSpecies(): SpeciesRecord[] {
    return this.speciesList;
  }

  public getMove(moveId: number | string): MoveRecord | undefined {
    return this.raw.moves[String(moveId)];
  }

  public getItem(slug: string): ItemRecord | undefined {
    return this.raw.items?.[slug];
  }

  public getTypeName(typeId: number): string {
    return this.raw.types[typeId] ?? 'NORMAL';
  }

  public getTypeChart(): FireRedDatabase['typeChart'] {
    return this.raw.typeChart;
  }

  public getNatureMods(nature: number): [number, number, number, number, number] | undefined {
    return this.raw.natures[nature]?.mods;
  }

  public getStatStageRatio(stage: number): [number, number] {
    return this.raw.statStageRatios[Math.max(0, Math.min(12, stage))] ?? [10, 10];
  }

  public getExpTable(growthRate: number): number[] | undefined {
    return this.raw.experienceTables[growthRate];
  }

  public getBallCatchBonus(ballSlug: string, defaultValue = 10): number {
    return this.raw.ballCatchBonuses[ballSlug] ?? defaultValue;
  }

  public getWildZone(mapId: string): WildZoneRecord | undefined {
    return (
      this.raw.wildZones.find((z) => z.mapId === mapId) ??
      this.raw.wildZones.find((z) => z.mapId === 'MAP_VIRIDIAN_FOREST') ??
      this.raw.wildZones[0]
    );
  }

  public getTrainer(slug: string): TrainerRecord | undefined {
    return this.raw.trainers?.[slug];
  }

  public getSpriteTemplate(name: string): AnimSpriteTemplate | undefined {
    return this.raw.spriteTemplates?.[name];
  }

  public getStatusAnim(status: string): CompiledBattleAnim | undefined {
    return this.raw.statusAnims?.[status];
  }

  public getGeneralAnim(key: string): CompiledBattleAnim | undefined {
    return this.raw.generalAnims?.[key];
  }

  public getMoveAnim(moveId: number): { hint: MoveAnimHint | null; particle: ParticleMeta | null } {
    const hint = this.raw.moveAnims?.[String(moveId)] ?? null;
    if (!hint || hint.tags.length === 0) return { hint, particle: null };
    const tag = hint.tags[0];
    return { hint, particle: this.raw.particles?.[tag] ?? null };
  }
}

/** Pure asset path builders (no DOM/Canvas). */
export function getSpriteUrl(
  speciesSlug: string,
  kind: 'front' | 'back' | 'icon' | 'icon_sheet',
  isShiny = false
): string {
  if (isShiny && (kind === 'front' || kind === 'back')) {
    return `/assets/ui/pokemon/${speciesSlug}_${kind}_shiny.png`;
  }
  return `/assets/ui/pokemon/${speciesSlug}_${kind}.png`;
}
