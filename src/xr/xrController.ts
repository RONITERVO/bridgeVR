import * as THREE from 'three';
import type { DroneFlyInput } from './drone';

export interface XRInputCallbacks {
  onTabletPointerDown: (uv: THREE.Vector2) => void;
  onTabletPointerMove: (uv: THREE.Vector2) => void;
  onTabletPointerUp: () => void;
  onToggleGoggles: () => void;
  onToggleDrive: () => void;
  onToggleDrone: () => void;
  onOpenSolver: () => void;
  onSessionChanged: (active: boolean) => void;
}

/**
 * Meta Quest 3 WebXR Manager (Touch Plus Controllers + Direct Hand Tracking Poke & Pinch!).
 *
 * - Positions the stereo VR Camera Rig seamlessly either:
 *     (A) Seated inside the active vehicle's 1st-person cockpit facing straight down the bridge (+X), OR
 *     (B) Teleported right onto the flying Quadcopter Drone's 3D stereo gimbal when FPV VR Goggles are ON!
 * - Lets players poke/draw directly on the 3D handheld tablet touchscreen with Quest 3 index fingers OR laser stylus rays!
 * - Lets players pinch/grip the tablet bezel to comfortably reposition/tilt it in front of them!
 * - Lets players physically grab the FPV Drone VR Goggles off the dashboard (or press Y/B) to slip into 3D Drone FPV!
 */
export class QuestXRController {
  readonly xrRig = new THREE.Group();
  private controllers: THREE.XRTargetRaySpace[] = [];
  private controllerGrips: THREE.XRGripSpace[] = [];
  private hands: THREE.XRHandSpace[] = [];
  private laserLines: THREE.Line[] = [];
  private raycaster = new THREE.Raycaster();
  private tempMatrix = new THREE.Matrix4();

  private activeSession: XRSession | null = null;
  private grabbingTabletBy: THREE.Object3D | null = null;
  private grabOffsetPos = new THREE.Vector3();
  private grabOffsetQuat = new THREE.Quaternion();
  private fingerPokeDown = [false, false];
  private laserDrawingIdx = -1;
  private prevButtonPressed = new Map<string, boolean>();

  /** Custom offset when player physically repositions their handheld tablet in VR */
  readonly tabletUserLocalPos = new THREE.Vector3(0.36, -0.22, -0.2);
  readonly tabletUserLocalQuat = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(-0.34, -Math.PI / 2 + 0.28, 0, 'YXZ'),
  );

  // Collected live XR thumbstick / trigger inputs for Driving & Drone Flight
  readonly flyInput: DroneFlyInput = {
    forward: 0,
    strafe: 0,
    up: 0,
    orbitYaw: 0,
    orbitPitch: 0,
    zoom: 0,
  };
  throttleInput = 0;
  brakeInput = false;

  constructor(
    private renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    private tabletGroup: THREE.Group,
    private tabletScreen: THREE.Mesh,
    private tabletBezel: THREE.Mesh,
    private gogglesHitbox: THREE.Mesh,
    private callbacks: XRInputCallbacks,
  ) {
    this.xrRig.add(camera);
    scene.add(this.xrRig);
    this.setupControllersAndHands();
  }

  get isPresenting(): boolean {
    return this.activeSession !== null;
  }

  static async isVRSupported(): Promise<boolean> {
    if (!('xr' in navigator) || !navigator.xr) return false;
    try {
      return await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      return false;
    }
  }

  async toggleVRSession(): Promise<boolean> {
    if (this.activeSession) {
      await this.activeSession.end();
      return false;
    }
    if (!navigator.xr) return false;
    try {
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      });
      this.renderer.xr.setReferenceSpaceType('local-floor');
      this.activeSession = session;
      session.addEventListener('end', () => {
        this.activeSession = null;
        this.callbacks.onSessionChanged(false);
      });
      await this.renderer.xr.setSession(session);
      this.callbacks.onSessionChanged(true);
      return true;
    } catch (err) {
      console.warn('WebXR session request failed:', err);
      return false;
    }
  }

  private setupControllersAndHands(): void {
    const laserGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -2.5),
    ]);

    for (let i = 0; i < 2; i++) {
      const ctrl = this.renderer.xr.getController(i);
      const laserMat = new THREE.LineBasicMaterial({
        color: i === 0 ? 0x38bdf8 : 0xfacc15,
        transparent: true,
        opacity: 0.85,
      });
      const line = new THREE.Line(laserGeo, laserMat);
      ctrl.add(line);
      this.laserLines.push(line);

      // Stylus tip dot for precise touchscreen drawing
      const tip = new THREE.Mesh(
        new THREE.SphereGeometry(0.012, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
      );
      ctrl.add(tip);

      ctrl.addEventListener('selectstart', () => this.onSelectStart(i, ctrl));
      ctrl.addEventListener('selectend', () => this.onSelectEnd(i));
      ctrl.addEventListener('squeezestart', () => this.onSqueezeStart(ctrl));
      ctrl.addEventListener('squeezeend', () => this.onSqueezeEnd(ctrl));

      this.xrRig.add(ctrl);
      this.controllers.push(ctrl);

      const grip = this.renderer.xr.getControllerGrip(i);
      const handleMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.4, metalness: 0.1 });
      const faceMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.3 });
      const ringMat = new THREE.MeshBasicMaterial({ color: i === 0 ? 0x38bdf8 : 0xf59e0b });

      // Sleek Quest 3 Touch Plus ergonomic handle & faceplate
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.015, 0.115, 12), handleMat);
      handle.rotation.x = 0.48;
      handle.position.set(0, -0.032, 0.028);
      grip.add(handle);

      const face = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.026, 0.022, 16), faceMat);
      face.rotation.x = -0.35;
      face.position.set(0, 0.012, -0.01);
      grip.add(face);

      const ledRing = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.0025, 8, 20), ringMat);
      ledRing.rotation.x = Math.PI / 2 - 0.35;
      ledRing.position.set(0, 0.022, -0.012);
      grip.add(ledRing);

      this.xrRig.add(grip);
      this.controllerGrips.push(grip);

      // Quest 3 WebXR Hand Tracking with fingertip poke spheres!
      const hand = this.renderer.xr.getHand(i);
      const pokeTip = new THREE.Mesh(
        new THREE.SphereGeometry(0.011, 8, 8),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee }),
      );
      pokeTip.name = 'index_poke_sphere';
      hand.add(pokeTip);
      this.xrRig.add(hand);
      this.hands.push(hand);
    }
  }

  private raycastFromController(ctrl: THREE.Object3D): THREE.Intersection[] {
    this.tempMatrix.identity().extractRotation(ctrl.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(ctrl.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(this.tempMatrix);
    return this.raycaster.intersectObjects([this.tabletScreen, this.gogglesHitbox, this.tabletBezel], false);
  }

  private onSelectStart(idx: number, ctrl: THREE.Object3D): void {
    const hits = this.raycastFromController(ctrl);
    if (hits.length === 0) return;
    const hit = hits[0];
    if (hit.object === this.gogglesHitbox) {
      this.callbacks.onToggleGoggles();
      return;
    }
    if (hit.object === this.tabletScreen && hit.uv) {
      this.laserDrawingIdx = idx;
      this.callbacks.onTabletPointerDown(hit.uv);
    }
  }

  private onSelectEnd(idx: number): void {
    if (this.laserDrawingIdx === idx) {
      this.laserDrawingIdx = -1;
      this.callbacks.onTabletPointerUp();
    }
  }

  private onSqueezeStart(ctrl: THREE.Object3D): void {
    const hits = this.raycastFromController(ctrl);
    const ctrlPos = new THREE.Vector3().setFromMatrixPosition(ctrl.matrixWorld);
    const gogglesPos = new THREE.Vector3().setFromMatrixPosition(this.gogglesHitbox.matrixWorld);

    // Grab FPV Drone VR Goggles directly off the dash to put them on!
    if (ctrlPos.distanceTo(gogglesPos) < 0.34 || hits.some((h) => h.object === this.gogglesHitbox)) {
      this.callbacks.onToggleGoggles();
      return;
    }

    // Grab the ruggedized handheld tablet to reposition/tilt comfortably in VR!
    const tabPos = new THREE.Vector3().setFromMatrixPosition(this.tabletGroup.matrixWorld);
    if (ctrlPos.distanceTo(tabPos) < 0.45 || hits.some((h) => h.object === this.tabletBezel || h.object === this.tabletScreen)) {
      this.grabbingTabletBy = ctrl;
      const invCtrl = ctrl.matrixWorld.clone().invert();
      const relMat = invCtrl.multiply(this.tabletGroup.matrixWorld);
      relMat.decompose(this.grabOffsetPos, this.grabOffsetQuat, new THREE.Vector3());
    }
  }

  private onSqueezeEnd(ctrl: THREE.Object3D): void {
    if (this.grabbingTabletBy === ctrl) {
      this.grabbingTabletBy = null;
    }
  }

  /** Sync VR Rig pose, gamepad thumbsticks, laser pointer drag, and XR Hand index-finger touchscreen poke! */
  update(cockpitAnchor: THREE.Group, gogglesOn: boolean): void {
    // Reset frame inputs
    this.flyInput.forward = 0;
    this.flyInput.strafe = 0;
    this.flyInput.up = 0;
    this.flyInput.orbitYaw = 0;
    this.flyInput.orbitPitch = 0;
    this.flyInput.zoom = 0;
    this.throttleInput = 0;
    this.brakeInput = false;

    if (!this.activeSession) return;

    // Hide long tablet pointer lasers while wearing Drone FPV VR Goggles for unobstructed 3D sightlines!
    for (const line of this.laserLines) {
      line.visible = !gogglesOn;
    }

    // 1. Read Quest 3 Touch Plus thumbsticks & face buttons
    for (const src of this.activeSession.inputSources) {
      const gp = src.gamepad;
      if (!gp) continue;
      const axX = gp.axes.length >= 4 ? gp.axes[2] : gp.axes[0] ?? 0;
      const axY = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] ?? 0;
      const deadX = Math.abs(axX) > 0.14 ? axX : 0;
      const deadY = Math.abs(axY) > 0.14 ? axY : 0;

      if (src.handedness === 'left') {
        this.flyInput.strafe += deadX;
        this.flyInput.forward -= deadY;
        // Left trigger = brake / reverse
        if (gp.buttons[0]?.value > 0.35) this.brakeInput = true;
        // X button (btn 4): toggle Drone Deploy; Y button (btn 5): Put on/off FPV VR Goggles!
        if (this.wasJustPressed('L4', Boolean(gp.buttons[4]?.pressed))) this.callbacks.onToggleDrone();
        if (this.wasJustPressed('L5', Boolean(gp.buttons[5]?.pressed))) this.callbacks.onToggleGoggles();
      } else if (src.handedness === 'right') {
        this.flyInput.orbitYaw += deadX;
        this.flyInput.orbitPitch -= deadY;
        // Right thumbstick Y also throttles when driving in cockpit!
        this.throttleInput = Math.max(-1, Math.min(1, -deadY));
        // A button (btn 4): Drive/Stop; B button (btn 5): Solver Help!
        if (this.wasJustPressed('R4', Boolean(gp.buttons[4]?.pressed))) this.callbacks.onToggleDrive();
        if (this.wasJustPressed('R5', Boolean(gp.buttons[5]?.pressed))) this.callbacks.onOpenSolver();
      }
    }

    // 2. If holding tablet with grip, smoothly follow hand/controller & persist relative to cockpit!
    if (this.grabbingTabletBy && !gogglesOn) {
      const targetWorld = new THREE.Matrix4()
        .compose(this.grabOffsetPos, this.grabOffsetQuat, new THREE.Vector3(1, 1, 1))
        .premultiply(this.grabbingTabletBy.matrixWorld);
      const localInCockpit = cockpitAnchor.matrixWorld.clone().invert().multiply(targetWorld);
      localInCockpit.decompose(this.tabletUserLocalPos, this.tabletUserLocalQuat, new THREE.Vector3());
    }

    // 3. Laser hover/drag on the 3D touchscreen tablet
    for (let i = 0; i < this.controllers.length; i++) {
      const ctrl = this.controllers[i];
      const hits = this.raycastFromController(ctrl);
      const screenHit = hits.find((h) => h.object === this.tabletScreen && h.uv);
      if (screenHit && screenHit.uv) {
        if (this.laserDrawingIdx === i || this.laserDrawingIdx === -1) {
          this.callbacks.onTabletPointerMove(screenHit.uv);
        }
      }
    }

    // 4. Quest 3 Direct Index-Finger Touch Poke on the 3D Tablet Screen!
    const invTablet = this.tabletScreen.matrixWorld.clone().invert();
    for (let i = 0; i < this.hands.length; i++) {
      const hand = this.hands[i] as unknown as {
        joints?: Record<string, THREE.Object3D>;
      };
      const tip = hand.joints?.['index-finger-tip'];
      if (!tip) continue;
      const worldTip = new THREE.Vector3().setFromMatrixPosition(tip.matrixWorld);
      const localTip = worldTip.clone().applyMatrix4(invTablet);

      const halfW = 0.22;
      const halfH = 0.1475;
      const insideXY = Math.abs(localTip.x) <= halfW && Math.abs(localTip.y) <= halfH;
      const touching = insideXY && localTip.z > -0.025 && localTip.z < 0.022;
      const hovering = insideXY && localTip.z >= 0.022 && localTip.z < 0.09;

      if (touching || hovering) {
        const uv = new THREE.Vector2(
          (localTip.x + halfW) / (halfW * 2),
          (localTip.y + halfH) / (halfH * 2),
        );
        if (touching && !this.fingerPokeDown[i]) {
          this.fingerPokeDown[i] = true;
          this.callbacks.onTabletPointerDown(uv);
        } else {
          this.callbacks.onTabletPointerMove(uv);
        }
      }
      if (!touching && this.fingerPokeDown[i]) {
        this.fingerPokeDown[i] = false;
        this.callbacks.onTabletPointerUp();
      }
    }
  }

  private wasJustPressed(key: string, pressed: boolean): boolean {
    const prev = this.prevButtonPressed.get(key) ?? false;
    this.prevButtonPressed.set(key, pressed);
    return pressed && !prev;
  }
}
