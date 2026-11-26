import * as THREE from 'three';
import type { DroneFollowPreset, DroneState, LevelSpec, SimVehicleState } from '../core/types';

export interface DroneFlyInput {
  forward: number; // -1..1
  strafe: number; // -1..1
  up: number; // -1..1
  orbitYaw: number; // -1..1
  orbitPitch: number; // -1..1
  zoom: number; // -1..1
}

/**
 * Physical 3D Quadcopter Drone + Live Gimbal Camera RenderTarget + Adjustable Follow-Me System.
 * - Parks on the vehicle's hood helipad when stowed.
 * - Flies anywhere around/under/above the bridge in Free-Fly or Follow-Me mode.
 * - Streams live GPU-rendered 3D video straight to the handheld tablet screen.
 * - Acts as the live stereo 3D viewpoint anchor whenever the player puts on the Drone VR Goggles!
 */
export class DroneSystem {
  readonly mesh = new THREE.Group();
  readonly gimbalCamera = new THREE.PerspectiveCamera(64, 16 / 10, 0.25, 360);
  readonly feedTarget: THREE.WebGLRenderTarget;

  private rotors: THREE.Object3D[] = [];
  private statusLed: THREE.Mesh;
  private smoothPos = new THREE.Vector3(0, 4, 8);
  private smoothTarget = new THREE.Vector3(6, 0, 0);
  private lastFeedRenderMs = 0;

  readonly state: DroneState = {
    deployed: false,
    followMe: true,
    preset: 'side_blueprint',
    azimuth: Math.PI / 2, // +Z side profile
    elevation: 0.16,
    distance: 18,
    heightOffset: 0.8,
    posX: -5,
    posY: 1.5,
    posZ: 0.3,
    targetX: 6,
    targetY: 0,
    targetZ: 0,
    tiltX: 0,
    tiltZ: 0,
    rotorPhase: 0,
    gogglesOn: false,
    stressThermal: false,
  };

  constructor(scene: THREE.Scene) {
    this.feedTarget = new THREE.WebGLRenderTarget(512, 320, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });

    this.statusLed = this.buildQuadcopterMesh();
    scene.add(this.mesh);
  }

  private buildQuadcopterMesh(): THREE.Mesh {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.35,
      metalness: 0.55,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      roughness: 0.4,
      metalness: 0.2,
    });
    const armMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.4,
      metalness: 0.6,
    });
    const rotorMat = new THREE.MeshBasicMaterial({
      color: 0xe2e8f0,
      transparent: true,
      opacity: 0.42,
      side: THREE.DoubleSide,
    });

    // Sleek central fuselage
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.11, 0.22), bodyMat);
    this.mesh.add(core);

    const canopy = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 0.16), accentMat);
    canopy.position.set(0.02, 0.075, 0);
    this.mesh.add(canopy);

    // Underslung FPV gimbal camera ball
    const camBall = new THREE.Mesh(
      new THREE.SphereGeometry(0.055, 10, 10),
      new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.85, roughness: 0.15 }),
    );
    camBall.position.set(0.12, -0.08, 0);
    this.mesh.add(camBall);

    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.028, 0.03, 10),
      new THREE.MeshBasicMaterial({ color: 0x22d3ee }),
    );
    lens.rotation.z = Math.PI / 2;
    lens.position.set(0.165, -0.08, 0);
    this.mesh.add(lens);

    // 4 diagonal motor arms + spinning rotors + aviation nav LEDs
    const dirs = [
      [1, 1],
      [1, -1],
      [-1, 1],
      [-1, -1],
    ];
    for (const [sx, sz] of dirs) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.03, 0.035), armMat);
      arm.position.set(sx * 0.18, 0.01, sz * 0.18);
      arm.rotation.y = (sx * sz > 0 ? -1 : 1) * (Math.PI / 4);
      this.mesh.add(arm);

      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.055, 10), bodyMat);
      motor.position.set(sx * 0.28, 0.04, sz * 0.28);
      this.mesh.add(motor);

      const led = new THREE.Mesh(
        new THREE.SphereGeometry(0.018, 6, 6),
        new THREE.MeshBasicMaterial({ color: sx > 0 ? 0x22c55e : 0xef4444 }),
      );
      led.position.set(sx * 0.28, -0.005, sz * 0.28);
      this.mesh.add(led);

      const rotorGroup = new THREE.Group();
      rotorGroup.position.set(sx * 0.28, 0.075, sz * 0.28);
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.006, 0.028), accentMat);
      rotorGroup.add(blade);
      const disk = new THREE.Mesh(new THREE.CircleGeometry(0.145, 14), rotorMat);
      disk.rotation.x = -Math.PI / 2;
      rotorGroup.add(disk);
      this.mesh.add(rotorGroup);
      this.rotors.push(rotorGroup);
    }

    const statusLed = new THREE.Mesh(
      new THREE.SphereGeometry(0.024, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
    );
    statusLed.position.set(-0.16, 0.05, 0);
    this.mesh.add(statusLed);

    return statusLed;
  }

  deploy(level?: LevelSpec): void {
    this.state.deployed = true;
    if (level && this.state.preset === 'side_blueprint') {
      this.state.distance = Math.max(15, Math.min(34, level.span * 0.95));
    }
  }

  recall(): void {
    this.state.deployed = false;
    this.state.gogglesOn = false;
  }

  toggleDeployed(level?: LevelSpec): boolean {
    if (this.state.deployed) {
      this.recall();
    } else {
      this.deploy(level);
    }
    return this.state.deployed;
  }

  setGoggles(on: boolean, level?: LevelSpec): void {
    if (on && !this.state.deployed) {
      this.deploy(level);
    }
    this.state.gogglesOn = on;
  }

  applyPreset(preset: DroneFollowPreset, level?: LevelSpec): void {
    this.state.preset = preset;
    const spanDist = level ? Math.max(15, Math.min(34, level.span * 0.92)) : 19;
    switch (preset) {
      case 'side_blueprint':
        this.state.followMe = true;
        this.state.azimuth = Math.PI / 2;
        this.state.elevation = 0.12;
        this.state.distance = spanDist;
        this.state.heightOffset = 0.8;
        break;
      case 'chase':
        this.state.followMe = true;
        this.state.azimuth = Math.PI; // behind -X looking +X
        this.state.elevation = 0.28;
        this.state.distance = 9.5;
        this.state.heightOffset = 1.4;
        break;
      case 'under_bridge':
        this.state.followMe = true;
        this.state.azimuth = 1.05;
        this.state.elevation = -0.34;
        this.state.distance = 13.5;
        this.state.heightOffset = -1.6;
        break;
      case 'front_low':
        this.state.followMe = true;
        this.state.azimuth = 0.45;
        this.state.elevation = 0.16;
        this.state.distance = 11.0;
        this.state.heightOffset = 0.7;
        break;
      case 'helicopter':
        this.state.followMe = true;
        this.state.azimuth = 2.15;
        this.state.elevation = 0.76;
        this.state.distance = Math.max(22, spanDist * 1.15);
        this.state.heightOffset = 1.5;
        break;
      case 'free':
        this.state.followMe = false;
        break;
    }
  }

  adjustFollowAngles(dAzimuth: number, dElevation: number, dDistance = 0): void {
    this.state.azimuth = normalizeAngle(this.state.azimuth + dAzimuth);
    this.state.elevation = Math.max(-0.65, Math.min(1.38, this.state.elevation + dElevation));
    this.state.distance = Math.max(4.5, Math.min(48, this.state.distance + dDistance));
  }

  setFollowParameters(azimuthDeg: number, elevationDeg: number, distance: number): void {
    this.state.azimuth = (azimuthDeg * Math.PI) / 180;
    this.state.elevation = Math.max(-0.65, Math.min(1.38, (elevationDeg * Math.PI) / 180));
    this.state.distance = Math.max(4.5, Math.min(48, distance));
  }

  resetForLevel(level: LevelSpec, padWorldPos: THREE.Vector3): void {
    this.smoothPos.copy(padWorldPos);
    this.smoothTarget.set(level.span * 0.5, (level.leftDeckY + level.rightDeckY) * 0.5, 0);
    this.state.posX = padWorldPos.x;
    this.state.posY = padWorldPos.y;
    this.state.posZ = padWorldPos.z;
    this.state.distance = Math.max(15, Math.min(34, level.span * 0.92));
  }

  update(
    dt: number,
    level: LevelSpec,
    primaryVehicle: SimVehicleState | undefined,
    isDriving: boolean,
    padWorldPos: THREE.Vector3,
    flyInput: DroneFlyInput,
  ): void {
    const s = this.state;

    // Spin rotors faster when airborne!
    const rotorSpeed = s.deployed ? 38 : 0;
    s.rotorPhase += dt * rotorSpeed;
    for (let i = 0; i < this.rotors.length; i++) {
      this.rotors[i].rotation.y = s.rotorPhase * (i % 2 === 0 ? 1 : -1);
    }

    (this.statusLed.material as THREE.MeshBasicMaterial).color.setHex(
      s.gogglesOn ? 0xf59e0b : s.deployed ? 0x22c55e : 0x38bdf8,
    );

    if (!s.deployed) {
      // Dock cleanly onto vehicle hood helipad
      this.smoothPos.lerp(padWorldPos, Math.min(1, dt * 12));
      this.mesh.position.copy(this.smoothPos);
      this.mesh.rotation.set(0, 0, 0);
      this.mesh.visible = true;
      s.posX = this.smoothPos.x;
      s.posY = this.smoothPos.y;
      s.posZ = this.smoothPos.z;

      // Aim docked camera straight out across the bridge!
      this.gimbalCamera.position.copy(this.smoothPos).add(new THREE.Vector3(0.25, 0.18, 0));
      this.gimbalCamera.lookAt(level.span * 0.5, (level.leftDeckY + level.rightDeckY) * 0.5, 0);
      return;
    }

    // Target focal point: tracks vehicle when driving & Follow-Me enabled, or bridge center when building!
    const desiredTarget = new THREE.Vector3(
      level.span * 0.5,
      (level.leftDeckY + level.rightDeckY) * 0.5 + 0.6,
      0,
    );
    if (s.followMe && primaryVehicle && (isDriving || s.preset === 'chase' || s.preset === 'front_low')) {
      desiredTarget.set(primaryVehicle.x, primaryVehicle.y + 0.6 + s.heightOffset * 0.35, 0);
    } else if (s.followMe) {
      desiredTarget.y += s.heightOffset * 0.4;
    }

    if (s.followMe) {
      // Allow real-time Follow-Me angle adjustments even while driving over the bridge!
      if (Math.abs(flyInput.orbitYaw) > 0.01 || Math.abs(flyInput.strafe) > 0.01) {
        s.azimuth = normalizeAngle(s.azimuth + (flyInput.orbitYaw - flyInput.strafe * 0.85) * dt * 1.6);
      }
      if (Math.abs(flyInput.orbitPitch) > 0.01 || Math.abs(flyInput.up) > 0.01) {
        s.elevation = Math.max(
          -0.65,
          Math.min(1.38, s.elevation + (flyInput.orbitPitch + flyInput.up * 0.7) * dt * 1.2),
        );
      }
      if (Math.abs(flyInput.zoom) > 0.01 || Math.abs(flyInput.forward) > 0.01) {
        s.distance = Math.max(
          4.5,
          Math.min(48, s.distance + (flyInput.zoom - flyInput.forward * 0.85) * dt * 14),
        );
      }

      const cosEl = Math.cos(s.elevation);
      const desiredPos = new THREE.Vector3(
        desiredTarget.x + Math.cos(s.azimuth) * cosEl * s.distance,
        Math.max(level.waterY + 1.2, desiredTarget.y + Math.sin(s.elevation) * s.distance),
        desiredTarget.z + Math.sin(s.azimuth) * cosEl * s.distance,
      );

      const prevX = this.smoothPos.x;
      const prevZ = this.smoothPos.z;
      const lerpFactor = Math.min(1, dt * 6.5);
      this.smoothPos.lerp(desiredPos, lerpFactor);
      this.smoothTarget.lerp(desiredTarget, Math.min(1, dt * 8.0));

      // Bank quadcopter gently into motion!
      const vx = (this.smoothPos.x - prevX) / Math.max(0.005, dt);
      const vz = (this.smoothPos.z - prevZ) / Math.max(0.005, dt);
      s.tiltX = THREE.MathUtils.lerp(s.tiltX, Math.max(-0.28, Math.min(0.28, vz * 0.03)), dt * 6);
      s.tiltZ = THREE.MathUtils.lerp(s.tiltZ, Math.max(-0.28, Math.min(0.28, -vx * 0.03)), dt * 6);
    } else {
      // Full Manual Free-Fly around the entire 3D canyon & bridge!
      const speed = 13.5;
      const camForward = new THREE.Vector3();
      this.gimbalCamera.getWorldDirection(camForward);
      camForward.y = 0;
      if (camForward.lengthSq() < 0.001) camForward.set(1, 0, 0);
      camForward.normalize();
      const camRight = new THREE.Vector3().crossVectors(camForward, new THREE.Vector3(0, 1, 0)).normalize();

      this.smoothPos.addScaledVector(camForward, flyInput.forward * speed * dt);
      this.smoothPos.addScaledVector(camRight, flyInput.strafe * speed * dt);
      this.smoothPos.y = Math.max(level.waterY + 1.1, this.smoothPos.y + flyInput.up * speed * 0.75 * dt);

      // Rotate free-fly look direction with orbitYaw / orbitPitch
      s.azimuth = normalizeAngle(s.azimuth + flyInput.orbitYaw * dt * 1.5);
      s.elevation = Math.max(-0.85, Math.min(0.85, s.elevation + flyInput.orbitPitch * dt * 1.1));
      const lookDist = 14;
      this.smoothTarget.set(
        this.smoothPos.x - Math.cos(s.azimuth) * Math.cos(s.elevation) * lookDist,
        this.smoothPos.y - Math.sin(s.elevation) * lookDist,
        this.smoothPos.z - Math.sin(s.azimuth) * Math.cos(s.elevation) * lookDist,
      );
      s.tiltX = THREE.MathUtils.lerp(s.tiltX, flyInput.strafe * 0.22, dt * 7);
      s.tiltZ = THREE.MathUtils.lerp(s.tiltZ, -flyInput.forward * 0.22, dt * 7);
    }

    // Subtle organic hover bob
    const bob = Math.sin(s.rotorPhase * 0.09) * 0.08;
    s.posX = this.smoothPos.x;
    s.posY = this.smoothPos.y + bob;
    s.posZ = this.smoothPos.z;
    s.targetX = this.smoothTarget.x;
    s.targetY = this.smoothTarget.y;
    s.targetZ = this.smoothTarget.z;

    this.mesh.position.set(s.posX, s.posY, s.posZ);
    this.mesh.lookAt(s.targetX, s.targetY, s.targetZ);
    this.mesh.rotateX(s.tiltX);
    this.mesh.rotateZ(s.tiltZ);
    // Hide the drone chassis itself when the player is looking THROUGH the drone's FPV goggles!
    this.mesh.visible = !s.gogglesOn;

    // Position the drone's stabilized 3D gimbal camera right beneath the nose
    this.gimbalCamera.position.set(s.posX, s.posY - 0.14, s.posZ);
    this.gimbalCamera.lookAt(s.targetX, s.targetY, s.targetZ);
  }

  /** Render live drone camera feed into GPU texture (throttled cleanly in XR for locked 90 FPS!) */
  renderLiveFeed(renderer: THREE.WebGLRenderer, scene: THREE.Scene, nowMs: number, isXR: boolean): void {
    const interval = isXR ? 33 : 18;
    if (nowMs - this.lastFeedRenderMs < interval) return;
    this.lastFeedRenderMs = nowMs;

    const prevXR = renderer.xr.enabled;
    const prevTarget = renderer.getRenderTarget();
    const prevVisible = this.mesh.visible;

    // Temporarily disable XR stereo hijack while rendering the 2D monitor RenderTarget!
    renderer.xr.enabled = false;
    this.mesh.visible = false;
    renderer.setRenderTarget(this.feedTarget);
    renderer.clear();
    renderer.render(scene, this.gimbalCamera);
    renderer.setRenderTarget(prevTarget);
    this.mesh.visible = prevVisible;
    renderer.xr.enabled = prevXR;
  }
}

function normalizeAngle(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}
