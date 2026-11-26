import type { BiomeId } from '../core/types';

export interface BiomeTheme {
  id: BiomeId;
  world: number;
  name: string;
  tagline: string;
  skyTop: string;
  skyBottom: string;
  fogColor: number;
  sunColor: number;
  sunIntensity: number;
  ambientSky: number;
  ambientGround: number;
  waterColor: number;
  waterDeep: number;
  grassTop: number;
  rockColor: number;
  rockAccent: number;
  // 2D Tablet Android bridge-game style palette
  tabletSkyTop: string;
  tabletSkyBottom: string;
  tabletGrass: string;
  tabletRock: string;
  tabletWater: string;
  accentHex: string;
}

export const BIOMES: Record<BiomeId, BiomeTheme> = {
  pine_valley: {
    id: 'pine_valley',
    world: 1,
    name: 'Pine Valley',
    tagline: 'Timber trusses, sunlit creeks & mountain rivers',
    skyTop: '#2563eb',
    skyBottom: '#bae6fd',
    fogColor: 0xcbe8fb,
    sunColor: 0xfff7e6,
    sunIntensity: 2.1,
    ambientSky: 0x93c5fd,
    ambientGround: 0x4d7c4f,
    waterColor: 0x0284c7,
    waterDeep: 0x075985,
    grassTop: 0x4d9a3e,
    rockColor: 0x6b7068,
    rockAccent: 0x525750,
    tabletSkyTop: '#4ea8e8',
    tabletSkyBottom: '#cceeff',
    tabletGrass: '#4fa83b',
    tabletRock: '#73685c',
    tabletWater: '#1c96d8',
    accentHex: '#22c55e',
  },
  harbor_bay: {
    id: 'harbor_bay',
    world: 2,
    name: 'Harbor Bay',
    tagline: 'Suspension cables, sailing channels & hydraulic drawbridges',
    skyTop: '#0369a1',
    skyBottom: '#fde68a',
    fogColor: 0xdbeafe,
    sunColor: 0xffe8c2,
    sunIntensity: 2.0,
    ambientSky: 0x7dd3fc,
    ambientGround: 0x475569,
    waterColor: 0x0369a1,
    waterDeep: 0x0c4a6e,
    grassTop: 0x5b9a68,
    rockColor: 0x64748b,
    rockAccent: 0x475569,
    tabletSkyTop: '#2c89c9',
    tabletSkyBottom: '#d8f1ff',
    tabletGrass: '#549664',
    tabletRock: '#64748b',
    tabletWater: '#0f6ba8',
    accentHex: '#0ea5e9',
  },
  red_canyon: {
    id: 'red_canyon',
    world: 3,
    name: 'Red Rock Canyon',
    tagline: 'High-speed jumps, cantilevers & desert mesas',
    skyTop: '#c2410c',
    skyBottom: '#fed7aa',
    fogColor: 0xfad6b0,
    sunColor: 0xffd7a8,
    sunIntensity: 2.3,
    ambientSky: 0xfdba74,
    ambientGround: 0x9a3412,
    waterColor: 0x0d9488,
    waterDeep: 0x115e59,
    grassTop: 0xc26d3a,
    rockColor: 0xa84a2a,
    rockAccent: 0x7c2d12,
    tabletSkyTop: '#e07a3f',
    tabletSkyBottom: '#ffdfc0',
    tabletGrass: '#d47c42',
    tabletRock: '#9c4124',
    tabletWater: '#1b998b',
    accentHex: '#f97316',
  },
  alpine_glacier: {
    id: 'alpine_glacier',
    world: 4,
    name: 'Alpine Glacier',
    tagline: 'Heavy convoys, glacial crevasses & sky checkpoints',
    skyTop: '#1e3a8a',
    skyBottom: '#e0f2fe',
    fogColor: 0xd8ecfa,
    sunColor: 0xf0f9ff,
    sunIntensity: 2.0,
    ambientSky: 0xbae6fd,
    ambientGround: 0x94a3b8,
    waterColor: 0x0ea5e9,
    waterDeep: 0x0369a1,
    grassTop: 0xe2eef8,
    rockColor: 0x64748b,
    rockAccent: 0x475569,
    tabletSkyTop: '#4c82c9',
    tabletSkyBottom: '#e2f2ff',
    tabletGrass: '#dcebf7',
    tabletRock: '#67788a',
    tabletWater: '#38bdf8',
    accentHex: '#38bdf8',
  },
  neo_skyline: {
    id: 'neo_skyline',
    world: 5,
    name: 'Neo Skyline',
    tagline: 'Mega-spans, multi-tier skyways & master FEM challenges',
    skyTop: '#0f172a',
    skyBottom: '#312e81',
    fogColor: 0x1e2948,
    sunColor: 0xc4b5fd,
    sunIntensity: 1.85,
    ambientSky: 0x6366f1,
    ambientGround: 0x1e293b,
    waterColor: 0x0e7490,
    waterDeep: 0x083344,
    grassTop: 0x334155,
    rockColor: 0x1e293b,
    rockAccent: 0x0f172a,
    tabletSkyTop: '#162344',
    tabletSkyBottom: '#2d3f73',
    tabletGrass: '#3a4b68',
    tabletRock: '#243046',
    tabletWater: '#0e6985',
    accentHex: '#a855f7',
  },
};

export const WORLD_ORDER: BiomeId[] = [
  'pine_valley',
  'harbor_bay',
  'red_canyon',
  'alpine_glacier',
  'neo_skyline',
];
