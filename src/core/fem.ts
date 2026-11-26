import {
  MATERIALS,
  effectiveCompressionCapacity,
  eulerBucklingLoad,
  memberLength,
} from './materials';
import { computeBlueprintCost } from './blueprint';
import { getVehicleSpec } from './vehicles';
import type {
  BridgeBlueprint,
  FemAnalysisReport,
  FemMemberResult,
  LevelSpec,
} from './types';

const GRAVITY = 9.81;

/**
 * Direct Stiffness Method (DSM) 2D Structural Frame + Truss Finite Element Solver.
 * Inspired by FERS_core's real engineering finite-element approach:
 *  - Assembles global stiffness matrix K (3 DOF/node: u, v, theta) with axial EA/L + bending EI/L^3
 *  - Evaluates Dead Load + Moving-Load Influence Envelope across every vehicle in the level
 *  - Computes tension, compression, flexural bending moment, and Euler buckling unity checks
 */
export function runFemAnalysis(
  blueprint: BridgeBlueprint,
  level: LevelSpec,
): FemAnalysisReport {
  const totalCost = computeBlueprintCost(blueprint);
  const withinBudget = totalCost <= level.budget;

  if (blueprint.members.length === 0) {
    return {
      valid: false,
      stable: false,
      hasDrivePath: false,
      maxUtilization: 0,
      maxDeflectionMm: 0,
      criticalMemberId: null,
      criticalMode: 'empty',
      totalCost,
      withinBudget,
      estimatedPass: false,
      memberResults: {},
      nodeDisplacements: {},
      reactions: {},
      diagnostics: ['Bridge is empty. Connect the left and right road anchors with Road Deck and trusses.'],
      summary: 'No members placed yet.',
    };
  }

  const nodes = blueprint.nodes;
  const members = blueprint.members;
  const nNodes = nodes.length;
  const nDof = nNodes * 3;
  const nodeIndex = new Map<string, number>();
  nodes.forEach((n, idx) => nodeIndex.set(n.id, idx));

  const roadMembers = members.filter((m) => MATERIALS[m.material].driveable);
  const hasDrivePath = checkRoadConnectivity(blueprint, level);

  // Assemble dead-load vector and global stiffness matrix K
  // Run 2 iterations if tension-only cables go into compression so slack cables are accurately released.
  const slackSet = new Set<string>();
  const baseDeadF = new Float64Array(nDof);

  for (const m of members) {
    const iA = nodeIndex.get(m.a);
    const iB = nodeIndex.get(m.b);
    if (iA === undefined || iB === undefined) continue;
    const a = nodes[iA];
    const b = nodes[iB];
    const L = Math.max(0.1, memberLength(a.x, a.y, b.x, b.y));
    const spec = MATERIALS[m.material];
    const halfWeight = 0.5 * spec.massPerMeter * L * GRAVITY;
    baseDeadF[iA * 3 + 1] -= halfWeight;
    baseDeadF[iB * 3 + 1] -= halfWeight;
  }

  // Helper to assemble K given active slack cables
  const assembleStiffness = (slackIds: Set<string>): Float64Array => {
    const K = new Float64Array(nDof * nDof);
    for (const m of members) {
      const iA = nodeIndex.get(m.a);
      const iB = nodeIndex.get(m.b);
      if (iA === undefined || iB === undefined) continue;
      const a = nodes[iA];
      const b = nodes[iB];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L = Math.max(0.1, Math.hypot(dx, dy));
      const c = dx / L;
      const s = dy / L;
      const spec = MATERIALS[m.material];

      const slackScale = slackIds.has(m.id) ? 1e-4 : 1.0;
      const eaL = (spec.ea / L) * slackScale;
      // Frame bending stiffness gives realistic continuous deck stiffness & prevents trivial pin-hinge singularities
      const ei = (spec.tensionOnly ? spec.ei * 0.02 : spec.ei * 0.18) * slackScale;
      const L2 = L * L;
      const L3 = L2 * L;
      const k12 = (12 * ei) / L3;
      const k6 = (6 * ei) / L2;
      const k4 = (4 * ei) / L;
      const k2 = (2 * ei) / L;

      // Local 6x6 Euler-Bernoulli frame element stiffness
      const kl = [
        [eaL, 0, 0, -eaL, 0, 0],
        [0, k12, k6, 0, -k12, k6],
        [0, k6, k4, 0, -k6, k2],
        [-eaL, 0, 0, eaL, 0, 0],
        [0, -k12, -k6, 0, k12, -k6],
        [0, k6, k2, 0, -k6, k4],
      ];

      // Transformation T (local = T * global)
      const T = [
        [c, s, 0, 0, 0, 0],
        [-s, c, 0, 0, 0, 0],
        [0, 0, 1, 0, 0, 0],
        [0, 0, 0, c, s, 0],
        [0, 0, 0, -s, c, 0],
        [0, 0, 0, 0, 0, 1],
      ];

      // ke = T^T * kl * T
      const tmp = Array.from({ length: 6 }, () => new Float64Array(6));
      for (let r = 0; r < 6; r++) {
        for (let col = 0; col < 6; col++) {
          let sum = 0;
          for (let k = 0; k < 6; k++) sum += kl[r][k] * T[k][col];
          tmp[r][col] = sum;
        }
      }
      const dofs = [iA * 3, iA * 3 + 1, iA * 3 + 2, iB * 3, iB * 3 + 1, iB * 3 + 2];
      for (let r = 0; r < 6; r++) {
        const gr = dofs[r];
        for (let col = 0; col < 6; col++) {
          let sum = 0;
          for (let k = 0; k < 6; k++) sum += T[k][r] * tmp[k][col];
          K[gr * nDof + dofs[col]] += sum;
        }
      }
    }

    // Tiny rotational regularization for unloaded/pure-cable nodes so matrix stays well-conditioned
    for (let i = 0; i < nNodes; i++) {
      K[(i * 3) * nDof + (i * 3)] += 1.0;
      K[(i * 3 + 1) * nDof + (i * 3 + 1)] += 1.0;
      K[(i * 3 + 2) * nDof + (i * 3 + 2)] += 50.0;
    }
    return K;
  };

  // Identify free DOFs (anchor nodes pin u & v, allow rotation theta like true bridge pin supports)
  const fixedDofs = new Uint8Array(nDof);
  for (let i = 0; i < nNodes; i++) {
    if (nodes[i].fixed) {
      fixedDofs[i * 3] = 1;
      fixedDofs[i * 3 + 1] = 1;
    }
  }
  const freeDofs: number[] = [];
  for (let d = 0; d < nDof; d++) {
    if (!fixedDofs[d]) freeDofs.push(d);
  }

  // Solve helper for multiple RHS load cases reusing LU factorization!
  const solveCases = (
    K: Float64Array,
    rhsList: Float64Array[],
  ): { ok: boolean; solutions: Float64Array[] } => {
    const m = freeDofs.length;
    if (m === 0) {
      return { ok: true, solutions: rhsList.map(() => new Float64Array(nDof)) };
    }
    const A = new Float64Array(m * m);
    for (let r = 0; r < m; r++) {
      const gr = freeDofs[r];
      for (let c = 0; c < m; c++) {
        A[r * m + c] = K[gr * nDof + freeDofs[c]];
      }
    }
    const lu = luDecompose(A, m);
    if (!lu.ok) return { ok: false, solutions: [] };

    const solutions: Float64Array[] = [];
    for (const rhs of rhsList) {
      const b = new Float64Array(m);
      for (let r = 0; r < m; r++) b[r] = rhs[freeDofs[r]];
      const xFree = luSolve(lu.LU, lu.piv, b, m);
      const uFull = new Float64Array(nDof);
      for (let r = 0; r < m; r++) uFull[freeDofs[r]] = xFree[r];
      solutions.push(uFull);
    }
    return { ok: true, solutions };
  };

  // Build moving-load envelope cases across all vehicles in the level
  const loadCases: { station: number; F: Float64Array }[] = [
    { station: 0, F: new Float64Array(baseDeadF) },
  ];

  const stations = 16;
  const maxVehicleMass = level.vehicles.reduce(
    (acc, v) => Math.max(acc, getVehicleSpec(v.type).mass),
    1250,
  );
  const dynamicImpactFactor = 1.28; // accounts for live moving-vehicle inertial bounce

  if (roadMembers.length > 0) {
    // Representative heaviest vehicle + every distinct vehicle type in level
    const seenTypes = new Set<string>();
    const sampleVehicles = level.vehicles.filter((v) => {
      if (seenTypes.has(v.type)) return false;
      seenTypes.add(v.type);
      return true;
    });

    for (const vSpawn of sampleVehicles) {
      const vSpec = getVehicleSpec(vSpawn.type);
      const axleLoad = 0.5 * vSpec.mass * GRAVITY * dynamicImpactFactor;
      const halfWb = vSpec.wheelbase * 0.5;
      for (let sIdx = 1; sIdx < stations; sIdx++) {
        const frac = sIdx / stations;
        const centerX = frac * level.span;
        const F = new Float64Array(baseDeadF);
        let applied = false;
        for (const wx of [centerX - halfWb, centerX + halfWb]) {
          // Find road member covering wx
          let bestRoad: { iA: number; iB: number; t: number; y: number } | null = null;
          for (const rm of roadMembers) {
            const iA = nodeIndex.get(rm.a)!;
            const iB = nodeIndex.get(rm.b)!;
            const ax = nodes[iA].x;
            const bx = nodes[iB].x;
            const minX = Math.min(ax, bx) - 0.05;
            const maxX = Math.max(ax, bx) + 0.05;
            if (wx >= minX && wx <= maxX && Math.abs(bx - ax) > 0.1) {
              const t = Math.max(0, Math.min(1, (wx - ax) / (bx - ax)));
              const y = nodes[iA].y + (nodes[iB].y - nodes[iA].y) * t;
              if (!bestRoad || Math.abs(y - vSpawn.startY) < Math.abs(bestRoad.y - vSpawn.startY)) {
                bestRoad = { iA, iB, t, y };
              }
            }
          }
          if (bestRoad) {
            F[bestRoad.iA * 3 + 1] -= axleLoad * (1 - bestRoad.t);
            F[bestRoad.iB * 3 + 1] -= axleLoad * bestRoad.t;
            applied = true;
          }
        }
        if (applied) loadCases.push({ station: frac, F });
      }
    }
  } else {
    // No road members yet: still evaluate dead load + center point test load
    void maxVehicleMass;
  }

  // First pass on dead load to detect slack tension-only cables
  let K = assembleStiffness(slackSet);
  let solved = solveCases(K, [baseDeadF]);
  if (!solved.ok) {
    return unstableReport(totalCost, withinBudget, hasDrivePath, 'Structure is kinematically unstable (mechanism detected). Add triangulation.');
  }

  // Check if any tension-only cable is compressed under dead load
  const uDead0 = solved.solutions[0];
  let slackChanged = false;
  for (const m of members) {
    if (!MATERIALS[m.material].tensionOnly) continue;
    const iA = nodeIndex.get(m.a)!;
    const iB = nodeIndex.get(m.b)!;
    const a = nodes[iA];
    const b = nodes[iB];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const L = Math.max(0.1, Math.hypot(dx, dy));
    const c = dx / L;
    const s = dy / L;
    const axialDisp =
      (uDead0[iB * 3] - uDead0[iA * 3]) * c + (uDead0[iB * 3 + 1] - uDead0[iA * 3 + 1]) * s;
    if (axialDisp < -1e-6) {
      slackSet.add(m.id);
      slackChanged = true;
    }
  }
  if (slackChanged) {
    K = assembleStiffness(slackSet);
  }

  // Solve all moving-load cases in a single LU decomposition!
  solved = solveCases(
    K,
    loadCases.map((lc) => lc.F),
  );
  if (!solved.ok) {
    return unstableReport(totalCost, withinBudget, hasDrivePath, 'Structure became unstable after cable slackening. Add rigid struts or triangulation.');
  }

  // Extract envelope member forces, buckling unity checks, and peak deflections
  const memberResults: Record<string, FemMemberResult> = {};
  for (const m of members) {
    const iA = nodeIndex.get(m.a)!;
    const iB = nodeIndex.get(m.b)!;
    const L = Math.max(0.1, memberLength(nodes[iA].x, nodes[iA].y, nodes[iB].x, nodes[iB].y));
    memberResults[m.id] = {
      memberId: m.id,
      axialForce: 0,
      maxTension: 0,
      maxCompression: 0,
      maxMoment: 0,
      eulerCriticalLoad: eulerBucklingLoad(m.material, L),
      utilization: 0,
      controllingMode: 'ok',
      peakStation: 0,
    };
  }

  let maxDeflectionM = 0;
  let worstCaseIndex = 0;
  let globalMaxDispInWorstCase = 0;

  for (let cIdx = 0; cIdx < solved.solutions.length; cIdx++) {
    const u = solved.solutions[cIdx];
    const station = loadCases[cIdx].station;

    let caseMaxDisp = 0;
    for (let i = 0; i < nNodes; i++) {
      const disp = Math.hypot(u[i * 3], u[i * 3 + 1]);
      if (disp > caseMaxDisp) caseMaxDisp = disp;
    }
    if (caseMaxDisp > maxDeflectionM) {
      maxDeflectionM = caseMaxDisp;
      worstCaseIndex = cIdx;
      globalMaxDispInWorstCase = caseMaxDisp;
    }

    for (const m of members) {
      const iA = nodeIndex.get(m.a)!;
      const iB = nodeIndex.get(m.b)!;
      const a = nodes[iA];
      const b = nodes[iB];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const L = Math.max(0.1, Math.hypot(dx, dy));
      const c = dx / L;
      const s = dy / L;
      const spec = MATERIALS[m.material];

      const uAx = u[iA * 3];
      const uAy = u[iA * 3 + 1];
      const thA = u[iA * 3 + 2];
      const uBx = u[iB * 3];
      const uBy = u[iB * 3 + 1];
      const thB = u[iB * 3 + 2];

      const axialDisp = (uBx - uAx) * c + (uBy - uAy) * s;
      const transDisp = -(uBx - uAx) * s + (uBy - uAy) * c;

      const slackScale = slackSet.has(m.id) ? 1e-4 : 1.0;
      const axialForce = (spec.ea / L) * axialDisp * slackScale;
      const ei = (spec.tensionOnly ? 0 : spec.ei * 0.18) * slackScale;
      const mA = (ei / L) * (4 * thA + 2 * thB - (6 * transDisp) / L);
      const mB = (ei / L) * (2 * thA + 4 * thB - (6 * transDisp) / L);
      const peakMoment = Math.max(Math.abs(mA), Math.abs(mB));

      const res = memberResults[m.id];
      if (cIdx === 0) res.axialForce = axialForce;

      if (axialForce > 0) {
        if (axialForce > res.maxTension) res.maxTension = axialForce;
      } else {
        const comp = -axialForce;
        if (comp > res.maxCompression) res.maxCompression = comp;
      }
      if (peakMoment > res.maxMoment) res.maxMoment = peakMoment;

      // Unity check for this load case
      let util = 0;
      let mode: FemMemberResult['controllingMode'] = 'ok';
      if (spec.tensionOnly) {
        if (axialForce <= 0) {
          util = 0;
          mode = 'slack';
        } else {
          util = axialForce / Math.max(1, spec.tensionLimit);
          mode = 'tension';
        }
      } else if (axialForce >= 0) {
        util = axialForce / Math.max(1, spec.tensionLimit);
        mode = 'tension';
      } else {
        const comp = -axialForce;
        const effCap = effectiveCompressionCapacity(m.material, L);
        util = comp / Math.max(1, effCap);
        mode = res.eulerCriticalLoad < spec.compressionLimit * 1.4 ? 'buckling' : 'compression';
      }

      if (util > res.utilization) {
        res.utilization = util;
        res.axialForce = axialForce;
        res.controllingMode = util > 0.02 ? mode : 'ok';
        res.peakStation = station;
      }
    }
  }

  // Record displacements & support reactions from the controlling worst-case load
  const uWorst = solved.solutions[worstCaseIndex];
  const nodeDisplacements: Record<string, { dx: number; dy: number }> = {};
  const reactions: Record<string, { rx: number; ry: number }> = {};

  for (let i = 0; i < nNodes; i++) {
    nodeDisplacements[nodes[i].id] = {
      dx: uWorst[i * 3],
      dy: uWorst[i * 3 + 1],
    };
    if (nodes[i].fixed) {
      // R = K * u - F
      let rx = -loadCases[worstCaseIndex].F[i * 3];
      let ry = -loadCases[worstCaseIndex].F[i * 3 + 1];
      for (let col = 0; col < nDof; col++) {
        rx += K[i * 3 * nDof + col] * uWorst[col];
        ry += K[(i * 3 + 1) * nDof + col] * uWorst[col];
      }
      reactions[nodes[i].id] = { rx, ry };
    }
  }

  let maxUtilization = 0;
  let criticalMemberId: string | null = null;
  let criticalMode = 'ok';
  for (const res of Object.values(memberResults)) {
    if (res.utilization > maxUtilization) {
      maxUtilization = res.utilization;
      criticalMemberId = res.memberId;
      criticalMode = res.controllingMode;
    }
  }

  const stable = Number.isFinite(maxDeflectionM) && globalMaxDispInWorstCase < 3.5;
  const maxDeflectionMm = Math.min(99_999, Math.round(maxDeflectionM * 1000));
  const diagnostics: string[] = [];

  if (!stable) {
    diagnostics.push('Excessive deflection (>3.5 m): add diagonal triangulation or tie back to anchors.');
  }
  if (!hasDrivePath && level.hintArchetype !== 'ramp_jump') {
    diagnostics.push('Incomplete roadway: connect left and right deck anchors with Road Deck.');
  }
  if (!withinBudget) {
    diagnostics.push(
      `Over budget by $${(totalCost - level.budget).toLocaleString()} (swap low-stress Steel for Wood or trim redundant struts).`,
    );
  }
  if (criticalMemberId && maxUtilization > 0.95) {
    const m = members.find((item) => item.id === criticalMemberId);
    const matName = m ? MATERIALS[m.material].name : 'Member';
    const pct = Math.round(maxUtilization * 100);
    if (criticalMode === 'buckling') {
      diagnostics.push(
        `${matName} ${criticalMemberId} buckles in compression (${pct}% unity). Shorten span or upgrade to Steel.`,
      );
    } else if (criticalMode === 'compression') {
      diagnostics.push(
        `${matName} ${criticalMemberId} exceeds compression limit (${pct}%). Add arch/truss bracing or upgrade material.`,
      );
    } else {
      diagnostics.push(
        `${matName} ${criticalMemberId} exceeds tension limit (${pct}%). Add Steel Cable or upgrade chord.`,
      );
    }
  } else if (stable && hasDrivePath && withinBudget) {
    diagnostics.push(
      `FEM Unity Check PASS: peak ${Math.round(maxUtilization * 100)}% utilization, max sag ${maxDeflectionMm} mm.`,
    );
  }

  const estimatedPass =
    stable &&
    (hasDrivePath || level.hintArchetype === 'ramp_jump') &&
    withinBudget &&
    maxUtilization < 0.98;

  const summary = estimatedPass
    ? `PASS — Peak ${Math.round(maxUtilization * 100)}% | Sag ${maxDeflectionMm}mm | $${totalCost.toLocaleString()}/$${level.budget.toLocaleString()}`
    : `WARN — Peak ${Math.round(maxUtilization * 100)}% (${criticalMode}) | Sag ${maxDeflectionMm}mm`;

  return {
    valid: true,
    stable,
    hasDrivePath,
    maxUtilization,
    maxDeflectionMm,
    criticalMemberId,
    criticalMode,
    totalCost,
    withinBudget,
    estimatedPass,
    memberResults,
    nodeDisplacements,
    reactions,
    diagnostics,
    summary,
  };
}

function unstableReport(
  totalCost: number,
  withinBudget: boolean,
  hasDrivePath: boolean,
  msg: string,
): FemAnalysisReport {
  return {
    valid: true,
    stable: false,
    hasDrivePath,
    maxUtilization: 9.99,
    maxDeflectionMm: 99_999,
    criticalMemberId: null,
    criticalMode: 'unstable',
    totalCost,
    withinBudget,
    estimatedPass: false,
    memberResults: {},
    nodeDisplacements: {},
    reactions: {},
    diagnostics: [msg],
    summary: `UNSTABLE — ${msg}`,
  };
}

export function checkRoadConnectivity(blueprint: BridgeBlueprint, level: LevelSpec): boolean {
  const leftAnchors = level.anchors.filter((a) => a.kind === 'road_left').map((a) => a.id);
  const rightAnchors = new Set(level.anchors.filter((a) => a.kind === 'road_right').map((a) => a.id));
  if (leftAnchors.length === 0 || rightAnchors.size === 0) return false;

  const adj = new Map<string, string[]>();
  for (const m of blueprint.members) {
    if (!MATERIALS[m.material].driveable) continue;
    if (!adj.has(m.a)) adj.set(m.a, []);
    if (!adj.has(m.b)) adj.set(m.b, []);
    adj.get(m.a)!.push(m.b);
    adj.get(m.b)!.push(m.a);
  }

  const visited = new Set<string>(leftAnchors);
  const queue = [...leftAnchors];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    if (rightAnchors.has(curr)) return true;
    for (const next of adj.get(curr) ?? []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/** Partial-pivoting LU decomposition for dense NxN Float64Array */
function luDecompose(
  A: Float64Array,
  n: number,
): { ok: boolean; LU: Float64Array; piv: Int32Array } {
  const LU = new Float64Array(A);
  const piv = new Int32Array(n);
  for (let i = 0; i < n; i++) piv[i] = i;

  for (let k = 0; k < n; k++) {
    let maxVal = Math.abs(LU[k * n + k]);
    let pivotRow = k;
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(LU[i * n + k]);
      if (v > maxVal) {
        maxVal = v;
        pivotRow = i;
      }
    }
    if (maxVal < 1e-9 || !Number.isFinite(maxVal)) {
      return { ok: false, LU, piv };
    }
    if (pivotRow !== k) {
      const tmpP = piv[k];
      piv[k] = piv[pivotRow];
      piv[pivotRow] = tmpP;
      for (let j = 0; j < n; j++) {
        const tmp = LU[k * n + j];
        LU[k * n + j] = LU[pivotRow * n + j];
        LU[pivotRow * n + j] = tmp;
      }
    }
    const diag = LU[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const factor = LU[i * n + k] / diag;
      LU[i * n + k] = factor;
      for (let j = k + 1; j < n; j++) {
        LU[i * n + j] -= factor * LU[k * n + j];
      }
    }
  }
  return { ok: true, LU, piv };
}

function luSolve(LU: Float64Array, piv: Int32Array, b: Float64Array, n: number): Float64Array {
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = b[piv[i]];
  for (let i = 1; i < n; i++) {
    let sum = x[i];
    for (let j = 0; j < i; j++) sum -= LU[i * n + j] * x[j];
    x[i] = sum;
  }
  for (let i = n - 1; i >= 0; i--) {
    let sum = x[i];
    for (let j = i + 1; j < n; j++) sum -= LU[i * n + j] * x[j];
    x[i] = sum / LU[i * n + i];
  }
  return x;
}
