import { describe, expect, it } from 'vitest';
import {
  computeBlastImpulse,
  computeChargeWorldTransform,
  computeFuseSchedule,
  FuseSequencer,
  shouldSeverJoint,
} from '../src/physics/explosives';
import type { PlacedCharge } from '../src/types';

function makeCharge(
  id: string,
  channel: PlacedCharge['channel'],
  type: PlacedCharge['type'] = 'c4',
): PlacedCharge {
  return {
    id,
    type,
    channel,
    memberId: 0,
    localOffset: { x: 0.5, y: 0, z: 0 },
    localNormal: { x: 1, y: 0, z: 0 },
  };
}

describe('FuseSequencer & Explosives', () => {
  it('orders scheduled charges by channel delay ascending', () => {
    const charges = [
      makeCharge('late', 2),
      makeCharge('early', 0),
      makeCharge('mid', 1),
    ];
    const delays: [number, number, number, number] = [0.0, 0.45, 1.2, 2.0];
    const schedule = computeFuseSchedule(charges, delays);

    expect(schedule.map((s) => s.charge.id)).toEqual(['early', 'mid', 'late']);
    expect(schedule.map((s) => s.fireTime)).toEqual([0.0, 0.45, 1.2]);
  });

  it('fires charges sequentially as simulation time advances', () => {
    const seq = new FuseSequencer();
    const charges = [makeCharge('a', 0), makeCharge('b', 1), makeCharge('c', 2)];
    seq.arm(charges, [0.0, 0.5, 1.1, 2.0]);

    expect(seq.hasPendingCharges()).toBe(true);
    expect(seq.advance(0.0).map((c) => c.id)).toEqual(['a']);
    expect(seq.advance(0.4).map((c) => c.id)).toEqual([]);
    expect(seq.advance(0.55).map((c) => c.id)).toEqual(['b']);
    expect(seq.advance(1.1).map((c) => c.id)).toEqual(['c']);
    expect(seq.hasPendingCharges()).toBe(false);
    expect(seq.getLastFireTime()).toBe(1.1);
  });

  it('shaped charges cut high-strength steel joints more effectively than C4 while keeping low outward impulse', () => {
    // High-strength steel joint at 0.8m from charge
    const strongSteelBreakForce = 2_600_000;
    const shapedCuts = shouldSeverJoint('shaped', false, 0.8, true, strongSteelBreakForce);
    const c4Cuts = shouldSeverJoint('c4', false, 0.8, true, strongSteelBreakForce);
    expect(shapedCuts).toBe(true);
    expect(c4Cuts).toBe(false);

    // Outward blast scatter impulse is much lower for shaped charges than C4
    const shapedImp = computeBlastImpulse(
      'shaped',
      { x: 0, y: 1, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1.0, y: 1, z: 0 },
      5000,
      false,
    )!;
    const c4Imp = computeBlastImpulse(
      'c4',
      { x: 0, y: 1, z: 0 },
      { x: 1, y: 0, z: 0 },
      { x: 1.0, y: 1, z: 0 },
      5000,
      false,
    )!;
    expect(Math.hypot(shapedImp.x, shapedImp.y, shapedImp.z)).toBeLessThan(
      Math.hypot(c4Imp.x, c4Imp.y, c4Imp.z),
    );
  });

  it('directional kicker pushes mass inside its forward cone and ignores bodies behind it', () => {
    const pushDir = { x: 1, y: 0, z: 0 };
    const blastPos = { x: 0, y: 2, z: 0 };

    const inFront = computeBlastImpulse(
      'kicker',
      blastPos,
      pushDir,
      { x: 2.0, y: 2, z: 0.2 },
      8000,
      false,
    );
    const behind = computeBlastImpulse(
      'kicker',
      blastPos,
      pushDir,
      { x: -2.0, y: 2, z: 0 },
      8000,
      false,
    );

    expect(inFront).not.toBeNull();
    expect(inFront!.x).toBeGreaterThan(0);
    expect(behind).toBeNull();
  });

  it('computes charge push direction inward by default and flips when requested', () => {
    const c: PlacedCharge = {
      id: 'k1',
      type: 'kicker',
      channel: 0,
      memberId: 1,
      localOffset: { x: -1, y: 0, z: 0 },
      localNormal: { x: -1, y: 0, z: 0 }, // clicked left face
      flipDirection: false,
    };
    const tf = computeChargeWorldTransform(
      c,
      { x: 0, y: 5, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
    );
    // Clicking left face (-X normal) pushes structure to +X
    expect(tf.pushDirection.x).toBeCloseTo(1, 5);

    c.flipDirection = true;
    const tfFlipped = computeChargeWorldTransform(
      c,
      { x: 0, y: 5, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
    );
    expect(tfFlipped.pushDirection.x).toBeCloseTo(-1, 5);
  });
});
