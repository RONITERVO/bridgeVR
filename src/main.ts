import './ui/styles.css';
import * as THREE from 'three';
import {
  BlueprintHistory,
  cloneBlueprint,
  computeBlueprintCost,
  createEmptyBlueprint,
} from './core/blueprint';
import { runFemAnalysis } from './core/fem';
import { BridgeSimulation } from './core/physics';
import { reinforcePlayerBlueprint, solveLevel } from './core/solver';
import {
  decodeLevelFromHash,
  encodeLevelToHash,
  loadSaveState,
  recordLevelCompletion,
  writeSaveState,
} from './core/storage';
import type {
  BiomeId,
  BridgeBlueprint,
  DroneFollowPreset,
  FemAnalysisReport,
  LevelSpec,
  SimSnapshot,
  VehicleType,
} from './core/types';
import {
  BIOMES,
  CAMPAIGN_LEVELS,
  WORLD_ORDER,
  createCustomLevel,
  getLevelById,
  getLevelsByWorld,
  getNextLevel,
} from './levels/index';
import { SoundEngine } from './xr/audio';
import { BridgeMeshRenderer } from './xr/bridgeMesh';
import { DroneSystem, type DroneFlyInput } from './xr/drone';
import { EngineeringTablet } from './xr/tablet';
import { Vehicles3DRenderer } from './xr/vehicles3d';
import { WorldSceneBuilder } from './xr/worldScene';
import { QuestXRController } from './xr/xrController';

// =========================================================================
// APPLICATION STATE & CORE INSTANCES
// =========================================================================
const saveState = loadSaveState();
const hashCustom = decodeLevelFromHash(window.location.hash);
if (hashCustom && !saveState.customLevels.some((c) => c.id === hashCustom.id)) {
  saveState.customLevels.push(hashCustom);
}

let currentLevel: LevelSpec = hashCustom ?? getLevelById(saveState.currentLevelId, saveState.customLevels);
let blueprint: BridgeBlueprint = restoreOrCreateBlueprint(currentLevel);
let ghostBlueprint: BridgeBlueprint | null = null;
let femReport: FemAnalysisReport | null = null;
let vehicleOverride: VehicleType | null = null;
let sim: BridgeSimulation = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
const history = new BlueprintHistory();

let simSpeed = 1.0;
let manualDrive = saveState.settings.autoDriveDefault ? false : false;
let outcomeShownForRun = false;
let seenBreaksAudio = 0;
let seenSplashesAudio = 0;
let cameraShake = 0;
let activeWorldTab = Math.max(1, currentLevel.world || 1);
let tabletDockOpen = true;
let desktopLookYaw = 0;
let desktopLookPitch = -0.08;
let bgDragging = false;
let bgDragLastX = 0;
let bgDragLastY = 0;
let dragging3DTablet = false;

const keysDown = new Set<string>();
const pedalState = { gas: false, rev: false, brake: false };

// =========================================================================
// THREE.JS & WEBXR ENGINE INITIALIZATION
// =========================================================================
const canvas = document.getElementById('gl-canvas') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: true, // ensures crisp canvas screenshots & verification
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.xr.enabled = true;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.08, 420);

const sound = new SoundEngine();
sound.setMuted(saveState.settings.muted);

const worldScene = new WorldSceneBuilder(scene);
const bridgeRenderer = new BridgeMeshRenderer(scene);
const vehicles3D = new Vehicles3DRenderer(scene);
const drone = new DroneSystem(scene);

// Interactive Handheld Touchscreen Tablet!
const tablet = new EngineeringTablet(
  {
    onBeforeMutate: () => {
      history.push(blueprint);
    },
    onBlueprintChanged: (kind) => {
      sound.unlock();
      if (kind === 'erase') sound.playErase();
      else sound.playBuild(tablet.tool === 'erase' || tablet.tool === 'split' ? 'wood' : tablet.tool);
      ghostBlueprint = null;
      bridgeRenderer.setGhostBlueprint(null);
      refreshStaticFem();
      sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
      updateHudChips();
    },
    onUndo: () => {
      if (sim.status !== 'building') return;
      const prev = history.undo(blueprint);
      if (prev) {
        blueprint = prev;
        sound.playErase();
        refreshStaticFem();
        sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
        updateHudChips();
      }
    },
    onRedo: () => {
      if (sim.status !== 'building') return;
      const next = history.redo(blueprint);
      if (next) {
        blueprint = next;
        sound.playBuild('wood');
        refreshStaticFem();
        sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
        updateHudChips();
      }
    },
    onClear: () => {
      if (sim.status !== 'building') return;
      history.push(blueprint);
      blueprint = createEmptyBlueprint(currentLevel);
      ghostBlueprint = null;
      bridgeRenderer.setGhostBlueprint(null);
      sound.playErase();
      refreshStaticFem();
      sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
      updateHudChips();
      showToast('Blueprint cleared.');
    },
    onToggleDrive: () => toggleDriveMode(),
    onOpenSolver: () => {
      if (xrController.isPresenting) {
        if (blueprint.members.length < 2) applyAutoSolverBuild();
        else applySmartReinforce();
      } else {
        openSolverModal();
      }
    },
    onToggleDrone: () => toggleDroneDeployed(),
    onToggleGoggles: () => toggleGogglesView(),
    onCycleFollowPreset: () => cycleFollowPreset(),
    onToggleStress: () => {
      saveState.settings.showStressColors = tablet.showStressOverlay;
      writeSaveState(saveState);
    },
    onPrevLevel: () => {
      const idx = CAMPAIGN_LEVELS.findIndex((l) => l.id === currentLevel.id);
      const prev = idx > 0 ? CAMPAIGN_LEVELS[idx - 1] : CAMPAIGN_LEVELS[CAMPAIGN_LEVELS.length - 1];
      loadLevel(prev);
    },
    onNextLevel: () => {
      const next = getNextLevel(currentLevel.id) ?? CAMPAIGN_LEVELS[0];
      loadLevel(next);
    },
    onToast: (msg) => showToast(msg),
  },
  drone.feedTarget.texture,
);

// Mount physical 3D tablet inside the cockpit (left hand / steering console mount)!
vehicles3D.cockpitAnchor.add(tablet.group);

const xrController = new QuestXRController(
  renderer,
  scene,
  camera,
  tablet.group,
  tablet.screenMesh,
  tablet.bezelMesh,
  vehicles3D.gogglesHitbox,
  {
    onTabletPointerDown: (uv) => {
      const p = tablet.uvToPixel(uv);
      tablet.handlePointerDown(p.x, p.y, currentLevel, blueprint, sim.status !== 'building');
    },
    onTabletPointerMove: (uv) => {
      const p = tablet.uvToPixel(uv);
      tablet.handlePointerMove(p.x, p.y, blueprint, sim.status !== 'building');
    },
    onTabletPointerUp: () => {
      tablet.handlePointerUp(currentLevel, blueprint, sim.status !== 'building');
    },
    onToggleGoggles: () => toggleGogglesView(),
    onToggleDrive: () => toggleDriveMode(),
    onToggleDrone: () => toggleDroneDeployed(),
    onOpenSolver: () => {
      // In Quest 3 VR, pressing B immediately runs Smart Reinforce or Auto-Build if empty!
      if (xrController.isPresenting) {
        if (blueprint.members.length < 2) {
          applyAutoSolverBuild();
        } else {
          applySmartReinforce();
        }
      } else {
        openSolverModal();
      }
    },
    onSessionChanged: (active) => {
      btnEnterVr.textContent = active ? '🕶️ EXIT VR' : '🕶️ QUEST VR';
      if (active) {
        setTabletDockOpen(false);
        showToast('Quest 3 VR active! Poke tablet with finger/laser or grab Dashboard VR Goggles.');
      }
    },
  },
);

// =========================================================================
// DOM ELEMENTS & MIRROR TABLET HOOKUP
// =========================================================================
const elLevelTitle = document.getElementById('hud-level-title')!;
const elBudgetChip = document.getElementById('hud-budget-chip')!;
const elBudget = document.getElementById('hud-budget')!;
const elStress = document.getElementById('hud-stress')!;
const btnDrive = document.getElementById('btn-drive') as HTMLButtonElement;
const btnSolver = document.getElementById('btn-solver') as HTMLButtonElement;
const btnToggleTablet = document.getElementById('btn-toggle-tablet') as HTMLButtonElement;
const btnViewCockpit = document.getElementById('btn-view-cockpit') as HTMLButtonElement;
const btnViewDrone = document.getElementById('btn-view-drone') as HTMLButtonElement;
const btnViewGoggles = document.getElementById('btn-view-goggles') as HTMLButtonElement;
const btnEnterVr = document.getElementById('btn-enter-vr') as HTMLButtonElement;
const btnMute = document.getElementById('btn-mute') as HTMLButtonElement;
const btnHelp = document.getElementById('btn-help') as HTMLButtonElement;
const btnLevels = document.getElementById('btn-levels') as HTMLButtonElement;

const tabletDock = document.getElementById('tablet-dock')!;
const tabletMirror = document.getElementById('tablet-mirror') as HTMLCanvasElement;
const tabletDronePip = document.getElementById('tablet-drone-pip') as HTMLCanvasElement;
const pipCtx = tabletDronePip.getContext('2d')!;
const pipBuffer = new Uint8Array(512 * 320 * 4);
const pipImgData = new ImageData(512, 320);
const pipTempCanvas = document.createElement('canvas');
pipTempCanvas.width = 512;
pipTempCanvas.height = 320;
const pipTempCtx = pipTempCanvas.getContext('2d')!;
// Fast linear -> sRGB gamma lookup table so the GPU RenderTarget PiP looks crisp and vibrant!
const srgbLut = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  srgbLut[i] = Math.min(255, Math.round(Math.pow(i / 255, 1 / 2.2) * 255 * 1.12));
}
let lastPipCopyMs = 0;

tablet.attachMirrorCanvas(tabletMirror);

const gogglesHud = document.getElementById('goggles-hud')!;
const gogglesTelemetry = document.getElementById('goggles-telemetry')!;
const btnRemoveGoggles = document.getElementById('btn-remove-goggles')!;

const selectVehicle = document.getElementById('select-vehicle') as HTMLSelectElement;
const chkManualDrive = document.getElementById('chk-manual-drive') as HTMLInputElement;
const manualPedals = document.getElementById('manual-pedals')!;
const selectFollowPreset = document.getElementById('select-follow-preset') as HTMLSelectElement;
const sliderAz = document.getElementById('slider-az') as HTMLInputElement;
const sliderEl = document.getElementById('slider-el') as HTMLInputElement;
const sliderDist = document.getElementById('slider-dist') as HTMLInputElement;

const outcomeBanner = document.getElementById('outcome-banner')!;
const outcomeCard = outcomeBanner.querySelector('.outcome-card')!;
const outcomeStars = document.getElementById('outcome-stars')!;
const outcomeTitle = document.getElementById('outcome-title')!;
const outcomeDetail = document.getElementById('outcome-detail')!;
const btnOutcomeEdit = document.getElementById('btn-outcome-edit')!;
const btnOutcomeRetry = document.getElementById('btn-outcome-retry')!;
const btnOutcomeNext = document.getElementById('btn-outcome-next') as HTMLButtonElement;

const toastEl = document.getElementById('toast')!;
let toastTimer = 0;

function showToast(msg: string, durationMs = 2900): void {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.add('hidden'), durationMs);
}

// =========================================================================
// LEVEL LOADING, FEM, SOLVER, DRIVING & VIEW SWITCHING
// =========================================================================
function restoreOrCreateBlueprint(level: LevelSpec): BridgeBlueprint {
  const saved = saveState.progress[level.id]?.savedBlueprint;
  if (saved && saved.levelId === level.id && Array.isArray(saved.nodes) && saved.nodes.length >= 2) {
    return cloneBlueprint(saved);
  }
  return createEmptyBlueprint(level);
}

function loadLevel(level: LevelSpec, keepBlueprint = false): void {
  currentLevel = level;
  saveState.currentLevelId = level.id;
  writeSaveState(saveState);

  if (!keepBlueprint) {
    blueprint = restoreOrCreateBlueprint(level);
  }
  ghostBlueprint = null;
  history.clear();
  outcomeShownForRun = false;
  outcomeBanner.classList.add('hidden');
  seenBreaksAudio = 0;
  seenSplashesAudio = 0;

  worldScene.buildForLevel(level);
  bridgeRenderer.clearAll();
  bridgeRenderer.setGhostBlueprint(null);
  tablet.fitToLevel(level);
  tablet.setScreenMode('game');
  drone.recall();

  sim = new BridgeSimulation(level, blueprint, vehicleOverride);
  const snap = sim.getSnapshot();
  vehicles3D.sync(snap.vehicles, true, false, 0, snap.totalCost, level.budget, false);
  drone.resetForLevel(level, vehicles3D.getDronePadWorldPosition());
  desktopLookYaw = 0;
  desktopLookPitch = -0.02;

  refreshStaticFem();
  updateHudChips();
  updateViewButtons();
  syncDroneSlidersFromState();
  showToast(
    level.world > 0
      ? `Level ${level.world}-${level.stage}: ${level.name} — ${level.tip}`
      : `${level.name} — ${level.tip}`,
    4200,
  );
}

function refreshStaticFem(): void {
  femReport = runFemAnalysis(blueprint, currentLevel);
}

function toggleDriveMode(): void {
  sound.unlock();
  if (sim.status === 'building') {
    if (blueprint.members.length === 0) {
      showToast('Build a bridge on your tablet first (or tap ⚡ FERS SOLVER for help)!');
      return;
    }
    outcomeShownForRun = false;
    outcomeBanner.classList.add('hidden');
    seenBreaksAudio = 0;
    seenSplashesAudio = 0;
    ghostBlueprint = null;
    bridgeRenderer.setGhostBlueprint(null);

    sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
    sim.start(manualDrive);

    // Lower desktop tablet dock cleanly while driving so you have a breathtaking full-windshield view!
    if (!drone.state.gogglesOn) {
      setTabletDockOpen(false);
    }
    showToast(
      manualDrive
        ? 'Manual Drive ACTIVE! Hold W / ↑ or GAS pedal to cross!'
        : 'Driving across your bridge! Put on 🥽 VR Glasses or tweak Follow-Me anytime!',
    );
  } else {
    // Return cleanly to Build Mode!
    sim.reset();
    outcomeShownForRun = false;
    outcomeBanner.classList.add('hidden');
    seenBreaksAudio = 0;
    seenSplashesAudio = 0;
    setTabletDockOpen(!xrController.isPresenting && !drone.state.gogglesOn);
  }
  updateHudChips();
}

function toggleDroneDeployed(): void {
  sound.unlock();
  const deployed = drone.toggleDeployed(currentLevel);
  if (deployed) {
    tablet.setScreenMode('game_pip');
    showToast('🛸 Drone launched! Watch live feed on tablet or put on 🥽 VR Glasses (G) for 3D!');
  } else {
    tablet.setScreenMode('game');
    showToast('🛬 Drone landed back on vehicle hood.');
  }
  updateViewButtons();
  syncDroneSlidersFromState();
}

function toggleGogglesView(forceState?: boolean): void {
  sound.unlock();
  const next = forceState ?? !drone.state.gogglesOn;
  drone.setGoggles(next, currentLevel);
  sound.playGogglesToggle(next);

  if (next) {
    setTabletDockOpen(false);
    gogglesHud.classList.toggle('hidden', xrController.isPresenting);
    showToast('🥽 Drone VR Glasses ON — Full 3D FPV! Adjust Follow-Me angle or WASD+QE anytime!');
  } else {
    gogglesHud.classList.add('hidden');
    showToast('🚗 Back in the driver seat!');
  }
  updateViewButtons();
  syncDroneSlidersFromState();
}

function cycleFollowPreset(): void {
  const order: DroneFollowPreset[] = [
    'side_blueprint',
    'chase',
    'under_bridge',
    'front_low',
    'helicopter',
    'free',
  ];
  const idx = order.indexOf(drone.state.preset);
  const next = order[(idx + 1) % order.length];
  drone.applyPreset(next, currentLevel);
  selectFollowPreset.value = next;
  syncDroneSlidersFromState();
  showToast(`🎯 Drone Follow-Me: ${next.replace('_', ' ').toUpperCase()}`);
}

function syncDroneSlidersFromState(): void {
  const azDeg = Math.round((drone.state.azimuth * 180) / Math.PI);
  const elDeg = Math.round((drone.state.elevation * 180) / Math.PI);
  sliderAz.value = String(Math.max(-180, Math.min(180, azDeg)));
  sliderEl.value = String(Math.max(-35, Math.min(75, elDeg)));
  sliderDist.value = String(Math.round(drone.state.distance));
  selectFollowPreset.value = drone.state.preset;
}

function setTabletDockOpen(open: boolean): void {
  tabletDockOpen = open;
  tabletDock.classList.toggle('minimized', !open);
  btnToggleTablet.classList.toggle('active', open);
}

function updateViewButtons(): void {
  const goggles = drone.state.gogglesOn;
  const deployed = drone.state.deployed;
  btnViewCockpit.classList.toggle('active', !goggles && !deployed);
  btnViewDrone.classList.toggle('active', deployed && !goggles);
  btnViewGoggles.classList.toggle('active', goggles);
  gogglesHud.classList.toggle('hidden', !goggles || xrController.isPresenting);
}

function updateHudChips(): void {
  const isDriving = sim.status !== 'building';
  const cost = computeBlueprintCost(blueprint);
  elLevelTitle.textContent =
    currentLevel.world > 0
      ? `${currentLevel.world}-${currentLevel.stage} ${currentLevel.name}`
      : currentLevel.name;
  elBudget.textContent = `$${cost.toLocaleString()} / $${currentLevel.budget.toLocaleString()}`;
  elBudgetChip.classList.toggle('over', cost > currentLevel.budget);

  const stressPct = Math.round(
    (isDriving ? sim.peakStress : femReport?.maxUtilization ?? 0) * 100,
  );
  elStress.textContent = `${stressPct}%`;
  elStress.style.color =
    stressPct > 90 ? '#f87171' : stressPct > 60 ? '#facc15' : '#4ade80';

  btnDrive.textContent = isDriving ? '■ STOP / EDIT' : '▶ DRIVE / TEST';
  btnDrive.classList.toggle('running', isDriving);
}

// =========================================================================
// FERS STRUCTURAL FEM SOLVER MODAL & ACTIONS
// =========================================================================
const modalSolver = document.getElementById('modal-solver')!;
const solverAuditBox = document.getElementById('solver-audit-box')!;

function openSolverModal(): void {
  if (sim.status !== 'building') {
    sim.reset();
    outcomeBanner.classList.add('hidden');
  }
  refreshStaticFem();
  renderSolverAuditText();
  modalSolver.classList.remove('hidden');
}

function renderSolverAuditText(extraNote?: string): void {
  const r = femReport ?? runFemAnalysis(blueprint, currentLevel);
  const lines = [
    `LEVEL: ${currentLevel.name} (${currentLevel.span}m span | Budget $${currentLevel.budget.toLocaleString()})`,
    `STATUS: ${r.summary}`,
    `MEMBERS: ${blueprint.members.length} | COST: $${r.totalCost.toLocaleString()} (${r.withinBudget ? 'UNDER BUDGET' : 'OVER BUDGET'})`,
    `MAX FEM UNITY: ${Math.round(r.maxUtilization * 100)}% | MAX SAG: ${r.maxDeflectionMm} mm | ROAD PATH: ${r.hasDrivePath ? 'CONNECTED' : 'INCOMPLETE'}`,
    '',
    'DIAGNOSTICS:',
    ...r.diagnostics.map((d) => `  • ${d}`),
  ];
  if (extraNote) {
    lines.push('', 'SOLVER ACTION:', `  ✓ ${extraNote}`);
  }
  solverAuditBox.textContent = lines.join('\n');
}

function applySmartReinforce(): void {
  history.push(blueprint);
  const res = reinforcePlayerBlueprint(blueprint, currentLevel);
  blueprint = res.blueprint;
  femReport = res.report;
  sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
  sound.playBuild('steel');
  updateHudChips();
  renderSolverAuditText(res.changes.join(' '));
  showToast(`🔧 ${res.changes[0]}`);
}

function applyGhostHint(): void {
  if (ghostBlueprint) {
    ghostBlueprint = null;
    bridgeRenderer.setGhostBlueprint(null);
    showToast('Ghost blueprint hint hidden.');
    return;
  }
  const sol = solveLevel(currentLevel);
  ghostBlueprint = sol.blueprint;
  bridgeRenderer.setGhostBlueprint(ghostBlueprint);
  renderSolverAuditText(
    `Projected Ghost Blueprint: ${sol.archetype} ($${sol.simCost.toLocaleString()}, peak ${Math.round(sol.simPeakStress * 100)}%). Trace it on your tablet!`,
  );
  showToast('👻 Ghost blueprint projected on tablet & outside your windshield!');
}

function applyAutoSolverBuild(): void {
  history.push(blueprint);
  const sol = solveLevel(currentLevel);
  blueprint = sol.blueprint;
  ghostBlueprint = null;
  bridgeRenderer.setGhostBlueprint(null);
  femReport = sol.femReport;
  sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
  sound.playBuild('steel');
  updateHudChips();
  renderSolverAuditText(
    `Built verified ${sol.archetype} ($${sol.simCost.toLocaleString()}/$${currentLevel.budget.toLocaleString()}, ${sol.iterations} FEM/physics iterations, peak ${Math.round(sol.simPeakStress * 100)}%). Ready to DRIVE!`,
  );
  showToast(`⚡ FERS Solver built verified ${sol.archetype}! Press DRIVE!`);
}

// =========================================================================
// 50-LEVEL CAMPAIGN WORLD MAP & SANDBOX EDITOR
// =========================================================================
const modalLevels = document.getElementById('modal-levels')!;
const worldTabsEl = document.getElementById('world-tabs')!;
const levelGridEl = document.getElementById('level-grid')!;
const modalSandbox = document.getElementById('modal-sandbox')!;

function renderLevelModal(): void {
  worldTabsEl.innerHTML = '';
  WORLD_ORDER.forEach((biomeId, idx) => {
    const worldNum = idx + 1;
    const theme = BIOMES[biomeId];
    const worldLvls = getLevelsByWorld(worldNum);
    const cleared = worldLvls.filter((l) => saveState.progress[l.id]?.completed).length;
    const btn = document.createElement('button');
    btn.className = `world-tab ${activeWorldTab === worldNum ? 'active' : ''}`;
    btn.textContent = `W${worldNum}: ${theme.name} (${cleared}/10)`;
    btn.onclick = () => {
      activeWorldTab = worldNum;
      renderLevelModal();
    };
    worldTabsEl.appendChild(btn);
  });

  if (saveState.customLevels.length > 0) {
    const cBtn = document.createElement('button');
    cBtn.className = `world-tab ${activeWorldTab === 0 ? 'active' : ''}`;
    cBtn.textContent = `🛠️ Custom (${saveState.customLevels.length})`;
    cBtn.onclick = () => {
      activeWorldTab = 0;
      renderLevelModal();
    };
    worldTabsEl.appendChild(cBtn);
  }

  levelGridEl.innerHTML = '';
  const list = activeWorldTab === 0 ? saveState.customLevels : getLevelsByWorld(activeWorldTab);
  for (const lvl of list) {
    const prog = saveState.progress[lvl.id];
    const earned = prog?.completed ? prog.stars : 0;
    const starsHtml =
      `<span class="star-on">${'★'.repeat(earned)}</span>` +
      `<span class="star-off">${'★'.repeat(3 - earned)}</span>`;
    const card = document.createElement('button');
    card.className = `level-card ${lvl.id === currentLevel.id ? 'active' : ''}`;
    card.innerHTML = `
      <div class="lc-top">
        <span>${lvl.world > 0 ? `${lvl.world}-${lvl.stage}` : 'CUSTOM'} • ${lvl.span}m</span>
        <span class="lc-stars">${starsHtml}</span>
      </div>
      <div class="lc-name">${lvl.name}</div>
      <div class="lc-sub">${lvl.subtitle} • $${lvl.budget.toLocaleString()}</div>
    `;
    card.onclick = () => {
      modalLevels.classList.add('hidden');
      loadLevel(lvl);
    };
    levelGridEl.appendChild(card);
  }
}

// =========================================================================
// WIRE UI BUTTONS, POINTER EVENTS & KEYBOARD SHORTCUTS
// =========================================================================
btnLevels.onclick = () => {
  activeWorldTab = Math.max(1, currentLevel.world || 1);
  renderLevelModal();
  modalLevels.classList.remove('hidden');
};
btnDrive.onclick = () => toggleDriveMode();
btnSolver.onclick = () => openSolverModal();
btnToggleTablet.onclick = () => setTabletDockOpen(!tabletDockOpen);
btnViewCockpit.onclick = () => {
  drone.setGoggles(false);
  if (drone.state.deployed) drone.recall();
  tablet.setScreenMode('game');
  updateViewButtons();
};
btnViewDrone.onclick = () => {
  if (!drone.state.deployed) {
    toggleDroneDeployed();
  } else {
    drone.setGoggles(false);
    tablet.setScreenMode(tablet.screenMode === 'game_pip' ? 'drone_full' : 'game_pip');
    setTabletDockOpen(true);
    updateViewButtons();
  }
};
btnViewGoggles.onclick = () => toggleGogglesView();
btnRemoveGoggles.onclick = () => toggleGogglesView(false);
btnEnterVr.onclick = async () => {
  sound.unlock();
  const ok = await xrController.toggleVRSession();
  if (!ok) {
    showToast('WebXR headset not detected here — open this GitHub Pages URL in Meta Quest 3 Browser!');
  }
};
btnMute.onclick = () => {
  sound.unlock();
  const next = !sound.muted;
  sound.setMuted(next);
  saveState.settings.muted = next;
  writeSaveState(saveState);
  btnMute.textContent = next ? '🔇' : '🔊';
};
btnMute.textContent = sound.muted ? '🔇' : '🔊';
btnHelp.onclick = () => document.getElementById('modal-help')!.classList.remove('hidden');

// Tablet dock header controls
document.getElementById('btn-tablet-pip')!.onclick = () => {
  if (!drone.state.deployed) drone.deploy(currentLevel);
  const nextMode =
    tablet.screenMode === 'game'
      ? 'game_pip'
      : tablet.screenMode === 'game_pip'
        ? 'drone_full'
        : 'game';
  tablet.setScreenMode(nextMode);
  updateViewButtons();
};
document.getElementById('btn-tablet-size')!.onclick = () => tabletDock.classList.toggle('expanded');
document.getElementById('btn-tablet-hide')!.onclick = () => setTabletDockOpen(false);

// Solver modal buttons
document.getElementById('btn-solver-audit')!.onclick = () => {
  refreshStaticFem();
  renderSolverAuditText('FEM stiffness matrix K·u=F re-evaluated.');
};
document.getElementById('btn-solver-reinforce')!.onclick = () => applySmartReinforce();
document.getElementById('btn-solver-ghost')!.onclick = () => {
  applyGhostHint();
  modalSolver.classList.add('hidden');
};
document.getElementById('btn-solver-autobuild')!.onclick = () => {
  applyAutoSolverBuild();
  modalSolver.classList.add('hidden');
};

// Outcome banner buttons
btnOutcomeEdit.onclick = () => {
  sim.reset();
  outcomeBanner.classList.add('hidden');
  setTabletDockOpen(!xrController.isPresenting && !drone.state.gogglesOn);
  updateHudChips();
};
btnOutcomeRetry.onclick = () => {
  outcomeShownForRun = false;
  outcomeBanner.classList.add('hidden');
  seenBreaksAudio = 0;
  seenSplashesAudio = 0;
  sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
  sim.start(manualDrive);
  updateHudChips();
};
btnOutcomeNext.onclick = () => {
  const next = getNextLevel(currentLevel.id);
  if (next) loadLevel(next);
  else {
    modalLevels.classList.remove('hidden');
    renderLevelModal();
  }
};

// Sandbox modal wiring
document.getElementById('btn-open-sandbox')!.onclick = () => {
  modalLevels.classList.add('hidden');
  modalSandbox.classList.remove('hidden');
};
const sbSpan = document.getElementById('sb-span') as HTMLInputElement;
const sbSlope = document.getElementById('sb-slope') as HTMLInputElement;
sbSpan.oninput = () => (document.getElementById('sb-span-val')!.textContent = sbSpan.value);
sbSlope.oninput = () => (document.getElementById('sb-slope-val')!.textContent = sbSlope.value);

function buildSandboxFromForm(): LevelSpec {
  return createCustomLevel({
    name: (document.getElementById('sb-name') as HTMLInputElement).value.trim() || 'Custom Span',
    biome: (document.getElementById('sb-biome') as HTMLSelectElement).value as BiomeId,
    span: Number(sbSpan.value),
    budget: Number((document.getElementById('sb-budget') as HTMLInputElement).value),
    vehicle: (document.getElementById('sb-veh1') as HTMLSelectElement).value as VehicleType,
    secondVehicle: (document.getElementById('sb-veh2') as HTMLSelectElement).value as VehicleType | 'none',
    pierCount: Number((document.getElementById('sb-piers') as HTMLSelectElement).value) as 0 | 1 | 2,
    hasTowers: (document.getElementById('sb-towers') as HTMLInputElement).checked,
    hasBoat: (document.getElementById('sb-boat') as HTMLInputElement).checked,
    slopeDiff: Number(sbSlope.value),
  });
}

document.getElementById('sandbox-form')!.addEventListener('submit', (e) => {
  e.preventDefault();
  const custom = buildSandboxFromForm();
  saveState.customLevels.unshift(custom);
  saveState.customLevels = saveState.customLevels.slice(0, 12);
  writeSaveState(saveState);
  modalSandbox.classList.add('hidden');
  loadLevel(custom);
});

document.getElementById('btn-share-map')!.onclick = async () => {
  const custom = buildSandboxFromForm();
  const hash = encodeLevelToHash(custom);
  const url = `${window.location.origin}${window.location.pathname}${hash}`;
  try {
    await navigator.clipboard.writeText(url);
    showToast('🔗 Shareable custom map URL copied to clipboard!');
  } catch {
    window.location.hash = hash;
    showToast('🔗 Custom map encoded into page URL hash!');
  }
};

// Modal close buttons & backdrop click
document.querySelectorAll<HTMLElement>('.modal-close').forEach((btn) => {
  btn.onclick = () => document.getElementById(btn.dataset.close!)?.classList.add('hidden');
});
document.querySelectorAll<HTMLElement>('.modal').forEach((modal) => {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });
});

// Vehicle Override & Manual Drive & Time Scale Controls
selectVehicle.onchange = () => {
  vehicleOverride = selectVehicle.value === 'level' ? null : (selectVehicle.value as VehicleType);
  sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
  const snap = sim.getSnapshot();
  vehicles3D.sync(snap.vehicles, !drone.state.gogglesOn, drone.state.gogglesOn, 0, snap.totalCost, currentLevel.budget, false);
  showToast(
    vehicleOverride
      ? `Switched test vehicle to ${selectVehicle.options[selectVehicle.selectedIndex].text}!`
      : 'Restored level default vehicle fleet.',
  );
};

chkManualDrive.onchange = () => {
  manualDrive = chkManualDrive.checked;
  sim.manualControl = manualDrive;
  manualPedals.style.display = manualDrive ? 'flex' : 'none';
};

document.querySelectorAll<HTMLButtonElement>('#speed-pills .speed-btn').forEach((btn) => {
  btn.onclick = () => {
    simSpeed = Number(btn.dataset.speed ?? '1');
    document.querySelectorAll('#speed-pills .speed-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    showToast(`Physics time scale: ${simSpeed}×`);
  };
});

// On-screen touch driving pedals
const bindPedal = (id: string, key: keyof typeof pedalState) => {
  const el = document.getElementById(id)!;
  el.addEventListener('pointerdown', () => (pedalState[key] = true));
  el.addEventListener('pointerup', () => (pedalState[key] = false));
  el.addEventListener('pointerleave', () => (pedalState[key] = false));
};
bindPedal('btn-gas', 'gas');
bindPedal('btn-rev', 'rev');
bindPedal('btn-brake', 'brake');

// Follow-Me Drone Sliders & Preset Selector (always live — even mid-drive!)
selectFollowPreset.onchange = () => {
  if (!drone.state.deployed) drone.deploy(currentLevel);
  drone.applyPreset(selectFollowPreset.value as DroneFollowPreset, currentLevel);
  syncDroneSlidersFromState();
  updateViewButtons();
};

const onFollowSlider = () => {
  if (!drone.state.deployed) drone.deploy(currentLevel);
  drone.state.followMe = true;
  drone.setFollowParameters(Number(sliderAz.value), Number(sliderEl.value), Number(sliderDist.value));
  updateViewButtons();
};
sliderAz.oninput = onFollowSlider;
sliderEl.oninput = onFollowSlider;
sliderDist.oninput = onFollowSlider;

// Mirror 2D Touchscreen Tablet Pointer Events (exact 1:1 coordinate mapping!)
function mirrorClientToTabletPx(e: PointerEvent): { x: number; y: number } {
  const rect = tabletMirror.getBoundingClientRect();
  return {
    x: ((e.clientX - rect.left) / Math.max(1, rect.width)) * tablet.width,
    y: ((e.clientY - rect.top) / Math.max(1, rect.height)) * tablet.height,
  };
}

tabletMirror.addEventListener('pointerdown', (e) => {
  sound.unlock();
  tabletMirror.setPointerCapture(e.pointerId);
  const p = mirrorClientToTabletPx(e);
  tablet.handlePointerDown(p.x, p.y, currentLevel, blueprint, sim.status !== 'building');
});
tabletMirror.addEventListener('pointermove', (e) => {
  const p = mirrorClientToTabletPx(e);
  tablet.handlePointerMove(p.x, p.y, blueprint, sim.status !== 'building');
});
tabletMirror.addEventListener('pointerup', (e) => {
  if (tabletMirror.hasPointerCapture(e.pointerId)) tabletMirror.releasePointerCapture(e.pointerId);
  tablet.handlePointerUp(currentLevel, blueprint, sim.status !== 'building');
});

// Direct 3D Canvas Interaction (Look around cockpit, orbit Drone, click 3D Dashboard VR Goggles, or draw right on the 3D cockpit tablet!)
const mouseRaycaster = new THREE.Raycaster();
const mouseNdc = new THREE.Vector2();

function setNdcFromEvent(e: PointerEvent): void {
  const rect = canvas.getBoundingClientRect();
  mouseNdc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
  mouseNdc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
}

canvas.addEventListener('pointerdown', (e) => {
  sound.unlock();
  setNdcFromEvent(e);
  mouseRaycaster.setFromCamera(mouseNdc, camera);

  // Check if clicking directly on the 3D Dashboard FPV Drone VR Goggles or 3D Tablet!
  if (!drone.state.gogglesOn) {
    const hits = mouseRaycaster.intersectObjects([vehicles3D.gogglesHitbox, tablet.screenMesh], false);
    if (hits.length > 0) {
      if (hits[0].object === vehicles3D.gogglesHitbox) {
        toggleGogglesView(true);
        return;
      }
      if (hits[0].object === tablet.screenMesh && hits[0].uv) {
        dragging3DTablet = true;
        const p = tablet.uvToPixel(hits[0].uv);
        tablet.handlePointerDown(p.x, p.y, currentLevel, blueprint, sim.status !== 'building');
        return;
      }
    }
  }

  bgDragging = true;
  bgDragLastX = e.clientX;
  bgDragLastY = e.clientY;
});

canvas.addEventListener('pointermove', (e) => {
  if (dragging3DTablet) {
    setNdcFromEvent(e);
    mouseRaycaster.setFromCamera(mouseNdc, camera);
    const hits = mouseRaycaster.intersectObject(tablet.screenMesh, false);
    if (hits.length > 0 && hits[0].uv) {
      const p = tablet.uvToPixel(hits[0].uv);
      tablet.handlePointerMove(p.x, p.y, blueprint, sim.status !== 'building');
    }
    return;
  }
  if (!bgDragging) return;
  const dx = e.clientX - bgDragLastX;
  const dy = e.clientY - bgDragLastY;
  bgDragLastX = e.clientX;
  bgDragLastY = e.clientY;

  if (drone.state.gogglesOn) {
    drone.adjustFollowAngles(dx * 0.006, dy * 0.005, 0);
    syncDroneSlidersFromState();
  } else {
    desktopLookYaw = Math.max(-1.35, Math.min(1.35, desktopLookYaw - dx * 0.0045));
    desktopLookPitch = Math.max(-0.75, Math.min(0.65, desktopLookPitch - dy * 0.004));
  }
});

window.addEventListener('pointerup', () => {
  if (dragging3DTablet) {
    dragging3DTablet = false;
    tablet.handlePointerUp(currentLevel, blueprint, sim.status !== 'building');
  }
  bgDragging = false;
});

canvas.addEventListener(
  'wheel',
  (e) => {
    if (drone.state.deployed) {
      drone.adjustFollowAngles(0, 0, e.deltaY * 0.015);
      syncDroneSlidersFromState();
    }
  },
  { passive: true },
);

// Keyboard shortcuts
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') {
    return;
  }
  keysDown.add(e.code);
  if (e.code === 'Space') {
    e.preventDefault();
    toggleDriveMode();
  } else if (e.code === 'KeyG') {
    toggleGogglesView();
  } else if (e.code === 'KeyT') {
    setTabletDockOpen(!tabletDockOpen);
  } else if (e.code === 'Digit1') {
    drone.setGoggles(false);
    updateViewButtons();
  } else if (e.code === 'Digit2') {
    toggleDroneDeployed();
  } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
    e.preventDefault();
    const prev = history.undo(blueprint);
    if (prev && sim.status === 'building') {
      blueprint = prev;
      refreshStaticFem();
      sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
      updateHudChips();
    }
  }
});
window.addEventListener('keyup', (e) => keysDown.delete(e.code));

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Check Quest 3 VR support label
QuestXRController.isVRSupported().then((supported) => {
  btnEnterVr.textContent = supported ? '🕶️ ENTER QUEST VR' : '🕶️ QUEST VR';
});

// =========================================================================
// MAIN 90Hz ANIMATION & SIMULATION LOOP
// =========================================================================
let lastTimeMs = performance.now();
let simAccumulator = 0;

function gatherFlyInput(): DroneFlyInput {
  const out: DroneFlyInput = { ...xrController.flyInput };
  if (drone.state.gogglesOn || !manualDrive) {
    if (keysDown.has('KeyW')) out.forward += 1;
    if (keysDown.has('KeyS')) out.forward -= 1;
    if (keysDown.has('KeyD')) out.strafe += 1;
    if (keysDown.has('KeyA')) out.strafe -= 1;
    if (keysDown.has('KeyE')) out.up += 1;
    if (keysDown.has('KeyQ')) out.up -= 1;
  }
  return out;
}

function showOutcomeBanner(snap: SimSnapshot): void {
  outcomeShownForRun = true;
  outcomeBanner.classList.remove('hidden');
  if (snap.status === 'won') {
    sound.playVictory();
    const prog = recordLevelCompletion(
      saveState,
      currentLevel.id,
      snap.totalCost,
      currentLevel.budget,
      snap.peakStress,
      snap.brokenCount,
      cloneBlueprint(blueprint),
    );
    outcomeCard.classList.remove('failed');
    outcomeStars.textContent = '★'.repeat(prog.stars) + '☆'.repeat(3 - prog.stars);
    outcomeTitle.textContent =
      snap.totalCost <= currentLevel.budget ? 'BRIDGE CLEARED!' : 'CLEARED (OVER BUDGET)';
    outcomeDetail.textContent = `Cost $${snap.totalCost.toLocaleString()} / $${currentLevel.budget.toLocaleString()} • Peak Stress ${Math.round(snap.peakStress * 100)}% • Fractures: ${snap.brokenCount}`;
    btnOutcomeNext.style.display = getNextLevel(currentLevel.id) ? '' : 'none';
  } else {
    outcomeCard.classList.add('failed');
    outcomeStars.textContent = '💥';
    outcomeTitle.textContent = 'BRIDGE COLLAPSED!';
    outcomeDetail.textContent =
      snap.failReason ?? `Structural failure! ${snap.brokenCount} beam(s) snapped.`;
    btnOutcomeNext.style.display = 'none';
  }
}

function updateDesktopPipOverlay(): void {
  const showPip = tabletDockOpen && tablet.screenMode !== 'game' && drone.state.deployed;
  tabletDronePip.classList.toggle('hidden', !showPip);
  tabletDronePip.classList.toggle('fullscreen', tablet.screenMode === 'drone_full');
  if (!showPip || xrController.isPresenting) return;

  const now = performance.now();
  if (now - lastPipCopyMs < 65) return;
  lastPipCopyMs = now;

  // Blit live WebGLRenderTarget pixels cleanly into the desktop tablet's PiP canvas with sRGB gamma!
  try {
    renderer.readRenderTargetPixels(drone.feedTarget, 0, 0, 512, 320, pipBuffer);
    const dst = pipImgData.data;
    const rowBytes = 512 * 4;
    for (let y = 0; y < 320; y++) {
      const srcOff = (319 - y) * rowBytes;
      const dstOff = y * rowBytes;
      for (let x = 0; x < rowBytes; x += 4) {
        dst[dstOff + x] = srgbLut[pipBuffer[srcOff + x]];
        dst[dstOff + x + 1] = srgbLut[pipBuffer[srcOff + x + 1]];
        dst[dstOff + x + 2] = srgbLut[pipBuffer[srcOff + x + 2]];
        dst[dstOff + x + 3] = 255;
      }
    }
    pipTempCtx.putImageData(pipImgData, 0, 0);
    pipCtx.drawImage(pipTempCanvas, 0, 0, tabletDronePip.width, tabletDronePip.height);
  } catch {
    // Fallback cleanly if context loses readback
  }
}

renderer.setAnimationLoop((nowMs) => {
  const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastTimeMs) / 1000));
  lastTimeMs = nowMs;
  const nowSec = nowMs / 1000;

  // 1. Update Manual Driving inputs (Keyboard + Touch Pedals + Quest 3 XR)
  let manualThrottle = xrController.throttleInput;
  if (keysDown.has('ArrowUp') || (manualDrive && keysDown.has('KeyW')) || pedalState.gas) {
    manualThrottle = 1;
  } else if (keysDown.has('ArrowDown') || (manualDrive && keysDown.has('KeyS')) || pedalState.rev) {
    manualThrottle = -0.85;
  }
  sim.manualControl = manualDrive;
  sim.manualInput.throttle = manualThrottle;
  sim.manualInput.brake = pedalState.brake || xrController.brakeInput || keysDown.has('KeyB');

  // 2. Step Deterministic XPBD Structural Physics (continues live collapse even after failure!)
  const isSimActive = sim.status !== 'building';
  if (isSimActive) {
    simAccumulator += dt * simSpeed;
    const stepDt = 1 / 60;
    let steps = 0;
    while (simAccumulator >= stepDt && steps < 4) {
      sim.step(stepDt);
      simAccumulator -= stepDt;
      steps++;
    }
  }

  const snap = sim.getSnapshot();

  // Trigger dramatic fracture SNAP audio + cockpit camera shake & water SPLASH audio!
  while (seenBreaksAudio < snap.breaks.length) {
    const brk = snap.breaks[seenBreaksAudio++];
    sound.playSnap(brk.material);
    cameraShake = Math.min(0.28, cameraShake + 0.14);
  }
  while (seenSplashesAudio < snap.splashes.length) {
    seenSplashesAudio++;
    sound.playSplash();
    cameraShake = Math.min(0.24, cameraShake + 0.08);
  }
  cameraShake = Math.max(0, cameraShake - dt * 0.7);

  if ((snap.status === 'won' || snap.status === 'failed') && !outcomeShownForRun) {
    showOutcomeBanner(snap);
  }

  // 3. Sync 3D World, Bridge, Vehicles, Cockpits & Handheld Tablet Pose
  const showCockpit = !drone.state.gogglesOn;
  vehicles3D.sync(
    snap.vehicles,
    showCockpit,
    drone.state.gogglesOn,
    snap.peakStress,
    snap.totalCost,
    currentLevel.budget,
    isSimActive,
  );

  // Position physical 3D handheld tablet ergonomically in front/left of driver seat!
  // On desktop, hide redundant 3D tablet while the ergonomic 2D mirror dock is popped up;
  // show the physical 3D tablet whenever mirror is lowered OR inside Quest 3 WebXR!
  tablet.group.visible = showCockpit && (xrController.isPresenting || !tabletDockOpen);
  tablet.group.position.copy(vehicles3D.seatEyeLocalPos).add(xrController.tabletUserLocalPos);
  tablet.group.quaternion.copy(xrController.tabletUserLocalQuat);

  if (isSimActive) {
    bridgeRenderer.syncFromSimulation(snap, tablet.showStressOverlay, dt * simSpeed);
  } else {
    bridgeRenderer.syncFromBlueprint(blueprint, nowSec, femReport, tablet.showStressOverlay);
  }

  worldScene.update(nowSec, dt, snap.boats, snap.checkpointsHit, snap.splashes, !isSimActive);

  // 4. Update Quadcopter Drone & Render Live Drone Feed to Tablet GPU Texture!
  const flyInput = gatherFlyInput();
  const padPos = vehicles3D.getDronePadWorldPosition();
  drone.update(dt, currentLevel, snap.vehicles[0], isSimActive, padPos, flyInput);

  if (drone.state.deployed && tablet.screenMode !== 'game') {
    drone.renderLiveFeed(renderer, scene, nowMs, xrController.isPresenting);
  }

  // 5. Update Interactive Android-Style Bridge Builder Tablet Canvas
  tablet.render(
    currentLevel,
    blueprint,
    isSimActive ? snap : null,
    femReport,
    ghostBlueprint,
    drone.state,
    history.canUndo(),
    history.canRedo(),
  );
  updateDesktopPipOverlay();

  // 6. Position Camera / Quest 3 Stereo XR Rig (Driver Seat OR 3D Drone VR Goggles!)
  if (drone.state.gogglesOn) {
    xrController.xrRig.position.copy(drone.gimbalCamera.position);
    if (xrController.isPresenting) {
      // Orient XR rig forward toward bridge/vehicle so looking straight ahead sees the target!
      const lookDir = new THREE.Vector3(
        drone.state.targetX - drone.gimbalCamera.position.x,
        0,
        drone.state.targetZ - drone.gimbalCamera.position.z,
      );
      const yaw = Math.atan2(-lookDir.x, -lookDir.z);
      xrController.xrRig.rotation.set(0, yaw, 0);
    } else {
      xrController.xrRig.rotation.set(0, 0, 0);
      camera.position.set(0, 0, 0);
      camera.quaternion.copy(drone.gimbalCamera.quaternion);
    }
    const azDeg = Math.round((drone.state.azimuth * 180) / Math.PI);
    const elDeg = Math.round((drone.state.elevation * 180) / Math.PI);
    gogglesTelemetry.textContent = `ALT ${drone.state.posY.toFixed(1)}m • DIST ${drone.state.distance.toFixed(0)}m • AZ ${azDeg}° EL ${elDeg}° • ${drone.state.followMe ? drone.state.preset.toUpperCase() : 'FREE FLY'}`;
  } else {
    const eyeWorld = vehicles3D.getDriverEyeWorldPosition();
    const shakeX = cameraShake > 0 ? (Math.random() - 0.5) * cameraShake : 0;
    const shakeY = cameraShake > 0 ? (Math.random() - 0.5) * cameraShake : 0;
    xrController.xrRig.position.set(eyeWorld.x + shakeX, eyeWorld.y + shakeY, eyeWorld.z);

    // Immersive underwater blue fog shift when your vehicle plunges below the river surface!
    if (scene.fog instanceof THREE.FogExp2) {
      const submerged = eyeWorld.y < currentLevel.waterY + 0.15;
      const theme = BIOMES[currentLevel.biome];
      scene.fog.color.setHex(submerged ? theme.waterDeep : theme.fogColor);
      scene.fog.density = submerged ? 0.065 : currentLevel.biome === 'neo_skyline' ? 0.0042 : 0.0032;
    }

    const primaryDir = snap.vehicles[0]?.direction ?? 1;
    const baseYaw = primaryDir === 1 ? -Math.PI / 2 : Math.PI / 2;
    const pitch = (snap.vehicles[0]?.angle ?? 0) * primaryDir * (saveState.settings.comfortVignette ? 0.55 : 0.9);

    if (xrController.isPresenting) {
      // Seat eye height offset in WebXR local-floor space
      xrController.xrRig.position.y -= 1.15;
      xrController.xrRig.rotation.set(0, baseYaw, 0);
    } else {
      xrController.xrRig.rotation.set(0, 0, 0);
      camera.position.set(0, 0, 0);
      camera.rotation.order = 'YXZ';
      camera.rotation.set(desktopLookPitch + pitch * 0.55, baseYaw + desktopLookYaw, 0);
    }
  }

  // 7. Update Quest 3 Controllers / Hand Tracking & Soundscape
  xrController.update(vehicles3D.cockpitAnchor, drone.state.gogglesOn);

  const primaryV = snap.vehicles[0];
  sound.updateLoops(
    isSimActive && snap.status === 'running',
    primaryV?.type ?? 'car',
    primaryV ? Math.hypot(primaryV.vx, primaryV.vy) : 0,
    drone.state.deployed,
    drone.state.distance,
    snap.peakStress,
  );

  if (isSimActive) updateHudChips();

  renderer.render(scene, camera);
});

// Boot first level!
loadLevel(currentLevel, blueprint.members.length > 0);
document.body.dataset.ready = 'true';

// =========================================================================
// AUTOMATED TEST & TELEMETRY HOOK (for Playwright & Quest 3 IWER Tests)
// =========================================================================
declare global {
  interface Window {
    __BRIDGE_VR__: {
      getState: () => {
        levelId: string;
        levelCount: number;
        memberCount: number;
        cost: number;
        budget: number;
        simStatus: string;
        brokenCount: number;
        peakStress: number;
        droneDeployed: boolean;
        gogglesOn: boolean;
        followPreset: DroneFollowPreset;
        tabletMode: string;
        xrPresenting: boolean;
        vehicleType: VehicleType;
        primaryVehiclePos: { x: number; y: number } | null;
      };
      autoSolve: () => void;
      toggleDrive: () => void;
      toggleDrone: () => void;
      setGoggles: (on: boolean) => void;
      setFollowPreset: (preset: DroneFollowPreset) => void;
      setFollowParams: (azDeg: number, elDeg: number, dist: number) => void;
      loadLevelById: (id: string) => void;
      setVehicleOverride: (type: VehicleType | null) => void;
      setTabletDock: (open: boolean) => void;
      buildWeakBridgeForCollapseTest: () => void;
      enterVR: () => Promise<boolean>;
    };
  }
}

window.__BRIDGE_VR__ = {
  getState: () => {
    const snap = sim.getSnapshot();
    const v0 = snap.vehicles[0];
    return {
      levelId: currentLevel.id,
      levelCount: CAMPAIGN_LEVELS.length,
      memberCount: blueprint.members.length,
      cost: computeBlueprintCost(blueprint),
      budget: currentLevel.budget,
      simStatus: snap.status,
      brokenCount: snap.brokenCount,
      peakStress: snap.peakStress,
      droneDeployed: drone.state.deployed,
      gogglesOn: drone.state.gogglesOn,
      followPreset: drone.state.preset,
      tabletMode: tablet.screenMode,
      xrPresenting: xrController.isPresenting,
      vehicleType: v0?.type ?? 'car',
      primaryVehiclePos: v0 ? { x: v0.x, y: v0.y } : null,
    };
  },
  autoSolve: () => applyAutoSolverBuild(),
  toggleDrive: () => toggleDriveMode(),
  toggleDrone: () => toggleDroneDeployed(),
  setGoggles: (on) => toggleGogglesView(on),
  setFollowPreset: (preset) => {
    if (!drone.state.deployed) drone.deploy(currentLevel);
    drone.applyPreset(preset, currentLevel);
    syncDroneSlidersFromState();
    updateViewButtons();
  },
  setFollowParams: (azDeg, elDeg, dist) => {
    if (!drone.state.deployed) drone.deploy(currentLevel);
    drone.setFollowParameters(azDeg, elDeg, dist);
    syncDroneSlidersFromState();
  },
  loadLevelById: (id) => loadLevel(getLevelById(id, saveState.customLevels)),
  setVehicleOverride: (type) => {
    vehicleOverride = type;
    selectVehicle.value = type ?? 'level';
    sim = new BridgeSimulation(currentLevel, blueprint, vehicleOverride);
  },
  setTabletDock: (open) => setTabletDockOpen(open),
  buildWeakBridgeForCollapseTest: () => {
    // Deliberately builds an unbraced flat road across the span so it dramatically sags & snaps!
    blueprint = createEmptyBlueprint(currentLevel);
    const left = blueprint.nodes.find((n) => n.id === 'a_left')!;
    const right = blueprint.nodes.find((n) => n.id === 'a_right')!;
    const segs = 4;
    let prev = left;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const next =
        i === segs
          ? right
          : {
              id: `weak_${i}`,
              x: left.x + (right.x - left.x) * t,
              y: left.y + (right.y - left.y) * t,
              fixed: false,
            };
      if (i < segs) blueprint.nodes.push(next);
      blueprint.members.push({ id: `wm_${i}`, a: prev.id, b: next.id, material: 'road' });
      prev = next;
    }
    refreshStaticFem();
    sim = new BridgeSimulation(currentLevel, blueprint, 'truck');
    updateHudChips();
  },
  enterVR: () => xrController.toggleVRSession(),
};
