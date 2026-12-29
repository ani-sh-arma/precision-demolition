import {
  IDENTITY_QUAT,
  type CollateralViolation,
  type ContractSpec,
  type ExclusionZoneSpec,
  type GradeResult,
  type Quat,
  type Vec3,
} from '../types';
import type { StructureGraph } from '../physics/structureGraph';
import type { KineticSummary } from '../physics/rapierWorld';

export interface BodySnapshot {
  pos: Vec3;
  speed: number;
  shattered: boolean;
}

/**
 * Checks whether a structural body's oriented bounding box intersects an exclusion zone AABB.
 */
export function isIntersectingExclusionZone(
  bodyPos: Vec3,
  bodyHalfExtents: Vec3,
  zone: ExclusionZoneSpec,
  margin = 0.08,
  bodyQuat: Quat = IDENTITY_QUAT,
): boolean {
  const xx = bodyQuat.x * bodyQuat.x;
  const yy = bodyQuat.y * bodyQuat.y;
  const zz = bodyQuat.z * bodyQuat.z;
  const xy = bodyQuat.x * bodyQuat.y;
  const xz = bodyQuat.x * bodyQuat.z;
  const yz = bodyQuat.y * bodyQuat.z;
  const wx = bodyQuat.w * bodyQuat.x;
  const wy = bodyQuat.w * bodyQuat.y;
  const wz = bodyQuat.w * bodyQuat.z;

  const r00 = 1 - 2 * (yy + zz);
  const r01 = 2 * (xy - wz);
  const r02 = 2 * (xz + wy);
  const r10 = 2 * (xy + wz);
  const r11 = 1 - 2 * (xx + zz);
  const r12 = 2 * (yz - wx);
  const r20 = 2 * (xz - wy);
  const r21 = 2 * (yz + wx);
  const r22 = 1 - 2 * (xx + yy);

  const hx = bodyHalfExtents.x;
  const hy = bodyHalfExtents.y;
  const hz = bodyHalfExtents.z;

  const ex = Math.abs(r00) * hx + Math.abs(r01) * hy + Math.abs(r02) * hz;
  const ey = Math.abs(r10) * hx + Math.abs(r11) * hy + Math.abs(r12) * hz;
  const ez = Math.abs(r20) * hx + Math.abs(r21) * hy + Math.abs(r22) * hz;

  const dx = Math.abs(bodyPos.x - zone.center.x);
  const dy = Math.abs(bodyPos.y - zone.center.y);
  const dz = Math.abs(bodyPos.z - zone.center.z);

  return (
    dx <= zone.halfExtents.x + ex + margin &&
    dy <= zone.halfExtents.y + ey + margin &&
    dz <= zone.halfExtents.z + ez + margin
  );
}

export class CollateralTracker {
  private readonly zones: ExclusionZoneSpec[];
  private readonly violationsByZone = new Map<string, CollateralViolation>();
  /** Tracks which (zoneId, memberId) pairs already triggered initial intrusion */
  private readonly recordedPairs = new Set<string>();
  private totalDollars = 0;

  constructor(zones: ExclusionZoneSpec[]) {
    this.zones = zones;
  }

  public evaluateStep(
    graph: StructureGraph,
    getTransform: (memberId: number) => { pos: Vec3; quat?: Quat; speed: number } | null,
    onNewViolation?: (zoneId: string, dollarsAdded: number, position: Vec3) => void,
  ): number {
    let addedThisStep = 0;

    for (const m of graph.members) {
      if (m.shattered) continue;
      const state = getTransform(m.spec.id);
      if (!state) continue;

      for (const zone of this.zones) {
        if (
          !isIntersectingExclusionZone(
            state.pos,
            m.spec.halfExtents,
            zone,
            0.08,
            state.quat ?? IDENTITY_QUAT,
          )
        ) {
          continue;
        }

        const key = `${zone.id}:${m.spec.id}`;
        const alreadyHit = this.recordedPairs.has(key);
        if (alreadyHit && state.speed < 1.5) continue;

        this.recordedPairs.add(key);

        // Compute realistic dollar impact scaled by debris kinetic momentum
        const impactFactor = Math.max(1.0, state.speed * 0.85);
        const massTonnes = m.mass / 1000;
        const dollars = alreadyHit
          ? Math.round(massTonnes * impactFactor * 120 * zone.penaltyScale)
          : Math.round(Math.max(1500, massTonnes * impactFactor * 850 * zone.penaltyScale));

        if (dollars <= 0) continue;

        let record = this.violationsByZone.get(zone.id);
        if (!record) {
          record = {
            zoneId: zone.id,
            zoneName: zone.name,
            dollars: 0,
            hits: 0,
          };
          this.violationsByZone.set(zone.id, record);
        }
        record.dollars += dollars;
        if (!alreadyHit) {
          record.hits += 1;
        }
        this.totalDollars += dollars;
        addedThisStep += dollars;
        onNewViolation?.(zone.id, dollars, state.pos);
      }
    }

    return addedThisStep;
  }

  public getTotalDollars(): number {
    return this.totalDollars;
  }

  public getViolations(): CollateralViolation[] {
    return Array.from(this.violationsByZone.values());
  }

  public reset(): void {
    this.violationsByZone.clear();
    this.recordedPairs.clear();
    this.totalDollars = 0;
  }
}

/**
 * Computes mass-weighted percentage (0..100) of target structure cleared below `clearanceHeight`.
 */
export function measureClearancePct(
  contract: ContractSpec,
  graph: StructureGraph,
  getMemberY: (memberId: number) => number | null,
): number {
  let totalTargetMass = 0;
  let clearedMass = 0;

  for (const m of graph.members) {
    if (m.spec.isTarget === false) continue;
    totalTargetMass += m.mass;

    if (m.shattered) {
      clearedMass += m.mass;
      continue;
    }
    const y = getMemberY(m.spec.id);
    if (y === null) {
      clearedMass += m.mass;
      continue;
    }
    if (y <= contract.clearanceHeight) {
      clearedMass += m.mass;
    }
  }

  if (totalTargetMass <= 0) return 100;
  return Math.min(100, Math.max(0, (clearedMass / totalTargetMass) * 100));
}

export function evaluateContractGrade(params: {
  contract: ContractSpec;
  clearancePct: number;
  collateralDollars: number;
  collateralViolations: CollateralViolation[];
  spentBudget: number;
  elapsedSimSeconds: number;
  jointsBroken: number;
  totalJoints: number;
}): GradeResult {
  const {
    contract,
    clearancePct,
    collateralDollars,
    collateralViolations,
    spentBudget,
    elapsedSimSeconds,
    jointsBroken,
    totalJoints,
  } = params;

  const failureReasons: string[] = [];

  if (!contract.isSandbox) {
    if (clearancePct < contract.clearanceTargetPct) {
      failureReasons.push(
        `Clearance ${clearancePct.toFixed(1)}% is below target ${contract.clearanceTargetPct}% (< ${contract.clearanceHeight}m).`,
      );
    }
    if (collateralDollars > contract.maxCollateralDollars) {
      failureReasons.push(
        `Collateral damage $${collateralDollars.toLocaleString()} exceeded limit ($${contract.maxCollateralDollars.toLocaleString()}).`,
      );
    }
  }

  const passed = contract.isSandbox ? true : failureReasons.length === 0;

  let stars: 0 | 1 | 2 | 3 = 0;
  if (passed) {
    if (contract.isSandbox) {
      stars = 3;
    } else if (spentBudget <= contract.parBudget) {
      stars = 3;
    } else if (spentBudget <= contract.budget) {
      stars = 2;
    } else {
      stars = 1;
    }
  }

  return {
    passed,
    stars,
    clearancePct,
    clearanceTargetPct: contract.clearanceTargetPct,
    clearanceHeight: contract.clearanceHeight,
    collateralDollars,
    collateralViolations,
    spentBudget,
    budgetLimit: contract.budget,
    parBudget: contract.parBudget,
    elapsedSimSeconds,
    jointsBroken,
    totalJoints,
    failureReasons,
  };
}

export class SettleDetector {
  private calmDuration = 0;
  private timeSinceLastBlast = 0;

  public reset(): void {
    this.calmDuration = 0;
    this.timeSinceLastBlast = 0;
  }

  public update(
    dt: number,
    hasPendingCharges: boolean,
    kinetics: KineticSummary,
  ): boolean {
    if (hasPendingCharges) {
      this.calmDuration = 0;
      this.timeSinceLastBlast = 0;
      return false;
    }

    this.timeSinceLastBlast += dt;

    // Give blast at least 2.2s to initiate structural collapse
    if (this.timeSinceLastBlast < 2.2) {
      this.calmDuration = 0;
      return false;
    }

    // Hard timeout at 12 seconds after final charge
    if (this.timeSinceLastBlast >= 12.0) {
      return true;
    }

    if (kinetics.maxSpeed < 0.45 && kinetics.avgSpeed < 0.1 && kinetics.movingBodies <= 3) {
      this.calmDuration += dt;
      if (this.calmDuration >= 1.25) {
        return true;
      }
    } else {
      this.calmDuration = Math.max(0, this.calmDuration - dt * 0.5);
    }

    return false;
  }
}
