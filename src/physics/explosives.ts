import {
  CHARGE_CATALOG,
  type BlastEvent,
  type PlacedCharge,
  type Quat,
  type Vec3,
} from '../types';
import { rotateVecByQuat, type StructureGraph } from './structureGraph';
import type { PhysicsWorld } from './rapierWorld';

export interface ScheduledCharge {
  charge: PlacedCharge;
  fireTime: number;
  fired: boolean;
}

export function computeFuseSchedule(
  charges: PlacedCharge[],
  channelDelays: readonly [number, number, number, number],
): ScheduledCharge[] {
  return charges
    .map((charge) => ({
      charge,
      fireTime: Math.max(0, channelDelays[charge.channel] ?? 0),
      fired: false,
    }))
    .sort((a, b) => a.fireTime - b.fireTime);
}

export class FuseSequencer {
  private schedule: ScheduledCharge[] = [];
  private armed = false;

  public arm(
    charges: PlacedCharge[],
    channelDelays: readonly [number, number, number, number],
  ): void {
    for (const c of charges) {
      c.detonated = false;
    }
    this.schedule = computeFuseSchedule(charges, channelDelays);
    this.armed = true;
  }

  public advance(simElapsedSec: number): PlacedCharge[] {
    if (!this.armed) return [];
    const due: PlacedCharge[] = [];
    for (const item of this.schedule) {
      if (!item.fired && item.fireTime <= simElapsedSec + 1e-6) {
        item.fired = true;
        item.charge.detonated = true;
        due.push(item.charge);
      }
    }
    return due;
  }

  public hasPendingCharges(): boolean {
    if (!this.armed) return false;
    return this.schedule.some((item) => !item.fired);
  }

  public getLastFireTime(): number {
    if (this.schedule.length === 0) return 0;
    return this.schedule[this.schedule.length - 1].fireTime;
  }

  public getSchedule(): readonly ScheduledCharge[] {
    return this.schedule;
  }

  public reset(): void {
    this.schedule = [];
    this.armed = false;
  }
}

export function computeChargeWorldTransform(
  charge: PlacedCharge,
  memberPos: Vec3,
  memberQuat: Quat,
): { position: Vec3; pushDirection: Vec3; outwardNormal: Vec3 } {
  const worldOffset = rotateVecByQuat(charge.localOffset, memberQuat);
  const outwardNormal = rotateVecByQuat(charge.localNormal, memberQuat);
  const nLen = Math.hypot(outwardNormal.x, outwardNormal.y, outwardNormal.z) || 1;
  outwardNormal.x /= nLen;
  outwardNormal.y /= nLen;
  outwardNormal.z /= nLen;

  // Directional kicker pushes INTO the structure (-outwardNormal) by default,
  // so clicking the left face of a chimney kicks it to the right. Flipping reverses it.
  const dirSign = charge.flipDirection ? 1 : -1;
  const pushDirection: Vec3 = {
    x: outwardNormal.x * dirSign,
    y: outwardNormal.y * dirSign,
    z: outwardNormal.z * dirSign,
  };

  return {
    position: {
      x: memberPos.x + worldOffset.x,
      y: memberPos.y + worldOffset.y,
      z: memberPos.z + worldOffset.z,
    },
    pushDirection,
    outwardNormal,
  };
}

/**
 * Evaluates whether a joint should be severed by a blast charge at `blastPos`.
 * Pure helper exported for deterministic unit testing.
 */
export function shouldSeverJoint(
  chargeType: PlacedCharge['type'],
  isAttachedMember: boolean,
  distanceToJoint: number,
  involvesSteel: boolean,
  jointBreakForce: number,
): boolean {
  const meta = CHARGE_CATALOG[chargeType];
  if (distanceToJoint > meta.radius) {
    // Attached member's direct joints still get severed if within 1.35 * radius
    if (!isAttachedMember || distanceToJoint > meta.radius * 1.35) {
      return false;
    }
  }

  const falloff = Math.max(0.2, 1 - distanceToJoint / (meta.radius * 1.35));
  const steelFactor = involvesSteel ? meta.steelCutMultiplier : 1.0;

  // Effective cutting capacity in Newtons
  const baseCutCapacity = 1_150_000 * meta.jointCutStrength * steelFactor * falloff;
  const attachedBonus = isAttachedMember ? 2.4 : 1.0;

  return baseCutCapacity * attachedBonus >= jointBreakForce;
}

/**
 * Computes blast impulse vector for a target body given charge type, position, and push direction.
 * Pure helper exported for unit testing.
 */
export function computeBlastImpulse(
  chargeType: PlacedCharge['type'],
  blastPos: Vec3,
  pushDir: Vec3,
  bodyPos: Vec3,
  bodyMass: number,
  isAttachedMember: boolean,
): Vec3 | null {
  const meta = CHARGE_CATALOG[chargeType];
  const dx = bodyPos.x - blastPos.x;
  const dy = bodyPos.y - blastPos.y;
  const dz = bodyPos.z - blastPos.z;
  const dist = Math.hypot(dx, dy, dz);

  const effectiveRadius =
    chargeType === 'kicker' ? meta.radius * 2.1 : meta.radius * 1.45;
  if (!isAttachedMember && dist > effectiveRadius) return null;

  const falloff = Math.pow(Math.max(0.2, 1 - dist / (effectiveRadius + 0.01)), 1.25);

  if (chargeType === 'kicker') {
    // Focused directional cone impulse
    if (!isAttachedMember && dist > 0.2) {
      const invD = 1 / dist;
      const dot = (dx * pushDir.x + dy * pushDir.y + dz * pushDir.z) * invD;
      const cosHalfCone = Math.cos(((meta.coneHalfAngleDeg + 12) * Math.PI) / 180);
      if (dot < cosHalfCone) return null;
    }
    // Scale impulse sensibly with body mass so heavy columns/chimneys hinge decisively
    const mag = Math.min(meta.impulse * 1.45 * falloff, bodyMass * 13.5);
    return {
      x: pushDir.x * mag,
      y: pushDir.y * mag + Math.abs(mag) * 0.06,
      z: pushDir.z * mag,
    };
  }

  // Radial blast (C4 strong outward scatter, Shaped Charge tight surgical low scatter)
  let dirX = 0;
  let dirY = 0.25;
  let dirZ = 0;
  if (dist > 0.05) {
    dirX = dx / dist;
    dirY = dy / dist + 0.14;
    dirZ = dz / dist;
    const len = Math.hypot(dirX, dirY, dirZ) || 1;
    dirX /= len;
    dirY /= len;
    dirZ /= len;
  } else {
    dirX = pushDir.x;
    dirY = pushDir.y + 0.2;
    dirZ = pushDir.z;
  }

  const maxDeltaV = chargeType === 'shaped' ? 3.2 : 9.5;
  const mag = Math.min(meta.impulse * falloff, bodyMass * maxDeltaV);

  return {
    x: dirX * mag,
    y: dirY * mag,
    z: dirZ * mag,
  };
}

export function detonateCharge(
  charge: PlacedCharge,
  physics: PhysicsWorld,
  graph: StructureGraph,
): BlastEvent {
  const meta = CHARGE_CATALOG[charge.type];
  const memberInfo = graph.memberById.get(charge.memberId);

  const memberPos: Vec3 = memberInfo
    ? { ...memberInfo.spec.position }
    : { x: 0, y: 1, z: 0 };
  const memberQuat: Quat = memberInfo?.spec.rotation
    ? { ...memberInfo.spec.rotation }
    : { x: 0, y: 0, z: 0, w: 1 };

  // Prefer live Rapier transform so delayed charges ride with moving/falling structures
  physics.getBodyTransform(charge.memberId, memberPos, memberQuat);

  const { position: blastPos, pushDirection } = computeChargeWorldTransform(
    charge,
    memberPos,
    memberQuat,
  );

  // Wake all nearby structural bodies
  physics.wakeNear(blastPos, meta.radius * 3.5);
  // Also wake everything above the blast so gravity engages immediately
  physics.wakeAll();

  // 1. Sever joints within blast radius
  let severedJoints = 0;
  const bodyPosScratch: Vec3 = { x: 0, y: 0, z: 0 };
  const bodyQuatScratch: Quat = { x: 0, y: 0, z: 0, w: 1 };

  for (const j of graph.joints) {
    if (j.broken) continue;

    // Evaluate live anchor position from member A
    let anchorPos = j.spec.anchorWorld;
    if (physics.getBodyTransform(j.spec.memberA, bodyPosScratch, bodyQuatScratch)) {
      const rotOff = rotateVecByQuat(j.localAnchorA, bodyQuatScratch);
      anchorPos = {
        x: bodyPosScratch.x + rotOff.x,
        y: bodyPosScratch.y + rotOff.y,
        z: bodyPosScratch.z + rotOff.z,
      };
    }

    const dist = Math.hypot(
      anchorPos.x - blastPos.x,
      anchorPos.y - blastPos.y,
      anchorPos.z - blastPos.z,
    );
    const isAttached =
      j.spec.memberA === charge.memberId || j.spec.memberB === charge.memberId;

    const mA = graph.memberById.get(j.spec.memberA);
    const mB = j.spec.isGroundJoint ? undefined : graph.memberById.get(j.spec.memberB);
    const involvesSteel =
      mA?.spec.material === 'steel' ||
      mA?.spec.material === 'craneYellow' ||
      mB?.spec.material === 'steel' ||
      mB?.spec.material === 'craneYellow';

    if (shouldSeverJoint(charge.type, isAttached, dist, involvesSteel, j.spec.breakForce)) {
      if (physics.breakJoint(j.spec.id)) {
        severedJoints++;
      }
    }
  }

  // 2. Apply blast impulses to nearby dynamic bodies
  for (const m of graph.members) {
    if (m.shattered) continue;
    if (!physics.getBodyTransform(m.spec.id, bodyPosScratch, bodyQuatScratch)) continue;

    const isAttached = m.spec.id === charge.memberId;
    const impulse = computeBlastImpulse(
      charge.type,
      blastPos,
      pushDirection,
      bodyPosScratch,
      m.mass,
      isAttached,
    );
    if (impulse) {
      // Applying directional kicker impulse at blast point creates realistic overturning torque
      physics.applyImpulse(
        m.spec.id,
        impulse,
        charge.type === 'kicker' ? blastPos : undefined,
      );
    }
  }

  // 3. Immediately recalculate redistributed structural stress & break overloaded supports
  graph.solveStaticStress(physics.getGravityMagnitude());
  const overloaded = graph.findOverloadedJoints(1.02);
  for (const jId of overloaded) {
    if (physics.breakJoint(jId)) {
      severedJoints++;
    }
  }

  return {
    chargeId: charge.id,
    type: charge.type,
    channel: charge.channel,
    position: blastPos,
    direction: pushDirection,
    radius: meta.radius,
    severedJoints,
  };
}
