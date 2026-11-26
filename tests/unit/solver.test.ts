import { describe, expect, it } from 'vitest';
import { addSegmentedBeam, createEmptyBlueprint } from '../../src/core/blueprint';
import { reinforcePlayerBlueprint, solveLevel } from '../../src/core/solver';
import { decodeLevelFromHash, encodeLevelToHash } from '../../src/core/storage';
import { CAMPAIGN_LEVELS, createCustomLevel } from '../../src/levels/catalog';

describe('Campaign Catalog (50 Levels), Solver & Custom Maps', () => {
  it('contains exactly 50 unique campaign levels across 5 worlds (10 stages each)', () => {
    expect(CAMPAIGN_LEVELS).toHaveLength(50);
    const ids = new Set(CAMPAIGN_LEVELS.map((l) => l.id));
    expect(ids.size).toBe(50);
    for (let w = 1; w <= 5; w++) {
      const stages = CAMPAIGN_LEVELS.filter((l) => l.world === w);
      expect(stages).toHaveLength(10);
    }
  });

  it('Smart Reinforce upgrades or repairs an incomplete player bridge', () => {
    const level = CAMPAIGN_LEVELS[0];
    const bp = createEmptyBlueprint(level);
    addSegmentedBeam(bp, 0, 0, 4, 0, 'road'); // incomplete bridge
    const res = reinforcePlayerBlueprint(bp, level);
    expect(res.blueprint.members.length).toBeGreaterThan(6);
    expect(res.report.hasDrivePath).toBe(true);
  });

  it('solves diverse flagship levels across all 5 worlds within budget', () => {
    const flagshipIds = ['w1-01', 'w1-10', 'w2-04', 'w2-07', 'w3-01', 'w4-02', 'w5-02', 'w5-05', 'w5-10'];
    for (const id of flagshipIds) {
      const level = CAMPAIGN_LEVELS.find((l) => l.id === id)!;
      const sol = solveLevel(level);
      expect(sol.verifiedByPhysics, `Level ${id} should pass physics`).toBe(true);
      expect(sol.simCost, `Level ${id} should be under budget`).toBeLessThanOrEqual(level.budget);
    }
  });

  it('round-trips Custom Sandbox Levels through shareable URL hash codec', () => {
    const custom = createCustomLevel({
      name: 'My Epic Gorge',
      biome: 'red_canyon',
      span: 24,
      budget: 35_000,
      vehicle: 'monster',
      secondVehicle: 'bicycle',
      pierCount: 1,
      hasTowers: true,
      hasBoat: true,
      slopeDiff: 2,
    });
    const hash = encodeLevelToHash(custom);
    const decoded = decodeLevelFromHash(hash);
    expect(decoded).not.toBeNull();
    expect(decoded!.name).toBe('My Epic Gorge');
    expect(decoded!.span).toBe(24);
    expect(decoded!.vehicles).toHaveLength(2);
    expect(decoded!.boats).toHaveLength(1);
  });
});
