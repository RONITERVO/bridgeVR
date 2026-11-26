import * as THREE from 'three';
import { BIOMES } from '../levels/biomes';
import type { LevelSpec, SimBoatState, SimSplashEvent } from '../core/types';

export const BRIDGE_HALF_WIDTH = 2.15;

export class WorldSceneBuilder {
  readonly group = new THREE.Group();
  private waterMesh: THREE.Mesh | null = null;
  private waterBaseY = -6.5;
  private skyMesh: THREE.Mesh | null = null;
  private sunLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private clouds: THREE.Group[] = [];
  private boatGroups = new Map<string, THREE.Group>();
  private boatClearanceBoxes: THREE.Mesh[] = [];
  private checkpointMeshes = new Map<string, THREE.Group>();
  private splashParticles: Array<{
    mesh: THREE.Mesh;
    age: number;
    maxAge: number;
    scaleSpeed: number;
  }> = [];
  private seenSplashCount = 0;

  constructor(private scene: THREE.Scene) {
    this.scene.add(this.group);

    this.hemiLight = new THREE.HemisphereLight(0x93c5fd, 0x4d7c4f, 0.95);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff7e6, 2.0);
    this.sunLight.position.set(28, 42, 26);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 140;
    const d = 42;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.scene.add(this.sunLight);
  }

  buildForLevel(level: LevelSpec): void {
    this.clearLevel();
    const theme = BIOMES[level.biome];

    // Atmosphere & lighting
    this.scene.fog = new THREE.FogExp2(theme.fogColor, level.biome === 'neo_skyline' ? 0.0042 : 0.0032);
    this.sunLight.color.setHex(theme.sunColor);
    this.sunLight.intensity = theme.sunIntensity;
    this.hemiLight.color.setHex(theme.ambientSky);
    this.hemiLight.groundColor.setHex(theme.ambientGround);

    this.buildSkyDome(theme.skyTop, theme.skyBottom, level.biome === 'neo_skyline');
    this.buildClouds(level);
    this.buildWater(level, theme.waterColor, theme.waterDeep);
    this.buildBanksAndTerrain(level, theme.grassTop, theme.rockColor, theme.rockAccent);
    this.buildAnchorsAndTowers(level, theme.rockColor);
    this.buildBoatsAndClearances(level);
    this.buildCheckpoints(level);
    this.buildObstacles(level);
    this.buildGoalArch(level);
    this.buildBiomeScenery(level, theme);
  }

  private clearLevel(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
    }
    this.waterMesh = null;
    this.skyMesh = null;
    this.clouds = [];
    this.boatGroups.clear();
    this.boatClearanceBoxes = [];
    this.checkpointMeshes.clear();
    this.splashParticles = [];
    this.seenSplashCount = 0;
  }

  private buildSkyDome(topHex: string, bottomHex: string, isNight: boolean): void {
    const geo = new THREE.SphereGeometry(260, 24, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(topHex) },
        uBottom: { value: new THREE.Color(bottomHex) },
        uSunDir: { value: new THREE.Vector3(0.45, 0.55, 0.4).normalize() },
        uSunGlow: { value: isNight ? 0.18 : 0.55 },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uBottom;
        uniform vec3 uSunDir;
        uniform float uSunGlow;
        varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y * 0.85 + 0.15, 0.0, 1.0);
          vec3 col = mix(uBottom, uTop, pow(h, 0.72));
          float sunAmt = max(dot(normalize(vDir), uSunDir), 0.0);
          col += vec3(1.0, 0.94, 0.78) * pow(sunAmt, 24.0) * uSunGlow;
          col += vec3(1.0, 0.98, 0.9) * smoothstep(0.996, 0.999, sunAmt) * 0.9;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(geo, mat);
    this.group.add(this.skyMesh);
  }

  private buildClouds(level: LevelSpec): void {
    const cloudMat = new THREE.MeshStandardMaterial({
      color: level.biome === 'neo_skyline' ? 0x475569 : 0xffffff,
      roughness: 0.95,
      flatShading: true,
      transparent: true,
      opacity: level.biome === 'neo_skyline' ? 0.45 : 0.88,
    });
    const puffGeo = new THREE.DodecahedronGeometry(3.5, 1);
    for (let i = 0; i < 10; i++) {
      const cg = new THREE.Group();
      const puffs = 3 + (i % 3);
      for (let p = 0; p < puffs; p++) {
        const m = new THREE.Mesh(puffGeo, cloudMat);
        m.position.set((p - 1) * 3.4, (p % 2) * 1.1, (p % 3 - 1) * 1.4);
        m.scale.set(1.3, 0.65, 0.95);
        cg.add(m);
      }
      const x = -55 + i * 18 + (i % 3) * 4;
      const y = 24 + (i % 4) * 5;
      const z = -65 + ((i * 37) % 120);
      cg.position.set(x, y, z);
      this.clouds.push(cg);
      this.group.add(cg);
    }
  }

  private buildWater(level: LevelSpec, color: number, deepColor: number): void {
    this.waterBaseY = level.waterY;
    // Deep riverbed plane
    const bed = new THREE.Mesh(
      new THREE.PlaneGeometry(320, 260),
      new THREE.MeshStandardMaterial({ color: deepColor, roughness: 0.9 }),
    );
    bed.rotation.x = -Math.PI / 2;
    bed.position.set(level.span * 0.5, level.waterY - 5.5, 0);
    this.group.add(bed);

    // Animated glistening surface
    const waterGeo = new THREE.PlaneGeometry(320, 260, 32, 24);
    const waterMat = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.22,
      metalness: 0.15,
      transparent: true,
      opacity: 0.82,
      flatShading: true,
    });
    this.waterMesh = new THREE.Mesh(waterGeo, waterMat);
    this.waterMesh.rotation.x = -Math.PI / 2;
    this.waterMesh.position.set(level.span * 0.5, level.waterY, 0);
    this.group.add(this.waterMesh);
  }

  private buildBanksAndTerrain(
    level: LevelSpec,
    grassHex: number,
    rockHex: number,
    rockAccentHex: number,
  ): void {
    const rockMat = new THREE.MeshStandardMaterial({
      color: rockHex,
      roughness: 0.92,
      flatShading: true,
    });
    const cliffAccentMat = new THREE.MeshStandardMaterial({
      color: rockAccentHex,
      roughness: 0.95,
      flatShading: true,
    });
    const grassMat = new THREE.MeshStandardMaterial({
      color: grassHex,
      roughness: 0.85,
      flatShading: true,
    });
    const asphaltMat = new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.82,
    });
    const stripeMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.78 });

    const bankDepth = 55;
    const bankLen = 46;
    const cliffHeight = 26;

    const buildCliffBank = (startX: number, endX: number, deckY: number, isLeft: boolean) => {
      const len = Math.abs(endX - startX);
      const midX = 0.5 * (startX + endX);

      // Main cliff rock body
      const rock = new THREE.Mesh(new THREE.BoxGeometry(len, cliffHeight, bankDepth), rockMat);
      rock.position.set(midX, deckY - cliffHeight * 0.5 - 0.35, 0);
      rock.receiveShadow = true;
      this.group.add(rock);

      // Sculpted rocky cliff face ledge facing the canyon
      const faceX = isLeft ? endX : startX;
      for (let i = 0; i < 6; i++) {
        const z = -22 + i * 8.8;
        const crag = new THREE.Mesh(
          new THREE.DodecahedronGeometry(3.2 + (i % 2) * 1.1, 0),
          i % 2 === 0 ? cliffAccentMat : rockMat,
        );
        crag.position.set(faceX + (isLeft ? -1.1 : 1.1), deckY - 3.6 - (i % 3) * 2.2, z);
        crag.scale.set(0.85, 1.4, 1.3);
        this.group.add(crag);
      }

      // Grass / snow / rooftop cap on both sides of the asphalt road
      const sideWidth = (bankDepth - BRIDGE_HALF_WIDTH * 2 - 1.2) * 0.5;
      for (const side of [-1, 1]) {
        const cap = new THREE.Mesh(new THREE.BoxGeometry(len + 0.2, 0.5, sideWidth), grassMat);
        cap.position.set(
          midX,
          deckY - 0.15,
          side * (BRIDGE_HALF_WIDTH + 0.6 + sideWidth * 0.5),
        );
        cap.receiveShadow = true;
        this.group.add(cap);
      }

      // Approach asphalt roadway
      const road = new THREE.Mesh(
        new THREE.BoxGeometry(len, 0.36, BRIDGE_HALF_WIDTH * 2 + 0.3),
        asphaltMat,
      );
      road.position.set(midX, deckY - 0.18, 0);
      road.receiveShadow = true;
      this.group.add(road);

      // Centerline dashed yellow stripes
      const numStripes = Math.floor(len / 2.8);
      for (let i = 0; i < numStripes; i++) {
        const sx = Math.min(startX, endX) + 1.4 + i * 2.8;
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.03, 0.14), stripeMat);
        stripe.position.set(sx, deckY + 0.015, 0);
        this.group.add(stripe);
      }

      // Concrete abutment lip right at the bridge anchor edge
      const abut = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 2.2, BRIDGE_HALF_WIDTH * 2 + 1.0),
        concreteMat,
      );
      abut.position.set(faceX + (isLeft ? -0.55 : 0.55), deckY - 1.12, 0);
      this.group.add(abut);

      // Guardrail posts & safety hazard sign near cliff edge
      const postMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.3, roughness: 0.5 });
      const redMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.5 });
      for (const side of [-1, 1]) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(len - 1.2, 0.14, 0.08), postMat);
        rail.position.set(midX, deckY + 0.72, side * (BRIDGE_HALF_WIDTH + 0.35));
        this.group.add(rail);
        // Red/white cliff-edge warning bollard
        const bollard = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 1.05, 8), redMat);
        bollard.position.set(faceX + (isLeft ? -0.8 : 0.8), deckY + 0.52, side * (BRIDGE_HALF_WIDTH + 0.45));
        this.group.add(bollard);
      }
    };

    buildCliffBank(-bankLen, 0, level.leftDeckY, true);
    buildCliffBank(level.span, level.span + bankLen, level.rightDeckY, false);

    // Extra terrain segments (upper double-deck ramps or mid-canyon mesa islands!)
    for (let i = 2; i < level.terrain.length; i++) {
      const seg = level.terrain[i];
      const segLen = Math.hypot(seg.x2 - seg.x1, seg.y2 - seg.y1);
      const midX = 0.5 * (seg.x1 + seg.x2);
      const midY = 0.5 * (seg.y1 + seg.y2);
      const angle = Math.atan2(seg.y2 - seg.y1, seg.x2 - seg.x1);

      const deck = new THREE.Mesh(
        new THREE.BoxGeometry(segLen, 0.45, BRIDGE_HALF_WIDTH * 2 + 0.4),
        asphaltMat,
      );
      deck.position.set(midX, midY - 0.22, 0);
      deck.rotation.z = angle;
      this.group.add(deck);

      // Supporting rock mesa / concrete viaduct pillar underneath extra terrain
      const pillarH = Math.max(4, midY - (level.waterY - 6));
      const pillar = new THREE.Mesh(
        new THREE.BoxGeometry(Math.min(segLen, 16), pillarH, BRIDGE_HALF_WIDTH * 2 + 1.4),
        rockMat,
      );
      pillar.position.set(midX, midY - 0.45 - pillarH * 0.5, 0);
      this.group.add(pillar);
    }
  }

  private buildAnchorsAndTowers(level: LevelSpec, rockHex: number): void {
    const concreteMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.72 });
    const towerMat = new THREE.MeshStandardMaterial({
      color: level.biome === 'neo_skyline' ? 0x38bdf8 : 0xd9480f,
      metalness: 0.45,
      roughness: 0.45,
    });
    const pinRingMat = new THREE.MeshStandardMaterial({
      color: 0xef4444,
      emissive: 0x7f1d1d,
      emissiveIntensity: 0.45,
      metalness: 0.5,
      roughness: 0.35,
    });
    const rockMat = new THREE.MeshStandardMaterial({ color: rockHex, roughness: 0.9, flatShading: true });

    for (const a of level.anchors) {
      // Glowing metallic red anchor sockets on both truss planes (z = ±BRIDGE_HALF_WIDTH)
      for (const side of [-1, 1]) {
        const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.42, 12), pinRingMat);
        pin.rotation.x = Math.PI / 2;
        pin.position.set(a.x, a.y, side * BRIDGE_HALF_WIDTH);
        this.group.add(pin);
      }

      if (a.kind === 'pier') {
        const h = Math.max(4, a.y - (level.waterY - 6));
        const pier = new THREE.Mesh(
          new THREE.BoxGeometry(1.7, h, BRIDGE_HALF_WIDTH * 2 + 1.6),
          concreteMat,
        );
        pier.position.set(a.x, a.y - h * 0.5, 0);
        pier.castShadow = true;
        pier.receiveShadow = true;
        this.group.add(pier);

        // Cutwater nose on river pier
        const nose = new THREE.Mesh(new THREE.ConeGeometry(1.1, h * 0.7, 4), rockMat);
        nose.position.set(a.x, a.y - h * 0.65, BRIDGE_HALF_WIDTH + 0.9);
        this.group.add(nose);
      } else if (a.kind === 'tower') {
        const baseY = a.x <= 1 ? level.leftDeckY : a.x >= level.span - 1 ? level.rightDeckY : level.waterY - 4;
        const h = Math.max(3, a.y - baseY + 0.6);
        for (const side of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.85, h, 0.85), towerMat);
          leg.position.set(a.x, baseY + h * 0.5 - 0.3, side * (BRIDGE_HALF_WIDTH + 0.15));
          leg.castShadow = true;
          this.group.add(leg);
        }
        // Overhead crossbeam linking both tower columns
        const cross = new THREE.Mesh(
          new THREE.BoxGeometry(0.75, 0.75, BRIDGE_HALF_WIDTH * 2 + 1.2),
          towerMat,
        );
        cross.position.set(a.x, a.y + 0.1, 0);
        this.group.add(cross);
      } else if (a.kind === 'cliff') {
        // Concrete anchor socket embedded into the canyon cliff wall
        const sock = new THREE.Mesh(
          new THREE.BoxGeometry(1.0, 1.0, BRIDGE_HALF_WIDTH * 2 + 1.2),
          concreteMat,
        );
        sock.position.set(a.x + (a.x < level.span * 0.5 ? -0.45 : 0.45), a.y, 0);
        this.group.add(sock);
      }
    }
  }

  private buildBoatsAndClearances(level: LevelSpec): void {
    for (const b of level.boats ?? []) {
      const boatGroup = new THREE.Group();
      const hullMat = new THREE.MeshStandardMaterial({
        color: b.hullColor ?? 0xdc2626,
        roughness: 0.5,
        flatShading: true,
      });
      const deckMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.7 });
      const mastMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.6 });
      const sailMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.7,
        side: THREE.DoubleSide,
      });

      const hullW = Math.min(b.width * 0.75, 3.6);
      const hull = new THREE.Mesh(new THREE.BoxGeometry(hullW, 1.4, 8.2), hullMat);
      hull.position.y = 0.55;
      hull.castShadow = true;
      boatGroup.add(hull);

      const cabin = new THREE.Mesh(new THREE.BoxGeometry(hullW * 0.72, 1.6, 3.2), deckMat);
      cabin.position.set(0, 1.9, -0.8);
      boatGroup.add(cabin);

      const mastH = Math.max(2.5, b.clearanceHeight - 0.8);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, mastH, 8), mastMat);
      mast.position.set(0, 0.8 + mastH * 0.5, 0.4);
      boatGroup.add(mast);

      const sail = new THREE.Mesh(new THREE.PlaneGeometry(mastH * 0.48, mastH * 0.68), sailMat);
      sail.rotation.y = Math.PI / 2;
      sail.position.set(0, 1.6 + mastH * 0.42, 1.3);
      boatGroup.add(sail);

      boatGroup.position.set(b.x, b.waterY, b.phase === 'hydraulic_open' ? -24 : 0);
      this.boatGroups.set(b.id, boatGroup);
      this.group.add(boatGroup);

      // Subtle translucent clearance corridor visible while designing!
      const clearMesh = new THREE.Mesh(
        new THREE.BoxGeometry(b.width, b.clearanceHeight, BRIDGE_HALF_WIDTH * 2 + 2.0),
        new THREE.MeshBasicMaterial({
          color: b.phase === 'hydraulic_open' ? 0x22d3ee : 0xf59e0b,
          transparent: true,
          opacity: 0.12,
          wireframe: false,
          depthWrite: false,
        }),
      );
      clearMesh.position.set(b.x, b.waterY + b.clearanceHeight * 0.5, 0);
      this.boatClearanceBoxes.push(clearMesh);
      this.group.add(clearMesh);
    }
  }

  private buildCheckpoints(level: LevelSpec): void {
    for (const cp of level.checkpoints ?? []) {
      const g = new THREE.Group();
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(cp.radius * 0.85, 0.14, 12, 28),
        new THREE.MeshStandardMaterial({
          color: 0x22d3ee,
          emissive: 0x06b6d4,
          emissiveIntensity: 0.9,
          roughness: 0.25,
        }),
      );
      ring.rotation.y = Math.PI / 2;
      g.add(ring);

      const core = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.45, 0),
        new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: 0xfacc15,
          emissiveIntensity: 0.8,
        }),
      );
      g.add(core);
      g.position.set(cp.x, cp.y, 0);
      this.checkpointMeshes.set(cp.id, g);
      this.group.add(g);
    }
  }

  private buildObstacles(level: LevelSpec): void {
    for (const obs of level.obstacles ?? []) {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width, obs.height, BRIDGE_HALF_WIDTH * 2 + 3.0),
        new THREE.MeshStandardMaterial({
          color: 0xef4444,
          emissive: 0x991b1b,
          emissiveIntensity: 0.4,
          transparent: true,
          opacity: 0.32,
        }),
      );
      mesh.position.set(obs.x, obs.y, 0);
      this.group.add(mesh);

      const wire = new THREE.Mesh(
        new THREE.BoxGeometry(obs.width + 0.06, obs.height + 0.06, BRIDGE_HALF_WIDTH * 2 + 3.06),
        new THREE.MeshBasicMaterial({ color: 0xfca5a5, wireframe: true }),
      );
      wire.position.copy(mesh.position);
      this.group.add(wire);
    }
  }

  private buildGoalArch(level: LevelSpec): void {
    // Place checkered finish arch at primary goal
    const primary = level.vehicles[0];
    if (!primary) return;
    const gx = primary.goalX;
    const gy = primary.goalY;

    const g = new THREE.Group();
    const poleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, metalness: 0.4, roughness: 0.4 });
    for (const side of [-1, 1]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 4.6, 10), poleMat);
      pole.position.set(0, 2.3, side * (BRIDGE_HALF_WIDTH + 0.45));
      g.add(pole);
    }

    // Checkered banner canvas texture
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const sq = 16;
    for (let y = 0; y < 64; y += sq) {
      for (let x = 0; x < 256; x += sq) {
        ctx.fillStyle = ((x / sq + y / sq) & 1) === 0 ? '#0f172a' : '#f8fafc';
        ctx.fillRect(x, y, sq, sq);
      }
    }
    ctx.fillStyle = 'rgba(16, 185, 129, 0.85)';
    ctx.fillRect(68, 12, 120, 40);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FINISH', 128, 33);

    const tex = new THREE.CanvasTexture(c);
    const banner = new THREE.Mesh(
      new THREE.BoxGeometry(0.18, 1.05, BRIDGE_HALF_WIDTH * 2 + 1.0),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5 }),
    );
    banner.position.set(0, 4.2, 0);
    g.add(banner);

    g.position.set(gx, gy, 0);
    this.group.add(g);
  }

  private buildBiomeScenery(level: LevelSpec, theme: (typeof BIOMES)[keyof typeof BIOMES]): void {
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.9 });
    const leafMat = new THREE.MeshStandardMaterial({
      color: level.biome === 'alpine_glacier' ? 0x1e5642 : 0x2d6a36,
      roughness: 0.85,
      flatShading: true,
    });
    const snowMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.8, flatShading: true });
    const mountainMat = new THREE.MeshStandardMaterial({
      color: theme.rockAccent,
      roughness: 0.92,
      flatShading: true,
    });

    // Distant dramatic mountain / skyline backdrop
    for (let i = 0; i < 12; i++) {
      const mx = -75 + i * 19;
      const mz = -55 - (i % 3) * 20;
      if (level.biome === 'neo_skyline') {
        const h = 22 + ((i * 13) % 34);
        const w = 7 + (i % 3) * 3;
        const bldg = new THREE.Mesh(
          new THREE.BoxGeometry(w, h, w),
          new THREE.MeshStandardMaterial({
            color: i % 2 === 0 ? 0x1e293b : 0x0f172a,
            emissive: i % 3 === 0 ? 0x1e1b4b : 0x0c4a6e,
            emissiveIntensity: 0.55,
            roughness: 0.4,
          }),
        );
        bldg.position.set(mx, level.waterY + h * 0.5 - 4, mz);
        this.group.add(bldg);
        // Glowing neon crown bar
        const neon = new THREE.Mesh(
          new THREE.BoxGeometry(w + 0.2, 0.45, w + 0.2),
          new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0x22d3ee : 0xc084fc }),
        );
        neon.position.set(mx, level.waterY + h - 4.2, mz);
        this.group.add(neon);
      } else {
        const h = 24 + ((i * 17) % 28);
        const rad = 14 + (i % 4) * 5;
        const mtn = new THREE.Mesh(new THREE.ConeGeometry(rad, h, 6), mountainMat);
        mtn.position.set(mx, level.waterY + h * 0.36, mz);
        this.group.add(mtn);
        if (level.biome === 'alpine_glacier') {
          const cap = new THREE.Mesh(new THREE.ConeGeometry(rad * 0.45, h * 0.42, 6), snowMat);
          cap.position.set(mx, level.waterY + h * 0.65, mz);
          this.group.add(cap);
        }
      }
    }

    // Bank-side trees / cacti / lightposts flanking both cliffs
    const positions: Array<[number, number, number]> = [];
    for (let i = 0; i < 16; i++) {
      const onLeft = i < 8;
      const sideZ = i % 2 === 0 ? -1 : 1;
      const x = onLeft ? -4 - (i % 4) * 7.5 : level.span + 4 + (i % 4) * 7.5;
      const y = onLeft ? level.leftDeckY : level.rightDeckY;
      const z = sideZ * (6.2 + ((i * 5) % 14));
      positions.push([x, y, z]);
    }

    for (const [x, y, z] of positions) {
      if (level.biome === 'pine_valley' || level.biome === 'alpine_glacier' || level.biome === 'harbor_bay') {
        const tree = new THREE.Group();
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.32, 1.8, 6), trunkMat);
        trunk.position.y = 0.9;
        tree.add(trunk);
        const c1 = new THREE.Mesh(new THREE.ConeGeometry(1.5, 3.2, 7), leafMat);
        c1.position.y = 2.8;
        c1.castShadow = true;
        tree.add(c1);
        const c2 = new THREE.Mesh(new THREE.ConeGeometry(1.1, 2.5, 7), leafMat);
        c2.position.y = 4.4;
        tree.add(c2);
        tree.position.set(x, y, z);
        this.group.add(tree);
      } else if (level.biome === 'red_canyon') {
        const mesa = new THREE.Mesh(
          new THREE.CylinderGeometry(0.8, 1.3, 2.4, 6),
          new THREE.MeshStandardMaterial({ color: 0xb45309, flatShading: true, roughness: 0.92 }),
        );
        mesa.position.set(x, y + 1.1, z);
        this.group.add(mesa);
      } else {
        // Neo skyline sleek streetlamp
        const lamp = new THREE.Group();
        const post = new THREE.Mesh(
          new THREE.CylinderGeometry(0.09, 0.11, 4.6, 8),
          new THREE.MeshStandardMaterial({ color: 0x475569, metalness: 0.6 }),
        );
        post.position.y = 2.3;
        lamp.add(post);
        const bulb = new THREE.Mesh(
          new THREE.SphereGeometry(0.25, 8, 8),
          new THREE.MeshBasicMaterial({ color: 0x38bdf8 }),
        );
        bulb.position.y = 4.6;
        lamp.add(bulb);
        lamp.position.set(x, y, z);
        this.group.add(lamp);
      }
    }
  }

  update(
    timeSec: number,
    dt: number,
    boats: SimBoatState[],
    checkpointsHit: Record<string, boolean>,
    splashes: SimSplashEvent[],
    isBuilding: boolean,
  ): void {
    // Gentle animated water ripples
    if (this.waterMesh) {
      this.waterMesh.position.y = this.waterBaseY + Math.sin(timeSec * 1.4) * 0.08;
    }

    // Drift clouds lazily
    for (let i = 0; i < this.clouds.length; i++) {
      const c = this.clouds[i];
      c.position.x += dt * (0.45 + (i % 3) * 0.22);
      if (c.position.x > 130) c.position.x = -85;
    }

    // Update boats
    for (const b of boats) {
      const grp = this.boatGroups.get(b.id);
      if (grp) {
        grp.position.set(b.x, b.waterY + Math.sin(timeSec * 2.1 + b.x) * 0.12, b.zOffset);
        grp.rotation.z = Math.sin(timeSec * 1.7) * 0.04;
      }
    }

    // Show translucent clearance corridors only while building
    for (const box of this.boatClearanceBoxes) {
      box.visible = isBuilding;
    }

    // Spin checkpoint rings & flip green when collected
    for (const [id, grp] of this.checkpointMeshes) {
      grp.children[1].rotation.y = timeSec * 2.2;
      const hit = Boolean(checkpointsHit[id]);
      const ring = grp.children[0] as THREE.Mesh;
      const mat = ring.material as THREE.MeshStandardMaterial;
      mat.color.setHex(hit ? 0x22c55e : 0x22d3ee);
      mat.emissive.setHex(hit ? 0x16a34a : 0x06b6d4);
    }

    // Spawn new water splashes
    while (this.seenSplashCount < splashes.length) {
      const ev = splashes[this.seenSplashCount++];
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.4, 0.9, 20),
        new THREE.MeshBasicMaterial({
          color: 0xe0f2fe,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(ev.x, ev.y + 0.15, 0);
      this.group.add(ring);
      this.splashParticles.push({ mesh: ring, age: 0, maxAge: 1.4, scaleSpeed: 3.5 * ev.intensity });
    }

    for (let i = this.splashParticles.length - 1; i >= 0; i--) {
      const sp = this.splashParticles[i];
      sp.age += dt;
      const t = sp.age / sp.maxAge;
      sp.mesh.scale.setScalar(1 + sp.age * sp.scaleSpeed);
      (sp.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - t);
      if (t >= 1) {
        this.group.remove(sp.mesh);
        this.splashParticles.splice(i, 1);
      }
    }
  }
}
