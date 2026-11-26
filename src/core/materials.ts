import type { MaterialId, MaterialSpec } from './types';

export const MATERIALS: Record<MaterialId, MaterialSpec> = {
  road: {
    id: 'road',
    name: 'Road Deck',
    shortName: 'Road',
    costPerMeter: 200,
    maxLength: 4.6,
    minLength: 0.6,
    massPerMeter: 115,
    ea: 2.0e7,
    ei: 7.5e5,
    tensionLimit: 88_000,
    compressionLimit: 84_000,
    tensionOnly: false,
    driveable: true,
    maxStrain: 0.055,
    color: '#64748b',
    hexColor: 0x475569,
    thickness: 0.24,
  },
  reinforced_road: {
    id: 'reinforced_road',
    name: 'Reinforced Road',
    shortName: 'R-Road',
    costPerMeter: 410,
    maxLength: 5.2,
    minLength: 0.6,
    massPerMeter: 175,
    ea: 4.4e7,
    ei: 2.2e6,
    tensionLimit: 225_000,
    compressionLimit: 215_000,
    tensionOnly: false,
    driveable: true,
    maxStrain: 0.05,
    color: '#38bdf8',
    hexColor: 0x334155,
    thickness: 0.3,
  },
  wood: {
    id: 'wood',
    name: 'Timber Beam',
    shortName: 'Wood',
    costPerMeter: 110,
    maxLength: 4.8,
    minLength: 0.5,
    massPerMeter: 42,
    ea: 1.5e7,
    ei: 4.2e5,
    tensionLimit: 92_000,
    compressionLimit: 86_000,
    tensionOnly: false,
    driveable: false,
    maxStrain: 0.06,
    color: '#d99b52',
    hexColor: 0xc88a45,
    thickness: 0.18,
  },
  steel: {
    id: 'steel',
    name: 'Steel I-Beam',
    shortName: 'Steel',
    costPerMeter: 340,
    maxLength: 6.4,
    minLength: 0.5,
    massPerMeter: 92,
    ea: 5.2e7,
    ei: 3.1e6,
    tensionLimit: 310_000,
    compressionLimit: 295_000,
    tensionOnly: false,
    driveable: false,
    maxStrain: 0.05,
    color: '#94a3b8',
    hexColor: 0x8b9eb3,
    thickness: 0.22,
  },
  cable: {
    id: 'cable',
    name: 'Steel Cable',
    shortName: 'Cable',
    costPerMeter: 170,
    maxLength: 24.0,
    minLength: 0.6,
    massPerMeter: 14,
    ea: 3.2e7,
    ei: 2.0e3,
    tensionLimit: 280_000,
    compressionLimit: 0,
    tensionOnly: true,
    driveable: false,
    maxStrain: 0.055,
    color: '#e2e8f0',
    hexColor: 0xcbd5e1,
    thickness: 0.09,
  },
  rope: {
    id: 'rope',
    name: 'Braided Rope',
    shortName: 'Rope',
    costPerMeter: 85,
    maxLength: 16.0,
    minLength: 0.6,
    massPerMeter: 7,
    ea: 1.3e7,
    ei: 8.0e2,
    tensionLimit: 105_000,
    compressionLimit: 0,
    tensionOnly: true,
    driveable: false,
    maxStrain: 0.075,
    color: '#eab308',
    hexColor: 0xd4a448,
    thickness: 0.08,
  },
  hydraulic: {
    id: 'hydraulic',
    name: 'Hydraulic Piston',
    shortName: 'Hydro',
    costPerMeter: 520,
    maxLength: 6.2,
    minLength: 0.7,
    massPerMeter: 78,
    ea: 3.8e7,
    ei: 2.0e6,
    tensionLimit: 260_000,
    compressionLimit: 260_000,
    tensionOnly: false,
    driveable: false,
    isHydraulic: true,
    maxStrain: 0.065,
    color: '#22d3ee',
    hexColor: 0x06b6d4,
    thickness: 0.21,
  },
  spring: {
    id: 'spring',
    name: 'Shock Spring',
    shortName: 'Spring',
    costPerMeter: 280,
    maxLength: 5.5,
    minLength: 0.6,
    massPerMeter: 56,
    ea: 3.2e6,
    ei: 2.5e5,
    tensionLimit: 200_000,
    compressionLimit: 200_000,
    tensionOnly: false,
    driveable: false,
    isSpring: true,
    maxStrain: 0.42,
    color: '#a855f7',
    hexColor: 0x9333ea,
    thickness: 0.2,
  },
};

export const MATERIAL_ORDER: MaterialId[] = [
  'road',
  'reinforced_road',
  'wood',
  'steel',
  'cable',
  'rope',
  'hydraulic',
  'spring',
];

export function getMaterial(id: MaterialId): MaterialSpec {
  return MATERIALS[id];
}

export function memberLength(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

export function memberCost(material: MaterialId, length: number): number {
  return Math.round(MATERIALS[material].costPerMeter * length);
}

/** Euler critical buckling load N_cr = pi^2 * E*I / L^2 */
export function eulerBucklingLoad(material: MaterialId, length: number): number {
  const spec = MATERIALS[material];
  if (spec.tensionOnly) return 0;
  const effectiveLen = Math.max(0.5, length);
  return (Math.PI * Math.PI * spec.ei) / (effectiveLen * effectiveLen);
}

export function effectiveCompressionCapacity(material: MaterialId, length: number): number {
  const spec = MATERIALS[material];
  if (spec.tensionOnly) return 0;
  const nCr = eulerBucklingLoad(material, length);
  // Smooth Perry-Robertson / Eurocode-like interaction curve between yield & Euler buckling
  const nPl = spec.compressionLimit;
  const inv = 1 / Math.max(1, nPl) + 0.35 / Math.max(1, nCr);
  return Math.min(nPl, 1 / inv);
}
