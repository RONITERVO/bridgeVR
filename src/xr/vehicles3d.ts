import * as THREE from 'three';
import { getVehicleSpec } from '../core/vehicles';
import type { SimVehicleState, VehicleType } from '../core/types';

interface ExteriorVehicleRig {
  id: string;
  type: VehicleType;
  group: THREE.Group;
  wheels: THREE.Object3D[];
}

/**
 * Renders:
 *  1. Detailed 3D exterior vehicles for every vehicle in the simulation (seen from Drone / FPV Goggles!)
 *  2. Hyper-immersive 1st-Person VR Cockpit interior attached to Vehicle #1
 *     (transforms dynamically between Car, Pickup, Sports, Bus, Truck, Monster Truck, Semi, and E-Bike handlebars!)
 *     complete with steering wheel, live dashboard telemetry, hood drone helipad, and grabbable FPV Drone VR Goggles!
 */
export class Vehicles3DRenderer {
  readonly vehiclesGroup = new THREE.Group();
  readonly cockpitAnchor = new THREE.Group();
  private exteriorRigs = new Map<string, ExteriorVehicleRig>();

  private cockpitInterior = new THREE.Group();
  private currentCockpitType: VehicleType | null = null;
  private steeringWheel: THREE.Object3D | null = null;
  private dashCanvas: HTMLCanvasElement;
  private dashCtx: CanvasRenderingContext2D;
  private dashTex: THREE.CanvasTexture;
  private dashScreen: THREE.Mesh | null = null;

  /** Physical FPV Drone VR Goggles resting on the dashboard (grabbable in VR or clickable on desktop!) */
  readonly gogglesProp = new THREE.Group();
  readonly gogglesHitbox: THREE.Mesh;

  /** Where the quadcopter drone parks on the hood/front mount before launch */
  readonly dronePadLocalPos = new THREE.Vector3(1.55, 0.25, 0.35);
  /** Eye seat position in cockpit local space (facing +X!) */
  readonly seatEyeLocalPos = new THREE.Vector3(0.05, 0.72, 0.0);

  constructor(scene: THREE.Scene) {
    scene.add(this.vehiclesGroup);
    scene.add(this.cockpitAnchor);
    this.cockpitAnchor.add(this.cockpitInterior);

    // Live digital cockpit instrument cluster canvas
    this.dashCanvas = document.createElement('canvas');
    this.dashCanvas.width = 512;
    this.dashCanvas.height = 160;
    this.dashCtx = this.dashCanvas.getContext('2d')!;
    this.dashTex = new THREE.CanvasTexture(this.dashCanvas);
    this.dashTex.colorSpace = THREE.SRGBColorSpace;

    // Build physical FPV Drone VR Goggles sitting right on the dashboard!
    this.gogglesHitbox = this.buildFpvGogglesProp();
    this.cockpitAnchor.add(this.gogglesProp);
  }

  private buildFpvGogglesProp(): THREE.Mesh {
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.35,
      metalness: 0.45,
    });
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x0891b2,
      emissiveIntensity: 0.75,
      metalness: 0.85,
      roughness: 0.15,
    });
    const strapMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.7 });
    const antMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.3 });

    const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.095, 0.19), bodyMat);
    this.gogglesProp.add(chassis);

    // Glowing stereoscopic FPV visor lenses facing the driver
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.068, 0.165), visorMat);
    visor.position.set(0.055, 0, 0);
    this.gogglesProp.add(visor);

    // Twin FPV stubby diversity antennas on top!
    for (const side of [-0.055, 0.055]) {
      const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.008, 0.085, 8), antMat);
      ant.position.set(0.01, 0.085, side);
      this.gogglesProp.add(ant);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), strapMat);
      tip.position.set(0.01, 0.125, side);
      this.gogglesProp.add(tip);
    }

    // Head strap loop
    const strap = new THREE.Mesh(new THREE.TorusGeometry(0.095, 0.012, 8, 18, Math.PI), strapMat);
    strap.rotation.y = Math.PI / 2;
    strap.rotation.z = Math.PI / 2;
    strap.position.set(-0.04, 0, 0);
    this.gogglesProp.add(strap);

    // Generous invisible raycast hitbox for effortless VR grab / click
    const hitbox = new THREE.Mesh(
      new THREE.BoxGeometry(0.26, 0.24, 0.32),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitbox.name = 'fpv_goggles_hitbox';
    this.gogglesProp.add(hitbox);

    this.gogglesProp.position.set(0.76, 0.42, 0.42);
    this.gogglesProp.rotation.set(0, -0.45, 0);
    return hitbox;
  }

  private ensureCockpit(type: VehicleType): void {
    if (this.currentCockpitType === type) return;
    this.currentCockpitType = type;

    while (this.cockpitInterior.children.length > 0) {
      this.cockpitInterior.remove(this.cockpitInterior.children[0]);
    }
    this.steeringWheel = null;
    this.dashScreen = null;

    const spec = getVehicleSpec(type);
    const dashMat = new THREE.MeshStandardMaterial({ color: 0x182234, roughness: 0.72, metalness: 0.2 });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.5 });
    const bodyMat = new THREE.MeshStandardMaterial({
      color: spec.hexColor,
      roughness: 0.32,
      metalness: 0.45,
    });
    const chromeMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.8, roughness: 0.25 });

    if (type === 'bicycle') {
      // Open-air E-Bike cockpit: stem, handlebars, grips, bell, mini-display, front wheel & fender!
      this.seatEyeLocalPos.set(-0.18, 1.02, 0);
      this.dronePadLocalPos.set(0.65, 0.62, 0.0);

      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.03, 0.55, 10), chromeMat);
      stem.position.set(0.52, 0.42, 0);
      stem.rotation.z = 0.28;
      this.cockpitInterior.add(stem);

      const barsGroup = new THREE.Group();
      barsGroup.position.set(0.45, 0.66, 0);
      const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.72, 10), chromeMat);
      bar.rotation.x = Math.PI / 2;
      barsGroup.add(bar);

      for (const side of [-1, 1]) {
        const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.16, 10), dashMat);
        grip.rotation.x = Math.PI / 2;
        grip.position.z = side * 0.3;
        barsGroup.add(grip);
      }

      // E-Bike handlebar display
      this.dashScreen = new THREE.Mesh(
        new THREE.PlaneGeometry(0.16, 0.065),
        new THREE.MeshBasicMaterial({ map: this.dashTex }),
      );
      this.dashScreen.position.set(-0.02, 0.055, 0);
      this.dashScreen.rotation.y = -Math.PI / 2;
      this.dashScreen.rotation.x = -0.35;
      barsGroup.add(this.dashScreen);

      this.steeringWheel = barsGroup;
      this.cockpitInterior.add(barsGroup);

      // Front fender visible below handlebars
      const fender = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 0.11), bodyMat);
      fender.position.set(0.66, 0.28, 0);
      this.cockpitInterior.add(fender);

      // Mount goggles neatly on right handlebar basket clip
      this.gogglesProp.position.set(0.48, 0.62, 0.34);
      this.gogglesProp.rotation.set(0, -0.5, 0);
      return;
    }

    // Enclosed Vehicle Cockpit (Car / Pickup / Sports / Bus / Truck / Monster / Semi)
    const isTallCab = type === 'truck' || type === 'bus' || type === 'semi' || type === 'monster';
    const cabWidth = Math.min(2.15, spec.chassisWidth * 0.92);
    const halfW = cabWidth * 0.5;
    const eyeY = isTallCab ? 1.18 : 0.74;
    const dashY = eyeY - 0.38;

    this.seatEyeLocalPos.set(-0.08, eyeY, 0);
    this.dronePadLocalPos.set(isTallCab ? 1.45 : 1.55, dashY + 0.04, 0.28);

    // Sculpted Dashboard Console
    const dash = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.34, cabWidth), dashMat);
    dash.position.set(0.65, dashY - 0.08, 0);
    this.cockpitInterior.add(dash);

    // Hood visible straight ahead through the windshield!
    const hoodLen = type === 'bus' ? 0.55 : type === 'semi' ? 1.7 : 1.35;
    const hood = new THREE.Mesh(new THREE.BoxGeometry(hoodLen, 0.18, cabWidth * 0.95), bodyMat);
    hood.position.set(0.92 + hoodLen * 0.5, dashY - 0.06, 0);
    hood.rotation.z = -0.05;
    this.cockpitInterior.add(hood);

    // Yellow-and-black Drone Launch Helipad painted on the hood!
    const pad = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.25, 0.02, 16),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.6 }),
    );
    pad.position.set(this.dronePadLocalPos.x, dashY + 0.015, this.dronePadLocalPos.z);
    this.cockpitInterior.add(pad);

    // Live Glowing Digital Speedometer / Telemetry Gauge Panel
    this.dashScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.46, 0.145),
      new THREE.MeshBasicMaterial({ map: this.dashTex }),
    );
    this.dashScreen.position.set(0.37, dashY + 0.045, -0.04);
    this.dashScreen.rotation.y = -Math.PI / 2;
    this.dashScreen.rotation.z = 0;
    this.cockpitInterior.add(this.dashScreen);

    // Steering Wheel (centered slightly for VR comfort so left hand holds tablet naturally!)
    const wheelGroup = new THREE.Group();
    wheelGroup.position.set(0.32, dashY + 0.08, -0.04);
    wheelGroup.rotation.y = -Math.PI / 2;
    wheelGroup.rotation.x = -0.32;

    const rimRadius = isTallCab ? 0.2 : 0.165;
    const rim = new THREE.Mesh(new THREE.TorusGeometry(rimRadius, 0.022, 10, 24), trimMat);
    wheelGroup.add(rim);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.048, 0.03, 12), dashMat);
    hub.rotation.x = Math.PI / 2;
    wheelGroup.add(hub);
    for (let s = 0; s < 3; s++) {
      const a = (s * Math.PI * 2) / 3 + Math.PI / 2;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.024, rimRadius * 0.9, 0.018), chromeMat);
      spoke.position.set(Math.cos(a) * rimRadius * 0.45, Math.sin(a) * rimRadius * 0.45, 0);
      spoke.rotation.z = a - Math.PI / 2;
      wheelGroup.add(spoke);
    }
    this.steeringWheel = wheelGroup;
    this.cockpitInterior.add(wheelGroup);

    // Sleek A-Pillars & Roof Header Framing the Panoramic Windshield
    const pillarH = isTallCab ? 0.88 : 0.68;
    const pillarMat = type === 'monster' ? new THREE.MeshStandardMaterial({ color: 0x22d3ee, metalness: 0.5 }) : bodyMat;
    for (const side of [-1, 1]) {
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.042, pillarH, 8), pillarMat);
      pillar.position.set(0.62, dashY + pillarH * 0.48, side * (halfW - 0.04));
      pillar.rotation.z = type === 'bus' ? 0.12 : 0.44;
      this.cockpitInterior.add(pillar);

      // Door sill armrests
      const door = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.36, 0.08), dashMat);
      door.position.set(0.08, dashY - 0.14, side * halfW);
      this.cockpitInterior.add(door);

      // Side mirror
      const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.13, 0.2), bodyMat);
      mirror.position.set(0.68, dashY + 0.18, side * (halfW + 0.14));
      this.cockpitInterior.add(mirror);
    }

    // Roof crossbar
    const roofBar = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.07, cabWidth + 0.06), dashMat);
    roofBar.position.set(0.32, dashY + pillarH * 0.9, 0);
    this.cockpitInterior.add(roofBar);

    // Seat floor pan
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.08, cabWidth), dashMat);
    floor.position.set(0.05, dashY - 0.48, 0);
    this.cockpitInterior.add(floor);

    // Position the grabbable FPV Drone VR Goggles right on the right side of the dashboard!
    this.gogglesProp.position.set(0.56, dashY + 0.15, 0.44);
    this.gogglesProp.rotation.set(0, -0.52, 0);
  }

  private createExteriorVehicle(v: SimVehicleState): ExteriorVehicleRig {
    const spec = getVehicleSpec(v.type);
    const group = new THREE.Group();
    const wheels: THREE.Object3D[] = [];

    const bodyMat = new THREE.MeshStandardMaterial({
      color: spec.hexColor,
      roughness: 0.35,
      metalness: 0.4,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: spec.accentColor,
      roughness: 0.45,
      metalness: 0.3,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.12,
      metalness: 0.85,
    });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.9 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.75, roughness: 0.25 });
    const headMat = new THREE.MeshBasicMaterial({ color: 0xfef08a });
    const tailMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });

    const dir = v.direction;

    if (v.type === 'bicycle') {
      // Sleek E-Bike frame + stylized rider silhouette
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.1, 0.1), bodyMat);
      frame.position.set(0, 0.32, 0);
      group.add(frame);
      const seatPost = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.58, 0.1), accentMat);
      seatPost.position.set(-0.22 * dir, 0.55, 0);
      group.add(seatPost);
      const rider = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.42, 6, 10), accentMat);
      rider.position.set(-0.18 * dir, 1.0, 0);
      group.add(rider);
      const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 10), bodyMat);
      helmet.position.set(-0.12 * dir, 1.44, 0);
      group.add(helmet);
    } else {
      // Lower chassis body
      const lowerH = spec.chassisHeight * (v.type === 'bus' ? 0.82 : 0.46);
      const lower = new THREE.Mesh(
        new THREE.BoxGeometry(spec.chassisLength, lowerH, spec.chassisWidth),
        bodyMat,
      );
      lower.position.set(0, lowerH * 0.5, 0);
      lower.castShadow = true;
      group.add(lower);

      // Cabin / Cargo Box depending on vehicle class
      if (v.type === 'truck' || v.type === 'semi') {
        const cabLen = spec.chassisLength * 0.32;
        const cab = new THREE.Mesh(
          new THREE.BoxGeometry(cabLen, spec.chassisHeight * 0.65, spec.chassisWidth * 0.96),
          bodyMat,
        );
        cab.position.set(dir * (spec.chassisLength * 0.5 - cabLen * 0.55), lowerH + spec.chassisHeight * 0.26, 0);
        cab.castShadow = true;
        group.add(cab);

        const cargoLen = spec.chassisLength * 0.64;
        const cargo = new THREE.Mesh(
          new THREE.BoxGeometry(cargoLen, spec.chassisHeight * 0.72, spec.chassisWidth),
          accentMat,
        );
        cargo.position.set(-dir * (spec.chassisLength * 0.5 - cargoLen * 0.52), lowerH + spec.chassisHeight * 0.3, 0);
        cargo.castShadow = true;
        group.add(cargo);
      } else if (v.type === 'bus') {
        const winStrip = new THREE.Mesh(
          new THREE.BoxGeometry(spec.chassisLength * 0.9, spec.chassisHeight * 0.35, spec.chassisWidth + 0.04),
          glassMat,
        );
        winStrip.position.set(0, spec.chassisHeight * 0.58, 0);
        group.add(winStrip);
      } else {
        const cabLen = v.type === 'pickup' ? spec.chassisLength * 0.42 : spec.chassisLength * 0.56;
        const cab = new THREE.Mesh(
          new THREE.BoxGeometry(cabLen, spec.chassisHeight * 0.46, spec.chassisWidth * 0.86),
          glassMat,
        );
        const cabX = v.type === 'pickup' ? dir * 0.45 : -dir * 0.15;
        cab.position.set(cabX, lowerH + spec.chassisHeight * 0.2, 0);
        cab.castShadow = true;
        group.add(cab);

        const roof = new THREE.Mesh(
          new THREE.BoxGeometry(cabLen * 0.88, 0.12, spec.chassisWidth * 0.88),
          bodyMat,
        );
        roof.position.set(cabX, lowerH + spec.chassisHeight * 0.44, 0);
        group.add(roof);

        if (v.type === 'sports') {
          const wing = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, spec.chassisWidth * 0.92), accentMat);
          wing.position.set(-dir * (spec.chassisLength * 0.44), lowerH + 0.28, 0);
          group.add(wing);
        }
      }

      // Headlights & Taillights
      for (const side of [-1, 1]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.18, 0.28), headMat);
        hl.position.set(dir * (spec.chassisLength * 0.5 + 0.02), lowerH * 0.55, side * spec.chassisWidth * 0.34);
        group.add(hl);
        const tl = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.16, 0.28), tailMat);
        tl.position.set(-dir * (spec.chassisLength * 0.5 + 0.02), lowerH * 0.55, side * spec.chassisWidth * 0.34);
        group.add(tl);
      }
    }

    // Wheels (2 inline for bike, 4 for all cars/trucks!)
    const halfWb = spec.wheelbase * 0.5;
    const zOffsets = v.type === 'bicycle' ? [0] : [-spec.chassisWidth * 0.48, spec.chassisWidth * 0.48];
    const tireWidth = v.type === 'bicycle' ? 0.1 : v.type === 'monster' ? 0.54 : 0.28;

    for (const xOff of [-halfWb, halfWb]) {
      for (const zOff of zOffsets) {
        const wg = new THREE.Group();
        const tire = new THREE.Mesh(
          new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, tireWidth, 16),
          tireMat,
        );
        tire.rotation.x = Math.PI / 2;
        wg.add(tire);

        const rim = new THREE.Mesh(
          new THREE.CylinderGeometry(spec.wheelRadius * 0.58, spec.wheelRadius * 0.58, tireWidth + 0.02, 10),
          rimMat,
        );
        rim.rotation.x = Math.PI / 2;
        wg.add(rim);

        // Spoke bar so wheel rotation is visibly crisp!
        const bar = new THREE.Mesh(
          new THREE.BoxGeometry(spec.wheelRadius * 1.1, 0.06, tireWidth + 0.04),
          accentMat,
        );
        wg.add(bar);

        wg.position.set(xOff, -spec.suspensionRest * 0.5, zOff);
        group.add(wg);
        wheels.push(wg);
      }
    }

    return { id: v.id, type: v.type, group, wheels };
  }

  sync(
    vehicles: SimVehicleState[],
    showCockpitInterior: boolean,
    gogglesOn: boolean,
    peakStress: number,
    budgetUsed: number,
    budgetMax: number,
    isDriving: boolean,
  ): void {
    const activeIds = new Set<string>();

    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      activeIds.add(v.id);

      let rig = this.exteriorRigs.get(v.id);
      if (!rig || rig.type !== v.type) {
        if (rig) this.vehiclesGroup.remove(rig.group);
        rig = this.createExteriorVehicle(v);
        this.exteriorRigs.set(v.id, rig);
        this.vehiclesGroup.add(rig.group);
      }

      rig.group.position.set(v.x, v.y, 0);
      rig.group.rotation.z = v.angle;
      for (const w of rig.wheels) {
        w.rotation.z = v.wheelAngle;
      }

      // Hide exterior shell of primary vehicle when player is seated inside its 1st-person cockpit!
      // Show exterior shell whenever watching from Drone / FPV Goggles!
      rig.group.visible = !(i === 0 && showCockpitInterior);

      if (i === 0) {
        this.ensureCockpit(v.type);
        this.cockpitAnchor.position.set(v.x, v.y, 0);
        this.cockpitAnchor.rotation.set(0, v.direction === 1 ? 0 : Math.PI, v.direction * v.angle);
        this.cockpitInterior.visible = showCockpitInterior;
        this.gogglesProp.visible = showCockpitInterior && !gogglesOn;

        if (this.steeringWheel) {
          // Subtle steering vibration while driving
          this.steeringWheel.rotation.z = isDriving ? Math.sin(v.x * 1.6) * 0.09 : 0;
        }

        const speedKmh = Math.round(Math.abs(v.vx) * 3.6);
        this.drawDashboard(speedKmh, peakStress, budgetUsed, budgetMax, isDriving, v.type);
      }
    }

    for (const [id, rig] of this.exteriorRigs) {
      if (!activeIds.has(id)) {
        this.vehiclesGroup.remove(rig.group);
        this.exteriorRigs.delete(id);
      }
    }
  }

  getDriverEyeWorldPosition(out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(this.seatEyeLocalPos);
    return this.cockpitAnchor.localToWorld(out);
  }

  getDronePadWorldPosition(out = new THREE.Vector3()): THREE.Vector3 {
    out.copy(this.dronePadLocalPos);
    return this.cockpitAnchor.localToWorld(out);
  }

  private drawDashboard(
    speedKmh: number,
    peakStress: number,
    cost: number,
    budget: number,
    isDriving: boolean,
    type: VehicleType,
  ): void {
    const ctx = this.dashCtx;
    ctx.fillStyle = '#09111f';
    ctx.fillRect(0, 0, 512, 160);

    ctx.strokeStyle = '#1e3a5f';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, 504, 152);

    // Speed readout
    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 62px monospace';
    ctx.textAlign = 'left';
    ctx.fillText(String(speedKmh).padStart(2, '0'), 24, 90);
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 20px system-ui, sans-serif';
    ctx.fillText('KM/H', 112, 90);
    ctx.fillText(getVehicleSpec(type).name.toUpperCase(), 24, 134);

    // Mode pill
    ctx.fillStyle = isDriving ? '#16a34a' : '#0284c7';
    ctx.fillRect(218, 22, 126, 36);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 20px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(isDriving ? 'DRIVE' : 'PARK / CAD', 281, 47);

    // Stress meter
    const pct = Math.min(120, Math.round(peakStress * 100));
    ctx.textAlign = 'right';
    ctx.fillStyle = pct > 85 ? '#ef4444' : pct > 60 ? '#facc15' : '#22c55e';
    ctx.font = 'bold 34px monospace';
    ctx.fillText(`${pct}%`, 488, 66);
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 16px system-ui, sans-serif';
    ctx.fillText('PEAK STRESS', 488, 92);

    // Budget
    ctx.fillStyle = cost <= budget ? '#e2e8f0' : '#f87171';
    ctx.font = 'bold 20px monospace';
    ctx.fillText(`$${cost.toLocaleString()} / $${budget.toLocaleString()}`, 488, 134);

    this.dashTex.needsUpdate = true;
  }
}
