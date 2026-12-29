import { describe, expect, it } from 'vitest';
import { generateSandboxContract, getAllContracts } from '../src/levels/contracts';
import { isIntersectingExclusionZone } from '../src/levels/grader';
import { detonateCharge } from '../src/physics/explosives';
import { initRapier, PhysicsWorld } from '../src/physics/rapierWorld';
import { StructureGraph } from '../src/physics/structureGraph';
import type { PlacedCharge } from '../src/types';

describe('Contracts & Sandbox Structural Integrity', () => {
  const contracts = getAllContracts();

  it('defines all 8 handcrafted contracts with unique IDs and body counts <= 450', () => {
    expect(contracts).toHaveLength(8);
    const ids = new Set(contracts.map((c) => c.id));
    expect(ids.size).toBe(8);

    for (const c of contracts) {
      expect(c.members.length).toBeGreaterThanOrEqual(45);
      expect(c.members.length).toBeLessThanOrEqual(450);
      expect(c.cameraPresets).toHaveLength(3);
      expect(c.dropZones.length).toBeGreaterThanOrEqual(1);
      expect(c.exclusionZones.length).toBeGreaterThanOrEqual(1);

      // Verify sequential member IDs starting at 0
      c.members.forEach((m, idx) => {
        expect(m.id).toBe(idx);
      });
    }
  });

  it('places no initial structural member inside any exclusion zone', () => {
    for (const c of contracts) {
      for (const m of c.members) {
        for (const zone of c.exclusionZones) {
          const hit = isIntersectingExclusionZone(
            m.position,
            m.halfExtents,
            zone,
            0.05,
            m.rotation,
          );
          expect(
            hit,
            `Contract "${c.title}" member #${m.id} (${m.label}) overlaps exclusion zone "${zone.name}"`,
          ).toBe(false);
        }
      }
    }
  });

  it('builds connected structural graphs with ground anchors for all 8 contracts', () => {
    for (const c of contracts) {
      const graph = new StructureGraph(c.members);
      const groundJoints = graph.joints.filter((j) => j.spec.isGroundJoint);
      expect(groundJoints.length, `Contract "${c.title}" has ground anchors`).toBeGreaterThan(0);
      expect(
        graph.getTotalJointCount(),
        `Contract "${c.title}" has structural joints`,
      ).toBeGreaterThanOrEqual(c.members.length);
    }
  });

  it('generates all 4 Sandbox presets including max custom grid <= 450 members', () => {
    const presets: Array<'tower' | 'bridge' | 'silos' | 'custom'> = [
      'tower',
      'bridge',
      'silos',
      'custom',
    ];
    for (const preset of presets) {
      const sc = generateSandboxContract({
        preset,
        gridWidth: 6,
        gridDepth: 6,
        floors: 12,
        gravity: 9.81,
      });
      expect(sc.isSandbox).toBe(true);
      expect(sc.members.length).toBeGreaterThanOrEqual(40);
      expect(sc.members.length).toBeLessThanOrEqual(450);
    }
  });

  it('stands completely still in Rapier3D before detonation across all 8 contracts', async () => {
    await initRapier();

    for (const c of contracts) {
      const graph = new StructureGraph(c.members);
      const physics = new PhysicsWorld(c, graph, -9.81);
      // Wake all bodies to verify true mechanical joint stability under gravity
      physics.wakeAll();
      for (let i = 0; i < 90; i++) {
        physics.stepFixed();
      }

      const pos = { x: 0, y: 0, z: 0 };
      const quat = { x: 0, y: 0, z: 0, w: 1 };
      let maxDrift = 0;
      for (const m of c.members) {
        physics.getBodyTransform(m.id, pos, quat);
        const drift = Math.hypot(
          pos.x - m.position.x,
          pos.y - m.position.y,
          pos.z - m.position.z,
        );
        if (drift > maxDrift) maxDrift = drift;
      }

      const allowedDrift = c.id === 'leaning-crane' ? 0.75 : 0.25;
      expect(
        maxDrift,
        `Contract "${c.title}" drifted ${maxDrift.toFixed(3)}m before detonation`,
      ).toBeLessThan(allowedDrift);
      expect(graph.getBrokenJointCount()).toBe(0);

      physics.dispose();
    }
  }, 20_000);

  it('collapses Contract 1 (Brick Chimney) via directional hinge blast in Rapier3D', async () => {
    await initRapier();
    const chimney = contracts[0];
    const graph = new StructureGraph(chimney.members);
    const physics = new PhysicsWorld(chimney, graph, -9.81);
    physics.setActive(true);

    // Place C4 charges across the +X hinge side (east face, chimney centered at x = -6) + a Directional Kicker from -X
    const lowEastMembers = chimney.members
      .filter((m) => m.position.y >= 1.5 && m.position.y <= 5.5 && m.position.x >= -6.2)
      .slice(0, 6);
    const lowWestMember = chimney.members.find(
      (m) => m.position.y >= 4.0 && m.position.y <= 7.0 && m.position.x < -7.5,
    )!;
    expect(lowEastMembers.length).toBeGreaterThanOrEqual(4);
    expect(lowWestMember).toBeDefined();

    const charges: PlacedCharge[] = [
      ...lowEastMembers.map((m, idx) => ({
        id: `test-c4-${idx}`,
        type: 'c4' as const,
        channel: 0 as const,
        memberId: m.id,
        localOffset: { x: 0, y: 0, z: 0 },
        localNormal: { x: 1, y: 0, z: 0 },
      })),
      {
        id: 'test-kicker',
        type: 'kicker',
        channel: 0,
        memberId: lowWestMember.id,
        localOffset: { x: -0.3, y: 0, z: 0 },
        localNormal: { x: -1, y: 0, z: 0 },
      },
    ];

    let totalSevered = 0;
    for (const ch of charges) {
      const ev = detonateCharge(ch, physics, graph);
      totalSevered += ev.severedJoints;
    }
    expect(totalSevered).toBeGreaterThan(6);

    // Step 5 seconds of active collapse
    for (let i = 0; i < 300; i++) {
      physics.stepFixed();
    }

    // Verify top of chimney dropped substantially
    const topMember = chimney.members.reduce((best, cur) =>
      cur.position.y > best.position.y ? cur : best,
    );
    const pos = { x: 0, y: 0, z: 0 };
    const quat = { x: 0, y: 0, z: 0, w: 1 };
    physics.getBodyTransform(topMember.id, pos, quat);

    expect(pos.y).toBeLessThan(topMember.position.y - 4.0);
    expect(graph.getBrokenJointCount()).toBeGreaterThan(totalSevered * 0.5);

    physics.dispose();
  }, 15_000);
});
