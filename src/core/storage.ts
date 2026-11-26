import type { BridgeBlueprint, LevelProgress, LevelSpec } from './types';

const STORAGE_KEY = 'bridge_vr_save_v1';

export interface SavedState {
  version: 1;
  currentLevelId: string;
  progress: Record<string, LevelProgress>;
  customLevels: LevelSpec[];
  settings: {
    muted: boolean;
    comfortVignette: boolean;
    showStressColors: boolean;
    gridSnap: number;
    autoDriveDefault: boolean;
  };
}

const DEFAULT_SAVE: SavedState = {
  version: 1,
  currentLevelId: 'w1-01',
  progress: {},
  customLevels: [],
  settings: {
    muted: false,
    comfortVignette: true,
    showStressColors: true,
    gridSnap: 0.5,
    autoDriveDefault: false,
  },
};

export function loadSaveState(): SavedState {
  try {
    if (typeof localStorage === 'undefined') return structuredClone(DEFAULT_SAVE);
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_SAVE);
    const parsed = JSON.parse(raw) as Partial<SavedState>;
    return {
      version: 1,
      currentLevelId: parsed.currentLevelId ?? DEFAULT_SAVE.currentLevelId,
      progress: parsed.progress ?? {},
      customLevels: Array.isArray(parsed.customLevels) ? parsed.customLevels : [],
      settings: { ...DEFAULT_SAVE.settings, ...(parsed.settings ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_SAVE);
  }
}

export function writeSaveState(state: SavedState): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors in private browsing
  }
}

export function recordLevelCompletion(
  state: SavedState,
  levelId: string,
  cost: number,
  budget: number,
  peakStress: number,
  brokenCount: number,
  blueprint: BridgeBlueprint,
): LevelProgress {
  const withinBudget = cost <= budget;
  let stars = 1;
  if (withinBudget && brokenCount === 0) stars = 2;
  if (withinBudget && brokenCount === 0 && (cost <= budget * 0.85 || peakStress < 0.72)) {
    stars = 3;
  }

  const prev = state.progress[levelId];
  const updated: LevelProgress = {
    completed: true,
    stars: Math.max(prev?.stars ?? 0, stars),
    bestCost: prev ? Math.min(prev.bestCost, cost) : cost,
    bestStress: prev ? Math.min(prev.bestStress, peakStress) : peakStress,
    savedBlueprint: blueprint,
  };
  state.progress[levelId] = updated;
  writeSaveState(state);
  return updated;
}

export function encodeLevelToHash(level: LevelSpec): string {
  const json = JSON.stringify(level);
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `#map=${encodeURIComponent(btoa(bin))}`;
}

export function decodeLevelFromHash(hash: string): LevelSpec | null {
  try {
    const match = hash.match(/map=([^&]+)/);
    if (!match) return null;
    const bin = atob(decodeURIComponent(match[1]));
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as LevelSpec;
    if (!parsed || typeof parsed.span !== 'number' || !Array.isArray(parsed.anchors)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
