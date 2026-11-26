import { MATERIALS, memberCost, memberLength } from './materials';
import type {
  BlueprintMember,
  BlueprintNode,
  BridgeBlueprint,
  LevelSpec,
  MaterialId,
} from './types';

export function createEmptyBlueprint(level: LevelSpec): BridgeBlueprint {
  return {
    levelId: level.id,
    nodes: level.anchors.map((a) => ({
      id: a.id,
      x: a.x,
      y: a.y,
      fixed: true,
      anchorKind: a.kind,
    })),
    members: [],
  };
}

export function cloneBlueprint(bp: BridgeBlueprint): BridgeBlueprint {
  return {
    levelId: bp.levelId,
    nodes: bp.nodes.map((n) => ({ ...n })),
    members: bp.members.map((m) => ({ ...m })),
  };
}

export function computeBlueprintCost(bp: BridgeBlueprint): number {
  const nodeMap = new Map<string, BlueprintNode>();
  for (const n of bp.nodes) nodeMap.set(n.id, n);
  let total = 0;
  for (const m of bp.members) {
    const a = nodeMap.get(m.a);
    const b = nodeMap.get(m.b);
    if (!a || !b) continue;
    total += memberCost(m.material, memberLength(a.x, a.y, b.x, b.y));
  }
  return total;
}

export function nextId(prefix: string, existing: { id: string }[]): string {
  let max = 0;
  for (const item of existing) {
    const match = item.id.match(new RegExp(`^${prefix}(\\d+)$`));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}${max + 1}`;
}

export function findNodeNear(
  bp: BridgeBlueprint,
  x: number,
  y: number,
  radius = 0.55,
): BlueprintNode | null {
  let best: BlueprintNode | null = null;
  let bestDist = radius;
  for (const n of bp.nodes) {
    const d = Math.hypot(n.x - x, n.y - y);
    if (d <= bestDist) {
      bestDist = d;
      best = n;
    }
  }
  return best;
}

export function snapCoord(v: number, step = 0.5): number {
  return Math.round(v / step) * step;
}

export function ensureNode(
  bp: BridgeBlueprint,
  x: number,
  y: number,
  mergeRadius = 0.35,
): BlueprintNode {
  const existing = findNodeNear(bp, x, y, mergeRadius);
  if (existing) return existing;
  const node: BlueprintNode = {
    id: nextId('n', bp.nodes),
    x: Number(x.toFixed(3)),
    y: Number(y.toFixed(3)),
    fixed: false,
  };
  bp.nodes.push(node);
  return node;
}

export interface AddMemberResult {
  ok: boolean;
  member?: BlueprintMember;
  reason?: string;
}

export function addMember(
  bp: BridgeBlueprint,
  aId: string,
  bId: string,
  material: MaterialId,
  hydraulicRatio = -0.35,
  allowedMaterials?: MaterialId[],
): AddMemberResult {
  if (aId === bId) return { ok: false, reason: 'Cannot connect a joint to itself.' };
  if (allowedMaterials && !allowedMaterials.includes(material)) {
    return { ok: false, reason: `${MATERIALS[material].name} is locked on this level.` };
  }
  const a = bp.nodes.find((n) => n.id === aId);
  const b = bp.nodes.find((n) => n.id === bId);
  if (!a || !b) return { ok: false, reason: 'Missing joint.' };

  const len = memberLength(a.x, a.y, b.x, b.y);
  const spec = MATERIALS[material];
  if (len < spec.minLength) {
    return { ok: false, reason: `Too short (min ${spec.minLength}m).` };
  }
  if (len > spec.maxLength + 0.05) {
    return {
      ok: false,
      reason: `Too long for ${spec.shortName} (max ${spec.maxLength.toFixed(1)}m).`,
    };
  }

  // Replace existing member between same two joints if different material
  const existingIdx = bp.members.findIndex(
    (m) => (m.a === aId && m.b === bId) || (m.a === bId && m.b === aId),
  );
  if (existingIdx >= 0) {
    const prev = bp.members[existingIdx];
    if (prev.material === material && prev.hydraulicRatio === hydraulicRatio) {
      return { ok: false, reason: 'Member already exists.' };
    }
    prev.material = material;
    if (spec.isHydraulic) prev.hydraulicRatio = hydraulicRatio;
    return { ok: true, member: prev };
  }

  const member: BlueprintMember = {
    id: nextId('m', bp.members),
    a: aId,
    b: bId,
    material,
    ...(spec.isHydraulic ? { hydraulicRatio } : {}),
  };
  bp.members.push(member);
  return { ok: true, member };
}

export function removeMember(bp: BridgeBlueprint, memberId: string): boolean {
  const idx = bp.members.findIndex((m) => m.id === memberId);
  if (idx < 0) return false;
  bp.members.splice(idx, 1);
  pruneOrphanNodes(bp);
  return true;
}

export function removeNodeAndMembers(bp: BridgeBlueprint, nodeId: string): boolean {
  const node = bp.nodes.find((n) => n.id === nodeId);
  if (!node) return false;
  const before = bp.members.length;
  bp.members = bp.members.filter((m) => m.a !== nodeId && m.b !== nodeId);
  if (!node.fixed) {
    bp.nodes = bp.nodes.filter((n) => n.id !== nodeId);
  }
  pruneOrphanNodes(bp);
  return bp.members.length !== before || !node.fixed;
}

export function toggleSplitJoint(bp: BridgeBlueprint, nodeId: string): boolean {
  const node = bp.nodes.find((n) => n.id === nodeId);
  if (!node || node.fixed) return false;
  node.isSplit = !node.isSplit;
  return true;
}

export function pruneOrphanNodes(bp: BridgeBlueprint): void {
  const used = new Set<string>();
  for (const m of bp.members) {
    used.add(m.a);
    used.add(m.b);
  }
  bp.nodes = bp.nodes.filter((n) => n.fixed || used.has(n.id));
}

export function findMemberNearPoint(
  bp: BridgeBlueprint,
  px: number,
  py: number,
  threshold = 0.45,
): BlueprintMember | null {
  const nodeMap = new Map(bp.nodes.map((n) => [n.id, n]));
  let best: BlueprintMember | null = null;
  let bestDist = threshold;
  for (const m of bp.members) {
    const a = nodeMap.get(m.a);
    const b = nodeMap.get(m.b);
    if (!a || !b) continue;
    const d = distToSegment(px, py, a.x, a.y, b.x, b.y);
    if (d <= bestDist) {
      bestDist = d;
      best = m;
    }
  }
  return best;
}

export function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export class BlueprintHistory {
  private undoStack: BridgeBlueprint[] = [];
  private redoStack: BridgeBlueprint[] = [];
  private maxDepth = 60;

  push(bp: BridgeBlueprint): void {
    this.undoStack.push(cloneBlueprint(bp));
    if (this.undoStack.length > this.maxDepth) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(current: BridgeBlueprint): BridgeBlueprint | null {
    const prev = this.undoStack.pop();
    if (!prev) return null;
    this.redoStack.push(cloneBlueprint(current));
    return prev;
  }

  redo(current: BridgeBlueprint): BridgeBlueprint | null {
    const next = this.redoStack.pop();
    if (!next) return null;
    this.undoStack.push(cloneBlueprint(current));
    return next;
  }

  clear(): void {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
  }
}

/** Auto-subdivide a long drag into valid material segments */
export function addSegmentedBeam(
  bp: BridgeBlueprint,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  material: MaterialId,
  allowedMaterials?: MaterialId[],
  hydraulicRatio = -0.35,
): { added: BlueprintMember[]; reason?: string } {
  const spec = MATERIALS[material];
  if (allowedMaterials && !allowedMaterials.includes(material)) {
    return { added: [], reason: `${spec.name} is locked on this level.` };
  }
  const totalLen = memberLength(ax, ay, bx, by);
  if (totalLen < spec.minLength) {
    return { added: [], reason: 'Drag farther to place a beam.' };
  }
  const segCount = Math.max(1, Math.ceil(totalLen / (spec.maxLength * 0.96)));
  const added: BlueprintMember[] = [];
  let prevNode = ensureNode(bp, ax, ay);
  for (let i = 1; i <= segCount; i++) {
    const t = i / segCount;
    const nx = ax + (bx - ax) * t;
    const ny = ay + (by - ay) * t;
    const nextNode = ensureNode(bp, nx, ny);
    const res = addMember(bp, prevNode.id, nextNode.id, material, hydraulicRatio, allowedMaterials);
    if (res.ok && res.member) added.push(res.member);
    prevNode = nextNode;
  }
  return { added };
}
