import * as THREE from 'three';
import {
  addSegmentedBeam,
  computeBlueprintCost,
  findMemberNearPoint,
  findNodeNear,
  removeMember,
  snapCoord,
  toggleSplitJoint,
} from '../core/blueprint';
import { MATERIALS, MATERIAL_ORDER, memberCost, memberLength } from '../core/materials';
import { BIOMES } from '../levels/biomes';
import type {
  BridgeBlueprint,
  DroneState,
  FemAnalysisReport,
  LevelSpec,
  MaterialId,
  SimSnapshot,
} from '../core/types';

export type TabletTool = MaterialId | 'erase' | 'split';
export type TabletScreenMode = 'game' | 'game_pip' | 'drone_full';

export interface TabletCallbacks {
  onBeforeMutate: () => void;
  onBlueprintChanged: (kind: 'build' | 'erase' | 'split') => void;
  onUndo: () => void;
  onRedo: () => void;
  onClear: () => void;
  onToggleDrive: () => void;
  onOpenSolver: () => void;
  onToggleDrone: () => void;
  onToggleGoggles: () => void;
  onCycleFollowPreset: () => void;
  onToggleStress: () => void;
  onPrevLevel: () => void;
  onNextLevel: () => void;
  onToast: (msg: string) => void;
}

interface HitButton {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  action: () => void;
}

/**
 * Interactive Ruggedized Touchscreen Tablet running the classic Android Bridge Builder game!
 *
 * - Renders at crisp 1024x680 onto a CanvasTexture mounted inside the 3D physical tablet in your VR cockpit/hand.
 * - Can ALSO be mirrored 1:1 into an ergonomic popped-up desktop/touchscreen overlay canvas!
 * - Supports direct fingertip poking (Quest 3 hand tracking), controller laser raycast, and mouse/touch dragging.
 * - Composites the live GPU WebGLRenderTarget video feed from the flying quadcopter drone in PiP or Full-Screen!
 */
export class EngineeringTablet {
  readonly width = 1024;
  readonly height = 680;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly texture: THREE.CanvasTexture;

  /** Physical 3D tablet group (grabbable in Quest 3 VR!) */
  readonly group = new THREE.Group();
  readonly screenMesh: THREE.Mesh;
  readonly bezelMesh: THREE.Mesh;
  readonly droneFeedQuad: THREE.Mesh;

  // Tablet physical dimensions in meters (ergonomic iPad-Pro-sized field tablet)
  readonly physW = 0.44;
  readonly physH = 0.295;

  // Interactive game state
  tool: TabletTool = 'road';
  screenMode: TabletScreenMode = 'game';
  gridSnap = 0.5;
  showStressOverlay = true;
  hydraulicRatio = -0.38;

  private buttons: HitButton[] = [];
  private pointerDown = false;
  private dragStartWorld: { x: number; y: number } | null = null;
  private dragCurrentWorld: { x: number; y: number } | null = null;
  private hoverWorld: { x: number; y: number } | null = null;
  private hoverPixel: { x: number; y: number } | null = null;
  private ripples: Array<{ x: number; y: number; born: number }> = [];

  // View transform from bridge 2D meters -> tablet canvas pixels
  private viewRect = { x: 16, y: 66, w: 992, h: 504 };
  private worldMinX = -4;
  private worldMaxX = 18;
  private worldMinY = -8;
  private worldMaxY = 9;

  // Optional 2D mirror canvas for popped-up desktop/mobile ergonomics
  private mirrorCanvas: HTMLCanvasElement | null = null;
  private mirrorCtx: CanvasRenderingContext2D | null = null;

  constructor(
    private callbacks: TabletCallbacks,
    droneFeedTexture: THREE.Texture,
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.ctx = this.canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 4;

    // Build sleek ruggedized 3D field tablet shell
    const bezelMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.42,
      metalness: 0.45,
    });
    const bumperMat = new THREE.MeshStandardMaterial({
      color: 0xf97316,
      roughness: 0.6,
      metalness: 0.15,
    });

    this.bezelMesh = new THREE.Mesh(
      new THREE.BoxGeometry(this.physW + 0.036, this.physH + 0.032, 0.018),
      bezelMat,
    );
    this.bezelMesh.name = 'tablet_bezel';
    this.group.add(this.bezelMesh);

    // Orange rubberized corner bumpers (makes it unmistakably tactile & easy to grab in VR!)
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        const corner = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.048, 0.022), bumperMat);
        corner.position.set(sx * (this.physW * 0.5 + 0.002), sy * (this.physH * 0.5 + 0.002), 0);
        this.group.add(corner);
      }
    }

    // Main touchscreen display plane
    this.screenMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(this.physW, this.physH),
      new THREE.MeshBasicMaterial({ map: this.texture }),
    );
    this.screenMesh.position.z = 0.01;
    this.screenMesh.name = 'tablet_screen';
    this.group.add(this.screenMesh);

    // Live GPU-streamed Drone FPV Video Quad layered cleanly onto the 3D tablet screen!
    this.droneFeedQuad = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: droneFeedTexture }),
    );
    this.droneFeedQuad.position.z = 0.0115;
    this.droneFeedQuad.visible = false;
    this.group.add(this.droneFeedQuad);
  }

  attachMirrorCanvas(canvas: HTMLCanvasElement | null): void {
    this.mirrorCanvas = canvas;
    this.mirrorCtx = canvas ? canvas.getContext('2d') : null;
  }

  setScreenMode(mode: TabletScreenMode): void {
    this.screenMode = mode;
    this.updateDroneQuadPlacement();
  }

  private updateDroneQuadPlacement(): void {
    if (this.screenMode === 'game') {
      this.droneFeedQuad.visible = false;
      return;
    }
    this.droneFeedQuad.visible = true;
    if (this.screenMode === 'game_pip') {
      // Top-right Picture-in-Picture live drone monitor inset!
      const wFrac = 0.3;
      const hFrac = 0.29;
      this.droneFeedQuad.scale.set(this.physW * wFrac, this.physH * hFrac, 1);
      this.droneFeedQuad.position.set(
        this.physW * (0.5 - wFrac * 0.5 - 0.03),
        this.physH * (0.5 - hFrac * 0.5 - 0.13),
        0.0115,
      );
    } else {
      // Full-screen live drone monitor inside the tablet frame!
      const wFrac = 0.94;
      const hFrac = 0.72;
      this.droneFeedQuad.scale.set(this.physW * wFrac, this.physH * hFrac, 1);
      this.droneFeedQuad.position.set(0, this.physH * 0.01, 0.0115);
    }
  }

  fitToLevel(level: LevelSpec): void {
    const padX = Math.max(3.5, level.span * 0.16);
    this.worldMinX = -padX;
    this.worldMaxX = level.span + padX;
    const minAnchorY = level.anchors.reduce((m, a) => Math.min(m, a.y), level.waterY);
    const maxAnchorY = level.anchors.reduce((m, a) => Math.max(m, a.y), Math.max(level.leftDeckY, level.rightDeckY) + 6);
    this.worldMinY = Math.min(level.waterY - 1.5, minAnchorY - 2.0);
    this.worldMaxY = Math.max(maxAnchorY + 3.2, Math.max(level.leftDeckY, level.rightDeckY) + 7.5);

    // Ensure aspect-ratio preserving 1:1 grid squares!
    const rectW = this.viewRect.w;
    const rectH = this.viewRect.h;
    const worldW = this.worldMaxX - this.worldMinX;
    const worldH = this.worldMaxY - this.worldMinY;
    const scaleX = rectW / worldW;
    const scaleY = rectH / worldH;
    if (scaleX < scaleY) {
      const targetH = rectH / scaleX;
      const midY = 0.5 * (this.worldMinY + this.worldMaxY);
      this.worldMinY = midY - targetH * 0.5;
      this.worldMaxY = midY + targetH * 0.5;
    } else {
      const targetW = rectW / scaleY;
      const midX = 0.5 * (this.worldMinX + this.worldMaxX);
      this.worldMinX = midX - targetW * 0.5;
      this.worldMaxX = midX + targetW * 0.5;
    }

    // Default to Road if current tool is locked
    if (this.tool !== 'erase' && this.tool !== 'split' && !level.allowedMaterials.includes(this.tool)) {
      this.tool = 'road';
    }
  }

  worldToPixel(wx: number, wy: number): { x: number; y: number } {
    const u = (wx - this.worldMinX) / (this.worldMaxX - this.worldMinX);
    const v = (wy - this.worldMinY) / (this.worldMaxY - this.worldMinY);
    return {
      x: this.viewRect.x + u * this.viewRect.w,
      y: this.viewRect.y + (1 - v) * this.viewRect.h,
    };
  }

  pixelToWorld(px: number, py: number): { x: number; y: number } {
    const u = (px - this.viewRect.x) / this.viewRect.w;
    const v = 1 - (py - this.viewRect.y) / this.viewRect.h;
    return {
      x: this.worldMinX + u * (this.worldMaxX - this.worldMinX),
      y: this.worldMinY + v * (this.worldMaxY - this.worldMinY),
    };
  }

  uvToPixel(uv: THREE.Vector2): { x: number; y: number } {
    return {
      x: uv.x * this.width,
      y: (1 - uv.y) * this.height,
    };
  }

  handlePointerDown(
    px: number,
    py: number,
    level: LevelSpec,
    blueprint: BridgeBlueprint,
    isDriving: boolean,
  ): void {
    this.ripples.push({ x: px, y: py, born: performance.now() });
    this.hoverPixel = { x: px, y: py };

    // Check touch buttons first!
    for (const btn of this.buttons) {
      if (px >= btn.x && px <= btn.x + btn.w && py >= btn.y && py <= btn.y + btn.h) {
        btn.action();
        return;
      }
    }

    if (this.screenMode === 'drone_full' || isDriving) return;

    // Inside main Android bridge builder canvas?
    if (
      px >= this.viewRect.x &&
      px <= this.viewRect.x + this.viewRect.w &&
      py >= this.viewRect.y &&
      py <= this.viewRect.y + this.viewRect.h
    ) {
      const w = this.pixelToWorld(px, py);
      if (this.tool === 'erase') {
        const hitMember = findMemberNearPoint(blueprint, w.x, w.y, 0.65);
        if (hitMember) {
          this.callbacks.onBeforeMutate();
          removeMember(blueprint, hitMember.id);
          this.callbacks.onBlueprintChanged('erase');
        }
        this.pointerDown = true;
        return;
      }

      if (this.tool === 'split') {
        const hitNode = findNodeNear(blueprint, w.x, w.y, 0.75);
        if (hitNode && !hitNode.fixed) {
          this.callbacks.onBeforeMutate();
          toggleSplitJoint(blueprint, hitNode.id);
          this.callbacks.onBlueprintChanged('split');
          this.callbacks.onToast(
            hitNode.isSplit ? 'Split Joint enabled (opens on hydraulic phase).' : 'Split Joint locked.',
          );
        } else {
          this.callbacks.onToast('Tap an interior joint dot to toggle Split Joint.');
        }
        return;
      }

      // Snap start point to existing joint or grid dot
      const near = findNodeNear(blueprint, w.x, w.y, 0.65);
      const startPt = near
        ? { x: near.x, y: near.y }
        : { x: snapCoord(w.x, this.gridSnap), y: snapCoord(w.y, this.gridSnap) };

      this.pointerDown = true;
      this.dragStartWorld = startPt;
      this.dragCurrentWorld = startPt;
    }
  }

  handlePointerMove(
    px: number,
    py: number,
    blueprint: BridgeBlueprint,
    isDriving: boolean,
  ): void {
    this.hoverPixel = { x: px, y: py };
    if (
      px < this.viewRect.x ||
      px > this.viewRect.x + this.viewRect.w ||
      py < this.viewRect.y ||
      py > this.viewRect.y + this.viewRect.h
    ) {
      this.hoverWorld = null;
      return;
    }

    const w = this.pixelToWorld(px, py);
    const near = findNodeNear(blueprint, w.x, w.y, 0.65);
    this.hoverWorld = near
      ? { x: near.x, y: near.y }
      : { x: snapCoord(w.x, this.gridSnap), y: snapCoord(w.y, this.gridSnap) };

    if (!this.pointerDown || isDriving || this.screenMode === 'drone_full') return;

    if (this.tool === 'erase') {
      const hitMember = findMemberNearPoint(blueprint, w.x, w.y, 0.6);
      if (hitMember) {
        this.callbacks.onBeforeMutate();
        removeMember(blueprint, hitMember.id);
        this.callbacks.onBlueprintChanged('erase');
      }
    } else if (this.dragStartWorld) {
      this.dragCurrentWorld = this.hoverWorld;
    }
  }

  handlePointerUp(level: LevelSpec, blueprint: BridgeBlueprint, isDriving: boolean): void {
    if (!this.pointerDown) return;
    this.pointerDown = false;

    if (
      !isDriving &&
      this.screenMode !== 'drone_full' &&
      this.dragStartWorld &&
      this.dragCurrentWorld &&
      this.tool !== 'erase' &&
      this.tool !== 'split'
    ) {
      const dist = memberLength(
        this.dragStartWorld.x,
        this.dragStartWorld.y,
        this.dragCurrentWorld.x,
        this.dragCurrentWorld.y,
      );
      if (dist >= 0.45) {
        this.callbacks.onBeforeMutate();
        const res = addSegmentedBeam(
          blueprint,
          this.dragStartWorld.x,
          this.dragStartWorld.y,
          this.dragCurrentWorld.x,
          this.dragCurrentWorld.y,
          this.tool,
          level.allowedMaterials,
          this.hydraulicRatio,
        );
        if (res.added.length > 0) {
          this.callbacks.onBlueprintChanged('build');
        } else if (res.reason) {
          this.callbacks.onToast(res.reason);
        }
      }
    }

    this.dragStartWorld = null;
    this.dragCurrentWorld = null;
  }

  /** Render the bright, iconic classic Android Bridge Builder touchscreen game onto the tablet! */
  render(
    level: LevelSpec,
    blueprint: BridgeBlueprint,
    snap: SimSnapshot | null,
    femReport: FemAnalysisReport | null,
    ghostBlueprint: BridgeBlueprint | null,
    droneState: DroneState,
    canUndo: boolean,
    canRedo: boolean,
  ): void {
    const ctx = this.ctx;
    const theme = BIOMES[level.biome];
    const isDriving = Boolean(snap && snap.status !== 'building');
    const cost = computeBlueprintCost(blueprint);

    this.buttons = [];
    ctx.clearRect(0, 0, this.width, this.height);

    // Tablet Dark Bezel Backdrop
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, this.width, this.height);

    // =========================================================================
    // 1. TOP TOOLBAR (Classic Android Bridge Builder HUD)
    // =========================================================================
    ctx.fillStyle = '#142038';
    ctx.fillRect(0, 0, this.width, 60);
    ctx.fillStyle = '#1e3a5f';
    ctx.fillRect(0, 58, this.width, 2);

    // Level prev/next touch buttons (lets Quest 3 VR players browse all 50 levels without leaving VR!)
    this.addButton('prev_lvl', 10, 10, 30, 38, '◀', '#1e293b', '#e2e8f0', () =>
      this.callbacks.onPrevLevel(),
    );
    this.addButton('next_lvl', 262, 10, 30, 38, '▶', '#1e293b', '#e2e8f0', () =>
      this.callbacks.onNextLevel(),
    );

    // Level tag
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const label = level.world > 0 ? `${level.world}-${level.stage} ${level.name}` : level.name;
    ctx.fillText(label.slice(0, 19), 48, 20);

    // Budget progress bar
    const budgetPct = Math.min(1.25, cost / Math.max(1, level.budget));
    ctx.fillStyle = '#0b1220';
    roundRect(ctx, 48, 36, 130, 14, 7);
    ctx.fill();
    ctx.fillStyle = cost <= level.budget ? (budgetPct > 0.85 ? '#f59e0b' : '#22c55e') : '#ef4444';
    roundRect(ctx, 48, 36, Math.min(130, 130 * budgetPct), 14, 7);
    ctx.fill();

    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 12px monospace';
    ctx.fillText(`$${cost.toLocaleString()}`, 184, 43);

    // Top Action Buttons (right to left)
    this.addButton(
      'drive',
      862,
      8,
      148,
      44,
      isDriving ? '■ EDIT' : '▶ DRIVE',
      isDriving ? '#dc2626' : '#16a34a',
      '#ffffff',
      () => this.callbacks.onToggleDrive(),
    );
    this.addButton(
      'solver',
      714,
      8,
      140,
      44,
      '⚡ SOLVER',
      '#d97706',
      '#ffffff',
      () => this.callbacks.onOpenSolver(),
    );
    this.addButton(
      'drone_cam',
      582,
      8,
      124,
      44,
      this.screenMode === 'game' ? '🛸 DRONE' : this.screenMode === 'game_pip' ? '📺 FULL' : '📐 BUILD',
      droneState.deployed ? '#0284c7' : '#334155',
      '#ffffff',
      () => {
        if (!droneState.deployed) {
          this.callbacks.onToggleDrone();
          this.setScreenMode('game_pip');
        } else if (this.screenMode === 'game') {
          this.setScreenMode('game_pip');
        } else if (this.screenMode === 'game_pip') {
          this.setScreenMode('drone_full');
        } else {
          this.setScreenMode('game');
        }
      },
    );
    this.addButton(
      'undo',
      454,
      10,
      58,
      40,
      '↩',
      canUndo && !isDriving ? '#334155' : '#1e293b',
      canUndo && !isDriving ? '#f8fafc' : '#475569',
      () => this.callbacks.onUndo(),
    );
    this.addButton(
      'redo',
      518,
      10,
      56,
      40,
      '↪',
      canRedo && !isDriving ? '#334155' : '#1e293b',
      canRedo && !isDriving ? '#f8fafc' : '#475569',
      () => this.callbacks.onRedo(),
    );
    this.addButton(
      'clear',
      386,
      10,
      62,
      40,
      'CLR',
      !isDriving ? '#475569' : '#1e293b',
      !isDriving ? '#f8fafc' : '#475569',
      () => this.callbacks.onClear(),
    );

    // =========================================================================
    // 2. MAIN AREA: CLASSIC ANDROID BRIDGE GAME OR LIVE DRONE MONITOR
    // =========================================================================
    if (this.screenMode === 'drone_full') {
      this.renderDroneMonitorFrame(ctx, droneState, snap);
    } else {
      this.renderBridgeGameCanvas(ctx, theme, level, blueprint, snap, femReport, ghostBlueprint, isDriving);
      if (this.screenMode === 'game_pip') {
        // Draw crisp frame around live PiP Drone Feed inset in top-right!
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 3;
        ctx.strokeRect(685, 84, 312, 200);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.fillRect(685, 84, 312, 26);
        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 13px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('● LIVE DRONE CAM (TAP FULL)', 694, 98);
      }
    }

    // =========================================================================
    // 3. BOTTOM MATERIAL DOCK (Iconic Touch Tiles!)
    // =========================================================================
    ctx.fillStyle = '#142038';
    ctx.fillRect(0, 578, this.width, 102);
    ctx.fillStyle = '#1e3a5f';
    ctx.fillRect(0, 578, this.width, 2);

    if (this.screenMode === 'drone_full') {
      // Drone remote controls along the bottom of the tablet!
      this.addButton('goggles_btn', 24, 594, 240, 68, droneState.gogglesOn ? '🥽 REMOVE VR GOGGLES' : '🥽 PUT ON VR GOGGLES (3D)', '#ea580c', '#ffffff', () =>
        this.callbacks.onToggleGoggles(),
      );
      this.addButton('preset_btn', 280, 594, 220, 68, `🎯 CAM: ${droneState.preset.replace('_', ' ').toUpperCase()}`, '#0284c7', '#ffffff', () =>
        this.callbacks.onCycleFollowPreset(),
      );
      this.addButton('recall_btn', 516, 594, 170, 68, droneState.deployed ? '🛬 LAND DRONE' : '🛫 LAUNCH', '#334155', '#ffffff', () =>
        this.callbacks.onToggleDrone(),
      );
      this.addButton('back_cad', 702, 594, 298, 68, '📐 BACK TO BRIDGE BUILDER', '#16a34a', '#ffffff', () =>
        this.setScreenMode('game'),
      );
    } else {
      const tileW = 86;
      const gap = 7;
      let tx = 14;
      for (const matId of MATERIAL_ORDER) {
        const spec = MATERIALS[matId];
        const unlocked = level.allowedMaterials.includes(matId);
        const active = this.tool === matId;
        this.drawMaterialTile(ctx, tx, 590, tileW, 78, matId, spec.shortName, `$${spec.costPerMeter}/m`, spec.color, active, unlocked);
        if (unlocked) {
          this.buttons.push({
            id: `mat_${matId}`,
            x: tx,
            y: 590,
            w: tileW,
            h: 78,
            action: () => {
              this.tool = matId;
            },
          });
        }
        tx += tileW + gap;
      }

      // Utility tools: Erase, Split Joint, Stress Toggle
      this.addButton(
        'tool_erase',
        tx + 4,
        590,
        82,
        78,
        '🗑\nERASE',
        this.tool === 'erase' ? '#dc2626' : '#334155',
        '#ffffff',
        () => {
          this.tool = 'erase';
        },
      );
      tx += 90;
      this.addButton(
        'tool_split',
        tx + 4,
        590,
        78,
        78,
        '⚡\nSPLIT',
        this.tool === 'split' ? '#d97706' : '#334155',
        '#ffffff',
        () => {
          this.tool = 'split';
        },
      );
      tx += 86;
      this.addButton(
        'tool_stress',
        tx + 4,
        590,
        76,
        78,
        this.showStressOverlay ? '🌡\nSTRESS' : '🌡\nOFF',
        this.showStressOverlay ? '#0284c7' : '#1e293b',
        '#ffffff',
        () => {
          this.showStressOverlay = !this.showStressOverlay;
          this.callbacks.onToggleStress();
        },
      );
    }

    // Touch ripples (authentic touchscreen feedback!)
    const now = performance.now();
    this.ripples = this.ripples.filter((r) => now - r.born < 320);
    for (const r of this.ripples) {
      const t = (now - r.born) / 320;
      ctx.beginPath();
      ctx.arc(r.x, r.y, 10 + t * 34, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(56, 189, 248, ${1 - t})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    this.texture.needsUpdate = true;

    // Sync to optional popped-up desktop/mobile mirror canvas
    if (this.mirrorCanvas && this.mirrorCtx) {
      this.mirrorCtx.clearRect(0, 0, this.mirrorCanvas.width, this.mirrorCanvas.height);
      this.mirrorCtx.drawImage(this.canvas, 0, 0, this.mirrorCanvas.width, this.mirrorCanvas.height);
    }
  }

  private renderBridgeGameCanvas(
    ctx: CanvasRenderingContext2D,
    theme: (typeof BIOMES)[keyof typeof BIOMES],
    level: LevelSpec,
    blueprint: BridgeBlueprint,
    snap: SimSnapshot | null,
    femReport: FemAnalysisReport | null,
    ghostBlueprint: BridgeBlueprint | null,
    isDriving: boolean,
  ): void {
    const r = this.viewRect;
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();

    // Bright cheerful sky gradient just like classic Android bridge builders!
    const sky = ctx.createLinearGradient(0, r.y, 0, r.y + r.h);
    sky.addColorStop(0, theme.tabletSkyTop);
    sky.addColorStop(1, theme.tabletSkyBottom);
    ctx.fillStyle = sky;
    ctx.fillRect(r.x, r.y, r.w, r.h);

    // Subtle fluffy clouds
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    for (let i = 0; i < 4; i++) {
      const cx = r.x + 120 + i * 250;
      const cy = r.y + 52 + (i % 2) * 34;
      ctx.beginPath();
      ctx.ellipse(cx, cy, 52, 18, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Crisp blueprint snap grid dots (0.5m / 1.0m)
    const minGX = Math.ceil(this.worldMinX);
    const maxGX = Math.floor(this.worldMaxX);
    const minGY = Math.ceil(this.worldMinY);
    const maxGY = Math.floor(this.worldMaxY);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    for (let gx = minGX; gx <= maxGX; gx += 2) {
      const p = this.worldToPixel(gx, 0);
      ctx.beginPath();
      ctx.moveTo(p.x, r.y);
      ctx.lineTo(p.x, r.y + r.h);
      ctx.stroke();
    }
    for (let gy = minGY; gy <= maxGY; gy += 2) {
      const p = this.worldToPixel(0, gy);
      ctx.beginPath();
      ctx.moveTo(r.x, p.y);
      ctx.lineTo(r.x + r.w, p.y);
      ctx.stroke();
    }

    // Water band
    const wp = this.worldToPixel(0, level.waterY);
    ctx.fillStyle = theme.tabletWater;
    ctx.fillRect(r.x, wp.y, r.w, r.y + r.h - wp.y);
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(r.x, wp.y);
    ctx.lineTo(r.x + r.w, wp.y);
    ctx.stroke();

    // Left & Right cliff banks (iconic green grass top + textured brown rock cliff!)
    const pLeftEdge = this.worldToPixel(0, level.leftDeckY);
    const pRightEdge = this.worldToPixel(level.span, level.rightDeckY);

    ctx.fillStyle = theme.tabletRock;
    ctx.fillRect(r.x, pLeftEdge.y, pLeftEdge.x - r.x, r.y + r.h - pLeftEdge.y);
    ctx.fillRect(pRightEdge.x, pRightEdge.y, r.x + r.w - pRightEdge.x, r.y + r.h - pRightEdge.y);

    ctx.fillStyle = theme.tabletGrass;
    ctx.fillRect(r.x, pLeftEdge.y - 3, pLeftEdge.x - r.x, 12);
    ctx.fillRect(pRightEdge.x, pRightEdge.y - 3, r.x + r.w - pRightEdge.x, 12);

    // Extra terrain platforms (double-deck / island)
    for (let i = 2; i < level.terrain.length; i++) {
      const seg = level.terrain[i];
      const a = this.worldToPixel(seg.x1, seg.y1);
      const b = this.worldToPixel(seg.x2, seg.y2);
      ctx.fillStyle = theme.tabletRock;
      ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), r.y + r.h - Math.min(a.y, b.y));
      ctx.strokeStyle = '#334155';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }

    // Piers & Suspension Towers
    for (const a of level.anchors) {
      const ap = this.worldToPixel(a.x, a.y);
      if (a.kind === 'pier') {
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(ap.x - 10, ap.y, 20, r.y + r.h - ap.y);
      } else if (a.kind === 'tower') {
        const baseY = a.x <= 1 ? level.leftDeckY : a.x >= level.span - 1 ? level.rightDeckY : level.waterY;
        const bp = this.worldToPixel(a.x, baseY);
        ctx.fillStyle = '#ea580c';
        ctx.fillRect(ap.x - 6, ap.y, 12, bp.y - ap.y);
      }
    }

    // Boat clearance envelopes & cute ship icons!
    for (const b of level.boats ?? []) {
      const bMin = this.worldToPixel(b.x - b.width * 0.5, b.waterY + b.clearanceHeight);
      const bMax = this.worldToPixel(b.x + b.width * 0.5, b.waterY);
      ctx.fillStyle = b.phase === 'hydraulic_open' ? 'rgba(34, 211, 238, 0.22)' : 'rgba(245, 158, 11, 0.22)';
      ctx.fillRect(bMin.x, bMin.y, bMax.x - bMin.x, bMax.y - bMin.y);
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = b.phase === 'hydraulic_open' ? '#06b6d4' : '#d97706';
      ctx.lineWidth = 2;
      ctx.strokeRect(bMin.x, bMin.y, bMax.x - bMin.x, bMax.y - bMin.y);
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(b.phase === 'hydraulic_open' ? '⛵ LIFT ZONE' : '⛵ SHIP CLEARANCE', (bMin.x + bMax.x) * 0.5, bMin.y + 14);
    }

    // Restricted obstacle boxes
    for (const obs of level.obstacles ?? []) {
      const oMin = this.worldToPixel(obs.x - obs.width * 0.5, obs.y + obs.height * 0.5);
      const oMax = this.worldToPixel(obs.x + obs.width * 0.5, obs.y - obs.height * 0.5);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.35)';
      ctx.fillRect(oMin.x, oMin.y, oMax.x - oMin.x, oMax.y - oMin.y);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2;
      ctx.strokeRect(oMin.x, oMin.y, oMax.x - oMin.x, oMax.y - oMin.y);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(obs.label ?? 'NO BUILD', (oMin.x + oMax.x) * 0.5, (oMin.y + oMax.y) * 0.5 + 4);
    }

    // Checkpoints
    for (const cp of level.checkpoints ?? []) {
      const p = this.worldToPixel(cp.x, cp.y);
      const hit = Boolean(snap?.checkpointsHit[cp.id]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 18, 0, Math.PI * 2);
      ctx.strokeStyle = hit ? '#22c55e' : '#06b6d4';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.fillStyle = hit ? '#86efac' : '#fef08a';
      ctx.font = 'bold 16px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('★', p.x, p.y + 5);
    }

    // Ghost Solver Blueprint Hint Overlay!
    if (ghostBlueprint && !isDriving) {
      const gNodes = new Map(ghostBlueprint.nodes.map((n) => [n.id, n]));
      ctx.save();
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 5;
      for (const m of ghostBlueprint.members) {
        const a = gNodes.get(m.a);
        const b = gNodes.get(m.b);
        if (!a || !b) continue;
        const pa = this.worldToPixel(a.x, a.y);
        const pb = this.worldToPixel(b.x, b.y);
        ctx.strokeStyle = MATERIALS[m.material].driveable
          ? 'rgba(56, 189, 248, 0.72)'
          : 'rgba(14, 165, 233, 0.55)';
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Bridge Members (live physics positions when driving, blueprint positions when building)
    if (snap && isDriving) {
      for (const m of snap.members) {
        if (m.broken) continue;
        const a = snap.nodes[m.aIdx];
        const b = snap.nodes[m.bIdx];
        this.drawMember2D(ctx, a.x, a.y, b.x, b.y, m.material, m.stress, this.showStressOverlay);
      }
      for (const n of snap.nodes) {
        this.drawJoint2D(ctx, n.x, n.y, n.fixed, n.id.endsWith('_split'));
      }
      // Flying broken debris splinters animated live on the 2D tablet too!
      for (const d of snap.debris) {
        const dp = this.worldToPixel(d.x, d.y);
        const halfPx = Math.max(6, d.length * 10);
        ctx.save();
        ctx.translate(dp.x, dp.y);
        ctx.rotate(-d.angle);
        ctx.strokeStyle = MATERIALS[d.material].color;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(-halfPx, 0);
        ctx.lineTo(halfPx, 0);
        ctx.stroke();
        ctx.restore();
      }
      // Live vehicles driving across!
      for (const v of snap.vehicles) {
        this.drawVehicle2D(ctx, v.x, v.y, v.angle, v.type, v.direction);
      }
    } else {
      const nodeMap = new Map(blueprint.nodes.map((n) => [n.id, n]));
      for (const m of blueprint.members) {
        const a = nodeMap.get(m.a);
        const b = nodeMap.get(m.b);
        if (!a || !b) continue;
        const femU = femReport?.memberResults[m.id]?.utilization ?? 0;
        this.drawMember2D(ctx, a.x, a.y, b.x, b.y, m.material, femU, this.showStressOverlay && Boolean(femReport));
      }
      for (const n of blueprint.nodes) {
        this.drawJoint2D(ctx, n.x, n.y, n.fixed, Boolean(n.isSplit));
      }
      // Waiting vehicles on cliff banks
      for (const vs of level.vehicles) {
        this.drawVehicle2D(ctx, vs.startX, vs.startY + 0.6, 0, vs.type, vs.direction);
      }
    }

    // Finish flag icon
    const primaryGoal = level.vehicles[0];
    if (primaryGoal) {
      const gp = this.worldToPixel(primaryGoal.goalX, primaryGoal.goalY);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(gp.x, gp.y);
      ctx.lineTo(gp.x, gp.y - 34);
      ctx.stroke();
      ctx.fillStyle = '#16a34a';
      ctx.fillRect(gp.x, gp.y - 34, 24, 15);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('🏁', gp.x + 12, gp.y - 26);
    }

    // Active drag rubber-band preview line!
    if (this.pointerDown && this.dragStartWorld && this.dragCurrentWorld && this.tool !== 'erase' && this.tool !== 'split') {
      const p1 = this.worldToPixel(this.dragStartWorld.x, this.dragStartWorld.y);
      const p2 = this.worldToPixel(this.dragCurrentWorld.x, this.dragCurrentWorld.y);
      const len = memberLength(
        this.dragStartWorld.x,
        this.dragStartWorld.y,
        this.dragCurrentWorld.x,
        this.dragCurrentWorld.y,
      );
      const estCost = memberCost(this.tool, len);
      const spec = MATERIALS[this.tool];
      const segs = Math.max(1, Math.ceil(len / (spec.maxLength * 0.96)));

      ctx.strokeStyle = '#fef08a';
      ctx.lineWidth = 6;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Floating length + price tag right by your fingertip!
      const mx = (p1.x + p2.x) * 0.5;
      const my = (p1.y + p2.y) * 0.5 - 24;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      roundRect(ctx, mx - 68, my - 14, 136, 26, 8);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.font = 'bold 13px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${len.toFixed(1)}m • $${estCost}${segs > 1 ? ` (${segs}x)` : ''}`, mx, my);
    } else if (this.hoverWorld && !isDriving) {
      // Snap cursor reticle ring
      const hp = this.worldToPixel(this.hoverWorld.x, this.hoverWorld.y);
      ctx.beginPath();
      ctx.arc(hp.x, hp.y, 11, 0, Math.PI * 2);
      ctx.strokeStyle = this.tool === 'erase' ? '#ef4444' : '#fef08a';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Live telemetry banner inside top-left of game canvas
    if (snap && isDriving) {
      const pct = Math.round(snap.peakStress * 100);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      roundRect(ctx, r.x + 12, r.y + 10, 268, 34, 8);
      ctx.fill();
      ctx.fillStyle = pct > 85 ? '#f87171' : pct > 60 ? '#facc15' : '#4ade80';
      ctx.font = 'bold 15px monospace';
      ctx.textAlign = 'left';
      ctx.fillText(`LIVE STRESS: ${pct}%  |  ${snap.status.toUpperCase()}`, r.x + 24, r.y + 27);
    } else if (femReport && femReport.valid) {
      const label = `FERS FEM: ${femReport.summary}`;
      ctx.font = 'bold 13px monospace';
      const boxW = Math.min(620, Math.max(340, ctx.measureText(label).width + 26));
      ctx.fillStyle = 'rgba(15, 23, 42, 0.84)';
      roundRect(ctx, r.x + 12, r.y + 10, boxW, 32, 8);
      ctx.fill();
      ctx.fillStyle = femReport.estimatedPass ? '#4ade80' : '#fbbf24';
      ctx.textAlign = 'left';
      ctx.fillText(label, r.x + 22, r.y + 26);
    }

    ctx.restore();
  }

  private renderDroneMonitorFrame(
    ctx: CanvasRenderingContext2D,
    droneState: DroneState,
    snap: SimSnapshot | null,
  ): void {
    // Frame around the live GPU drone video feed (visible through the 3D droneFeedQuad!)
    ctx.fillStyle = '#07111e';
    ctx.fillRect(16, 66, 992, 504);

    // Telemetry header overlay
    ctx.strokeStyle = '#06b6d4';
    ctx.lineWidth = 2;
    ctx.strokeRect(24, 74, 976, 488);

    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'left';
    const azDeg = Math.round((droneState.azimuth * 180) / Math.PI);
    const elDeg = Math.round((droneState.elevation * 180) / Math.PI);
    ctx.fillText(
      `🛸 LIVE DRONE LINK  |  ALT ${droneState.posY.toFixed(1)}m  |  FOLLOW: ${droneState.followMe ? droneState.preset.toUpperCase() : 'FREE FLY'}  |  AZ ${azDeg}° EL ${elDeg}° DIST ${droneState.distance.toFixed(0)}m`,
      38,
      98,
    );
    ctx.fillStyle = '#94a3b8';
    ctx.font = '15px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(
      snap && snap.status !== 'building'
        ? `LIVE DRIVE TELEMETRY — PEAK STRESS ${Math.round(snap.peakStress * 100)}%`
        : 'LIVE 3D DRONE FEED STREAMING — PUT ON VR GOGGLES FOR FULL STEREOSCOPIC 3D VIEW',
      512,
      542,
    );
  }

  private drawMember2D(
    ctx: CanvasRenderingContext2D,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    material: MaterialId,
    stress: number,
    showStress: boolean,
  ): void {
    const p1 = this.worldToPixel(ax, ay);
    const p2 = this.worldToPixel(bx, by);
    const spec = MATERIALS[material];

    let stroke = spec.color;
    if (showStress && stress > 0.12) {
      stroke = stress > 0.85 ? '#ef4444' : stress > 0.6 ? '#f97316' : stress > 0.32 ? '#facc15' : '#22c55e';
    }

    ctx.lineCap = 'round';
    if (spec.driveable) {
      ctx.strokeStyle = '#1e293b';
      ctx.lineWidth = material === 'reinforced_road' ? 14 : 11;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      ctx.strokeStyle = showStress && stress > 0.15 ? stroke : material === 'reinforced_road' ? '#38bdf8' : '#facc15';
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = material === 'cable' || material === 'rope' ? 5 : 9;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      ctx.strokeStyle = stroke;
      ctx.lineWidth = material === 'cable' || material === 'rope' ? 2.5 : 5.5;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  }

  private drawJoint2D(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    fixed: boolean,
    isSplit: boolean,
  ): void {
    const p = this.worldToPixel(x, y);
    ctx.beginPath();
    ctx.arc(p.x, p.y, fixed ? 9 : isSplit ? 8.5 : 6.5, 0, Math.PI * 2);
    ctx.fillStyle = fixed ? '#ef4444' : isSplit ? '#f59e0b' : '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    if (isSplit) {
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 7);
      ctx.lineTo(p.x, p.y + 7);
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  }

  private drawVehicle2D(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    angle: number,
    type: string,
    dir: number,
  ): void {
    const p = this.worldToPixel(x, y);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(-angle);
    ctx.scale(dir, 1);

    const w = type === 'bicycle' ? 22 : type === 'bus' || type === 'semi' ? 46 : 32;
    const h = type === 'bicycle' ? 14 : type === 'truck' || type === 'bus' || type === 'semi' ? 20 : 14;
    ctx.fillStyle =
      type === 'bicycle'
        ? '#22c55e'
        : type === 'sports'
          ? '#06b6d4'
          : type === 'monster'
            ? '#a855f7'
            : type === 'bus'
              ? '#eab308'
              : type === 'truck'
                ? '#3b82f6'
                : type === 'semi'
                  ? '#f97316'
                  : '#ef4444';
    roundRect(ctx, -w * 0.5, -h, w, h, 4);
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Wheels
    ctx.fillStyle = '#0f172a';
    ctx.beginPath();
    ctx.arc(-w * 0.3, 0, type === 'monster' ? 6.5 : 4.5, 0, Math.PI * 2);
    ctx.arc(w * 0.3, 0, type === 'monster' ? 6.5 : 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawMaterialTile(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    matId: MaterialId,
    label: string,
    price: string,
    color: string,
    active: boolean,
    unlocked: boolean,
  ): void {
    ctx.fillStyle = !unlocked ? '#111827' : active ? '#0c4a6e' : '#1e293b';
    roundRect(ctx, x, y, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = active ? '#38bdf8' : unlocked ? '#334155' : '#1f2937';
    ctx.lineWidth = active ? 3 : 1.5;
    ctx.stroke();

    // Swatch bar
    ctx.fillStyle = unlocked ? color : '#374151';
    roundRect(ctx, x + 12, y + 12, w - 24, 14, 5);
    ctx.fill();

    ctx.fillStyle = unlocked ? '#f8fafc' : '#4b5563';
    ctx.font = 'bold 14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(unlocked ? label : '🔒', x + w * 0.5, y + 44);

    ctx.fillStyle = unlocked ? '#94a3b8' : '#374151';
    ctx.font = '12px monospace';
    ctx.fillText(unlocked ? price : matId.slice(0, 4), x + w * 0.5, y + 64);
  }

  private addButton(
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    label: string,
    bg: string,
    fg: string,
    action: () => void,
  ): void {
    const ctx = this.ctx;
    ctx.fillStyle = bg;
    roundRect(ctx, x, y, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lines = label.split('\n');
    ctx.font = lines.length > 1 ? 'bold 14px system-ui, sans-serif' : 'bold 16px system-ui, sans-serif';
    if (lines.length === 1) {
      ctx.fillText(label, x + w * 0.5, y + h * 0.5);
    } else {
      ctx.fillText(lines[0], x + w * 0.5, y + h * 0.34);
      ctx.fillText(lines[1], x + w * 0.5, y + h * 0.68);
    }

    this.buttons.push({ id, x, y, w, h, action });
  }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
