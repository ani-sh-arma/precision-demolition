import { describe, expect, it } from 'vitest';
import {
  CollateralTracker,
  evaluateContractGrade,
  isIntersectingExclusionZone,
  measureClearancePct,
  SettleDetector,
} from '../src/levels/grader';
import { StructureGraph } from '../src/physics/structureGraph';
import type { ContractSpec, ExclusionZoneSpec } from '../src/types';

function makeDummyContract(): ContractSpec {
  return {
    id: 'test-contract',
    index: 1,
    title: 'Test Tower',
    subtitle: 'Unit test structure',
    briefing: 'Test',
    hint: 'Test',
    budget: 5000,
    parBudget: 3000,
    clearanceHeight: 4.0,
    clearanceTargetPct: 85,
    maxCollateralDollars: 0,
    siteHalfSize: 40,
    cameraPresets: [
      { name: 'Overview', position: { x: 20, y: 20, z: 20 }, target: { x: 0, y: 5, z: 0 } },
      { name: 'Witness', position: { x: 15, y: 3, z: 15 }, target: { x: 0, y: 5, z: 0 } },
      { name: 'Top', position: { x: 0, y: 40, z: 0.1 }, target: { x: 0, y: 0, z: 0 } },
    ],
    defaultChannelDelays: [0, 0.4, 0.8, 1.2],
    members: [
      {
        id: 0,
        role: 'column',
        material: 'concrete',
        position: { x: 0, y: 2, z: 0 },
        halfExtents: { x: 1, y: 2, z: 1 },
        anchored: true,
      },
      {
        id: 1,
        role: 'column',
        material: 'concrete',
        position: { x: 0, y: 6, z: 0 },
        halfExtents: { x: 1, y: 2, z: 1 },
      },
      {
        id: 2,
        role: 'column',
        material: 'concrete',
        position: { x: 0, y: 10, z: 0 },
        halfExtents: { x: 1, y: 2, z: 1 },
      },
      {
        id: 3,
        role: 'column',
        material: 'concrete',
        position: { x: 0, y: 14, z: 0 },
        halfExtents: { x: 1, y: 2, z: 1 },
      },
    ],
    exclusionZones: [
      {
        id: 'substation',
        name: 'Power Substation',
        center: { x: -12, y: 3, z: 0 },
        halfExtents: { x: 4, y: 3, z: 4 },
        buildingStyle: 'substation',
        penaltyScale: 1.0,
        hasBuildingVisual: true,
      },
    ],
    dropZones: [{ center: { x: 8, y: 0, z: 0 }, halfExtents: { x: 6, z: 5 } }],
  };
}

describe('Grader & CollateralTracker', () => {
  it('measures mass-weighted clearance percentage accurately', () => {
    const contract = makeDummyContract();
    const graph = new StructureGraph(contract.members);

    // Initially only member 0 (y=2) is below clearanceHeight=4 -> 25%
    const initialPct = measureClearancePct(contract, graph, (id) => {
      return graph.memberById.get(id)!.spec.position.y;
    });
    expect(initialPct).toBeCloseTo(25, 1);

    // After collapse all 4 members at y <= 2.5 -> 100%
    const collapsedPct = measureClearancePct(contract, graph, () => 2.0);
    expect(collapsedPct).toBeCloseTo(100, 1);
  });

  it('detects exclusion zone bounds and accumulates collateral dollars', () => {
    const zone: ExclusionZoneSpec = {
      id: 'hospital',
      name: 'Hospital Wing',
      center: { x: -12, y: 4, z: 0 },
      halfExtents: { x: 4, y: 4, z: 5 },
      buildingStyle: 'hospital',
      penaltyScale: 1.5,
      hasBuildingVisual: true,
    };

    expect(
      isIntersectingExclusionZone({ x: 0, y: 2, z: 0 }, { x: 1, y: 1, z: 1 }, zone),
    ).toBe(false);
    expect(
      isIntersectingExclusionZone({ x: -8.5, y: 2, z: 0 }, { x: 1, y: 1, z: 1 }, zone),
    ).toBe(true);

    const contract = makeDummyContract();
    const graph = new StructureGraph(contract.members);
    const tracker = new CollateralTracker(contract.exclusionZones);

    const hitZones: string[] = [];
    const added = tracker.evaluateStep(
      graph,
      (id) =>
        id === 3
          ? { pos: { x: -10, y: 2, z: 0 }, speed: 8.0 }
          : { pos: { x: 0, y: 2, z: 0 }, speed: 0 },
      (zoneId) => hitZones.push(zoneId),
    );

    expect(added).toBeGreaterThan(0);
    expect(tracker.getTotalDollars()).toBe(added);
    expect(hitZones).toEqual(['substation']);
    expect(tracker.getViolations()).toHaveLength(1);
  });

  it('awards 3/2/1/0 stars accurately based on clearance, collateral, and budget', () => {
    const contract = makeDummyContract();

    const threeStar = evaluateContractGrade({
      contract,
      clearancePct: 92,
      collateralDollars: 0,
      collateralViolations: [],
      spentBudget: 2400,
      elapsedSimSeconds: 5.5,
      jointsBroken: 3,
      totalJoints: 4,
    });
    expect(threeStar.passed).toBe(true);
    expect(threeStar.stars).toBe(3);

    const twoStar = evaluateContractGrade({
      contract,
      clearancePct: 90,
      collateralDollars: 0,
      collateralViolations: [],
      spentBudget: 4400,
      elapsedSimSeconds: 6.0,
      jointsBroken: 3,
      totalJoints: 4,
    });
    expect(twoStar.passed).toBe(true);
    expect(twoStar.stars).toBe(2);

    const failedCollateral = evaluateContractGrade({
      contract,
      clearancePct: 95,
      collateralDollars: 12000,
      collateralViolations: [
        { zoneId: 'substation', zoneName: 'Power Substation', dollars: 12000, hits: 1 },
      ],
      spentBudget: 2000,
      elapsedSimSeconds: 5.0,
      jointsBroken: 3,
      totalJoints: 4,
    });
    expect(failedCollateral.passed).toBe(false);
    expect(failedCollateral.stars).toBe(0);
    expect(failedCollateral.failureReasons.length).toBeGreaterThan(0);
  });

  it('SettleDetector settles after calm velocity window or 12s cap', () => {
    const detector = new SettleDetector();

    // Still pending charges -> never settles
    expect(
      detector.update(5.0, true, { maxSpeed: 0, avgSpeed: 0, movingBodies: 0, totalBodies: 10 }),
    ).toBe(false);

    // First 2.2s after last blast -> does not settle prematurely
    expect(
      detector.update(2.0, false, { maxSpeed: 0, avgSpeed: 0, movingBodies: 0, totalBodies: 10 }),
    ).toBe(false);

    // Calm for 1.3s after 2.2s -> settles!
    detector.update(0.5, false, { maxSpeed: 0.1, avgSpeed: 0.02, movingBodies: 0, totalBodies: 10 });
    expect(
      detector.update(1.3, false, { maxSpeed: 0.1, avgSpeed: 0.02, movingBodies: 0, totalBodies: 10 }),
    ).toBe(true);
  });
});
