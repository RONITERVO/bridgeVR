import { computeBlueprintCost } from './blueprint';
import {
  MATERIALS,
  effectiveCompressionCapacity,
  memberLength,
} from './materials';
import { getVehicleSpec } from './vehicles';
import type {
  BridgeBlueprint,
  LevelSpec,
  SimBoatState,
  SimBreakEvent,
  SimDebrisPiece,
  SimMemberState,
  SimNodeState,
  SimSnapshot,
  SimSplashEvent,
  SimStatus,
  SimVehicleState,
  VehicleType,
} from './types';

const GRAVITY = 9.81;
const SUBSTEPS = 14;
const FIXED_DT = 1 / 60;

export interface ManualDriveInput {
  throttle: number; // -1 (reverse/brake) .. +1 (forward)
  brake: boolean;
}

/**
 * Deterministic sub-stepped XPBD Structural Truss & Vehicle Physics Engine.
 * Runs identically in Node.js (headless CI & 50-level verifier) and WebXR 90Hz browser loop.
 */
export class BridgeSimulation {
  readonly level: LevelSpec;
  readonly blueprint: BridgeBlueprint;

  status: SimStatus = 'building';
  time = 0;
  phase = 0;
  hydraulicProgress = 0;
  private hydraulicTimer = 0;
  private phase2StartTime = 0;
  private splitPerformed = false;

  nodes: SimNodeState[] = [];
  members: SimMemberState[] = [];
  vehicles: SimVehicleState[] = [];
  boats: SimBoatState[] = [];
  checkpointsHit: Record<string, boolean> = {};
  debris: SimDebrisPiece[] = [];
  breaks: SimBreakEvent[] = [];
  splashes: SimSplashEvent[] = [];

  peakStress = 0;
  brokenCount = 0;
  totalCost = 0;
  failReason: string | null = null;
  manualControl = false;
  manualInput: ManualDriveInput = { throttle: 0, brake: false };
  /** Continues simulating dramatic bridge collapse & water splashes even after failed/won! */
  keepAnimatingAfterOutcome = true;

  // Optional vehicle override for Sandbox / Free-Drive testing with any vehicle!
  private vehicleOverride: VehicleType | null = null;

  constructor(level: LevelSpec, blueprint: BridgeBlueprint, vehicleOverride?: VehicleType | null) {
    this.level = level;
    this.blueprint = blueprint;
    this.vehicleOverride = vehicleOverride ?? null;
    this.reset();
  }

  setVehicleOverride(type: VehicleType | null): void {
    this.vehicleOverride = type;
    this.reset();
  }

  reset(): void {
    this.status = 'building';
    this.time = 0;
    this.phase = 0;
    this.hydraulicProgress = 0;
    this.hydraulicTimer = 0;
    this.phase2StartTime = 0;
    this.splitPerformed = false;
    this.peakStress = 0;
    this.brokenCount = 0;
    this.failReason = null;
    this.debris = [];
    this.breaks = [];
    this.splashes = [];
    this.checkpointsHit = {};
    this.totalCost = computeBlueprintCost(this.blueprint);

    // Build simulation nodes
    const nodeIdxMap = new Map<string, number>();
    const nodeMass = new Float64Array(this.blueprint.nodes.length);

    this.nodes = this.blueprint.nodes.map((n, idx) => {
      nodeIdxMap.set(n.id, idx);
      return {
        id: n.id,
        originalId: n.id,
        x: n.x,
        y: n.y,
        prevX: n.x,
        prevY: n.y,
        vx: 0,
        vy: 0,
        invMass: n.fixed ? 0 : 1,
        fixed: n.fixed,
      };
    });

    this.members = [];
    for (const m of this.blueprint.members) {
      const aIdx = nodeIdxMap.get(m.a);
      const bIdx = nodeIdxMap.get(m.b);
      if (aIdx === undefined || bIdx === undefined) continue;
      const a = this.nodes[aIdx];
      const b = this.nodes[bIdx];
      const len = Math.max(0.15, memberLength(a.x, a.y, b.x, b.y));
      const spec = MATERIALS[m.material];
      const halfMass = 0.5 * spec.massPerMeter * len;
      nodeMass[aIdx] += halfMass;
      nodeMass[bIdx] += halfMass;

      this.members.push({
        id: m.id,
        aIdx,
        bIdx,
        material: m.material,
        restLength: len,
        currentTargetLength: len,
        hydraulicRatio: m.hydraulicRatio ?? (spec.isHydraulic ? -0.34 : 0),
        broken: false,
        breakTime: 0,
        force: 0,
        stress: 0,
        peakStress: 0,
      });
    }

    for (let i = 0; i < this.nodes.length; i++) {
      if (this.nodes[i].fixed) {
        this.nodes[i].invMass = 0;
      } else {
        const mass = Math.max(45, nodeMass[i]);
        this.nodes[i].invMass = 1 / mass;
      }
    }

    // Spawn vehicles
    this.vehicles = this.level.vehicles.map((vs, idx) => {
      const vType = idx === 0 && this.vehicleOverride ? this.vehicleOverride : vs.type;
      const spec = getVehicleSpec(vType);
      const wheelY = vs.startY + spec.wheelRadius + spec.suspensionRest * 0.5;
      const halfWb = spec.wheelbase * 0.5;
      return {
        id: vs.id,
        type: vType,
        x: vs.startX,
        y: wheelY,
        vx: 0,
        vy: 0,
        angle: 0,
        omega: 0,
        direction: vs.direction,
        goalX: vs.goalX,
        goalY: vs.goalY,
        wheelAngle: 0,
        frontWheelPos: { x: vs.startX + halfWb * vs.direction, y: vs.startY + spec.wheelRadius },
        rearWheelPos: { x: vs.startX - halfWb * vs.direction, y: vs.startY + spec.wheelRadius },
        groundedFront: true,
        groundedRear: true,
        finished: false,
        failed: false,
        inWater: false,
        active: false,
        startDelay: vs.startDelay,
        phase: vs.phase ?? 0,
        targetSpeedScale: vs.targetSpeedScale ?? 1.0,
        throttleInput: 0,
      };
    });

    // Spawn boats
    this.boats = (this.level.boats ?? []).map((b) => ({
      id: b.id,
      x: b.x,
      waterY: b.waterY,
      zOffset: b.phase === 'hydraulic_open' ? -24 : 0,
      width: b.width,
      clearanceHeight: b.clearanceHeight,
      active: b.phase === 'always',
      collided: false,
      passed: false,
    }));

    for (const cp of this.level.checkpoints ?? []) {
      this.checkpointsHit[cp.id] = false;
    }
  }

  start(manualControl = false): void {
    this.reset();
    this.manualControl = manualControl;
    this.status = 'running';
    // Check immediate static clearance obstacles (always-on boats & obstacle boxes)
    this.checkStaticClearances();
    // If level starts directly with a hydraulic phase before phase-1 vehicles
    const hasPhase0Vehicles = this.vehicles.some((v) => v.phase === 0);
    if (this.level.hasHydraulicPhase && !hasPhase0Vehicles) {
      this.phase = 1;
      this.hydraulicTimer = 0;
      this.performSplitJoints();
    }
  }

  step(dt = FIXED_DT): void {
    if (this.status === 'building') return;
    if ((this.status === 'won' || this.status === 'failed') && !this.keepAnimatingAfterOutcome) {
      return;
    }
    const clampedDt = Math.min(dt, 1 / 30);
    const h = clampedDt / SUBSTEPS;
    this.time += clampedDt;

    // Update hydraulic phase & moving boats
    this.updatePhasesAndBoats(clampedDt);

    // Run XPBD substeps (keeps running during post-failure collapses so every splinter & splash animates!)
    for (let s = 0; s < SUBSTEPS; s++) {
      this.substepNodes(h);
      this.substepConstraints(h);
      this.substepVehicles(h);
    }

    // Update debris particles with realistic water splash & buoyancy drag!
    for (const d of this.debris) {
      d.vy -= GRAVITY * clampedDt;
      if (d.y < this.level.waterY) {
        if (!d.splashed) {
          d.splashed = true;
          this.splashes.push({
            x: d.x,
            y: this.level.waterY,
            intensity: Math.min(1.4, Math.max(0.4, d.length * 0.25)),
            time: this.time,
          });
        }
        // Water resistance + wooden buoyancy!
        d.vx *= Math.exp(-3.2 * clampedDt);
        d.vy *= Math.exp(-4.0 * clampedDt);
        const buoy = d.material === 'wood' || d.material === 'rope' ? 12.5 : 4.2;
        d.vy += buoy * clampedDt;
        d.omega *= Math.exp(-2.8 * clampedDt);
      }
      d.x += d.vx * clampedDt;
      d.y += d.vy * clampedDt;
      d.angle += d.omega * clampedDt;
      d.age += clampedDt;
    }
    this.debris = this.debris.filter((d) => d.age < 12 && d.y > this.level.waterY - 28);

    // Check checkpoints, obstacles, win & loss conditions while running
    if (this.status === 'running') {
      this.evaluateRules();
    }
  }

  private performSplitJoints(): void {
    if (this.splitPerformed) return;
    this.splitPerformed = true;

    const splitBlueprints = this.blueprint.nodes.filter((n) => n.isSplit && !n.fixed);
    for (const sn of splitBlueprints) {
      const origIdx = this.nodes.findIndex((n) => n.id === sn.id);
      if (origIdx < 0) continue;
      const orig = this.nodes[origIdx];

      // Duplicate node for right-side connected members (members whose other end is > orig.x)
      const rightMembers = this.members.filter((m) => {
        if (m.broken) return false;
        if (m.aIdx === origIdx) return this.nodes[m.bIdx].x > orig.x + 0.05;
        if (m.bIdx === origIdx) return this.nodes[m.aIdx].x > orig.x + 0.05;
        return false;
      });
      if (rightMembers.length === 0) continue;

      const cloneIdx = this.nodes.length;
      this.nodes.push({
        ...orig,
        id: `${orig.id}_split`,
        invMass: orig.invMass * 1.4,
      });
      orig.invMass *= 1.4;

      for (const rm of rightMembers) {
        if (rm.aIdx === origIdx) rm.aIdx = cloneIdx;
        if (rm.bIdx === origIdx) rm.bIdx = cloneIdx;
      }
    }
  }

  private rejoinSplitJoints(): void {
    if (!this.splitPerformed) return;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      if (!n.id.endsWith('_split')) continue;
      const origIdx = this.nodes.findIndex((o) => o.id === n.originalId);
      if (origIdx < 0) continue;
      const orig = this.nodes[origIdx];
      // Snap back cleanly into locking pin when bascule leaf closes
      if (Math.hypot(n.x - orig.x, n.y - orig.y) < 3.6) {
        const mx = 0.5 * (n.x + orig.x);
        const my = 0.5 * (n.y + orig.y);
        orig.x = orig.prevX = mx;
        orig.y = orig.prevY = my;
        orig.vx *= 0.15;
        orig.vy *= 0.15;
        for (const m of this.members) {
          if (m.aIdx === i) m.aIdx = origIdx;
          if (m.bIdx === i) m.bIdx = origIdx;
        }
      }
    }
  }

  private updatePhasesAndBoats(dt: number): void {
    const openDuration = this.level.hydraulicOpenTime ?? 5.5;

    if (this.level.hasHydraulicPhase) {
      if (this.phase === 0) {
        const phase0Vehicles = this.vehicles.filter((v) => v.phase === 0);
        if (phase0Vehicles.length > 0 && phase0Vehicles.every((v) => v.finished)) {
          this.phase = 1;
          this.hydraulicTimer = 0;
          this.performSplitJoints();
        }
      } else if (this.phase === 1) {
        this.hydraulicTimer += dt;
        // 0..1.6s: open hydraulics; 1.6..openDuration-1.6s: boat sails through; last 1.6s: close
        const ramp = 1.6;
        if (this.hydraulicTimer < ramp) {
          this.hydraulicProgress = smoothstep(this.hydraulicTimer / ramp);
        } else if (this.hydraulicTimer < openDuration - ramp) {
          this.hydraulicProgress = 1;
        } else if (this.hydraulicTimer < openDuration) {
          this.hydraulicProgress = 1 - smoothstep((this.hydraulicTimer - (openDuration - ramp)) / ramp);
        } else {
          this.hydraulicProgress = 0;
          this.rejoinSplitJoints();
          this.phase = 2;
          this.phase2StartTime = this.time;
        }

        // Advance hydraulic-phase boats across Z from -24 -> +24 during open window
        for (const boat of this.boats) {
          const spec = this.level.boats?.find((b) => b.id === boat.id);
          if (spec?.phase === 'hydraulic_open') {
            boat.active = this.hydraulicTimer >= ramp * 0.7 && this.hydraulicTimer <= openDuration - ramp * 0.6;
            const travelT = Math.max(
              0,
              Math.min(1, (this.hydraulicTimer - ramp * 0.7) / Math.max(0.5, openDuration - ramp * 1.4)),
            );
            boat.zOffset = -24 + travelT * 48;
            if (Math.abs(boat.zOffset) < 4.5) {
              this.checkBoatCollision(boat);
            }
            if (travelT >= 1) boat.passed = true;
          }
        }
      }
    }

    // Update target length of all hydraulic members
    for (const m of this.members) {
      if (m.broken) continue;
      if (MATERIALS[m.material].isHydraulic) {
        m.currentTargetLength = m.restLength * (1 + m.hydraulicRatio * this.hydraulicProgress);
      }
    }

    // Always-present boats sail continuously in a loop
    for (const boat of this.boats) {
      const spec = this.level.boats?.find((b) => b.id === boat.id);
      if (spec?.phase === 'always') {
        boat.active = true;
        boat.zOffset = Math.sin(this.time * 0.65) * 14;
        this.checkBoatCollision(boat);
      }
    }
  }

  private checkStaticClearances(): void {
    for (const boat of this.boats) {
      const spec = this.level.boats?.find((b) => b.id === boat.id);
      if (spec?.phase === 'always') {
        this.checkBoatCollision(boat);
      }
    }
    this.checkObstacleBoxes();
  }

  private checkBoatCollision(boat: SimBoatState): void {
    const minX = boat.x - boat.width * 0.5;
    const maxX = boat.x + boat.width * 0.5;
    const minY = boat.waterY;
    const maxY = boat.waterY + boat.clearanceHeight;

    let hitAny = false;
    for (const m of this.members) {
      if (m.broken) continue;
      const a = this.nodes[m.aIdx];
      const b = this.nodes[m.bIdx];
      if (segmentIntersectsAABB(a.x, a.y, b.x, b.y, minX, minY, maxX, maxY)) {
        // Physically smash through the obstructing beam so the bridge dramatically collapses!
        if (!a.fixed) {
          a.vy += 4.5;
          a.vx += (a.x < boat.x ? -3.2 : 3.2);
        }
        if (!b.fixed) {
          b.vy += 4.5;
          b.vx += (b.x < boat.x ? -3.2 : 3.2);
        }
        this.breakMember(m, a, b);
        hitAny = true;
      }
    }
    if (hitAny && !boat.collided) {
      boat.collided = true;
      if (this.status === 'running') {
        this.status = 'failed';
        this.failReason = `Ship smashed into bridge! Leave ${boat.clearanceHeight.toFixed(1)}m vertical clearance above water at x=${boat.x.toFixed(0)}m.`;
      }
    }
  }

  private checkObstacleBoxes(): void {
    for (const box of this.level.obstacles ?? []) {
      const minX = box.x - box.width * 0.5;
      const maxX = box.x + box.width * 0.5;
      const minY = box.y - box.height * 0.5;
      const maxY = box.y + box.height * 0.5;
      for (const m of this.members) {
        if (m.broken) continue;
        const a = this.nodes[m.aIdx];
        const b = this.nodes[m.bIdx];
        if (segmentIntersectsAABB(a.x, a.y, b.x, b.y, minX, minY, maxX, maxY)) {
          this.status = 'failed';
          this.failReason = `Clearance violation: structure intersects ${box.label ?? 'restricted zone'}.`;
          return;
        }
      }
    }
  }

  private substepNodes(h: number): void {
    // Light aerodynamic damping keeps trusses crisp without feeling underwater
    const drag = Math.exp(-0.55 * h);
    for (const n of this.nodes) {
      if (n.fixed || n.invMass === 0) continue;
      n.prevX = n.x;
      n.prevY = n.y;
      n.vy -= GRAVITY * h;
      n.vx *= drag;
      n.vy *= drag;
      n.x += n.vx * h;
      n.y += n.vy * h;

      // Water drag if node drops into water
      if (n.y < this.level.waterY) {
        n.vx *= 0.96;
        n.vy *= 0.94;
        n.vy += 3.5 * h;
      }
    }
  }

  private substepConstraints(h: number): void {
    const invH2 = 1 / (h * h);
    // 2 Gauss-Seidel passes per substep gives super crisp stiffness even on 40m spans!
    for (let iter = 0; iter < 2; iter++) {
      for (const m of this.members) {
        if (m.broken) continue;
        const a = this.nodes[m.aIdx];
        const b = this.nodes[m.bIdx];
        const wSum = a.invMass + b.invMass;
        if (wSum === 0) continue;

        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 1e-6) continue;

        const spec = MATERIALS[m.material];
        const targetLen = m.currentTargetLength;
        const C = dist - targetLen;

        // Tension-only cables & ropes exert ZERO compression force when slack
        if (spec.tensionOnly && C <= 0) {
          if (iter === 1) {
            m.force = 0;
            m.stress = 0;
          }
          continue;
        }

        // Physical XPBD compliance: alpha = L / (E*A * h^2)
        const compliance = targetLen / Math.max(1e4, spec.ea);
        const alphaTilde = compliance * invH2;
        const dLambda = -C / (wSum + alphaTilde);

        const nx = dx / dist;
        const ny = dy / dist;

        if (a.invMass > 0) {
          a.x -= a.invMass * dLambda * nx;
          a.y -= a.invMass * dLambda * ny;
        }
        if (b.invMass > 0) {
          b.x += b.invMass * dLambda * nx;
          b.y += b.invMass * dLambda * ny;
        }

        if (iter === 1) {
          // Physical axial force F = (E*A / L) * elongation (clamped smoothly with strain)
          const axialForce = (spec.ea / Math.max(0.2, targetLen)) * C;
          // Low-pass filter force across substeps to avoid single-substep contact impulse spikes
          m.force = m.force * 0.78 + axialForce * 0.22;

          let capacity: number;
          if (m.force >= 0) {
            capacity = spec.tensionLimit;
          } else {
            capacity = effectiveCompressionCapacity(m.material, targetLen);
          }

          const util = capacity > 0 ? Math.abs(m.force) / capacity : 0;
          const strain = Math.abs(C) / Math.max(0.2, targetLen);
          const strainUtil = strain / spec.maxStrain;
          const combinedStress = Math.max(util, strainUtil * 0.85);
          m.stress = combinedStress;
          if (combinedStress > m.peakStress) m.peakStress = combinedStress;
          if (combinedStress > this.peakStress) this.peakStress = combinedStress;

          // Fracture check (ignore initial 0.08s settle tick)
          if (this.time > 0.08 && combinedStress >= 1.0) {
            this.breakMember(m, a, b);
          }
        }
      }
    }

    // Derive velocities from XPBD position updates
    const invH = 1 / h;
    for (const n of this.nodes) {
      if (n.fixed || n.invMass === 0) continue;
      n.vx = (n.x - n.prevX) * invH;
      n.vy = (n.y - n.prevY) * invH;
      // Safety clamp for extreme fractures
      const spd = Math.hypot(n.vx, n.vy);
      if (spd > 45) {
        const s = 45 / spd;
        n.vx *= s;
        n.vy *= s;
      }
    }
  }

  private breakMember(m: SimMemberState, a: SimNodeState, b: SimNodeState): void {
    m.broken = true;
    m.breakTime = this.time;
    m.stress = 1.2;
    this.brokenCount++;

    // Record fracture burst event for 3D sparks/splinters & audio crack!
    const mx = 0.5 * (a.x + b.x);
    const my = 0.5 * (a.y + b.y);
    this.breaks.push({
      x: mx,
      y: my,
      material: m.material,
      force: Math.abs(m.force),
      time: this.time,
    });

    // Impart slight realistic elastic recoil kick to surviving ends on snap!
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.max(0.2, Math.hypot(dx, dy));
    const nx = dx / len;
    const ny = dy / len;
    const recoil = Math.sign(m.force || 1) * 1.4;
    if (!a.fixed) {
      a.vx -= nx * recoil;
      a.vy -= ny * recoil;
    }
    if (!b.fixed) {
      b.vx += nx * recoil;
      b.vy += ny * recoil;
    }

    // Spawn two realistic flying structural debris halves!
    const angle = Math.atan2(dy, dx);
    const halfLen = 0.5 * len;
    const mvx = 0.5 * (a.vx + b.vx);
    const mvy = 0.5 * (a.vy + b.vy);
    this.debris.push(
      {
        x: 0.5 * (a.x + mx),
        y: 0.5 * (a.y + my),
        vx: mvx - nx * 1.4 - 0.6,
        vy: mvy - ny * 1.4 + 1.5,
        angle,
        omega: -3.4,
        length: halfLen,
        material: m.material,
        age: 0,
      },
      {
        x: 0.5 * (b.x + mx),
        y: 0.5 * (b.y + my),
        vx: mvx + nx * 1.4 + 0.6,
        vy: mvy + ny * 1.4 + 1.2,
        angle,
        omega: 3.6,
        length: halfLen,
        material: m.material,
        age: 0,
      },
    );
  }

  private substepVehicles(h: number): void {
    const driveableSurfaces = this.collectDriveableSurfaces();

    for (let vIdx = 0; vIdx < this.vehicles.length; vIdx++) {
      const v = this.vehicles[vIdx];
      // Vehicles that fell into water keep bobbing/sinking visibly instead of freezing!
      if (v.finished) {
        // Coast smoothly to a stop past finish flag
        v.vx *= Math.exp(-3.5 * h);
        v.x += v.vx * h;
        v.wheelAngle -= (v.vx / Math.max(0.25, getVehicleSpec(v.type).wheelRadius)) * h;
        continue;
      }

      // Activation logic: check phase & delay
      const canRunInPhase =
        !this.level.hasHydraulicPhase ||
        (v.phase === 0 && this.phase === 0) ||
        (v.phase > 0 && this.phase >= 2);
      if (!canRunInPhase) continue;

      const phaseElapsed = v.phase === 0 ? this.time : this.time - this.phase2StartTime;
      if (phaseElapsed < v.startDelay) continue;
      v.active = true;

      const spec = getVehicleSpec(v.type);
      const halfWb = spec.wheelbase * 0.5;
      const cosA = Math.cos(v.angle);
      const sinA = Math.sin(v.angle);
      const inertia = (spec.mass * (spec.chassisLength * spec.chassisLength + spec.chassisHeight * spec.chassisHeight)) / 12;

      // Gravity on vehicle body
      let fx = 0;
      let fy = -spec.mass * GRAVITY;
      let torque = 0;

      // Wheel suspension raycasts (front and rear)
      const wheelOffsets = [
        { localX: halfWb * v.direction, isFront: true },
        { localX: -halfWb * v.direction, isFront: false },
      ];

      v.groundedFront = false;
      v.groundedRear = false;

      // Determine throttle (Manual for primary vehicle when manualControl=true, Auto-Drive otherwise)
      const useManual = this.manualControl && vIdx === 0;
      const targetSpeed = spec.maxSpeed * v.targetSpeedScale * v.direction;
      let throttle = 0;
      if (useManual) {
        throttle = this.manualInput.brake ? 0 : this.manualInput.throttle;
      } else {
        const speedErr = targetSpeed - v.vx;
        throttle = Math.max(-0.5, Math.min(1, speedErr * 0.45 * v.direction));
      }
      v.throttleInput = throttle;

      for (const w of wheelOffsets) {
        const mountX = v.x + cosA * w.localX;
        const mountY = v.y + sinA * w.localX;
        const maxProbe = spec.wheelRadius + spec.suspensionRest + 0.25;

        // Find highest driveable surface underneath this wheel
        let bestHit: {
          surfaceY: number;
          nx: number;
          ny: number;
          tx: number;
          ty: number;
          memberIdx: number;
          t: number;
          segVy: number;
        } | null = null;

        for (const surf of driveableSurfaces) {
          const minX = Math.min(surf.x1, surf.x2) - 0.08;
          const maxX = Math.max(surf.x1, surf.x2) + 0.08;
          if (mountX < minX || mountX > maxX) continue;
          const dx = surf.x2 - surf.x1;
          if (Math.abs(dx) < 0.05) continue;
          const t = Math.max(0, Math.min(1, (mountX - surf.x1) / dx));
          const sy = surf.y1 + (surf.y2 - surf.y1) * t;
          const clearance = mountY - sy;
          // Wheel must be above surface (or slightly penetrated), within suspension reach
          if (clearance >= -0.45 && clearance <= maxProbe) {
            if (!bestHit || sy > bestHit.surfaceY) {
              const segLen = Math.hypot(dx, surf.y2 - surf.y1);
              let tx = dx / segLen;
              let ty = (surf.y2 - surf.y1) / segLen;
              if (tx < 0) {
                tx = -tx;
                ty = -ty;
              }
              const nx = -ty;
              const ny = tx;
              let segVy = 0;
              if (surf.memberIdx >= 0) {
                const mem = this.members[surf.memberIdx];
                segVy =
                  this.nodes[mem.aIdx].vy * (1 - t) + this.nodes[mem.bIdx].vy * t;
              }
              bestHit = {
                surfaceY: sy,
                nx,
                ny,
                tx,
                ty,
                memberIdx: surf.memberIdx,
                t,
                segVy,
              };
            }
          }
        }

        if (bestHit) {
          const restHeight = spec.wheelRadius + spec.suspensionRest;
          const compression = restHeight - (mountY - bestHit.surfaceY);
          if (compression > 0) {
            if (w.isFront) {
              v.groundedFront = true;
              v.frontWheelPos = { x: mountX, y: bestHit.surfaceY + spec.wheelRadius };
            } else {
              v.groundedRear = true;
              v.rearWheelPos = { x: mountX, y: bestHit.surfaceY + spec.wheelRadius };
            }

            // Velocity of wheel mount point
            const rx = mountX - v.x;
            const ry = mountY - v.y;
            const wheelVx = v.vx - v.omega * ry;
            const wheelVy = v.vy + v.omega * rx;
            const relNormalVel = wheelVx * bestHit.nx + (wheelVy - bestHit.segVy) * bestHit.ny;

            const springF = Math.max(
              0,
              compression * spec.suspensionStiffness - relNormalVel * spec.suspensionDamping,
            );
            const clampedNormalF = Math.min(springF, spec.mass * GRAVITY * 3.8);

            // Normal force on vehicle
            const fnx = bestHit.nx * clampedNormalF;
            const fny = bestHit.ny * clampedNormalF;

            // Traction / driving / braking force along road tangent
            const tangVel = wheelVx * bestHit.tx + wheelVy * bestHit.ty;
            let driveF = 0;
            if (useManual && this.manualInput.brake) {
              driveF = -Math.sign(tangVel) * Math.min(Math.abs(tangVel) * spec.mass * 3, spec.driveForce * 1.1);
            } else {
              const desiredDir = useManual ? v.direction * throttle : v.direction * throttle;
              driveF = desiredDir * (spec.driveForce * 0.55);
              // Speed governor
              if (!useManual && Math.abs(tangVel) > Math.abs(targetSpeed)) {
                driveF -= (tangVel - targetSpeed) * spec.mass * 1.6;
              } else if (useManual && Math.abs(tangVel) > spec.maxSpeed * 1.15 && Math.sign(driveF) === Math.sign(tangVel)) {
                driveF *= 0.1;
              }
              // Gentle rolling resistance when coasting
              if (Math.abs(throttle) < 0.05) {
                driveF -= tangVel * spec.mass * 0.45;
              }
            }

            const ftx = bestHit.tx * driveF;
            const fty = bestHit.ty * driveF;

            const totalWx = fnx + ftx;
            const totalWy = fny + fty;
            fx += totalWx;
            fy += totalWy;
            torque += rx * totalWy - ry * totalWx;

            // Apply equal-and-opposite Newton's 3rd Law reaction impulse onto road beam nodes!
            if (bestHit.memberIdx >= 0) {
              const mem = this.members[bestHit.memberIdx];
              if (!mem.broken) {
                const nA = this.nodes[mem.aIdx];
                const nB = this.nodes[mem.bIdx];
                const wA = 1 - bestHit.t;
                const wB = bestHit.t;
                // Cap single-substep wheel load transfer for stability while preserving authentic weight
                const rxForceX = -totalWx;
                const rxForceY = -totalWy;
                if (nA.invMass > 0) {
                  nA.vx += rxForceX * wA * nA.invMass * h;
                  nA.vy += rxForceY * wA * nA.invMass * h;
                  nA.x += rxForceX * wA * nA.invMass * h * h * 0.5;
                  nA.y += rxForceY * wA * nA.invMass * h * h * 0.5;
                }
                if (nB.invMass > 0) {
                  nB.vx += rxForceX * wB * nB.invMass * h;
                  nB.vy += rxForceY * wB * nB.invMass * h;
                  nB.x += rxForceX * wB * nB.invMass * h * h * 0.5;
                  nB.y += rxForceY * wB * nB.invMass * h * h * 0.5;
                }
              }
            }
          } else {
            // Wheel hovering just above surface
            if (w.isFront) {
              v.frontWheelPos = { x: mountX, y: mountY - spec.suspensionRest };
            } else {
              v.rearWheelPos = { x: mountX, y: mountY - spec.suspensionRest };
            }
          }
        } else {
          if (w.isFront) {
            v.frontWheelPos = { x: mountX, y: mountY - spec.suspensionRest };
          } else {
            v.rearWheelPos = { x: mountX, y: mountY - spec.suspensionRest };
          }
        }
      }

      // Gentle air pitch stabilization so vehicles don't flip wildly on tiny bumps
      torque -= v.omega * inertia * 2.6;
      if (!v.groundedFront && !v.groundedRear) {
        torque -= v.angle * inertia * 1.4;
      }

      // Water buoyancy & splash if vehicle falls into water
      if (v.y < this.level.waterY + 0.3) {
        if (!v.inWater) {
          v.inWater = true;
          this.splashes.push({
            x: v.x,
            y: this.level.waterY,
            intensity: Math.min(2.5, spec.mass / 1500),
            time: this.time,
          });
        }
        fx -= v.vx * spec.mass * 2.2;
        fy += spec.mass * GRAVITY * 0.55 - v.vy * spec.mass * 2.5;
      }

      // Integrate vehicle body
      v.vx += (fx / spec.mass) * h;
      v.vy += (fy / spec.mass) * h;
      v.omega += (torque / inertia) * h;
      v.x += v.vx * h;
      v.y += v.vy * h;
      v.angle = Math.max(-1.35, Math.min(1.35, v.angle + v.omega * h));
      v.wheelAngle -= (v.vx / Math.max(0.25, spec.wheelRadius)) * h;

      // Checkpoints
      for (const cp of this.level.checkpoints ?? []) {
        if (this.checkpointsHit[cp.id]) continue;
        if (cp.vehicleId && cp.vehicleId !== v.id) continue;
        if (Math.hypot(v.x - cp.x, v.y - cp.y) <= cp.radius + spec.chassisLength * 0.4) {
          this.checkpointsHit[cp.id] = true;
        }
      }

      // Goal arrival check
      const reachedGoal =
        v.direction === 1
          ? v.x >= v.goalX && Math.abs(v.y - v.goalY) < 4.5
          : v.x <= v.goalX && Math.abs(v.y - v.goalY) < 4.5;
      if (reachedGoal) {
        v.finished = true;
        v.vx *= 0.25;
      }

      // Failure checks (fell into water or deep canyon, or inverted)
      if (v.y < this.level.waterY - 1.4) {
        v.failed = true;
      }
    }
  }

  private collectDriveableSurfaces(): {
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    memberIdx: number;
  }[] {
    const out: { x1: number; y1: number; x2: number; y2: number; memberIdx: number }[] = [];
    for (const seg of this.level.terrain) {
      if (seg.driveable !== false) {
        out.push({ x1: seg.x1, y1: seg.y1, x2: seg.x2, y2: seg.y2, memberIdx: -1 });
      }
    }
    for (let i = 0; i < this.members.length; i++) {
      const m = this.members[i];
      if (m.broken) continue;
      if (!MATERIALS[m.material].driveable) continue;
      const a = this.nodes[m.aIdx];
      const b = this.nodes[m.bIdx];
      out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, memberIdx: i });
    }
    return out;
  }

  private evaluateRules(): void {
    if (this.status !== 'running') return;

    // Check vehicle failure
    const fallen = this.vehicles.find((v) => v.failed);
    if (fallen) {
      this.status = 'failed';
      this.failReason = `${getVehicleSpec(fallen.type).name} plunged into the chasm!`;
      return;
    }

    // Check obstacle boxes against vehicles
    for (const box of this.level.obstacles ?? []) {
      const minX = box.x - box.width * 0.5;
      const maxX = box.x + box.width * 0.5;
      const minY = box.y - box.height * 0.5;
      const maxY = box.y + box.height * 0.5;
      for (const v of this.vehicles) {
        if (!v.active || v.finished) continue;
        if (v.x >= minX && v.x <= maxX && v.y >= minY && v.y <= maxY) {
          this.status = 'failed';
          this.failReason = `${getVehicleSpec(v.type).name} struck ${box.label ?? 'obstacle'}!`;
          return;
        }
      }
    }

    // Check all vehicles finished + all checkpoints hit + all boats unobstructed
    const allFinished = this.vehicles.every((v) => v.finished);
    if (allFinished) {
      const missedCheckpoint = (this.level.checkpoints ?? []).find((cp) => !this.checkpointsHit[cp.id]);
      if (missedCheckpoint) {
        this.status = 'failed';
        this.failReason = 'Missed checkpoint ring! Route the road through every glowing ring.';
        return;
      }
      if (this.totalCost > this.level.budget && !this.vehicleOverride) {
        this.status = 'won';
        this.failReason = 'Passed, but over budget!';
        return;
      }
      this.status = 'won';
      return;
    }

    // Timeout safeguard for auto-drive
    if (!this.manualControl && this.time > 45) {
      this.status = 'failed';
      this.failReason = 'Timed out — vehicle got stuck or bridge sagged too steeply.';
    }
  }

  getSnapshot(): SimSnapshot {
    return {
      status: this.status,
      time: this.time,
      phase: this.phase,
      hydraulicProgress: this.hydraulicProgress,
      nodes: this.nodes,
      members: this.members,
      vehicles: this.vehicles,
      boats: this.boats,
      checkpointsHit: this.checkpointsHit,
      debris: this.debris,
      breaks: this.breaks,
      splashes: this.splashes,
      peakStress: this.peakStress,
      brokenCount: this.brokenCount,
      totalCost: this.totalCost,
      budget: this.level.budget,
      failReason: this.failReason,
      manualControl: this.manualControl,
    };
  }
}

/** Fast headless simulation runner used by the FERS Auto-Solver and 50-level verifier */
export function runHeadlessSimulation(
  level: LevelSpec,
  blueprint: BridgeBlueprint,
  maxSeconds = 32,
): {
  won: boolean;
  withinBudget: boolean;
  peakStress: number;
  brokenCount: number;
  totalCost: number;
  time: number;
  failReason: string | null;
} {
  const sim = new BridgeSimulation(level, blueprint);
  sim.keepAnimatingAfterOutcome = false;
  sim.start(false);
  const maxSteps = Math.ceil(maxSeconds / FIXED_DT);
  for (let i = 0; i < maxSteps; i++) {
    sim.step(FIXED_DT);
    if (sim.status === 'won' || sim.status === 'failed') break;
  }
  return {
    won: sim.status === 'won',
    withinBudget: sim.totalCost <= level.budget,
    peakStress: sim.peakStress,
    brokenCount: sim.brokenCount,
    totalCost: sim.totalCost,
    time: sim.time,
    failReason: sim.failReason,
  };
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

function segmentIntersectsAABB(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  // Slab / Liang-Barsky intersection test
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const checks: [number, number][] = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-8) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}
