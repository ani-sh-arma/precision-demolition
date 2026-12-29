export type MaterialType =
  | 'concrete'
  | 'steel'
  | 'brick'
  | 'glass'
  | 'concreteDark'
  | 'craneYellow';

export type MemberRole =
  | 'column'
  | 'beam'
  | 'slab'
  | 'wall'
  | 'facade'
  | 'core'
  | 'truss'
  | 'silo'
  | 'crane'
  | 'counterweight'
  | 'skybridge';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface MaterialConfig {
  label: string;
  density: number; // kg/m^3
  /** Tensile/shear strength scale in Pascals (N/m^2) used for joint breakForce */
  tensileStrengthPa: number;
  /** Compressive strength scale in Pascals (N/m^2) */
  compressiveStrengthPa: number;
  /** Bending / torque multiplier for joint breakTorque */
  torqueFactor: number;
  /** Impact impulse threshold (kg*m/s) for shatter/crumble FX */
  shatterImpulse: number;
  friction: number;
  restitution: number;
  baseColorHex: number;
}

export const MATERIAL_CONFIGS: Record<MaterialType, MaterialConfig> = {
  concrete: {
    label: 'Reinforced Concrete',
    density: 2400,
    tensileStrengthPa: 420_000,
    compressiveStrengthPa: 1_800_000,
    torqueFactor: 1.15,
    shatterImpulse: 180_000,
    friction: 0.72,
    restitution: 0.06,
    baseColorHex: 0xd6d3d1,
  },
  concreteDark: {
    label: 'Precast Concrete',
    density: 2450,
    tensileStrengthPa: 480_000,
    compressiveStrengthPa: 2_100_000,
    torqueFactor: 1.25,
    shatterImpulse: 200_000,
    friction: 0.75,
    restitution: 0.05,
    baseColorHex: 0x9ca3af,
  },
  steel: {
    label: 'Structural Steel',
    density: 7850,
    tensileStrengthPa: 1_450_000,
    compressiveStrengthPa: 2_400_000,
    torqueFactor: 1.75,
    shatterImpulse: 950_000,
    friction: 0.48,
    restitution: 0.12,
    baseColorHex: 0x64748b,
  },
  brick: {
    label: 'Architectural Masonry',
    density: 1800,
    tensileStrengthPa: 240_000,
    compressiveStrengthPa: 1_200_000,
    torqueFactor: 0.85,
    shatterImpulse: 85_000,
    friction: 0.78,
    restitution: 0.04,
    baseColorHex: 0xa4543d,
  },
  glass: {
    label: 'Curtain-Wall Glass',
    density: 2500,
    tensileStrengthPa: 95_000,
    compressiveStrengthPa: 350_000,
    torqueFactor: 0.45,
    shatterImpulse: 14_000,
    friction: 0.25,
    restitution: 0.1,
    baseColorHex: 0x5c899d,
  },
  craneYellow: {
    label: 'Tower Crane Steel',
    density: 7850,
    tensileStrengthPa: 1_350_000,
    compressiveStrengthPa: 2_200_000,
    torqueFactor: 1.65,
    shatterImpulse: 850_000,
    friction: 0.5,
    restitution: 0.1,
    baseColorHex: 0xeab308,
  },
};

export interface StructuralMemberSpec {
  id: number;
  role: MemberRole;
  material: MaterialType;
  position: Vec3;
  halfExtents: Vec3;
  rotation?: Quat;
  /** True when resting directly on ground / bolted to foundation */
  anchored?: boolean;
  /** True by default; counts toward clearance percentage */
  isTarget?: boolean;
  label?: string;
}

export interface JointSpec {
  id: number;
  memberA: number;
  /** -1 indicates static ground foundation anchor */
  memberB: number;
  anchorWorld: Vec3;
  breakForce: number;
  breakTorque: number;
  contactArea: number;
  isGroundJoint: boolean;
}

export type ChargeType = 'c4' | 'shaped' | 'kicker';
export type ChargeChannel = 0 | 1 | 2 | 3;

export interface ChargeMeta {
  type: ChargeType;
  name: string;
  shortName: string;
  hotkey: string;
  cost: number;
  radius: number;
  /** Base blast impulse (N*s) scaled to structural masses */
  impulse: number;
  /** Multiplier for severing joints inside radius */
  jointCutStrength: number;
  /** Extra multiplier against steel members/joints */
  steelCutMultiplier: number;
  /** Half-angle in degrees for directional kicker cone (180 = omnidirectional) */
  coneHalfAngleDeg: number;
  description: string;
  color: string;
  colorHex: number;
}

export const CHARGE_CATALOG: Record<ChargeType, ChargeMeta> = {
  c4: {
    type: 'c4',
    name: 'C4 Breacher',
    shortName: 'C4',
    hotkey: '1',
    cost: 1000,
    radius: 2.55,
    impulse: 185_000,
    jointCutStrength: 1.35,
    steelCutMultiplier: 0.65,
    coneHalfAngleDeg: 180,
    description: 'Omnidirectional radial blast; shatters concrete cores & masonry bases.',
    color: '#F97316',
    colorHex: 0xf97316,
  },
  shaped: {
    type: 'shaped',
    name: 'Linear Shaped Charge',
    shortName: 'SHAPED',
    hotkey: '2',
    cost: 1400,
    radius: 1.65,
    impulse: 52_000,
    jointCutStrength: 2.8,
    steelCutMultiplier: 3.2,
    coneHalfAngleDeg: 180,
    description: 'Surgical high-velocity steel cutter with minimal outward debris scatter.',
    color: '#38BDF8',
    colorHex: 0x38bdf8,
  },
  kicker: {
    type: 'kicker',
    name: 'Directional Kicker',
    shortName: 'KICKER',
    hotkey: '3',
    cost: 1200,
    radius: 3.2,
    impulse: 310_000,
    jointCutStrength: 1.25,
    steelCutMultiplier: 0.9,
    coneHalfAngleDeg: 40,
    description: 'Focused directional thrust pushing structure mass into a narrow drop lane.',
    color: '#FACC15',
    colorHex: 0xfacc15,
  },
};

export interface ChannelMeta {
  id: ChargeChannel;
  code: 'A' | 'B' | 'C' | 'D';
  label: string;
  color: string;
  colorHex: number;
}

export const CHANNEL_META: readonly ChannelMeta[] = [
  { id: 0, code: 'A', label: 'Ch 1', color: '#F97316', colorHex: 0xf97316 },
  { id: 1, code: 'B', label: 'Ch 2', color: '#38BDF8', colorHex: 0x38bdf8 },
  { id: 2, code: 'C', label: 'Ch 3', color: '#A855F7', colorHex: 0xa855f7 },
  { id: 3, code: 'D', label: 'Ch 4', color: '#22C55E', colorHex: 0x22c55e },
] as const;

export interface PlacedCharge {
  id: string;
  type: ChargeType;
  channel: ChargeChannel;
  memberId: number;
  /** Offset in member's local space */
  localOffset: Vec3;
  /** Outward surface normal in member's local space */
  localNormal: Vec3;
  /** If true, directional kicker pushes along +localNormal instead of -localNormal */
  flipDirection?: boolean;
  detonated?: boolean;
}

export type ExclusionBuildingStyle =
  | 'hospital'
  | 'substation'
  | 'office'
  | 'pier'
  | 'warehouse'
  | 'road'
  | 'residential';

export interface ExclusionZoneSpec {
  id: string;
  name: string;
  center: Vec3;
  halfExtents: Vec3;
  buildingStyle: ExclusionBuildingStyle;
  /** Dollar penalty multiplier per impulse unit or violation */
  penaltyScale: number;
  hasBuildingVisual: boolean;
}

export interface DropZoneSpec {
  center: Vec3;
  halfExtents: { x: number; z: number };
  label?: string;
}

export interface CameraPreset {
  name: string;
  position: Vec3;
  target: Vec3;
}

export interface ContractSpec {
  id: string;
  index: number;
  title: string;
  subtitle: string;
  briefing: string;
  hint: string;
  isSandbox?: boolean;
  budget: number;
  parBudget: number;
  clearanceHeight: number;
  clearanceTargetPct: number;
  maxCollateralDollars: number;
  siteHalfSize: number;
  cameraPresets: [CameraPreset, CameraPreset, CameraPreset];
  defaultChannelDelays: [number, number, number, number];
  members: StructuralMemberSpec[];
  exclusionZones: ExclusionZoneSpec[];
  dropZones: DropZoneSpec[];
}

export type SimulationPhase = 'build' | 'countdown' | 'detonating' | 'settled';

export interface BlastEvent {
  chargeId: string;
  type: ChargeType;
  channel: ChargeChannel;
  position: Vec3;
  direction: Vec3;
  radius: number;
  severedJoints: number;
}

export interface ImpactEvent {
  memberId: number;
  position: Vec3;
  impulse: number;
  material: MaterialType;
  shatteredGlass: boolean;
  crushedConcrete: boolean;
  collateralZoneId?: string;
  collateralDollars?: number;
}

export interface CollateralViolation {
  zoneId: string;
  zoneName: string;
  dollars: number;
  hits: number;
}

export interface GradeResult {
  passed: boolean;
  stars: 0 | 1 | 2 | 3;
  clearancePct: number;
  clearanceTargetPct: number;
  clearanceHeight: number;
  collateralDollars: number;
  collateralViolations: CollateralViolation[];
  spentBudget: number;
  budgetLimit: number;
  parBudget: number;
  elapsedSimSeconds: number;
  jointsBroken: number;
  totalJoints: number;
  failureReasons: string[];
}

export interface SandboxConfig {
  preset: 'tower' | 'bridge' | 'silos' | 'custom';
  gridWidth: number;
  gridDepth: number;
  floors: number;
  gravity: number;
}

export interface HoverInfo {
  memberId: number;
  label: string;
  material: MaterialType;
  role: MemberRole;
  stressRatio: number; // 0..1+
  massKg: number;
  screenX: number;
  screenY: number;
}

export const IDENTITY_QUAT: Quat = { x: 0, y: 0, z: 0, w: 1 };
