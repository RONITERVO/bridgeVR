import { describe, expect, it } from 'vitest';
import { addMember, createEmptyBlueprint, ensureNode } from '../../src/core/blueprint';
import { runFemAnalysis } from '../../src/core/fem';
import { CAMPAIGN_LEVELS } from '../../src/levels/catalog';
import { solveLevel } from '../../src/core/solver';

describe('FERS Direct Stiffness Method (FEM) Solver', () => {
  const level1 = CAMPAIGN_LEVELS[0]; // 12m pine valley span

  it('reports empty blueprint accurately without crashing', () => {
    const bp = createEmptyBlueprint(level1);
    const report = runFemAnalysis(bp, level1);
    expect(report.valid).toBe(false);
    expect(report.hasDrivePath).toBe(false);
    expect(report.estimatedPass).toBe(false);
  });

  it('computes symmetric upward reactions and downward sag on a classic triangular truss', () => {
    const bp = createEmptyBlueprint(level1);
    const n1 = ensureNode(bp, 4, 0);
    const n2 = ensureNode(bp, 8, 0);
    const t1 = ensureNode(bp, 2, 2.5);
    const t2 = ensureNode(bp, 6, 2.8);
    const t3 = ensureNode(bp, 10, 2.5);
    addMember(bp, 'a_left', n1.id, 'road');
    addMember(bp, n1.id, n2.id, 'road');
    addMember(bp, n2.id, 'a_right', 'road');
    addMember(bp, 'a_left', t1.id, 'wood');
    addMember(bp, t1.id, n1.id, 'wood');
    addMember(bp, n1.id, t2.id, 'wood');
    addMember(bp, t2.id, n2.id, 'wood');
    addMember(bp, n2.id, t3.id, 'wood');
    addMember(bp, t3.id, 'a_right', 'wood');
    addMember(bp, t1.id, t2.id, 'wood');
    addMember(bp, t2.id, t3.id, 'wood');

    const report = runFemAnalysis(bp, level1);
    expect(report.valid).toBe(true);
    expect(report.stable).toBe(true);
    expect(report.hasDrivePath).toBe(true);
    // Downward sag at interior road joints under load
    expect(report.nodeDisplacements[n1.id].dy).toBeLessThan(0);
    expect(report.nodeDisplacements[n2.id].dy).toBeLessThan(0);
    // Upward vertical reactions at both abutments
    expect(report.reactions['a_left'].ry).toBeGreaterThan(0);
    expect(report.reactions['a_right'].ry).toBeGreaterThan(0);
    // Top chord must be in compression (positive maxCompression)
    const topChord = bp.members.find((m) => m.a === t1.id && m.b === t2.id)!;
    expect(report.memberResults[topChord.id].maxCompression).toBeGreaterThan(1000);
  });

  it('validates that FERS auto-solved bridge passes static & moving-load unity checks', () => {
    const sol = solveLevel(CAMPAIGN_LEVELS[5]); // 20m Ironworks Gorge
    expect(sol.femReport.valid).toBe(true);
    expect(sol.femReport.stable).toBe(true);
    expect(sol.femReport.withinBudget).toBe(true);
    expect(sol.femReport.maxUtilization).toBeLessThan(1.0);
  });
});
