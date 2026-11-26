export type MaterialId =
  | 'road'
  | 'reinforced_road'
  | 'wood'
  | 'steel'
  | 'cable'
  | 'rope'
  | 'hydraulic'
  | 'spring';

export type VehicleType =
  | 'bicycle'
  | 'car'
  | 'pickup'
  | 'sports'
  | 'bus'
  | 'truck'
  | 'monster'
  | 'semi';

export type BiomeId =
  | 'pine_valley'
  | 'harbor_bay'
  | 'red_canyon'
  | 'alpine_glacier'
  | 'neo_skyline';

export type CameraMode = 'cockpit' | 'drone_goggles' | 'drone_orbit';

export type DroneFollowPreset =
  | 'side_blueprint'
  | 'chase'
  | 'under_bridge'
  | 'front_low'
  | 'helicopter'
  | 'free';

export interface Vec2 {
  x: number;
  y: number;
}

export interface MaterialSpec {
  id: MaterialId;
  name: string;
  shortName: string;
  costPerMeter: number;
  maxLength: number;
  minLength: number;
  massPerMeter: number; // kg/m
  ea: number; // Axial stiffness E*A (N)
  ei: number; // Bending stiffness E*I (N*m^2) for FEM & Euler buckling
  tensionLimit: number; // N
  compressionLimit: number; // N (0 for tension-only)
  tensionOnly: boolean;
  driveable: boolean;
  isHydraulic?: boolean;
  isSpring?: boolean;
  maxStrain: number;
  color: string;
  hexColor: number;
  thickness: number;
}

export interface VehicleSpec {
  type: VehicleType;
  name: string;
  mass: number; // kg
  wheelbase: number; // m
  wheelRadius: number; // m
  chassisHeight: number; // m
  chassisLength: number; // m
  chassisWidth: number; // m
  maxSpeed: number; // m/s
  driveForce: number; // N
  suspensionStiffness: number;
  suspensionDamping: number;
  suspensionRest: number;
  color: string;
  hexColor: number;
  accentColor: number;
  cockpitStyle: 'bicycle' | 'car' | 'pickup' | 'sports' | 'bus' | 'truck' | 'monster' | 'semi';
  description: string;
}

export interface AnchorNodeSpec {
  id: string;
  x: number;
  y: number;
  kind: 'road_left' | 'road_right' | 'pier' | 'tower' | 'cliff' | 'island';
  label?: string;
}

export interface TerrainSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  driveable?: boolean;
}

export interface VehicleSpawnSpec {
  id: string;
  type: VehicleType;
  startX: number;
  startY: number;
  goalX: number;
  goalY: number;
  direction: 1 | -1; // 1 = left->right, -1 = right->left
  startDelay: number; // seconds after start or phase trigger
  phase?: number; // 0 = before hydraulic, 1 = after hydraulic cycle
  targetSpeedScale?: number;
}

export interface BoatObstacleSpec {
  id: string;
  name: string;
  x: number; // center X of shipping channel
  waterY: number;
  width: number; // corridor width along bridge X
  clearanceHeight: number; // height above waterY that must be clear
  phase: 'always' | 'hydraulic_open'; // 'always' = static clearance, 'hydraulic_open' = passes when drawbridge opens
  hullColor?: number;
}

export interface CheckpointSpec {
  id: string;
  x: number;
  y: number;
  radius: number;
  vehicleId?: string;
}

export interface ObstacleBoxSpec {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
}

export interface LevelSpec {
  id: string;
  index: number; // 1..50 (or 999 for sandbox)
  world: number; // 1..5
  stage: number; // 1..10
  name: string;
  subtitle: string;
  biome: BiomeId;
  span: number; // primary gap width in meters (left edge x=0 to right edge x=span)
  leftDeckY: number;
  rightDeckY: number;
  waterY: number;
  budget: number;
  allowedMaterials: MaterialId[];
  anchors: AnchorNodeSpec[];
  terrain: TerrainSegment[]; // driveable & collision ground surfaces
  vehicles: VehicleSpawnSpec[];
  boats?: BoatObstacleSpec[];
  checkpoints?: CheckpointSpec[];
  obstacles?: ObstacleBoxSpec[];
  hasHydraulicPhase?: boolean;
  hydraulicOpenTime?: number; // seconds
  hintArchetype:
    | 'truss_over'
    | 'truss_under'
    | 'multi_span'
    | 'arch_under'
    | 'suspension'
    | 'cable_stayed'
    | 'drawbridge'
    | 'dual_drawbridge'
    | 'ramp_jump'
    | 'cantilever'
    | 'double_deck'
    | 'spring_drop'
    | 'lift_bridge'
    | 'checkpoint_arch'
    | 'clearance_over';
  parStress?: number;
  tip: string;
}

export interface BlueprintNode {
  id: string;
  x: number;
  y: number;
  fixed: boolean;
  anchorKind?: AnchorNodeSpec['kind'];
  isSplit?: boolean; // splits into two nodes during hydraulic phase
}

export interface BlueprintMember {
  id: string;
  a: string; // node id
  b: string; // node id
  material: MaterialId;
  hydraulicRatio?: number; // e.g. -0.32 contracts by 32%, +0.32 expands by 32%
  splitGroup?: 'left' | 'right';
}

export interface BridgeBlueprint {
  levelId: string;
  nodes: BlueprintNode[];
  members: BlueprintMember[];
}

export interface FemMemberResult {
  memberId: string;
  axialForce: number; // N (+ tension, - compression)
  maxTension: number; // N across moving-load envelope
  maxCompression: number; // N (positive magnitude)
  maxMoment: number; // N*m
  eulerCriticalLoad: number; // N
  utilization: number; // 0..inf (1.0 = failure threshold)
  controllingMode: 'tension' | 'compression' | 'buckling' | 'slack' | 'ok';
  peakStation: number; // 0..1 along span where worst load occurred
}

export interface FemAnalysisReport {
  valid: boolean;
  stable: boolean;
  hasDrivePath: boolean;
  maxUtilization: number;
  maxDeflectionMm: number;
  criticalMemberId: string | null;
  criticalMode: string;
  totalCost: number;
  withinBudget: boolean;
  estimatedPass: boolean;
  memberResults: Record<string, FemMemberResult>;
  nodeDisplacements: Record<string, { dx: number; dy: number }>;
  reactions: Record<string, { rx: number; ry: number }>;
  diagnostics: string[];
  summary: string;
}

export interface SimNodeState {
  id: string;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  invMass: number;
  fixed: boolean;
  originalId: string;
}

export interface SimMemberState {
  id: string;
  aIdx: number;
  bIdx: number;
  material: MaterialId;
  restLength: number;
  currentTargetLength: number;
  hydraulicRatio: number;
  broken: boolean;
  breakTime: number;
  force: number; // N (+ tension, - compression)
  stress: number; // 0..1.5 normalized utilization
  peakStress: number;
}

export interface SimVehicleState {
  id: string;
  type: VehicleType;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  omega: number;
  direction: 1 | -1;
  goalX: number;
  goalY: number;
  wheelAngle: number;
  frontWheelPos: Vec2;
  rearWheelPos: Vec2;
  groundedFront: boolean;
  groundedRear: boolean;
  finished: boolean;
  failed: boolean;
  inWater: boolean;
  active: boolean;
  startDelay: number;
  phase: number;
  targetSpeedScale: number;
  throttleInput: number;
}

export interface SimBoatState {
  id: string;
  x: number;
  waterY: number;
  zOffset: number; // travels across Z through the bridge!
  width: number;
  clearanceHeight: number;
  active: boolean;
  collided: boolean;
  passed: boolean;
}

export interface SimDebrisPiece {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  omega: number;
  length: number;
  material: MaterialId;
  age: number;
  splashed?: boolean;
}

export interface SimBreakEvent {
  x: number;
  y: number;
  material: MaterialId;
  force: number;
  time: number;
}

export interface SimSplashEvent {
  x: number;
  y: number;
  intensity: number;
  time: number;
}

export type SimStatus = 'building' | 'running' | 'won' | 'failed';

export interface SimSnapshot {
  status: SimStatus;
  time: number;
  phase: number; // 0 = pre-hydraulic, 1 = hydraulic open / boat passing, 2 = post-hydraulic
  hydraulicProgress: number; // 0 = closed, 1 = fully actuated
  nodes: SimNodeState[];
  members: SimMemberState[];
  vehicles: SimVehicleState[];
  boats: SimBoatState[];
  checkpointsHit: Record<string, boolean>;
  debris: SimDebrisPiece[];
  breaks: SimBreakEvent[];
  splashes: SimSplashEvent[];
  peakStress: number;
  brokenCount: number;
  totalCost: number;
  budget: number;
  failReason: string | null;
  manualControl: boolean;
}

export interface SolverSolution {
  blueprint: BridgeBlueprint;
  archetype: string;
  femReport: FemAnalysisReport;
  verifiedByPhysics: boolean;
  simPeakStress: number;
  simCost: number;
  iterations: number;
  notes: string[];
}

export interface LevelProgress {
  completed: boolean;
  stars: number; // 1..3
  bestCost: number;
  bestStress: number;
  savedBlueprint?: BridgeBlueprint;
}

export interface DroneState {
  deployed: boolean;
  followMe: boolean;
  preset: DroneFollowPreset;
  // Spherical offset relative to target (vehicle when driving, bridge center when building)
  azimuth: number; // radians (PI/2 = +Z side profile)
  elevation: number; // radians
  distance: number; // meters
  heightOffset: number; // meters
  // World position & look target
  posX: number;
  posY: number;
  posZ: number;
  targetX: number;
  targetY: number;
  targetZ: number;
  tiltX: number;
  tiltZ: number;
  rotorPhase: number;
  gogglesOn: boolean;
  stressThermal: boolean;
}
