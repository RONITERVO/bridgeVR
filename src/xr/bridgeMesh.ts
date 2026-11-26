import * as THREE from 'three';
import { MATERIALS } from '../core/materials';
import { BRIDGE_HALF_WIDTH } from './worldScene';
import type {
  BridgeBlueprint,
  FemAnalysisReport,
  MaterialId,
  SimDebrisPiece,
  SimSnapshot,
} from '../core/types';

interface RenderedMember {
  id: string;
  material: MaterialId;
  group: THREE.Group;
  sideMeshes: THREE.Mesh[];
  deckMesh?: THREE.Mesh;
  crossBrace?: THREE.Mesh;
  bornAt: number;
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Full 1:1 Scale 3D Structural Bridge Renderer.
 * Synchronizes instantaneously with the handheld touchscreen tablet:
 *  - Every beam drawn on the tablet pops into 3D right outside your windshield!
 *  - Builds twin left/right truss planes (z = ±2.15m) + full 4.3m asphalt road deck + overhead portals!
 *  - Colors every girder in real time by live structural stress (green -> yellow -> orange -> crimson).
 */
export class BridgeMeshRenderer {
  readonly group = new THREE.Group();
  readonly ghostGroup = new THREE.Group();
  private memberMap = new Map<string, RenderedMember>();
  private jointMeshes = new Map<string, THREE.Group>();
  private debrisMeshes: THREE.Mesh[] = [];
  private sparkParticles: Array<{
    mesh: THREE.Mesh;
    vx: number;
    vy: number;
    vz: number;
    age: number;
    maxAge: number;
  }> = [];
  private seenBreakCount = 0;

  private unitBox = new THREE.BoxGeometry(1, 1, 1);
  private unitCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 10);
  private jointCyl = new THREE.CylinderGeometry(0.22, 0.22, 0.34, 10);
  private sparkGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);
  private roadTex: THREE.CanvasTexture;

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
    scene.add(this.ghostGroup);
    this.roadTex = createRoadTexture();
  }

  /** Sync 3D bridge directly from the editing blueprint (with pop-in animation for newly placed beams!) */
  syncFromBlueprint(
    blueprint: BridgeBlueprint,
    nowSec: number,
    femReport: FemAnalysisReport | null,
    showStress: boolean,
  ): void {
    const nodeMap = new Map(blueprint.nodes.map((n) => [n.id, n]));
    const activeIds = new Set<string>();

    // Sync joints
    const activeNodes = new Set<string>();
    for (const n of blueprint.nodes) {
      activeNodes.add(n.id);
      let jg = this.jointMeshes.get(n.id);
      if (!jg) {
        jg = this.createJointGroup(n.fixed, Boolean(n.isSplit));
        this.jointMeshes.set(n.id, jg);
        this.group.add(jg);
      } else {
        this.updateJointStyle(jg, n.fixed, Boolean(n.isSplit));
      }
      jg.position.set(n.x, n.y, 0);
    }
    for (const [id, jg] of this.jointMeshes) {
      if (!activeNodes.has(id)) {
        this.group.remove(jg);
        this.jointMeshes.delete(id);
      }
    }

    // Sync members
    for (const m of blueprint.members) {
      const a = nodeMap.get(m.a);
      const b = nodeMap.get(m.b);
      if (!a || !b) continue;
      activeIds.add(m.id);

      let rm = this.memberMap.get(m.id);
      if (!rm || rm.material !== m.material) {
        if (rm) this.group.remove(rm.group);
        rm = this.createMemberVisual(m.id, m.material, nowSec);
        this.memberMap.set(m.id, rm);
        this.group.add(rm.group);
      }

      // Juicy construction pop-in animation when newly drawn on tablet!
      const age = Math.max(0, nowSec - rm.bornAt);
      const pop = age < 0.24 ? easeOutBack(age / 0.24) : 1.0;

      const stress = showStress && femReport ? (femReport.memberResults[m.id]?.utilization ?? 0) : 0;
      this.positionMember(rm, a.x, a.y, b.x, b.y, stress, showStress && Boolean(femReport), pop, false);
    }

    for (const [id, rm] of this.memberMap) {
      if (!activeIds.has(id)) {
        this.group.remove(rm.group);
        this.memberMap.delete(id);
      }
    }

    this.clearDebris();
  }

  /** Sync 3D bridge live from running XPBD simulation snapshot! */
  syncFromSimulation(snap: SimSnapshot, showStress: boolean, dt = 1 / 60): void {
    // Sync active nodes (including split joints!)
    const activeNodeIds = new Set<string>();
    for (const n of snap.nodes) {
      activeNodeIds.add(n.id);
      let jg = this.jointMeshes.get(n.id);
      if (!jg) {
        jg = this.createJointGroup(n.fixed, n.id.endsWith('_split'));
        this.jointMeshes.set(n.id, jg);
        this.group.add(jg);
      }
      jg.position.set(n.x, n.y, 0);
    }
    for (const [id, jg] of this.jointMeshes) {
      if (!activeNodeIds.has(id)) {
        this.group.remove(jg);
        this.jointMeshes.delete(id);
      }
    }

    // Sync members and prune stale meshes from previous levels/blueprints!
    const activeMemberIds = new Set<string>();
    for (const m of snap.members) {
      activeMemberIds.add(m.id);
      let rm = this.memberMap.get(m.id);
      if (!rm || rm.material !== m.material) {
        if (rm) this.group.remove(rm.group);
        rm = this.createMemberVisual(m.id, m.material, 0);
        this.memberMap.set(m.id, rm);
        this.group.add(rm.group);
      }
      if (m.broken) {
        rm.group.visible = false;
        continue;
      }
      rm.group.visible = true;
      const a = snap.nodes[m.aIdx];
      const b = snap.nodes[m.bIdx];
      this.positionMember(rm, a.x, a.y, b.x, b.y, m.stress, showStress, 1.0, true);
    }
    for (const [id, rm] of this.memberMap) {
      if (!activeMemberIds.has(id)) {
        this.group.remove(rm.group);
        this.memberMap.delete(id);
      }
    }

    this.syncDebris(snap.debris);

    // Spawn dramatic spark & splinter bursts at every beam fracture point!
    if (snap.breaks.length < this.seenBreakCount) this.seenBreakCount = 0;
    while (this.seenBreakCount < snap.breaks.length) {
      const ev = snap.breaks[this.seenBreakCount++];
      const isSteel = ev.material === 'steel' || ev.material === 'cable' || ev.material === 'reinforced_road' || ev.material === 'hydraulic';
      const col = isSteel ? 0xfbbf24 : MATERIALS[ev.material].hexColor;
      for (const side of [-1, 1]) {
        for (let k = 0; k < 6; k++) {
          const mat = new THREE.MeshBasicMaterial({ color: col });
          const p = new THREE.Mesh(this.sparkGeo, mat);
          p.position.set(ev.x, ev.y, side * BRIDGE_HALF_WIDTH);
          this.group.add(p);
          const ang = (k / 6) * Math.PI * 2 + side * 0.4;
          const spd = 2.8 + (k % 3) * 1.9;
          this.sparkParticles.push({
            mesh: p,
            vx: Math.cos(ang) * spd,
            vy: Math.sin(ang) * spd + 2.8,
            vz: side * (1.2 + (k % 2) * 1.5),
            age: 0,
            maxAge: 0.75 + (k % 3) * 0.2,
          });
        }
      }
    }

    for (let i = this.sparkParticles.length - 1; i >= 0; i--) {
      const sp = this.sparkParticles[i];
      sp.age += dt;
      sp.vy -= 12 * dt;
      sp.mesh.position.x += sp.vx * dt;
      sp.mesh.position.y += sp.vy * dt;
      sp.mesh.position.z += sp.vz * dt;
      sp.mesh.rotation.x += 9 * dt;
      sp.mesh.rotation.y += 7 * dt;
      const scale = Math.max(0.01, 1 - sp.age / sp.maxAge);
      sp.mesh.scale.setScalar(scale);
      if (sp.age >= sp.maxAge) {
        this.group.remove(sp.mesh);
        this.sparkParticles.splice(i, 1);
      }
    }
  }

  /** Render translucent glowing cyan holographic hint blueprint across the real 3D canyon! */
  setGhostBlueprint(ghost: BridgeBlueprint | null): void {
    while (this.ghostGroup.children.length > 0) {
      this.ghostGroup.remove(this.ghostGroup.children[0]);
    }
    if (!ghost) return;

    const nodeMap = new Map(ghost.nodes.map((n) => [n.id, n]));
    const ghostMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
    });
    const ghostRoadMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });

    for (const m of ghost.members) {
      const a = nodeMap.get(m.a);
      const b = nodeMap.get(m.b);
      if (!a || !b) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.05) continue;
      const mx = 0.5 * (a.x + b.x);
      const my = 0.5 * (a.y + b.y);
      const angle = Math.atan2(dy, dx);
      const spec = MATERIALS[m.material];

      if (spec.driveable) {
        const deck = new THREE.Mesh(this.unitBox, ghostRoadMat);
        deck.position.set(mx, my, 0);
        deck.rotation.z = angle;
        deck.scale.set(len, 0.24, BRIDGE_HALF_WIDTH * 2);
        this.ghostGroup.add(deck);
      } else {
        for (const side of [-1, 1]) {
          const beam = new THREE.Mesh(this.unitBox, ghostMat);
          beam.position.set(mx, my, side * BRIDGE_HALF_WIDTH);
          beam.rotation.z = angle;
          beam.scale.set(len, spec.thickness * 0.9, spec.thickness * 0.9);
          this.ghostGroup.add(beam);
        }
      }
    }
  }

  private createJointGroup(fixed: boolean, isSplit: boolean): THREE.Group {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: fixed ? 0xef4444 : isSplit ? 0xf59e0b : 0x334155,
      metalness: 0.65,
      roughness: 0.35,
    });
    for (const side of [-1, 1]) {
      const m = new THREE.Mesh(this.jointCyl, mat);
      m.rotation.x = Math.PI / 2;
      m.position.z = side * BRIDGE_HALF_WIDTH;
      g.add(m);
    }
    return g;
  }

  private updateJointStyle(g: THREE.Group, fixed: boolean, isSplit: boolean): void {
    const col = fixed ? 0xef4444 : isSplit ? 0xf59e0b : 0x334155;
    for (const ch of g.children) {
      ((ch as THREE.Mesh).material as THREE.MeshStandardMaterial).color.setHex(col);
    }
  }

  private createMemberVisual(id: string, material: MaterialId, bornAt: number): RenderedMember {
    const spec = MATERIALS[material];
    const group = new THREE.Group();
    const sideMeshes: THREE.Mesh[] = [];

    const beamMat = new THREE.MeshStandardMaterial({
      color: spec.hexColor,
      metalness: material === 'steel' || material === 'hydraulic' || material === 'cable' ? 0.62 : 0.12,
      roughness: material === 'wood' || material === 'rope' ? 0.78 : 0.38,
    });

    const isCyl = material === 'cable' || material === 'rope' || material === 'hydraulic' || material === 'spring';
    const geo = isCyl ? this.unitCyl : this.unitBox;

    // Left and right truss/girder rails
    for (const side of [-1, 1]) {
      const m = new THREE.Mesh(geo, beamMat);
      m.position.z = side * BRIDGE_HALF_WIDTH;
      m.castShadow = material !== 'cable' && material !== 'rope';
      m.receiveShadow = true;
      group.add(m);
      sideMeshes.push(m);
    }

    let deckMesh: THREE.Mesh | undefined;
    let crossBrace: THREE.Mesh | undefined;

    if (spec.driveable) {
      const deckMat = new THREE.MeshStandardMaterial({
        map: this.roadTex,
        color: material === 'reinforced_road' ? 0xcbd5e1 : 0xffffff,
        roughness: 0.78,
        metalness: material === 'reinforced_road' ? 0.25 : 0.05,
      });
      deckMesh = new THREE.Mesh(this.unitBox, deckMat);
      deckMesh.receiveShadow = true;
      deckMesh.castShadow = true;
      group.add(deckMesh);
    } else if (material === 'wood' || material === 'steel') {
      // Overhead / transverse portal brace connecting left & right trusses for authentic 3D depth!
      const braceMat = new THREE.MeshStandardMaterial({
        color: spec.hexColor,
        metalness: material === 'steel' ? 0.55 : 0.1,
        roughness: 0.6,
      });
      crossBrace = new THREE.Mesh(this.unitBox, braceMat);
      group.add(crossBrace);
    }

    return { id, material, group, sideMeshes, deckMesh, crossBrace, bornAt };
  }

  private positionMember(
    rm: RenderedMember,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    stress: number,
    showStress: boolean,
    popScale: number,
    isLive: boolean,
  ): void {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.max(0.05, Math.hypot(dx, dy));
    const mx = 0.5 * (ax + bx);
    const my = 0.5 * (ay + by);
    const angle = Math.atan2(dy, dx);
    const spec = MATERIALS[rm.material];
    const isCyl =
      rm.material === 'cable' ||
      rm.material === 'rope' ||
      rm.material === 'hydraulic' ||
      rm.material === 'spring';

    rm.group.position.set(mx, my, 0);
    rm.group.rotation.z = angle;

    const thick = spec.thickness * popScale;
    const scaledLen = len * Math.min(1, popScale);

    for (const sm of rm.sideMeshes) {
      if (isCyl) {
        sm.rotation.z = Math.PI / 2;
        sm.scale.set(thick, scaledLen, thick);
      } else {
        sm.scale.set(scaledLen, thick, thick * 1.05);
      }
    }

    if (rm.deckMesh) {
      rm.deckMesh.position.set(0, -spec.thickness * 0.45, 0);
      rm.deckMesh.scale.set(scaledLen + 0.08, spec.thickness, BRIDGE_HALF_WIDTH * 2);
    }

    if (rm.crossBrace) {
      // Place transverse overhead/underneath tie only when member is above headroom (> 2.4m) or below deck (< -1.0m)
      const clearHeadroom = my > 2.45 || my < -1.1;
      const mostlyHorizontal = Math.abs(dy) < Math.abs(dx) * 0.45;
      rm.crossBrace.visible = clearHeadroom && mostlyHorizontal;
      if (rm.crossBrace.visible) {
        rm.crossBrace.position.set(0, 0, 0);
        rm.crossBrace.scale.set(thick * 0.85, thick * 0.85, BRIDGE_HALF_WIDTH * 2);
      }
    }

    // Apply live stress color tinting!
    const mat = rm.sideMeshes[0].material as THREE.MeshStandardMaterial;
    if (showStress && (isLive || stress > 0.08)) {
      const col = stressToColor(stress, spec.hexColor);
      mat.color.copy(col);
      if (stress > 0.65) {
        mat.emissive.setHex(stress > 0.88 ? 0xef4444 : 0xf97316);
        mat.emissiveIntensity = Math.min(0.85, (stress - 0.6) * 1.8);
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    } else {
      mat.color.setHex(spec.hexColor);
      mat.emissive.setHex(0x000000);
      mat.emissiveIntensity = 0;
    }
  }

  private syncDebris(debris: SimDebrisPiece[]): void {
    while (this.debrisMeshes.length < debris.length * 2) {
      const m = new THREE.Mesh(
        this.unitBox,
        new THREE.MeshStandardMaterial({ color: 0xc88a45, roughness: 0.75 }),
      );
      this.group.add(m);
      this.debrisMeshes.push(m);
    }
    for (let i = 0; i < this.debrisMeshes.length; i++) {
      const dIdx = Math.floor(i / 2);
      const side = i % 2 === 0 ? -1 : 1;
      const mesh = this.debrisMeshes[i];
      if (dIdx >= debris.length) {
        mesh.visible = false;
        continue;
      }
      const d = debris[dIdx];
      const spec = MATERIALS[d.material];
      mesh.visible = true;
      mesh.position.set(d.x, d.y, side * BRIDGE_HALF_WIDTH);
      mesh.rotation.set(d.age * 1.2 * side, 0, d.angle);
      mesh.scale.set(Math.max(0.4, d.length), spec.thickness, spec.thickness);
      (mesh.material as THREE.MeshStandardMaterial).color.setHex(spec.hexColor);
    }
  }

  clearAll(): void {
    for (const rm of this.memberMap.values()) this.group.remove(rm.group);
    this.memberMap.clear();
    for (const jg of this.jointMeshes.values()) this.group.remove(jg);
    this.jointMeshes.clear();
    this.clearDebris();
  }

  private clearDebris(): void {
    for (const m of this.debrisMeshes) m.visible = false;
    this.seenBreakCount = 0;
    for (const sp of this.sparkParticles) this.group.remove(sp.mesh);
    this.sparkParticles = [];
  }
}

export function stressToColor(stress: number, baseHex: number): THREE.Color {
  const s = Math.max(0, Math.min(1.2, stress));
  const out = new THREE.Color(baseHex);
  if (s < 0.22) {
    out.lerp(new THREE.Color(0x22c55e), s / 0.22 * 0.55);
  } else if (s < 0.58) {
    const t = (s - 0.22) / 0.36;
    out.setHex(0x22c55e).lerp(new THREE.Color(0xfacc15), t);
  } else if (s < 0.85) {
    const t = (s - 0.58) / 0.27;
    out.setHex(0xfacc15).lerp(new THREE.Color(0xf97316), t);
  } else {
    const t = Math.min(1, (s - 0.85) / 0.15);
    out.setHex(0xf97316).lerp(new THREE.Color(0xef4444), t);
  }
  return out;
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function createRoadTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#3b4758';
  ctx.fillRect(0, 0, 256, 256);
  // Subtle asphalt grain
  ctx.fillStyle = 'rgba(255,255,255,0.04)';
  for (let i = 0; i < 600; i++) {
    ctx.fillRect((i * 73) % 256, (i * 41) % 256, 2, 2);
  }
  // White edge lines
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 12, 256, 8);
  ctx.fillRect(0, 236, 256, 8);
  // Dashed yellow centerline
  ctx.fillStyle = '#facc15';
  ctx.fillRect(24, 122, 92, 12);
  ctx.fillRect(150, 122, 82, 12);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

void UP;
