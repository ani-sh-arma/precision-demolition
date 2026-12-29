import {
  IDENTITY_QUAT,
  MATERIAL_CONFIGS,
  type JointSpec,
  type Quat,
  type StructuralMemberSpec,
  type Vec3,
} from '../types';

export interface MemberRuntimeInfo {
  spec: StructuralMemberSpec;
  volume: number;
  mass: number;
  min: Vec3;
  max: Vec3;
  crossSectionXZ: number;
  stressRatio: number;
  supportedLoadN: number;
  shattered: boolean;
}

export interface JointRuntimeInfo {
  spec: JointSpec;
  broken: boolean;
  stressRatio: number;
  /** Local anchor in member A's initial frame */
  localAnchorA: Vec3;
  /** Local anchor in member B's initial frame (or world coords if ground) */
  localAnchorB: Vec3;
  /** Initial relative rotation qA^-1 * qB */
  initialRelQuat: Quat;
}

function quatConjugate(q: Quat): Quat {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

function quatMultiply(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

export function rotateVecByQuat(v: Vec3, q: Quat): Vec3 {
  const tx = 2 * (q.y * v.z - q.z * v.y);
  const ty = 2 * (q.z * v.x - q.x * v.z);
  const tz = 2 * (q.x * v.y - q.y * v.x);
  return {
    x: v.x + q.w * tx + (q.y * tz - q.z * ty),
    y: v.y + q.w * ty + (q.z * tx - q.x * tz),
    z: v.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

export function worldToLocalPoint(worldPt: Vec3, bodyPos: Vec3, bodyQuat: Quat): Vec3 {
  const rel = {
    x: worldPt.x - bodyPos.x,
    y: worldPt.y - bodyPos.y,
    z: worldPt.z - bodyPos.z,
  };
  return rotateVecByQuat(rel, quatConjugate(bodyQuat));
}

function computeMemberAabb(spec: StructuralMemberSpec): { min: Vec3; max: Vec3 } {
  const q = spec.rotation ?? IDENTITY_QUAT;
  const hx = spec.halfExtents.x;
  const hy = spec.halfExtents.y;
  const hz = spec.halfExtents.z;

  // Compute rotated AABB half-extents from rotation matrix columns
  const xx = q.x * q.x;
  const yy = q.y * q.y;
  const zz = q.z * q.z;
  const xy = q.x * q.y;
  const xz = q.x * q.z;
  const yz = q.y * q.z;
  const wx = q.w * q.x;
  const wy = q.w * q.y;
  const wz = q.w * q.z;

  const r00 = 1 - 2 * (yy + zz);
  const r01 = 2 * (xy - wz);
  const r02 = 2 * (xz + wy);
  const r10 = 2 * (xy + wz);
  const r11 = 1 - 2 * (xx + zz);
  const r12 = 2 * (yz - wx);
  const r20 = 2 * (xz - wy);
  const r21 = 2 * (yz + wx);
  const r22 = 1 - 2 * (xx + yy);

  const ex = Math.abs(r00) * hx + Math.abs(r01) * hy + Math.abs(r02) * hz;
  const ey = Math.abs(r10) * hx + Math.abs(r11) * hy + Math.abs(r12) * hz;
  const ez = Math.abs(r20) * hx + Math.abs(r21) * hy + Math.abs(r22) * hz;

  return {
    min: { x: spec.position.x - ex, y: spec.position.y - ey, z: spec.position.z - ez },
    max: { x: spec.position.x + ex, y: spec.position.y + ey, z: spec.position.z + ez },
  };
}

export class StructureGraph {
  public readonly members: MemberRuntimeInfo[] = [];
  public readonly memberById = new Map<number, MemberRuntimeInfo>();
  public readonly joints: JointRuntimeInfo[] = [];
  public readonly jointsByMember = new Map<number, JointRuntimeInfo[]>();
  public readonly stressArray: Float32Array;
  private brokenCount = 0;

  constructor(specs: StructuralMemberSpec[]) {
    let maxId = 0;
    for (const spec of specs) {
      if (spec.id > maxId) maxId = spec.id;
      const mat = MATERIAL_CONFIGS[spec.material];
      const volume = 8 * spec.halfExtents.x * spec.halfExtents.y * spec.halfExtents.z;
      const mass = Math.max(25, volume * mat.density);
      const { min, max } = computeMemberAabb(spec);
      const crossSectionXZ = Math.max(0.08, (max.x - min.x) * (max.z - min.z));

      const info: MemberRuntimeInfo = {
        spec,
        volume,
        mass,
        min,
        max,
        crossSectionXZ,
        stressRatio: 0,
        supportedLoadN: 0,
        shattered: false,
      };
      this.members.push(info);
      this.memberById.set(spec.id, info);
      this.jointsByMember.set(spec.id, []);
    }

    this.stressArray = new Float32Array(maxId + 1);
    this.buildJoints();
    this.solveStaticStress(9.81);
  }

  private buildJoints(): void {
    const CONTACT_TOL = 0.14;
    const MIN_FACE_OVERLAP = 0.04;
    let nextJointId = 0;

    // 1. Ground foundation joints
    for (const m of this.members) {
      if (m.spec.anchored || m.min.y <= 0.12) {
        const mat = MATERIAL_CONFIGS[m.spec.material];
        const area = Math.min(16, Math.max(0.12, m.crossSectionXZ));
        const anchorWorld: Vec3 = {
          x: m.spec.position.x,
          y: Math.max(0, m.min.y),
          z: m.spec.position.z,
        };
        const breakForce = Math.max(40_000, area * mat.tensileStrengthPa * 1.15);
        const breakTorque = Math.max(
          25_000,
          area * Math.sqrt(area) * mat.tensileStrengthPa * mat.torqueFactor * 1.15,
        );
        const qA = m.spec.rotation ?? IDENTITY_QUAT;
        const spec: JointSpec = {
          id: nextJointId++,
          memberA: m.spec.id,
          memberB: -1,
          anchorWorld,
          breakForce,
          breakTorque,
          contactArea: area,
          isGroundJoint: true,
        };
        const runtime: JointRuntimeInfo = {
          spec,
          broken: false,
          stressRatio: 0,
          localAnchorA: worldToLocalPoint(anchorWorld, m.spec.position, qA),
          localAnchorB: anchorWorld,
          initialRelQuat: quatConjugate(qA),
        };
        this.joints.push(runtime);
        this.jointsByMember.get(m.spec.id)!.push(runtime);
      }
    }

    // 2. Pairwise touching member joints
    const n = this.members.length;
    for (let i = 0; i < n; i++) {
      const a = this.members[i];
      for (let j = i + 1; j < n; j++) {
        const b = this.members[j];

        const ox = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
        const oy = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
        const oz = Math.min(a.max.z, b.max.z) - Math.max(a.min.z, b.min.z);

        // Reject if separated more than tolerance on any axis
        if (ox < -CONTACT_TOL || oy < -CONTACT_TOL || oz < -CONTACT_TOL) continue;

        // Require meaningful contact face on at least 2 axes
        const touchingX = ox >= -CONTACT_TOL && oy >= MIN_FACE_OVERLAP && oz >= MIN_FACE_OVERLAP;
        const touchingY = oy >= -CONTACT_TOL && ox >= MIN_FACE_OVERLAP && oz >= MIN_FACE_OVERLAP;
        const touchingZ = oz >= -CONTACT_TOL && ox >= MIN_FACE_OVERLAP && oy >= MIN_FACE_OVERLAP;

        if (!touchingX && !touchingY && !touchingZ) continue;

        let contactArea = 0.1;
        if (touchingY && oy <= Math.min(ox, oz) + 0.05) {
          contactArea = ox * oz;
        } else if (touchingX && ox <= Math.min(oy, oz) + 0.05) {
          contactArea = oy * oz;
        } else if (touchingZ) {
          contactArea = ox * oy;
        } else {
          contactArea = Math.max(ox * oy, ox * oz, oy * oz);
        }
        contactArea = Math.min(18, Math.max(0.08, contactArea));

        // Anchor point at center of overlap / touching face
        const anchorWorld: Vec3 = {
          x: 0.5 * (Math.max(a.min.x, b.min.x) + Math.min(a.max.x, b.max.x)),
          y: 0.5 * (Math.max(a.min.y, b.min.y) + Math.min(a.max.y, b.max.y)),
          z: 0.5 * (Math.max(a.min.z, b.min.z) + Math.min(a.max.z, b.max.z)),
        };

        const matA = MATERIAL_CONFIGS[a.spec.material];
        const matB = MATERIAL_CONFIGS[b.spec.material];
        const weakTensile = Math.min(matA.tensileStrengthPa, matB.tensileStrengthPa);
        const weakTorque = Math.min(matA.torqueFactor, matB.torqueFactor);

        // Glass joints are deliberately weak so facade panels shear cleanly
        const glassFactor =
          a.spec.material === 'glass' || b.spec.material === 'glass' ? 0.45 : 1.0;

        const breakForce = Math.max(18_000, contactArea * weakTensile * glassFactor);
        const breakTorque = Math.max(
          12_000,
          contactArea * Math.sqrt(contactArea) * weakTensile * weakTorque * glassFactor,
        );

        const qA = a.spec.rotation ?? IDENTITY_QUAT;
        const qB = b.spec.rotation ?? IDENTITY_QUAT;

        const spec: JointSpec = {
          id: nextJointId++,
          memberA: a.spec.id,
          memberB: b.spec.id,
          anchorWorld,
          breakForce,
          breakTorque,
          contactArea,
          isGroundJoint: false,
        };
        const runtime: JointRuntimeInfo = {
          spec,
          broken: false,
          stressRatio: 0,
          localAnchorA: worldToLocalPoint(anchorWorld, a.spec.position, qA),
          localAnchorB: worldToLocalPoint(anchorWorld, b.spec.position, qB),
          initialRelQuat: quatMultiply(quatConjugate(qA), qB),
        };
        this.joints.push(runtime);
        this.jointsByMember.get(a.spec.id)!.push(runtime);
        this.jointsByMember.get(b.spec.id)!.push(runtime);
      }
    }
  }

  /**
   * Top-down vertical dead-load + cantilever redistribution solver.
   * Computes realistic compression load paths for Stress X-Ray and overload cascade checks.
   */
  public solveStaticStress(gravity = 9.81): void {
    const g = Math.max(0.1, Math.abs(gravity));
    for (const m of this.members) {
      m.supportedLoadN = m.shattered ? 0 : m.mass * g;
      m.stressRatio = 0;
    }
    for (const j of this.joints) {
      j.stressRatio = 0;
    }

    // Sort members top-to-bottom so upper dead-loads flow into supporting columns below
    const sorted = [...this.members].sort((a, b) => b.spec.position.y - a.spec.position.y);

    for (const m of sorted) {
      if (m.shattered) continue;
      const myJoints = this.jointsByMember.get(m.spec.id) ?? [];
      const downwardJoints: Array<{ joint: JointRuntimeInfo; other: MemberRuntimeInfo | null; weight: number }> = [];
      const lateralJoints: Array<{ joint: JointRuntimeInfo; other: MemberRuntimeInfo; distXZ: number }> = [];

      for (const j of myJoints) {
        if (j.broken) continue;
        if (j.spec.isGroundJoint) {
          downwardJoints.push({ joint: j, other: null, weight: j.spec.contactArea * 2.0 });
          continue;
        }
        const otherId = j.spec.memberA === m.spec.id ? j.spec.memberB : j.spec.memberA;
        const other = this.memberById.get(otherId);
        if (!other || other.shattered) continue;

        const dy = m.spec.position.y - other.spec.position.y;
        const dx = m.spec.position.x - other.spec.position.x;
        const dz = m.spec.position.z - other.spec.position.z;
        const distXZ = Math.hypot(dx, dz);

        if (dy > 0.15) {
          // Supporting member below
          const weight = j.spec.contactArea / (0.35 + distXZ * 0.4);
          downwardJoints.push({ joint: j, other, weight });
        } else if (Math.abs(dy) <= 0.6) {
          lateralJoints.push({ joint: j, other, distXZ });
        }
      }

      if (downwardJoints.length > 0) {
        let totalWeight = 0;
        for (const d of downwardJoints) totalWeight += d.weight;

        for (const d of downwardJoints) {
          const share = (d.weight / totalWeight) * m.supportedLoadN;
          if (d.other) {
            d.other.supportedLoadN += share;
          }
          // Vertical compression against joint capacity
          const compCapacity = d.joint.spec.breakForce * 2.15;
          d.joint.stressRatio = Math.max(d.joint.stressRatio, share / compCapacity);
        }
      } else if (lateralJoints.length > 0) {
        // Cantilevered / overhanging load transfers sideways and induces bending torque!
        const share = m.supportedLoadN / lateralJoints.length;
        for (const lat of lateralJoints) {
          lat.other.supportedLoadN += share * 0.72;
          const leverArm = Math.max(0.5, lat.distXZ);
          const torque = share * leverArm;
          const shearRatio = share / lat.joint.spec.breakForce;
          const torqueRatio = torque / lat.joint.spec.breakTorque;
          lat.joint.stressRatio = Math.max(lat.joint.stressRatio, shearRatio, torqueRatio);
        }
      }
    }

    // Compute normalized stressRatio per member for X-Ray visualization
    // Calibrated so major ground load-bearing columns in multi-story towers read ~65%-85%
    for (const m of this.members) {
      if (m.shattered) {
        m.stressRatio = 0;
        this.stressArray[m.spec.id] = 0;
        continue;
      }
      const mat = MATERIAL_CONFIGS[m.spec.material];
      const designLoadCapacity = Math.max(
        60_000,
        m.crossSectionXZ * mat.compressiveStrengthPa * 0.16,
      );
      const axialStress = m.supportedLoadN / designLoadCapacity;

      let peakJointStress = 0;
      const myJoints = this.jointsByMember.get(m.spec.id) ?? [];
      for (const j of myJoints) {
        if (!j.broken && j.stressRatio > peakJointStress) {
          peakJointStress = j.stressRatio;
        }
      }

      // Blend axial column compression with peak connected joint bending/shear stress
      const roleBoost =
        m.spec.role === 'column' || m.spec.role === 'core' || m.spec.role === 'truss'
          ? 1.15
          : m.spec.role === 'facade'
            ? 0.5
            : 0.9;
      m.stressRatio = Math.min(1.5, Math.max(axialStress * roleBoost, peakJointStress));
      this.stressArray[m.spec.id] = m.stressRatio;
    }
  }

  /**
   * Returns joint IDs that exceed static redistribution fracture capacity (> 1.0).
   * Called after detonation starts to drive authentic cascading overload failures.
   */
  public findOverloadedJoints(threshold = 1.05): number[] {
    const overloaded: number[] = [];
    for (const j of this.joints) {
      if (!j.broken && j.stressRatio >= threshold) {
        overloaded.push(j.spec.id);
      }
    }
    return overloaded;
  }

  public breakJoint(jointId: number): boolean {
    const j = this.joints[jointId];
    if (!j || j.broken) return false;
    j.broken = true;
    j.stressRatio = 0;
    this.brokenCount++;
    return true;
  }

  public markMemberShattered(memberId: number): number[] {
    const m = this.memberById.get(memberId);
    if (!m || m.shattered) return [];
    m.shattered = true;
    m.stressRatio = 0;
    this.stressArray[memberId] = 0;
    const brokenNow: number[] = [];
    const myJoints = this.jointsByMember.get(memberId) ?? [];
    for (const j of myJoints) {
      if (!j.broken) {
        j.broken = true;
        this.brokenCount++;
        brokenNow.push(j.spec.id);
      }
    }
    return brokenNow;
  }

  public getJointsWithinRadius(center: Vec3, radius: number): JointRuntimeInfo[] {
    const r2 = radius * radius;
    const result: JointRuntimeInfo[] = [];
    for (const j of this.joints) {
      if (j.broken) continue;
      const dx = j.spec.anchorWorld.x - center.x;
      const dy = j.spec.anchorWorld.y - center.y;
      const dz = j.spec.anchorWorld.z - center.z;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        result.push(j);
      }
    }
    return result;
  }

  public getBrokenJointCount(): number {
    return this.brokenCount;
  }

  public getTotalJointCount(): number {
    return this.joints.length;
  }

  public getIntactJointCount(): number {
    return this.joints.length - this.brokenCount;
  }

  public getMemberMass(memberId: number): number {
    return this.memberById.get(memberId)?.mass ?? 0;
  }

  public reset(gravity = 9.81): void {
    this.brokenCount = 0;
    for (const j of this.joints) {
      j.broken = false;
      j.stressRatio = 0;
    }
    for (const m of this.members) {
      m.shattered = false;
      m.stressRatio = 0;
    }
    this.solveStaticStress(gravity);
  }
}
