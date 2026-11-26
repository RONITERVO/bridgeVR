import { describe, expect, it } from 'vitest';
import { addSegmentedBeam, createEmptyBlueprint } from '../../src/core/blueprint';
import { BridgeSimulation } from '../../src/core/physics';
import { solveLevel } from '../../src/core/solver';
import { CAMPAIGN_LEVELS } from '../../src/levels/catalog';

describe('XPBD Structural Physics & Live Collapse Animation', () => {
  it('dramatically collapses an unbraced bare road under a heavy truck and keeps animating debris & splashes', () => {
    const level = CAMPAIGN_LEVELS[5]; // 20m span
    const bp = createEmptyBlueprint(level);
    // Build a deliberately unbraced flat road deck across 20m with zero truss support!
    addSegmentedBeam(bp, 0, 0, 20, 0, 'road');

    const sim = new BridgeSimulation(level, bp, 'truck');
    sim.keepAnimatingAfterOutcome = true;
    sim.start(false);

    let failedAtStep = -1;
    let maxDebrisCount = 0;
    for (let i = 0; i < 600; i++) {
      sim.step(1 / 60);
      if (sim.status === 'failed' && failedAtStep < 0) failedAtStep = i;
      if (sim.debris.length > maxDebrisCount) maxDebrisCount = sim.debris.length;
    }

    expect(sim.status).toBe('failed');
    expect(sim.brokenCount).toBeGreaterThan(0);
    expect(sim.breaks.length).toBeGreaterThan(0);
    expect(maxDebrisCount).toBeGreaterThan(0);
    // Crucially: verify physics KEPT ANIMATING after failure (not frozen on frame of failure!)
    const posAtEnd = { ...sim.vehicles[0] };
    sim.step(1 / 60);
    expect(sim.time).toBeGreaterThan((failedAtStep + 10) / 60);
    expect(sim.splashes.length).toBeGreaterThan(0);
    expect(Number.isFinite(posAtEnd.y)).toBe(true);
  });

  it('physically smashes obstructing beams when a boat hits a low bridge', () => {
    const boatLevel = CAMPAIGN_LEVELS.find((l) => l.id === 'w2-02')!; // Sailboat Channel
    const bp = createEmptyBlueprint(boatLevel);
    // Deliberately drop a low beam straight through the sailboat's vertical mast zone!
    addSegmentedBeam(bp, 0, 0, 8, -4.5, 'wood');
    addSegmentedBeam(bp, 8, -4.5, 16, 0, 'wood');

    const sim = new BridgeSimulation(boatLevel, bp);
    sim.start(false);
    for (let i = 0; i < 60; i++) sim.step(1 / 60);

    expect(sim.status).toBe('failed');
    expect(sim.boats[0].collided).toBe(true);
    expect(sim.brokenCount).toBeGreaterThan(0);
    expect(sim.debris.length).toBeGreaterThan(0);
  });

  it('supports interactive manual driving throttle and braking across a solved bridge', () => {
    const level = CAMPAIGN_LEVELS[0];
    const sol = solveLevel(level);
    const sim = new BridgeSimulation(level, sol.blueprint);
    sim.start(true); // manual control enabled!

    // Wait 1 second with zero throttle -> vehicle stays parked on left bank
    for (let i = 0; i < 60; i++) sim.step(1 / 60);
    expect(sim.vehicles[0].x).toBeLessThan(0);

    // Hold full throttle -> manually drive all the way to finish!
    sim.manualInput.throttle = 1.0;
    for (let i = 0; i < 600; i++) {
      sim.step(1 / 60);
      if (sim.status === 'won') break;
    }
    expect(sim.status).toBe('won');
    expect(sim.brokenCount).toBe(0);
  });

  it('executes hydraulic drawbridge phase cleanly for ships then crosses vehicle', () => {
    const drawLevel = CAMPAIGN_LEVELS.find((l) => l.id === 'w2-04')!;
    const sol = solveLevel(drawLevel);
    expect(sol.verifiedByPhysics).toBe(true);

    const sim = new BridgeSimulation(drawLevel, sol.blueprint);
    sim.start(false);
    let maxHydraulic = 0;
    for (let i = 0; i < 1200; i++) {
      sim.step(1 / 60);
      if (sim.hydraulicProgress > maxHydraulic) maxHydraulic = sim.hydraulicProgress;
      if (sim.status === 'won' || sim.status === 'failed') break;
    }
    expect(maxHydraulic).toBeGreaterThan(0.95);
    expect(sim.boats[0].passed).toBe(true);
    expect(sim.status).toBe('won');
  });
});
