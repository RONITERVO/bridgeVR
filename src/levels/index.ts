import { BIOMES, WORLD_ORDER } from './biomes';
import { CAMPAIGN_LEVELS, createCustomLevel } from './catalog';
import type { LevelSpec } from '../core/types';

export { BIOMES, WORLD_ORDER, CAMPAIGN_LEVELS, createCustomLevel };

export function getLevelById(id: string, customLevels: LevelSpec[] = []): LevelSpec {
  const found =
    CAMPAIGN_LEVELS.find((l) => l.id === id) ?? customLevels.find((l) => l.id === id);
  return found ?? CAMPAIGN_LEVELS[0];
}

export function getNextLevel(currentId: string): LevelSpec | null {
  const idx = CAMPAIGN_LEVELS.findIndex((l) => l.id === currentId);
  if (idx < 0 || idx + 1 >= CAMPAIGN_LEVELS.length) return null;
  return CAMPAIGN_LEVELS[idx + 1];
}

export function getLevelsByWorld(world: number): LevelSpec[] {
  return CAMPAIGN_LEVELS.filter((l) => l.world === world);
}
