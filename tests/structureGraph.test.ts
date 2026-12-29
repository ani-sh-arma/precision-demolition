import { describe, expect, it } from 'vitest';
import { StructureGraph } from '../src/physics/structureGraph';
import type { StructuralMemberSpec } from '../src/types';

function makeTwoStoryFrame(): StructuralMemberSpec[] {
  // 4 ground columns (0..3), floor 1 slab (4), 4 upper columns (5..8), roof slab (9)
  const members: StructuralMemberSpec[] = [];
  let id = 0;
  const xs = [-2, 2];
  const zs = [-2, 2];

  // Ground columns: y = 0..3 -> pos.y = 1.5, hy = 1.5
  for (const x of xs) {
    for (const z of zs) {
      members.push({
        id: id++,
        role: 'column',
        material: 'concrete',
        position: { x, y: 1.5, z },
        halfExtents: { x: 0.4, y: 1.5, z: 0.4 },
        anchored: true,
        label: 'Ground Column',
      });
    }
  }

  // Floor 1 slab: y = 3.0..3.4 -> pos.y = 3.2, hy = 0.2
  members.push({
    id: id++,
    role: 'slab',
    material: 'concrete',
    position: { x: 0, y: 3.2, z: 0 },
    halfExtents: { x: 2.4, y: 0.2, z: 2.4 },
    label: 'Floor 1 Slab',
  });

  // Floor 2 columns: y = 3.4..6.4 -> pos.y = 4.9, hy = 1.5
  for (const x of xs) {
    for (const z of zs) {
      members.push({
        id: id++,
        role: 'column',
        material: 'concrete',
        position: { x, y: 4.9, z },
        halfExtents: { x: 0.4, y: 1.5, z: 0.4 },
        label: 'Upper Column',
      });
    }
  }

  // Roof slab: y = 6.4..6.8 -> pos.y = 6.6, hy = 0.2
  members.push({
    id: id++,
    role: 'slab',
    material: 'concrete',
    position: { x: 0, y: 6.6, z: 0 },
    halfExtents: { x: 2.4, y: 0.2, z: 2.4 },
    label: 'Roof Slab',
  });

  return members;
}

describe('StructureGraph', () => {
  it('builds ground joints and member-to-member joints from flush geometry', () => {
    const graph = new StructureGraph(makeTwoStoryFrame());
    // 4 ground joints + 4 (col->slab1) + 4 (slab1->col2) + 4 (col2->roof) = 16 joints
    expect(graph.getTotalJointCount()).toBe(16);
    expect(graph.getIntactJointCount()).toBe(16);
    expect(graph.getBrokenJointCount()).toBe(0);
  });

  it('computes higher load stress on lower columns than upper columns', () => {
    const graph = new StructureGraph(makeTwoStoryFrame());
    const groundCol = graph.memberById.get(0)!;
    const upperCol = graph.memberById.get(5)!;
    const roofSlab = graph.memberById.get(9)!;

    expect(groundCol.supportedLoadN).toBeGreaterThan(upperCol.supportedLoadN);
    expect(upperCol.supportedLoadN).toBeGreaterThan(roofSlab.supportedLoadN * 0.1);
    expect(groundCol.stressRatio).toBeGreaterThan(upperCol.stressRatio);
    // Intact building should not report overloaded joints before detonation
    expect(graph.findOverloadedJoints(1.0)).toHaveLength(0);
  });

  it('redistributes vertical load to remaining columns when one ground column is severed', () => {
    const graph = new StructureGraph(makeTwoStoryFrame());
    const col1Before = graph.memberById.get(1)!.supportedLoadN;

    // Break all joints attached to ground column 0
    for (const j of graph.jointsByMember.get(0)!) {
      graph.breakJoint(j.spec.id);
    }
    graph.solveStaticStress(9.81);

    const col1After = graph.memberById.get(1)!.supportedLoadN;
    expect(col1After).toBeGreaterThan(col1Before * 1.15);
  });

  it('assigns higher breakForce to steel joints than brick or glass joints of equal area', () => {
    const makePair = (material: StructuralMemberSpec['material']): StructureGraph =>
      new StructureGraph([
        {
          id: 0,
          role: 'column',
          material,
          position: { x: 0, y: 1, z: 0 },
          halfExtents: { x: 0.5, y: 1, z: 0.5 },
          anchored: true,
        },
        {
          id: 1,
          role: 'column',
          material,
          position: { x: 0, y: 3, z: 0 },
          halfExtents: { x: 0.5, y: 1, z: 0.5 },
        },
      ]);

    const steelGraph = makePair('steel');
    const brickGraph = makePair('brick');
    const glassGraph = makePair('glass');

    const steelJoint = steelGraph.joints.find((j) => !j.spec.isGroundJoint)!;
    const brickJoint = brickGraph.joints.find((j) => !j.spec.isGroundJoint)!;
    const glassJoint = glassGraph.joints.find((j) => !j.spec.isGroundJoint)!;

    expect(steelJoint.spec.breakForce).toBeGreaterThan(brickJoint.spec.breakForce);
    expect(brickJoint.spec.breakForce).toBeGreaterThan(glassJoint.spec.breakForce);
  });

  it('resets broken joints and shattered flags cleanly', () => {
    const graph = new StructureGraph(makeTwoStoryFrame());
    graph.breakJoint(0);
    graph.markMemberShattered(9);
    expect(graph.getBrokenJointCount()).toBeGreaterThan(1);

    graph.reset(9.81);
    expect(graph.getBrokenJointCount()).toBe(0);
    expect(graph.memberById.get(9)!.shattered).toBe(false);
  });
});
