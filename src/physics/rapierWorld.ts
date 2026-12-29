import RAPIER from '@dimforge/rapier3d-compat';
import {
  IDENTITY_QUAT,
  MATERIAL_CONFIGS,
  type ContractSpec,
  type ImpactEvent,
  type Quat,
  type Vec3,
} from '../types';
import { rotateVecByQuat, StructureGraph, type JointRuntimeInfo } from './structureGraph';

let rapierInitPromise: Promise<void> | null = null;

export function initRapier(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  return rapierInitPromise;
}

export interface KineticSummary {
  maxSpeed: number;
  avgSpeed: number;
  movingBodies: number;
  totalBodies: number;
}

export interface StepCallbacks {
  onJointSnap?: (joint: JointRuntimeInfo, position: Vec3) => void;
  onImpact?: (event: ImpactEvent) => void;
}

const FIXED_DT = 1 / 60;

export class PhysicsWorld {
  public readonly world: RAPIER.World;
  public readonly graph: StructureGraph;
  public readonly contract: ContractSpec;

  private readonly groundBody: RAPIER.RigidBody;
  private readonly bodiesByMember = new Map<number, RAPIER.RigidBody>();
  private readonly collidersByMember = new Map<number, RAPIER.Collider>();
  private readonly jointHandles = new Map<number, RAPIER.ImpulseJoint>();
  private readonly prevVelByMember = new Map<number, Vec3>();
  private readonly impactCooldown = new Map<number, number>();

  private gravityY: number;
  private simTime = 0;
  private active = false;
  private stepCounter = 0;

  constructor(contract: ContractSpec, graph: StructureGraph, gravityY = -9.81) {
    this.contract = contract;
    this.graph = graph;
    this.gravityY = gravityY;

    this.world = new RAPIER.World({ x: 0, y: gravityY, z: 0 });
    this.world.timestep = FIXED_DT;
    this.world.integrationParameters.numSolverIterations = 12;
    this.world.integrationParameters.numAdditionalFrictionIterations = 2;

    // 1. Static ground slab (top face at y = 0)
    const groundDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1.0, 0);
    this.groundBody = this.world.createRigidBody(groundDesc);
    const groundExtent = contract.siteHalfSize + 50;
    const groundCol = RAPIER.ColliderDesc.cuboid(groundExtent, 1.0, groundExtent)
      .setFriction(0.85)
      .setRestitution(0.04);
    this.world.createCollider(groundCol, this.groundBody);

    // 2. Static colliders for protected exclusion zone buildings
    for (const zone of contract.exclusionZones) {
      if (!zone.hasBuildingVisual) continue;
      const zBody = this.world.createRigidBody(
        RAPIER.RigidBodyDesc.fixed().setTranslation(zone.center.x, zone.center.y, zone.center.z),
      );
      const zCol = RAPIER.ColliderDesc.cuboid(
        zone.halfExtents.x,
        zone.halfExtents.y,
        zone.halfExtents.z,
      )
        .setFriction(0.7)
        .setRestitution(0.08);
      this.world.createCollider(zCol, zBody);
    }

    // 3. Create dynamic rigid bodies for all structural members
    for (const m of graph.members) {
      const s = m.spec;
      const mat = MATERIAL_CONFIGS[s.material];
      const q = s.rotation ?? IDENTITY_QUAT;

      const rbDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(s.position.x, s.position.y, s.position.z)
        .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
        .setLinearDamping(0.08)
        .setAngularDamping(0.14)
        .setCanSleep(true);

      const body = this.world.createRigidBody(rbDesc);

      // Slight 2mm inset on colliders prevents initial micro-penetration impulses between flush blocks
      const inset = 0.002;
      const colDesc = RAPIER.ColliderDesc.cuboid(
        Math.max(0.02, s.halfExtents.x - inset),
        Math.max(0.02, s.halfExtents.y - inset),
        Math.max(0.02, s.halfExtents.z - inset),
      )
        .setDensity(mat.density)
        .setFriction(mat.friction)
        .setRestitution(mat.restitution);

      const collider = this.world.createCollider(colDesc, body);
      body.sleep();

      this.bodiesByMember.set(s.id, body);
      this.collidersByMember.set(s.id, collider);
      this.prevVelByMember.set(s.id, { x: 0, y: 0, z: 0 });
    }

    // 4. Create fixed structural impulse joints (with contacts disabled on joined pairs)
    for (const j of graph.joints) {
      const bodyA = this.bodiesByMember.get(j.spec.memberA);
      const bodyB = j.spec.isGroundJoint
        ? this.groundBody
        : this.bodiesByMember.get(j.spec.memberB);
      if (!bodyA || !bodyB) continue;

      const anchorA = j.localAnchorA;
      // Ground body sits at y = -1.0, so convert world anchor to ground body's local frame
      const anchorB = j.spec.isGroundJoint
        ? { x: j.localAnchorB.x, y: j.localAnchorB.y + 1.0, z: j.localAnchorB.z }
        : j.localAnchorB;

      const frameA = j.initialRelQuat;
      const frameB = { x: 0, y: 0, z: 0, w: 1 };

      const jointData = RAPIER.JointData.fixed(anchorA, frameA, anchorB, frameB);
      // wakeUp = false so intact buildings sleep calmly until disturbed
      const impulseJoint = this.world.createImpulseJoint(jointData, bodyA, bodyB, false);
      impulseJoint.setContactsEnabled(false);
      this.jointHandles.set(j.spec.id, impulseJoint);
    }
  }

  public setActive(active: boolean): void {
    this.active = active;
  }

  public isActive(): boolean {
    return this.active;
  }

  public setGravity(gravityMagnitude: number): void {
    this.gravityY = -Math.abs(gravityMagnitude);
    this.world.gravity = { x: 0, y: this.gravityY, z: 0 };
    this.graph.solveStaticStress(Math.abs(this.gravityY));
  }

  public getGravityMagnitude(): number {
    return Math.abs(this.gravityY);
  }

  public getSimTime(): number {
    return this.simTime;
  }

  public wakeAll(): void {
    for (const body of this.bodiesByMember.values()) {
      body.wakeUp();
    }
  }

  public wakeNear(center: Vec3, radius: number): void {
    const r2 = radius * radius;
    for (const body of this.bodiesByMember.values()) {
      const t = body.translation();
      const dx = t.x - center.x;
      const dy = t.y - center.y;
      const dz = t.z - center.z;
      if (dx * dx + dy * dy + dz * dz <= r2) {
        body.wakeUp();
      }
    }
  }

  public breakJoint(jointId: number): boolean {
    const broken = this.graph.breakJoint(jointId);
    if (!broken) return false;

    const handle = this.jointHandles.get(jointId);
    if (handle) {
      this.world.removeImpulseJoint(handle, true);
      this.jointHandles.delete(jointId);
    }

    const j = this.graph.joints[jointId];
    if (j) {
      const bA = this.bodiesByMember.get(j.spec.memberA);
      bA?.wakeUp();
      if (!j.spec.isGroundJoint) {
        const bB = this.bodiesByMember.get(j.spec.memberB);
        bB?.wakeUp();
      }
    }
    return true;
  }

  public applyImpulse(memberId: number, impulse: Vec3, worldPoint?: Vec3): void {
    const body = this.bodiesByMember.get(memberId);
    if (!body) return;
    body.wakeUp();
    if (worldPoint) {
      body.applyImpulseAtPoint(impulse, worldPoint, true);
    } else {
      body.applyImpulse(impulse, true);
    }
  }

  public shatterMember(memberId: number): void {
    const brokenJointIds = this.graph.markMemberShattered(memberId);
    for (const jId of brokenJointIds) {
      const handle = this.jointHandles.get(jId);
      if (handle) {
        this.world.removeImpulseJoint(handle, true);
        this.jointHandles.delete(jId);
      }
    }

    const collider = this.collidersByMember.get(memberId);
    if (collider) {
      this.world.removeCollider(collider, false);
      this.collidersByMember.delete(memberId);
    }
    const body = this.bodiesByMember.get(memberId);
    if (body) {
      this.world.removeRigidBody(body);
      this.bodiesByMember.delete(memberId);
    }
  }

  public stepFixed(callbacks?: StepCallbacks): void {
    this.world.step();
    this.simTime += FIXED_DT;
    this.stepCounter++;

    if (!this.active) return;

    // 1. Dynamic joint strain & angle fracture checks
    let jointsBrokenThisStep = 0;
    for (const j of this.graph.joints) {
      if (j.broken) continue;
      const bodyA = this.bodiesByMember.get(j.spec.memberA);
      if (!bodyA) continue;
      const bodyB = j.spec.isGroundJoint ? null : this.bodiesByMember.get(j.spec.memberB) ?? null;

      if (bodyA.isSleeping() && (!bodyB || bodyB.isSleeping())) continue;

      const tA = bodyA.translation();
      const rA = bodyA.rotation();
      const offsetA = rotateVecByQuat(j.localAnchorA, rA);
      const worldA = { x: tA.x + offsetA.x, y: tA.y + offsetA.y, z: tA.z + offsetA.z };

      let worldB: Vec3;
      let relAngle = 0;

      if (j.spec.isGroundJoint || !bodyB) {
        worldB = j.localAnchorB;
        // Angle between current rA and initial rotation (which is conjugate of initialRelQuat)
        const dot = Math.abs(
          rA.x * -j.initialRelQuat.x +
            rA.y * -j.initialRelQuat.y +
            rA.z * -j.initialRelQuat.z +
            rA.w * j.initialRelQuat.w,
        );
        relAngle = 2 * Math.acos(Math.min(1, dot));
      } else {
        const tB = bodyB.translation();
        const rB = bodyB.rotation();
        const offsetB = rotateVecByQuat(j.localAnchorB, rB);
        worldB = { x: tB.x + offsetB.x, y: tB.y + offsetB.y, z: tB.z + offsetB.z };

        // Expected rB = rA * initialRelQuat; compare dot(expectedRB, rB)
        const iq = j.initialRelQuat;
        const ex = rA.w * iq.x + rA.x * iq.w + rA.y * iq.z - rA.z * iq.y;
        const ey = rA.w * iq.y - rA.x * iq.z + rA.y * iq.w + rA.z * iq.x;
        const ez = rA.w * iq.z + rA.x * iq.y - rA.y * iq.x + rA.z * iq.w;
        const ew = rA.w * iq.w - rA.x * iq.x - rA.y * iq.y - rA.z * iq.z;
        const dot = Math.abs(ex * rB.x + ey * rB.y + ez * rB.z + ew * rB.w);
        relAngle = 2 * Math.acos(Math.min(1, dot));
      }

      const sepDist = Math.hypot(
        worldA.x - worldB.x,
        worldA.y - worldB.y,
        worldA.z - worldB.z,
      );

      const mA = this.graph.memberById.get(j.spec.memberA);
      const mB = j.spec.isGroundJoint ? undefined : this.graph.memberById.get(j.spec.memberB);
      const weakMat =
        mA?.spec.material === 'glass' || mB?.spec.material === 'glass'
          ? 'glass'
          : mA?.spec.material === 'brick' || mB?.spec.material === 'brick'
            ? 'brick'
            : mA?.spec.material === 'steel' && (!mB || mB.spec.material === 'steel')
              ? 'steel'
              : 'concrete';

      const maxSep =
        weakMat === 'glass'
          ? 0.04
          : weakMat === 'brick'
            ? 0.065
            : weakMat === 'steel'
              ? 0.18
              : 0.105;
      const maxAngle =
        weakMat === 'glass'
          ? 0.045
          : weakMat === 'brick'
            ? 0.055
            : weakMat === 'steel'
              ? 0.145
              : 0.085;

      // Update dynamic joint stress readout
      const dynRatio = Math.max(sepDist / maxSep, relAngle / maxAngle);
      if (dynRatio > j.stressRatio) {
        j.stressRatio = Math.min(1.5, dynRatio);
      }

      if (sepDist > maxSep || relAngle > maxAngle) {
        if (this.breakJoint(j.spec.id)) {
          jointsBrokenThisStep++;
          callbacks?.onJointSnap?.(j, worldA);
        }
      }
    }

    // 2. Periodically re-solve static load redistribution when joints break (or every 6 steps)
    if (jointsBrokenThisStep > 0 || this.stepCounter % 6 === 0) {
      this.graph.solveStaticStress(Math.abs(this.gravityY));
      const overloaded = this.graph.findOverloadedJoints(1.04);
      for (const jId of overloaded) {
        const j = this.graph.joints[jId];
        if (this.breakJoint(jId) && j) {
          callbacks?.onJointSnap?.(j, j.spec.anchorWorld);
        }
      }
    }

    // 3. Impact detection (delta-velocity * mass) for dust, shatter & audio
    for (const m of this.graph.members) {
      if (m.shattered) continue;
      const body = this.bodiesByMember.get(m.spec.id);
      if (!body) continue;

      const prev = this.prevVelByMember.get(m.spec.id)!;
      if (body.isSleeping()) {
        prev.x = 0;
        prev.y = 0;
        prev.z = 0;
        continue;
      }

      const v = body.linvel();
      const dvx = v.x - prev.x;
      const dvy = v.y - prev.y;
      const dvz = v.z - prev.z;
      const dv = Math.hypot(dvx, dvy, dvz);

      prev.x = v.x;
      prev.y = v.y;
      prev.z = v.z;

      if (dv < 2.2) continue;

      const lastCd = this.impactCooldown.get(m.spec.id) ?? -10;
      if (this.simTime - lastCd < 0.18) continue;

      const impulse = dv * m.mass;
      const mat = MATERIAL_CONFIGS[m.spec.material];
      const shatteredGlass = m.spec.material === 'glass' && impulse >= mat.shatterImpulse;
      const crushedConcrete =
        (m.spec.material === 'concrete' ||
          m.spec.material === 'concreteDark' ||
          m.spec.material === 'brick') &&
        impulse >= mat.shatterImpulse;

      if (shatteredGlass || impulse > 8_500) {
        this.impactCooldown.set(m.spec.id, this.simTime);
        const pos = body.translation();
        if (shatteredGlass) {
          this.shatterMember(m.spec.id);
        }
        callbacks?.onImpact?.({
          memberId: m.spec.id,
          position: { x: pos.x, y: pos.y, z: pos.z },
          impulse,
          material: m.spec.material,
          shatteredGlass,
          crushedConcrete,
        });
      }
    }
  }

  public getBodyTransform(memberId: number, outPos: Vec3, outQuat: Quat): boolean {
    const body = this.bodiesByMember.get(memberId);
    if (!body) return false;
    const t = body.translation();
    const r = body.rotation();
    outPos.x = t.x;
    outPos.y = t.y;
    outPos.z = t.z;
    outQuat.x = r.x;
    outQuat.y = r.y;
    outQuat.z = r.z;
    outQuat.w = r.w;
    return true;
  }

  public getBodySpeed(memberId: number): number {
    const body = this.bodiesByMember.get(memberId);
    if (!body || body.isSleeping()) return 0;
    const v = body.linvel();
    return Math.hypot(v.x, v.y, v.z);
  }

  public getBodyWorldPositions(): Map<number, { pos: Vec3; quat: Quat; speed: number }> {
    const result = new Map<number, { pos: Vec3; quat: Quat; speed: number }>();
    for (const [id, body] of this.bodiesByMember.entries()) {
      const t = body.translation();
      const r = body.rotation();
      const v = body.isSleeping() ? { x: 0, y: 0, z: 0 } : body.linvel();
      result.set(id, {
        pos: { x: t.x, y: t.y, z: t.z },
        quat: { x: r.x, y: r.y, z: r.z, w: r.w },
        speed: Math.hypot(v.x, v.y, v.z),
      });
    }
    return result;
  }

  public getActiveMemberIds(): IterableIterator<number> {
    return this.bodiesByMember.keys();
  }

  public getKineticSummary(): KineticSummary {
    let maxSpeed = 0;
    let sumSpeed = 0;
    let movingBodies = 0;
    const totalBodies = this.bodiesByMember.size;

    for (const body of this.bodiesByMember.values()) {
      if (body.isSleeping()) continue;
      const v = body.linvel();
      const w = body.angvel();
      const speed = Math.hypot(v.x, v.y, v.z) + Math.hypot(w.x, w.y, w.z) * 0.4;
      if (speed > maxSpeed) maxSpeed = speed;
      sumSpeed += speed;
      if (speed > 0.25) movingBodies++;
    }

    return {
      maxSpeed,
      avgSpeed: totalBodies > 0 ? sumSpeed / totalBodies : 0,
      movingBodies,
      totalBodies,
    };
  }

  public dispose(): void {
    this.bodiesByMember.clear();
    this.collidersByMember.clear();
    this.jointHandles.clear();
    this.prevVelByMember.clear();
    this.impactCooldown.clear();
    this.world.free();
  }
}
