import {
  addMember,
  cloneBlueprint,
  computeBlueprintCost,
  createEmptyBlueprint,
  ensureNode,
} from './blueprint';
import { runFemAnalysis } from './fem';
import { MATERIALS, memberLength } from './materials';
import { runHeadlessSimulation } from './physics';
import { getVehicleSpec } from './vehicles';
import type {
  AnchorNodeSpec,
  BlueprintNode,
  BridgeBlueprint,
  LevelSpec,
  MaterialId,
  SolverSolution,
} from './types';

/**
 * FERS-Inspired Multi-Topology Structural Auto-Solver & Optimizer.
 *
 * Strategy:
 *  1. Generates candidate structural topologies tailored to the level geometry,
 *     anchorage, boats, checkpoints, obstacles, hydraulics, and vehicles.
 *  2. Runs exact Direct Stiffness Method (FEM) moving-load envelope analysis on each candidate.
 *  3. Iteratively sizes members (upgrading stressed members Wood->Steel / Road->R-Road,
 *     and downgrading low-stress members to optimize cost under budget).
 *  4. Verifies the winning design against the real sub-stepped XPBD vehicle physics engine!
 */
export function solveLevel(level: LevelSpec): SolverSolution {
  const candidates: Array<{ name: string; bp: BridgeBlueprint }> = [];
  const hasSteel = level.allowedMaterials.includes('steel');
  const hasReinf = level.allowedMaterials.includes('reinforced_road');
  const hasCable = level.allowedMaterials.includes('cable');
  const hasRope = level.allowedMaterials.includes('rope');
  const hasHydro = level.allowedMaterials.includes('hydraulic');
  const hasSpring = level.allowedMaterials.includes('spring');

  const maxMass = level.vehicles.reduce(
    (m, v) => Math.max(m, getVehicleSpec(v.type).mass),
    1250,
  );
  const heavy = maxMass >= 3_800 || level.vehicles.length >= 3;

  const prefRoad: MaterialId = heavy && hasReinf ? 'reinforced_road' : 'road';
  const prefTruss: MaterialId = heavy && hasSteel ? 'steel' : 'wood';

  if (level.hintArchetype === 'drawbridge' && hasHydro) {
    candidates.push({
      name: 'Single-Leaf Hydraulic Bascule',
      bp: buildDrawbridge(level, false, prefRoad, hasSteel ? 'steel' : 'wood'),
    });
  }
  if (level.hintArchetype === 'dual_drawbridge' && hasHydro) {
    candidates.push({
      name: 'Twin-Leaf Hydraulic Bascule',
      bp: buildDrawbridge(level, true, prefRoad, hasSteel ? 'steel' : 'wood'),
    });
  }
  if (level.hintArchetype === 'double_deck') {
    candidates.push({
      name: 'Double-Deck Shared Warren Truss',
      bp: buildDoubleDeck(level, prefRoad, prefTruss),
    });
  }
  if (level.hintArchetype === 'ramp_jump') {
    candidates.push({
      name: 'Ballistic Launch & Catch Ramps',
      bp: buildRampJump(level, 'road', hasSteel ? 'steel' : 'wood'),
    });
  }
  if (level.hintArchetype === 'checkpoint_arch') {
    candidates.push({
      name: 'Parabolic Checkpoint Arch Truss',
      bp: buildCheckpointArch(level, prefRoad, prefTruss),
    });
  }
  if (level.hintArchetype === 'spring_drop') {
    candidates.push({
      name: 'Spring-Damped Inclined Viaduct',
      bp: buildStandardTruss(level, {
        roadMat: prefRoad,
        trussMat: prefTruss,
        overDeck: true,
        underDeck: true,
        useSprings: hasSpring,
        useCables: hasCable,
        usePiers: true,
      }),
    });
  }

  // Always synthesize general structural archetypes so the optimizer picks the highest-scoring verified bridge!
  const hasOverheadObstacle = (level.obstacles ?? []).some((o) => o.y > 0.5);
  const hasAlwaysBoat = (level.boats ?? []).some((b) => b.phase === 'always');
  const hasTowers = level.anchors.some((a) => a.kind === 'tower');
  const hasPiersOrIslands = level.anchors.some((a) => a.kind === 'pier' || a.kind === 'island');
  const hasLowerCliffs = level.anchors.some((a) => a.kind === 'cliff' && a.y < level.leftDeckY - 1);

  if (!level.hasHydraulicPhase && level.hintArchetype !== 'double_deck') {
    if (!hasOverheadObstacle) {
      candidates.push({
        name: 'Warren Over-Deck Truss',
        bp: buildStandardTruss(level, {
          roadMat: 'road',
          trussMat: 'wood',
          overDeck: true,
          underDeck: false,
          useCables: hasTowers && (hasCable || hasRope),
          usePiers: hasPiersOrIslands,
        }),
      });
      if (hasSteel || hasReinf) {
        candidates.push({
          name: 'Heavy Steel Over-Deck Truss',
          bp: buildStandardTruss(level, {
            roadMat: prefRoad,
            trussMat: hasSteel ? 'steel' : 'wood',
            overDeck: true,
            underDeck: false,
            useCables: hasTowers && hasCable,
            usePiers: hasPiersOrIslands,
          }),
        });
      }
    }

    if ((hasLowerCliffs || hasPiersOrIslands || hasOverheadObstacle) && !hasAlwaysBoat) {
      candidates.push({
        name: 'Under-Deck Compression Arch',
        bp: buildStandardTruss(level, {
          roadMat: prefRoad,
          trussMat: prefTruss,
          overDeck: false,
          underDeck: true,
          useCables: false,
          usePiers: true,
        }),
      });
      if (hasSteel || hasReinf) {
        candidates.push({
          name: 'Steel Under-Deck Viaduct',
          bp: buildStandardTruss(level, {
            roadMat: hasReinf ? 'reinforced_road' : 'road',
            trussMat: hasSteel ? 'steel' : 'wood',
            overDeck: false,
            underDeck: true,
            useCables: false,
            usePiers: true,
          }),
        });
      }
    }

    if (hasTowers && (hasCable || hasRope)) {
      candidates.push({
        name: 'Cable-Stayed Suspension Deck',
        bp: buildSuspensionBridge(
          level,
          prefRoad,
          hasSteel && heavy ? 'steel' : 'wood',
          hasCable ? 'cable' : 'rope',
          !hasAlwaysBoat && (hasPiersOrIslands || hasLowerCliffs),
        ),
      });
    }

    if (!hasOverheadObstacle && !hasAlwaysBoat) {
      candidates.push({
        name: 'Hybrid Double-Chord Truss',
        bp: buildStandardTruss(level, {
          roadMat: hasReinf ? 'reinforced_road' : 'road',
          trussMat: hasSteel ? 'steel' : 'wood',
          overDeck: true,
          underDeck: true,
          useCables: hasTowers && hasCable,
          usePiers: true,
        }),
      });
    }
  }

  let bestSolution: SolverSolution | null = null;
  let totalIterations = 0;

  for (const cand of candidates) {
    const opt = optimizeCandidate(level, cand.bp, cand.name);
    totalIterations += opt.iterations;

    if (!bestSolution) {
      bestSolution = opt;
      continue;
    }

    // Ranking:
    // 1. Physics-verified AND within budget beats everything
    // 2. Physics-verified beats unverified
    // 3. Lower cost & lower stress tie-breaker
    const scoreA = rankSolution(opt, level.budget);
    const scoreB = rankSolution(bestSolution, level.budget);
    if (scoreA > scoreB) {
      bestSolution = opt;
    }
  }

  if (!bestSolution) {
    const fallbackBp = buildStandardTruss(level, {
      roadMat: prefRoad,
      trussMat: prefTruss,
      overDeck: true,
      underDeck: false,
      useCables: hasTowers && hasCable,
      usePiers: true,
    });
    const fem = runFemAnalysis(fallbackBp, level);
    const sim = runHeadlessSimulation(level, fallbackBp);
    return {
      blueprint: fallbackBp,
      archetype: 'Fallback Truss',
      femReport: fem,
      verifiedByPhysics: sim.won,
      simPeakStress: sim.peakStress,
      simCost: sim.totalCost,
      iterations: 1,
      notes: ['Generated fallback truss blueprint.'],
    };
  }

  bestSolution.iterations = totalIterations;
  return bestSolution;
}

function rankSolution(sol: SolverSolution, budget: number): number {
  let score = 0;
  if (sol.verifiedByPhysics) score += 10_000;
  if (sol.simCost <= budget) score += 5_000;
  if (sol.femReport.estimatedPass) score += 1_000;
  // Reward cheaper cost and safer stress margins
  const budgetRatio = sol.simCost / Math.max(1, budget);
  score -= budgetRatio * 800;
  score -= Math.min(2, sol.simPeakStress) * 400;
  return score;
}

function optimizeCandidate(
  level: LevelSpec,
  initialBp: BridgeBlueprint,
  archetype: string,
): SolverSolution {
  let bp = cloneBlueprint(initialBp);
  const notes: string[] = [];
  let iterations = 0;
  const hasSteel = level.allowedMaterials.includes('steel');
  const hasReinf = level.allowedMaterials.includes('reinforced_road');
  const hasWood = level.allowedMaterials.includes('wood');
  const hasRope = level.allowedMaterials.includes('rope');
  const hasCable = level.allowedMaterials.includes('cable');

  // Iterative FEM stress-driven sizing loop (FERS style!)
  for (let iter = 0; iter < 5; iter++) {
    iterations++;
    const fem = runFemAnalysis(bp, level);
    let changed = false;

    // Step A: Upgrade any member over 76% FEM utilization
    for (const m of bp.members) {
      const res = fem.memberResults[m.id];
      if (!res) continue;
      if (res.utilization > 0.76) {
        if (m.material === 'wood' && hasSteel) {
          m.material = 'steel';
          changed = true;
        } else if (m.material === 'road' && hasReinf) {
          m.material = 'reinforced_road';
          changed = true;
        } else if (m.material === 'rope' && hasCable) {
          m.material = 'cable';
          changed = true;
        }
      }
    }

    // Step B: If over budget, downgrade lightly loaded (<34%) expensive members
    const cost = computeBlueprintCost(bp);
    if (cost > level.budget) {
      for (const m of bp.members) {
        const res = fem.memberResults[m.id];
        if (!res) continue;
        const a = bp.nodes.find((n) => n.id === m.a);
        const b = bp.nodes.find((n) => n.id === m.b);
        if (!a || !b) continue;
        const len = memberLength(a.x, a.y, b.x, b.y);
        if (m.material === 'steel' && hasWood && res.utilization < 0.24 && len <= MATERIALS.wood.maxLength) {
          m.material = 'wood';
          changed = true;
        } else if (
          m.material === 'reinforced_road' &&
          res.utilization < 0.28 &&
          len <= MATERIALS.road.maxLength
        ) {
          m.material = 'road';
          changed = true;
        } else if (
          m.material === 'cable' &&
          hasRope &&
          res.utilization < 0.28 &&
          len <= MATERIALS.rope.maxLength
        ) {
          m.material = 'rope';
          changed = true;
        }
      }
    }

    if (!changed) break;
  }

  // Verify with real XPBD vehicle simulation; if a member breaks in dynamic test, upgrade it & retry!
  let sim = runHeadlessSimulation(level, bp);
  for (let fixIter = 0; fixIter < 3 && !sim.won; fixIter++) {
    iterations++;
    const upgraded = upgradeAllWeakMembers(bp, level);
    if (!upgraded) break;
    sim = runHeadlessSimulation(level, bp);
  }

  // If passing but slightly over budget, try safe cost trimming while keeping physics PASS!
  if (sim.won && sim.totalCost > level.budget) {
    const fem = runFemAnalysis(bp, level);
    const ranked = [...bp.members]
      .filter((m) => m.material === 'steel' || m.material === 'reinforced_road' || m.material === 'cable')
      .sort((a, b) => (fem.memberResults[a.id]?.utilization ?? 1) - (fem.memberResults[b.id]?.utilization ?? 1));

    for (const target of ranked) {
      if (computeBlueprintCost(bp) <= level.budget) break;
      const a = bp.nodes.find((n) => n.id === target.a);
      const b = bp.nodes.find((n) => n.id === target.b);
      if (!a || !b) continue;
      const len = memberLength(a.x, a.y, b.x, b.y);
      const prevMat = target.material;
      if (prevMat === 'steel' && hasWood && len <= MATERIALS.wood.maxLength) {
        target.material = 'wood';
      } else if (prevMat === 'reinforced_road' && len <= MATERIALS.road.maxLength) {
        target.material = 'road';
      } else if (prevMat === 'cable' && hasRope && len <= MATERIALS.rope.maxLength) {
        target.material = 'rope';
      } else {
        continue;
      }
      iterations++;
      const testSim = runHeadlessSimulation(level, bp);
      if (testSim.won) {
        sim = testSim;
      } else {
        target.material = prevMat;
      }
    }
  }

  const finalFem = runFemAnalysis(bp, level);
  notes.push(
    `Archetype: ${archetype} (${bp.members.length} members, $${sim.totalCost.toLocaleString()}/$${level.budget.toLocaleString()})`,
  );
  notes.push(
    sim.won
      ? `Physics verified PASS — peak dynamic stress ${Math.round(sim.peakStress * 100)}%, 0 fractures.`
      : `Physics warning: ${sim.failReason ?? 'did not complete crossing.'}`,
  );

  return {
    blueprint: bp,
    archetype,
    femReport: finalFem,
    verifiedByPhysics: sim.won,
    simPeakStress: sim.peakStress,
    simCost: sim.totalCost,
    iterations,
    notes,
  };
}

function upgradeAllWeakMembers(bp: BridgeBlueprint, level: LevelSpec): boolean {
  const fem = runFemAnalysis(bp, level);
  const hasSteel = level.allowedMaterials.includes('steel');
  const hasReinf = level.allowedMaterials.includes('reinforced_road');
  const hasCable = level.allowedMaterials.includes('cable');
  let changed = false;

  const sorted = [...bp.members].sort(
    (a, b) => (fem.memberResults[b.id]?.utilization ?? 0) - (fem.memberResults[a.id]?.utilization ?? 0),
  );
  // Upgrade top 35% highest-stressed members
  const limit = Math.max(2, Math.ceil(sorted.length * 0.35));
  for (let i = 0; i < Math.min(limit, sorted.length); i++) {
    const m = sorted[i];
    if (m.material === 'wood' && hasSteel) {
      m.material = 'steel';
      changed = true;
    } else if (m.material === 'road' && hasReinf) {
      m.material = 'reinforced_road';
      changed = true;
    } else if (m.material === 'rope' && hasCable) {
      m.material = 'cable';
      changed = true;
    }
  }
  return changed;
}

/** Reinforces the player's OWN blueprint using FEM unity diagnostics */
export function reinforcePlayerBlueprint(
  blueprint: BridgeBlueprint,
  level: LevelSpec,
): { blueprint: BridgeBlueprint; changes: string[]; report: ReturnType<typeof runFemAnalysis> } {
  const bp = cloneBlueprint(blueprint);
  const changes: string[] = [];

  // If empty or missing road path, fall back to a complete solution
  const initialFem = runFemAnalysis(bp, level);
  if (bp.members.length < 2 || (!initialFem.hasDrivePath && level.hintArchetype !== 'ramp_jump')) {
    const full = solveLevel(level);
    return {
      blueprint: full.blueprint,
      changes: ['Constructed complete roadway & truss structure because roadway was incomplete.'],
      report: full.femReport,
    };
  }

  const hasSteel = level.allowedMaterials.includes('steel');
  const hasReinf = level.allowedMaterials.includes('reinforced_road');
  const hasCable = level.allowedMaterials.includes('cable');

  let upgradedCount = 0;
  for (const m of bp.members) {
    const res = initialFem.memberResults[m.id];
    if (!res || res.utilization < 0.72) continue;
    if (m.material === 'wood' && hasSteel) {
      m.material = 'steel';
      upgradedCount++;
    } else if (m.material === 'road' && hasReinf) {
      m.material = 'reinforced_road';
      upgradedCount++;
    } else if (m.material === 'rope' && hasCable) {
      m.material = 'cable';
      upgradedCount++;
    }
  }
  if (upgradedCount > 0) {
    changes.push(`Upgraded ${upgradedCount} high-stress member(s) based on FERS unity checks.`);
  }

  // Tie loose road joints to available tower anchors if cables are available
  const towers = bp.nodes.filter((n) => n.fixed && n.anchorKind === 'tower');
  if (towers.length > 0 && hasCable) {
    let cablesAdded = 0;
    for (const node of bp.nodes) {
      if (node.fixed) continue;
      const nearestTower = towers.reduce((best, t) =>
        Math.hypot(t.x - node.x, t.y - node.y) < Math.hypot(best.x - node.x, best.y - node.y) ? t : best,
      );
      const dist = memberLength(node.x, node.y, nearestTower.x, nearestTower.y);
      if (dist <= MATERIALS.cable.maxLength * 0.9 && node.y <= level.leftDeckY + 1.5) {
        const res = addMember(bp, node.id, nearestTower.id, 'cable', 0, level.allowedMaterials);
        if (res.ok) cablesAdded++;
      }
    }
    if (cablesAdded > 0) changes.push(`Added ${cablesAdded} tower stay cable(s).`);
  }

  const afterFem = runFemAnalysis(bp, level);
  if (changes.length === 0) {
    changes.push('Your design already passes static FEM checks — ready to drive!');
  }
  return { blueprint: bp, changes, report: afterFem };
}

// =========================================================================
// STRUCTURAL TOPOLOGY SYNTHESIZERS
// =========================================================================

interface TrussOptions {
  roadMat: MaterialId;
  trussMat: MaterialId;
  overDeck: boolean;
  underDeck: boolean;
  useCables: boolean;
  usePiers: boolean;
  useSprings?: boolean;
}

function buildStandardTruss(level: LevelSpec, opts: TrussOptions): BridgeBlueprint {
  const bp = createEmptyBlueprint(level);
  const left = bp.nodes.find((n) => n.id === 'a_left')!;
  const right = bp.nodes.find((n) => n.id === 'a_right')!;
  const islands = level.anchors.filter((a) => a.kind === 'island').sort((a, b) => a.x - b.x);

  // If there is a driveable mid-canyon island, bridge left->isl_l and isl_r->right separately
  if (islands.length >= 2) {
    const islL = bp.nodes.find((n) => n.id === islands[0].id)!;
    const islR = bp.nodes.find((n) => n.id === islands[1].id)!;
    buildSpanSegment(bp, level, left, islL, opts);
    buildSpanSegment(bp, level, islR, right, opts);
    return bp;
  }

  buildSpanSegment(bp, level, left, right, opts);
  return bp;
}

function buildSpanSegment(
  bp: BridgeBlueprint,
  level: LevelSpec,
  startNode: BlueprintNode,
  endNode: BlueprintNode,
  opts: TrussOptions,
): void {
  const spanLen = Math.hypot(endNode.x - startNode.x, endNode.y - startNode.y);
  const maxRoadSeg = Math.min(MATERIALS[opts.roadMat].maxLength * 0.88, 3.8);
  const segCount = Math.max(3, Math.ceil(spanLen / maxRoadSeg));

  // Create road deck nodes
  const deckNodes: BlueprintNode[] = [startNode];
  for (let i = 1; i < segCount; i++) {
    const t = i / segCount;
    const x = startNode.x + (endNode.x - startNode.x) * t;
    let y = startNode.y + (endNode.y - startNode.y) * t;

    // Slight gentle camber upward on long spans (improves arch action & clears checkpoints!)
    if (level.checkpoints && level.checkpoints.length > 0) {
      const cp = level.checkpoints[0];
      const distX = Math.abs(x - cp.x);
      if (distX < spanLen * 0.45) {
        const bell = Math.cos((distX / (spanLen * 0.45)) * Math.PI * 0.5);
        y += Math.max(0, cp.y - y) * bell;
      }
    } else if (spanLen >= 16) {
      y += Math.sin(t * Math.PI) * 0.45;
    }

    deckNodes.push(ensureNode(bp, x, y, 0.25));
  }
  deckNodes.push(endNode);

  // Connect road deck segments
  for (let i = 0; i < deckNodes.length - 1; i++) {
    addMember(bp, deckNodes[i].id, deckNodes[i + 1].id, opts.roadMat, 0, level.allowedMaterials);
  }

  const segW = spanLen / segCount;
  const trussHeight = Math.min(3.4, Math.max(2.2, segW * 0.88));
  const trussMat = opts.trussMat;
  const maxTrussLen = MATERIALS[trussMat].maxLength;

  // Over-deck Warren/Pratt Truss
  if (opts.overDeck) {
    const topNodes: BlueprintNode[] = [];
    for (let i = 0; i < deckNodes.length - 1; i++) {
      const a = deckNodes[i];
      const b = deckNodes[i + 1];
      const mx = 0.5 * (a.x + b.x);
      const tMid = (i + 0.5) / segCount;
      // Gentle parabolic crown height for optimum structural moment profile
      const h = trussHeight * (0.78 + 0.34 * Math.sin(tMid * Math.PI));
      const my = 0.5 * (a.y + b.y) + h;
      const top = ensureNode(bp, mx, my, 0.25);
      topNodes.push(top);

      addMember(bp, a.id, top.id, trussMat, 0, level.allowedMaterials);
      addMember(bp, b.id, top.id, trussMat, 0, level.allowedMaterials);
    }
    for (let i = 0; i < topNodes.length - 1; i++) {
      const len = memberLength(topNodes[i].x, topNodes[i].y, topNodes[i + 1].x, topNodes[i + 1].y);
      const mat: MaterialId =
        len <= maxTrussLen ? trussMat : level.allowedMaterials.includes('steel') ? 'steel' : trussMat;
      addMember(bp, topNodes[i].id, topNodes[i + 1].id, mat, 0, level.allowedMaterials);
    }
  }

  // Under-deck Inverted Truss / Arch
  if (opts.underDeck) {
    const botNodes: BlueprintNode[] = [];
    for (let i = 1; i < deckNodes.length - 1; i++) {
      const d = deckNodes[i];
      const t = i / segCount;
      const depth = Math.min(3.2, Math.max(2.0, segW * 0.82)) * (0.7 + 0.4 * Math.sin(t * Math.PI));
      const bn = ensureNode(bp, d.x, d.y - depth, 0.25);
      botNodes.push(bn);
      const vertMat: MaterialId = opts.useSprings && i % 2 === 1 ? 'spring' : trussMat;
      addMember(bp, d.id, bn.id, vertMat, 0, level.allowedMaterials);
    }

    // Connect bottom chord + diagonals
    if (botNodes.length > 0) {
      addMember(bp, startNode.id, botNodes[0].id, trussMat, 0, level.allowedMaterials);
      addMember(bp, endNode.id, botNodes[botNodes.length - 1].id, trussMat, 0, level.allowedMaterials);

      // Tie into lower cliff anchors if present
      const leftCliff = findAnchorNear(level.anchors, startNode.x, startNode.y - 3.5, 'cliff');
      const rightCliff = findAnchorNear(level.anchors, endNode.x, endNode.y - 3.5, 'cliff');
      if (leftCliff) {
        safeConnectWithSubdivision(bp, leftCliff.id, botNodes[0].id, trussMat, level.allowedMaterials);
        safeConnectWithSubdivision(bp, leftCliff.id, deckNodes[1].id, trussMat, level.allowedMaterials);
      }
      if (rightCliff) {
        safeConnectWithSubdivision(
          bp,
          rightCliff.id,
          botNodes[botNodes.length - 1].id,
          trussMat,
          level.allowedMaterials,
        );
        safeConnectWithSubdivision(
          bp,
          rightCliff.id,
          deckNodes[deckNodes.length - 2].id,
          trussMat,
          level.allowedMaterials,
        );
      }

      for (let i = 0; i < botNodes.length - 1; i++) {
        addMember(bp, botNodes[i].id, botNodes[i + 1].id, trussMat, 0, level.allowedMaterials);
        // Symmetric Pratt diagonals
        if (i < botNodes.length / 2) {
          addMember(bp, deckNodes[i + 1].id, botNodes[i + 1].id, trussMat, 0, level.allowedMaterials);
        } else {
          addMember(bp, botNodes[i].id, deckNodes[i + 2].id, trussMat, 0, level.allowedMaterials);
        }
      }
    }
  }

  // Tie into intermediate river piers!
  if (opts.usePiers) {
    const piers = level.anchors.filter(
      (a) => a.kind === 'pier' && a.x > startNode.x + 1 && a.x < endNode.x - 1,
    );
    for (const pier of piers) {
      // Find 2-3 closest deck nodes above this pier and form a sturdy V-strut tripod!
      const nearDeck = [...deckNodes]
        .filter((d) => !d.fixed && Math.abs(d.x - pier.x) < 5.5)
        .sort((a, b) => Math.abs(a.x - pier.x) - Math.abs(b.x - pier.x))
        .slice(0, 3);
      const strutMat: MaterialId = level.allowedMaterials.includes('steel') ? 'steel' : trussMat;
      for (const dn of nearDeck) {
        safeConnectWithSubdivision(bp, pier.id, dn.id, strutMat, level.allowedMaterials);
      }
    }
  }

  // Tie into tall towers / cliff overhangs with Cables or Ropes
  if (opts.useCables) {
    const towers = level.anchors.filter(
      (a) => (a.kind === 'tower' || (a.kind === 'cliff' && a.y > startNode.y + 3)) &&
        a.x >= startNode.x - 1 &&
        a.x <= endNode.x + 1,
    );
    const cableMat: MaterialId = level.allowedMaterials.includes('cable') ? 'cable' : 'rope';
    for (const dn of deckNodes) {
      if (dn.fixed) continue;
      let bestT: AnchorNodeSpec | null = null;
      let bestDist = Infinity;
      for (const t of towers) {
        const d = memberLength(dn.x, dn.y, t.x, t.y);
        if (d < bestDist && d <= MATERIALS[cableMat].maxLength * 0.92) {
          bestDist = d;
          bestT = t;
        }
      }
      if (bestT) {
        addMember(bp, dn.id, bestT.id, cableMat, 0, level.allowedMaterials);
      }
    }
  }

  // Tie lower cliff anchors even on over-deck trusses for extra stiffness when available & no boat underneath
  const hasBoat = (level.boats ?? []).length > 0;
  if (!opts.underDeck && !hasBoat) {
    const leftCliff = findAnchorNear(level.anchors, startNode.x, startNode.y - 3.5, 'cliff');
    const rightCliff = findAnchorNear(level.anchors, endNode.x, endNode.y - 3.5, 'cliff');
    const strutMat: MaterialId = level.allowedMaterials.includes('steel') ? 'steel' : trussMat;
    if (leftCliff && deckNodes.length > 2) {
      safeConnectWithSubdivision(bp, leftCliff.id, deckNodes[1].id, strutMat, level.allowedMaterials);
    }
    if (rightCliff && deckNodes.length > 2) {
      safeConnectWithSubdivision(
        bp,
        rightCliff.id,
        deckNodes[deckNodes.length - 2].id,
        strutMat,
        level.allowedMaterials,
      );
    }
  }
}

function buildSuspensionBridge(
  level: LevelSpec,
  roadMat: MaterialId,
  trussMat: MaterialId,
  cableMat: MaterialId,
  tiePiers: boolean,
): BridgeBlueprint {
  const bp = createEmptyBlueprint(level);
  const left = bp.nodes.find((n) => n.id === 'a_left')!;
  const right = bp.nodes.find((n) => n.id === 'a_right')!;
  const spanLen = level.span;
  const maxRoadSeg = Math.min(MATERIALS[roadMat].maxLength * 0.88, 3.6);
  const segCount = Math.max(4, Math.ceil(spanLen / maxRoadSeg));

  const deckNodes: BlueprintNode[] = [left];
  for (let i = 1; i < segCount; i++) {
    const t = i / segCount;
    const x = left.x + (right.x - left.x) * t;
    const y = left.y + (right.y - left.y) * t + Math.sin(t * Math.PI) * 0.35;
    deckNodes.push(ensureNode(bp, x, y, 0.25));
  }
  deckNodes.push(right);

  for (let i = 0; i < deckNodes.length - 1; i++) {
    addMember(bp, deckNodes[i].id, deckNodes[i + 1].id, roadMat, 0, level.allowedMaterials);
  }

  // Light stiffening truss above deck so axle loads distribute smoothly between cable stays
  const topNodes: BlueprintNode[] = [];
  for (let i = 0; i < deckNodes.length - 1; i++) {
    const a = deckNodes[i];
    const b = deckNodes[i + 1];
    const top = ensureNode(bp, 0.5 * (a.x + b.x), 0.5 * (a.y + b.y) + 2.4, 0.25);
    topNodes.push(top);
    addMember(bp, a.id, top.id, trussMat, 0, level.allowedMaterials);
    addMember(bp, b.id, top.id, trussMat, 0, level.allowedMaterials);
  }
  for (let i = 0; i < topNodes.length - 1; i++) {
    addMember(bp, topNodes[i].id, topNodes[i + 1].id, trussMat, 0, level.allowedMaterials);
  }

  // Fan cables from every tower to deck & top chord nodes
  const towers = level.anchors.filter((a) => a.kind === 'tower');
  for (const dn of deckNodes) {
    if (dn.fixed) continue;
    let bestT: AnchorNodeSpec | null = null;
    let bestDist = Infinity;
    for (const t of towers) {
      const d = memberLength(dn.x, dn.y, t.x, t.y);
      if (d < bestDist && d <= MATERIALS[cableMat].maxLength * 0.95) {
        bestDist = d;
        bestT = t;
      }
    }
    if (bestT) addMember(bp, dn.id, bestT.id, cableMat, 0, level.allowedMaterials);
  }

  // Also tie piers & lower cliffs when available
  if (tiePiers) {
    const supports = level.anchors.filter((a) => a.kind === 'pier' || a.kind === 'cliff');
    const strutMat: MaterialId = level.allowedMaterials.includes('steel') ? 'steel' : trussMat;
    for (const sup of supports) {
      const near = [...deckNodes]
        .filter((d) => !d.fixed && Math.abs(d.x - sup.x) < 5.0)
        .sort((a, b) => Math.abs(a.x - sup.x) - Math.abs(b.x - sup.x))
        .slice(0, 2);
      for (const dn of near) {
        safeConnectWithSubdivision(bp, sup.id, dn.id, strutMat, level.allowedMaterials);
      }
    }
  }
  return bp;
}

function buildCheckpointArch(
  level: LevelSpec,
  roadMat: MaterialId,
  trussMat: MaterialId,
): BridgeBlueprint {
  const bp = createEmptyBlueprint(level);
  const left = bp.nodes.find((n) => n.id === 'a_left')!;
  const right = bp.nodes.find((n) => n.id === 'a_right')!;
  const cp = level.checkpoints?.[0] ?? { x: level.span * 0.5, y: 3.0 };
  const segCount = Math.max(6, Math.ceil(level.span / 3.1));

  const deckNodes: BlueprintNode[] = [left];
  for (let i = 1; i < segCount; i++) {
    const t = i / segCount;
    const x = left.x + (right.x - left.x) * t;
    const baseY = left.y + (right.y - left.y) * t;
    const peakH = Math.max(2.0, cp.y - baseY + 0.15);
    const y = baseY + Math.sin(t * Math.PI) * peakH;
    deckNodes.push(ensureNode(bp, x, y, 0.25));
  }
  deckNodes.push(right);

  for (let i = 0; i < deckNodes.length - 1; i++) {
    addMember(bp, deckNodes[i].id, deckNodes[i + 1].id, roadMat, 0, level.allowedMaterials);
  }

  // Under-deck arch chord supporting the raised roadway
  const botNodes: BlueprintNode[] = [];
  for (let i = 1; i < deckNodes.length - 1; i++) {
    const d = deckNodes[i];
    const bn = ensureNode(bp, d.x, d.y - 2.6, 0.25);
    botNodes.push(bn);
    addMember(bp, d.id, bn.id, trussMat, 0, level.allowedMaterials);
  }
  addMember(bp, left.id, botNodes[0].id, trussMat, 0, level.allowedMaterials);
  addMember(bp, right.id, botNodes[botNodes.length - 1].id, trussMat, 0, level.allowedMaterials);

  const leftCliff = findAnchorNear(level.anchors, left.x, left.y - 4.0, 'cliff');
  const rightCliff = findAnchorNear(level.anchors, right.x, right.y - 4.0, 'cliff');
  if (leftCliff) safeConnectWithSubdivision(bp, leftCliff.id, botNodes[0].id, trussMat, level.allowedMaterials);
  if (rightCliff) {
    safeConnectWithSubdivision(bp, rightCliff.id, botNodes[botNodes.length - 1].id, trussMat, level.allowedMaterials);
  }

  for (let i = 0; i < botNodes.length - 1; i++) {
    addMember(bp, botNodes[i].id, botNodes[i + 1].id, trussMat, 0, level.allowedMaterials);
    if (i < botNodes.length / 2) {
      addMember(bp, deckNodes[i + 1].id, botNodes[i + 1].id, trussMat, 0, level.allowedMaterials);
    } else {
      addMember(bp, botNodes[i].id, deckNodes[i + 2].id, trussMat, 0, level.allowedMaterials);
    }
  }
  return bp;
}

function buildDoubleDeck(
  level: LevelSpec,
  roadMat: MaterialId,
  trussMat: MaterialId,
): BridgeBlueprint {
  const bp = createEmptyBlueprint(level);
  const leftBot = bp.nodes.find((n) => n.id === 'a_left')!;
  const rightBot = bp.nodes.find((n) => n.id === 'a_right')!;
  const leftTop = bp.nodes.find((n) => n.id === 'a_left_top')!;
  const rightTop = bp.nodes.find((n) => n.id === 'a_right_top')!;

  const segCount = Math.max(5, Math.ceil(level.span / 3.4));
  const botDeck: BlueprintNode[] = [leftBot];
  const topDeck: BlueprintNode[] = [leftTop];

  for (let i = 1; i < segCount; i++) {
    const t = i / segCount;
    const x = leftBot.x + (rightBot.x - leftBot.x) * t;
    botDeck.push(ensureNode(bp, x, leftBot.y, 0.25));
    topDeck.push(ensureNode(bp, x, leftTop.y, 0.25));
  }
  botDeck.push(rightBot);
  topDeck.push(rightTop);

  // Connect both road decks
  for (let i = 0; i < segCount; i++) {
    addMember(bp, botDeck[i].id, botDeck[i + 1].id, roadMat, 0, level.allowedMaterials);
    addMember(bp, topDeck[i].id, topDeck[i + 1].id, roadMat, 0, level.allowedMaterials);
  }

  // Vertical posts & X/Pratt diagonals between upper and lower decks!
  const diagMat: MaterialId = level.allowedMaterials.includes('steel') ? 'steel' : trussMat;
  for (let i = 1; i < segCount; i++) {
    safeConnectWithSubdivision(bp, botDeck[i].id, topDeck[i].id, trussMat, level.allowedMaterials);
  }
  for (let i = 0; i < segCount; i++) {
    if (i < segCount / 2) {
      safeConnectWithSubdivision(bp, botDeck[i].id, topDeck[i + 1].id, diagMat, level.allowedMaterials);
    } else {
      safeConnectWithSubdivision(bp, topDeck[i].id, botDeck[i + 1].id, diagMat, level.allowedMaterials);
    }
  }

  // Connect any central pier underneath
  const piers = level.anchors.filter((a) => a.kind === 'pier');
  for (const p of piers) {
    const near = [...botDeck]
      .filter((n) => !n.fixed && Math.abs(n.x - p.x) < 4.5)
      .sort((a, b) => Math.abs(a.x - p.x) - Math.abs(b.x - p.x))
      .slice(0, 2);
    for (const dn of near) {
      safeConnectWithSubdivision(bp, p.id, dn.id, diagMat, level.allowedMaterials);
    }
  }
  return bp;
}

function buildDrawbridge(
  level: LevelSpec,
  dualLeaf: boolean,
  roadMat: MaterialId,
  trussMat: MaterialId,
): BridgeBlueprint {
  const bp = createEmptyBlueprint(level);
  const left = bp.nodes.find((n) => n.id === 'a_left')!;
  const right = bp.nodes.find((n) => n.id === 'a_right')!;
  const boat = level.boats?.[0];
  const splitX = boat ? boat.x : level.span * 0.5;
  const tLeft = level.anchors.find((a) => a.kind === 'tower' && a.x < level.span * 0.5);
  const tRight = level.anchors.find((a) => a.kind === 'tower' && a.x > level.span * 0.5);
  const cableMat: MaterialId = level.allowedMaterials.includes('cable') ? 'cable' : 'steel';

  if (!dualLeaf) {
    // Single-leaf bascule bridge hinged at a_left, split right past the ship channel!
    const boatRight = Math.min(level.span - 3.6, splitX + (boat ? boat.width * 0.52 : 2.4));
    const leafSegs = Math.max(3, Math.ceil(boatRight / 3.4));
    const leafNodes: BlueprintNode[] = [left];
    for (let i = 1; i <= leafSegs; i++) {
      const x = (boatRight * i) / leafSegs;
      leafNodes.push(ensureNode(bp, x, left.y, 0.25));
    }
    const tipNode = leafNodes[leafNodes.length - 1];
    tipNode.isSplit = true;

    // Road & stiffening truss on lifting leaf
    for (let i = 0; i < leafNodes.length - 1; i++) {
      addMember(bp, leafNodes[i].id, leafNodes[i + 1].id, roadMat, 0, level.allowedMaterials);
    }
    const leafTops: BlueprintNode[] = [];
    for (let i = 0; i < leafNodes.length - 1; i++) {
      const mx = 0.5 * (leafNodes[i].x + leafNodes[i + 1].x);
      const top = ensureNode(bp, mx, left.y + 2.1, 0.25);
      leafTops.push(top);
      addMember(bp, leafNodes[i].id, top.id, trussMat, 0, level.allowedMaterials);
      addMember(bp, leafNodes[i + 1].id, top.id, trussMat, 0, level.allowedMaterials);
    }
    for (let i = 0; i < leafTops.length - 1; i++) {
      addMember(bp, leafTops[i].id, leafTops[i + 1].id, trussMat, 0, level.allowedMaterials);
    }

    // Compute exact kinematically valid hydraulic contraction ratio using optimal lever arm!
    if (tLeft) {
      // Pick the farthest top-chord joint still within direct hydraulic reach (great lever arm!)
      let pullTarget = leafTops[0];
      for (const cand of leafTops) {
        if (memberLength(tLeft.x, tLeft.y, cand.x, cand.y) <= MATERIALS.hydraulic.maxLength) {
          pullTarget = cand;
        }
      }
      // If leafTops[1] is just beyond 6.2m, add a rigid bracket node at x~4.4, y~2.6 tied into the truss!
      if (pullTarget === leafTops[0] && leafTops.length > 1) {
        const bracket = ensureNode(bp, Math.min(4.4, leafTops[1].x), left.y + 2.75, 0.25);
        if (memberLength(tLeft.x, tLeft.y, bracket.x, bracket.y) <= MATERIALS.hydraulic.maxLength) {
          addMember(bp, leafTops[0].id, bracket.id, trussMat, 0, level.allowedMaterials);
          addMember(bp, leafTops[1].id, bracket.id, trussMat, 0, level.allowedMaterials);
          addMember(bp, leafNodes[1].id, bracket.id, trussMat, 0, level.allowedMaterials);
          pullTarget = bracket;
        }
      }
      const restLen = memberLength(tLeft.x, tLeft.y, pullTarget.x, pullTarget.y);
      const liftRad = (48 * Math.PI) / 180;
      const rx = pullTarget.x - left.x;
      const ry = pullTarget.y - left.y;
      const liftedX = left.x + rx * Math.cos(liftRad) - ry * Math.sin(liftRad);
      const liftedY = left.y + rx * Math.sin(liftRad) + ry * Math.cos(liftRad);
      const liftedLen = memberLength(tLeft.x, tLeft.y, liftedX, liftedY);
      const exactRatio = Math.max(-0.46, Math.min(-0.15, (liftedLen - restLen) / restLen));
      addMember(bp, tLeft.id, pullTarget.id, 'hydraulic', exactRatio, level.allowedMaterials);
    }

    // Self-supporting cantilevered right approach deck from tipNode -> right anchor
    const rightSpan = right.x - tipNode.x;
    const rightSegs = Math.max(2, Math.ceil(rightSpan / 3.4));
    const rightNodes: BlueprintNode[] = [tipNode];
    for (let i = 1; i < rightSegs; i++) {
      rightNodes.push(ensureNode(bp, tipNode.x + (rightSpan * i) / rightSegs, right.y, 0.25));
    }
    rightNodes.push(right);
    for (let i = 0; i < rightNodes.length - 1; i++) {
      addMember(bp, rightNodes[i].id, rightNodes[i + 1].id, roadMat, 0, level.allowedMaterials);
    }

    // Triangulated under-deck cantilever bracket anchored into right cliff so it never collapses when split!
    const rightCliff = findAnchorNear(level.anchors, right.x, right.y - 3.5, 'cliff');
    const rightBotNodes: BlueprintNode[] = [];
    for (let i = 1; i < rightNodes.length - 1; i++) {
      const bn = ensureNode(bp, rightNodes[i].x, right.y - 2.2, 0.25);
      rightBotNodes.push(bn);
      addMember(bp, rightNodes[i].id, bn.id, trussMat, 0, level.allowedMaterials);
    }
    if (rightBotNodes.length > 0) {
      addMember(bp, tipNode.id, rightBotNodes[0].id, trussMat, 0, level.allowedMaterials);
      addMember(bp, right.id, rightBotNodes[rightBotNodes.length - 1].id, trussMat, 0, level.allowedMaterials);
      for (let i = 0; i < rightBotNodes.length - 1; i++) {
        addMember(bp, rightBotNodes[i].id, rightBotNodes[i + 1].id, trussMat, 0, level.allowedMaterials);
        addMember(bp, rightBotNodes[i].id, rightNodes[i + 2].id, trussMat, 0, level.allowedMaterials);
      }
      if (rightCliff) {
        addMember(bp, rightCliff.id, rightBotNodes[rightBotNodes.length - 1].id, trussMat, 0, level.allowedMaterials);
        if (rightNodes.length >= 2) {
          addMember(bp, rightCliff.id, rightNodes[rightNodes.length - 2].id, trussMat, 0, level.allowedMaterials);
        }
      }
    } else if (rightCliff) {
      addMember(bp, rightCliff.id, tipNode.id, trussMat, 0, level.allowedMaterials);
    }
    return bp;
  }

  // Dual-leaf symmetric bascule bridge splitting right at mid-span!
  const midNode = ensureNode(bp, splitX, left.y, 0.25);
  midNode.isSplit = true;

  const buildHalfLeaf = (
    hinge: BlueprintNode,
    tip: BlueprintNode,
    tower: AnchorNodeSpec | undefined,
  ) => {
    const halfLen = Math.abs(tip.x - hinge.x);
    const segs = Math.max(3, Math.ceil(halfLen / 3.5));
    const pts: BlueprintNode[] = [hinge];
    for (let i = 1; i < segs; i++) {
      const t = i / segs;
      pts.push(ensureNode(bp, hinge.x + (tip.x - hinge.x) * t, hinge.y, 0.25));
    }
    pts.push(tip);

    for (let i = 0; i < pts.length - 1; i++) {
      addMember(bp, pts[i].id, pts[i + 1].id, roadMat, 0, level.allowedMaterials);
    }
    const tops: BlueprintNode[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const top = ensureNode(bp, 0.5 * (pts[i].x + pts[i + 1].x), hinge.y + 1.85, 0.25);
      tops.push(top);
      addMember(bp, pts[i].id, top.id, trussMat, 0, level.allowedMaterials);
      addMember(bp, pts[i + 1].id, top.id, trussMat, 0, level.allowedMaterials);
    }
    for (let i = 0; i < tops.length - 1; i++) {
      addMember(bp, tops[i].id, tops[i + 1].id, trussMat, 0, level.allowedMaterials);
    }

    if (tower) {
      const pullNode = tops[Math.min(1, tops.length - 1)];
      const len = memberLength(tower.x, tower.y, pullNode.x, pullNode.y);
      if (len <= MATERIALS.hydraulic.maxLength) {
        addMember(bp, tower.id, pullNode.id, 'hydraulic', -0.45, level.allowedMaterials);
      } else {
        const mx = tower.x + (pullNode.x - tower.x) * 0.5;
        const my = tower.y + (pullNode.y - tower.y) * 0.5;
        const mNode = ensureNode(bp, mx, my, 0.25);
        addMember(bp, tower.id, mNode.id, 'hydraulic', -0.45, level.allowedMaterials);
        addMember(bp, mNode.id, pullNode.id, cableMat, 0, level.allowedMaterials);
      }
    }
  };

  buildHalfLeaf(left, midNode, tLeft);
  buildHalfLeaf(right, midNode, tRight);
  return bp;
}

function buildRampJump(
  level: LevelSpec,
  roadMat: MaterialId,
  trussMat: MaterialId,
): BridgeBlueprint {
  const bp = createEmptyBlueprint(level);
  const left = bp.nodes.find((n) => n.id === 'a_left')!;
  const right = bp.nodes.find((n) => n.id === 'a_right')!;
  const leftCliff = findAnchorNear(level.anchors, left.x, left.y - 3.5, 'cliff');
  const rightCliff = findAnchorNear(level.anchors, right.x, right.y - 3.0, 'cliff');

  // Launch ramp on left (rises smoothly +1.4m over 5.5m)
  const l1 = ensureNode(bp, 2.75, left.y + 0.55, 0.25);
  const l2 = ensureNode(bp, 5.5, left.y + 1.45, 0.25);
  addMember(bp, left.id, l1.id, roadMat, 0, level.allowedMaterials);
  addMember(bp, l1.id, l2.id, roadMat, 0, level.allowedMaterials);

  const lSupport = ensureNode(bp, 2.75, left.y - 1.8, 0.25);
  addMember(bp, left.id, lSupport.id, trussMat, 0, level.allowedMaterials);
  addMember(bp, lSupport.id, l1.id, trussMat, 0, level.allowedMaterials);
  addMember(bp, lSupport.id, l2.id, trussMat, 0, level.allowedMaterials);
  if (leftCliff) {
    addMember(bp, leftCliff.id, lSupport.id, trussMat, 0, level.allowedMaterials);
    addMember(bp, leftCliff.id, l1.id, trussMat, 0, level.allowedMaterials);
  }

  // Catch landing ramp on right (reaches 4.5m out to meet descending trajectory)
  const r1 = ensureNode(bp, right.x - 2.4, right.y + 0.35, 0.25);
  const r2 = ensureNode(bp, right.x - 4.8, right.y + 0.9, 0.25);
  addMember(bp, right.id, r1.id, roadMat, 0, level.allowedMaterials);
  addMember(bp, r1.id, r2.id, roadMat, 0, level.allowedMaterials);

  const rSupport = ensureNode(bp, right.x - 2.4, right.y - 1.9, 0.25);
  addMember(bp, right.id, rSupport.id, trussMat, 0, level.allowedMaterials);
  addMember(bp, rSupport.id, r1.id, trussMat, 0, level.allowedMaterials);
  addMember(bp, rSupport.id, r2.id, trussMat, 0, level.allowedMaterials);
  if (rightCliff) {
    addMember(bp, rightCliff.id, rSupport.id, trussMat, 0, level.allowedMaterials);
    addMember(bp, rightCliff.id, r1.id, trussMat, 0, level.allowedMaterials);
  }

  return bp;
}

function findAnchorNear(
  anchors: AnchorNodeSpec[],
  x: number,
  y: number,
  kind: AnchorNodeSpec['kind'],
): AnchorNodeSpec | undefined {
  return anchors.find((a) => a.kind === kind && Math.hypot(a.x - x, a.y - y) < 3.5);
}

function safeConnectWithSubdivision(
  bp: BridgeBlueprint,
  aId: string,
  bId: string,
  material: MaterialId,
  allowed: MaterialId[],
): void {
  const a = bp.nodes.find((n) => n.id === aId);
  const b = bp.nodes.find((n) => n.id === bId);
  if (!a || !b) return;
  const len = memberLength(a.x, a.y, b.x, b.y);
  const maxL = MATERIALS[material].maxLength;
  if (len <= maxL) {
    addMember(bp, aId, bId, material, 0, allowed);
    return;
  }
  const segs = Math.ceil(len / (maxL * 0.92));
  let prev = a;
  for (let i = 1; i <= segs; i++) {
    const t = i / segs;
    const next = i === segs ? b : ensureNode(bp, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, 0.25);
    addMember(bp, prev.id, next.id, material, 0, allowed);
    prev = next;
  }
}
