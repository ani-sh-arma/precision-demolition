import type {
  ContractSpec,
  MaterialType,
  MemberRole,
  Quat,
  SandboxConfig,
  StructuralMemberSpec,
} from '../types';

const MAX_SANDBOX_MEMBERS = 440;
const EPS = 0.002;

interface BoxOptions {
  anchored?: boolean;
  isTarget?: boolean;
  label?: string;
  rotation?: Quat;
}

class StructureBuilder {
  public readonly members: StructuralMemberSpec[] = [];
  private nextId = 0;

  public get count(): number {
    return this.members.length;
  }

  public addBox(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    z0: number,
    z1: number,
    role: MemberRole,
    material: MaterialType,
    opts: BoxOptions = {},
  ): StructuralMemberSpec {
    const minX = Math.min(x0, x1);
    const maxX = Math.max(x0, x1);
    const minY = Math.min(y0, y1);
    const maxY = Math.max(y0, y1);
    const minZ = Math.min(z0, z1);
    const maxZ = Math.max(z0, z1);

    const hx = (maxX - minX) / 2;
    const hy = (maxY - minY) / 2;
    const hz = (maxZ - minZ) / 2;

    const member: StructuralMemberSpec = {
      id: this.nextId++,
      role,
      material,
      position: {
        x: (minX + maxX) / 2,
        y: (minY + maxY) / 2,
        z: (minZ + maxZ) / 2,
      },
      halfExtents: { x: hx, y: hy, z: hz },
      anchored: opts.anchored ?? minY <= 0.001,
      isTarget: opts.isTarget ?? true,
      label: opts.label ?? defaultLabelFor(role, material),
    };
    if (opts.rotation) {
      member.rotation = opts.rotation;
    }
    this.members.push(member);
    return member;
  }

  public addCenterBox(
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    role: MemberRole,
    material: MaterialType,
    opts: BoxOptions = {},
  ): StructuralMemberSpec {
    const member: StructuralMemberSpec = {
      id: this.nextId++,
      role,
      material,
      position: { x: cx, y: cy, z: cz },
      halfExtents: { x: hx, y: hy, z: hz },
      anchored: opts.anchored ?? cy - hy <= 0.001,
      isTarget: opts.isTarget ?? true,
      label: opts.label ?? defaultLabelFor(role, material),
    };
    if (opts.rotation) {
      member.rotation = opts.rotation;
    }
    this.members.push(member);
    return member;
  }

  /**
   * Adds an 8-sided regular octagonal wall ring centered at (cx, cz) spanning [y0, y1].
   * Outer apothem is the distance from center to outer face; inner apothem = outerApothem - thickness.
   * Each panel's width matches the inner octagon edge (minus EPS) so zero faces interpenetrate.
   */
  public addOctagonRing(
    cx: number,
    cz: number,
    y0: number,
    y1: number,
    outerApothem: number,
    thickness: number,
    role: MemberRole,
    material: MaterialType,
    opts: BoxOptions = {},
  ): void {
    const innerApothem = outerApothem - thickness;
    const rMid = outerApothem - thickness / 2;
    const halfW = innerApothem * Math.tan(Math.PI / 8) - EPS;
    const halfT = thickness / 2;
    const halfH = (y1 - y0) / 2;
    const cy = (y0 + y1) / 2;
    const anchored = opts.anchored ?? y0 <= 0.001;

    for (let k = 0; k < 8; k++) {
      const phi = (k * Math.PI) / 4;
      const sinP = Math.sin(phi);
      const cosP = Math.cos(phi);
      this.addCenterBox(
        cx + rMid * sinP,
        cy,
        cz + rMid * cosP,
        halfW,
        halfH,
        halfT,
        role,
        material,
        {
          anchored,
          isTarget: opts.isTarget ?? true,
          label: opts.label ?? defaultLabelFor(role, material),
          rotation: quatY(phi),
        },
      );
    }
  }

  /**
   * Adds a diagonal steel truss strut inscribed strictly inside the rectangular bay
   * [x0, x1] x [y0, y1] at plane Z = zCenter. Its rotated corners never protrude past
   * the bay bounds (zero Rapier interpenetration) while staying within AABB joint tolerance.
   */
  public addInscribedDiagonalXY(
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    zCenter: number,
    thickness: number,
    halfDepthZ: number,
    direction: 1 | -1,
    role: MemberRole,
    material: MaterialType,
    label: string,
  ): void {
    const width = x1 - x0;
    const height = y1 - y0;
    if (width <= 0.4 || height <= 0.4) return;

    const theta = Math.atan2(height, width);
    const cosT = Math.cos(theta);
    const sinT = Math.sin(theta);
    const h = thickness / 2;
    const maxByX = (width / 2 - h * sinT) / cosT;
    const maxByY = (height / 2 - h * cosT) / sinT;
    const halfLen = Math.min(maxByX, maxByY) - EPS;
    if (halfLen <= 0.2) return;

    this.addCenterBox(
      (x0 + x1) / 2,
      (y0 + y1) / 2,
      zCenter,
      halfLen,
      h,
      halfDepthZ,
      role,
      material,
      {
        anchored: false,
        label,
        rotation: quatZ(direction * theta),
      },
    );
  }
}

function quatY(rad: number): Quat {
  const half = rad / 2;
  return { x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) };
}

function quatZ(rad: number): Quat {
  const half = rad / 2;
  return { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) };
}

function defaultLabelFor(role: MemberRole, material: MaterialType): string {
  const matName: Record<MaterialType, string> = {
    concrete: 'Reinforced Concrete',
    concreteDark: 'Precast Concrete',
    steel: 'Structural Steel',
    brick: 'Masonry Brick',
    glass: 'Curtain-Wall Glass',
    craneYellow: 'Tower Crane Steel',
  };
  const roleName: Record<MemberRole, string> = {
    column: 'Column',
    beam: 'Girder',
    slab: 'Floor Slab',
    wall: 'Wall Panel',
    facade: 'Panel',
    core: 'Core Shear Wall',
    truss: 'Truss Member',
    silo: 'Silo Segment',
    crane: 'Mast Section',
    counterweight: 'Counterweight Block',
    skybridge: 'Skybridge Member',
  };
  if (material === 'glass' && role === 'facade') {
    return 'Curtain-Wall Glass Panel';
  }
  return `${matName[material]} ${roleName[role]}`;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

// ---------------------------------------------------------------------------
// Contract 1: The Brick Chimney
// ---------------------------------------------------------------------------

function buildBrickChimney(): ContractSpec {
  const b = new StructureBuilder();
  const cx = -6.0;
  const cz = 0.0;

  // Reinforced precast concrete plinth base (y = 0..2.0) — 8 anchored blocks
  b.addOctagonRing(cx, cz, 0.0, 2.0, 2.9, 0.72, 'wall', 'concreteDark', {
    anchored: true,
    label: 'Reinforced Plinth Base',
  });

  // 12 tapered masonry brick rings (y = 2.0..24.8, 1.90m each) — 96 segments
  const tiers = 12;
  const tierH = 1.9;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y0 = 2.0 + i * tierH;
    const y1 = y0 + tierH;
    const outerApothem = 2.78 - t * 1.1; // 2.78m -> 1.68m
    const thickness = 0.56 - t * 0.14; // 0.56m -> 0.42m
    const bandLabel = i % 4 === 3 ? 'Brick Reinforcement Ring' : 'Masonry Smokestack Segment';
    b.addOctagonRing(cx, cz, y0, y1, outerApothem, thickness, 'wall', 'brick', {
      label: bandLabel,
    });
  }

  // Top precast concrete cornice crown ring (y = 24.8..25.8) — 8 segments
  b.addOctagonRing(cx, cz, 24.8, 25.8, 1.84, 0.54, 'wall', 'concreteDark', {
    label: 'Concrete Crown Cornice',
  });

  // Chimney sits in x in [-8.9, -3.1], z in [-2.9, 2.9], height = 25.8m.
  return {
    id: 'brick-chimney',
    index: 1,
    title: 'The Brick Chimney',
    subtitle: 'Directional Hinge Felling',
    briefing:
      'Bring down the condemned 25.8m octagonal brick smokestack into the eastern gravel lane without scratching the active power substation on the west side.',
    hint: 'Place C4 on the +X base plinth wall and add a Directional Kicker aiming toward +X to form a clean felling hinge.',
    budget: 6500,
    parBudget: 3600,
    clearanceHeight: 5.0,
    clearanceTargetPct: 80,
    maxCollateralDollars: 0,
    siteHalfSize: 38,
    defaultChannelDelays: [0.0, 0.4, 0.8, 1.2],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 16, y: 18, z: 34 },
        target: { x: 2, y: 10, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 28, y: 4.5, z: 18 },
        target: { x: -4, y: 11, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 2, y: 48, z: 6 },
        target: { x: 2, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'substation-west',
        name: 'Power Substation',
        center: { x: -16.5, y: 2.6, z: 0 },
        halfExtents: { x: 3.2, y: 2.6, z: 4.5 },
        buildingStyle: 'substation',
        penaltyScale: 1.5,
        hasBuildingVisual: true,
      },
      {
        id: 'road-north',
        name: 'Access Road',
        center: { x: -2.0, y: 0.25, z: -11.5 },
        halfExtents: { x: 18.0, y: 0.25, z: 2.5 },
        buildingStyle: 'road',
        penaltyScale: 1.0,
        hasBuildingVisual: false,
      },
    ],
    dropZones: [
      {
        center: { x: 10.0, y: 0, z: 0 },
        halfExtents: { x: 16.5, z: 5.5 },
        label: 'Gravel Felling Lane',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Contract 2: Twin Pillars Warehouse
// ---------------------------------------------------------------------------

function buildTwinPillarsWarehouse(): ContractSpec {
  const b = new StructureBuilder();
  const xCols = [-8.4, -2.8, 2.8, 8.4];
  const zCols = [-4.8, 4.8];
  const cHalf = 0.55; // 1.1m stout concrete columns
  const yMid = 3.6;
  const yBeamBot = 7.2;
  const yBeamTop = 7.9;
  const ySlabTop = 8.45;
  const yParapetTop = 9.15;

  // 8 stout columns split into lower (anchored) and upper tiers (16 members)
  for (const cx of xCols) {
    for (const cz of zCols) {
      b.addBox(cx - cHalf, cx + cHalf, 0.0, yMid, cz - cHalf, cz + cHalf, 'column', 'concrete', {
        anchored: true,
        label: 'Reinforced Concrete Column (Base)',
      });
      b.addBox(cx - cHalf, cx + cHalf, yMid, yBeamBot, cz - cHalf, cz + cHalf, 'column', 'concrete', {
        label: 'Reinforced Concrete Column (Upper)',
      });
    }
  }

  // Longitudinal X girders between column faces (6 girders)
  const beamHalf = 0.28;
  for (let i = 0; i < xCols.length - 1; i++) {
    const x0 = xCols[i] + cHalf;
    const x1 = xCols[i + 1] - cHalf;
    for (const cz of zCols) {
      b.addBox(x0, x1, yBeamBot, yBeamTop, cz - beamHalf, cz + beamHalf, 'beam', 'concrete', {
        label: 'Concrete Roof Girder',
      });
    }
  }

  // Transverse Z beams at column lines + 3 intermediate steel purlins (7 members)
  for (const cx of xCols) {
    b.addBox(cx - beamHalf, cx + beamHalf, yBeamBot, yBeamTop, zCols[0] + cHalf, zCols[1] - cHalf, 'beam', 'concrete', {
      label: 'Transverse Concrete Roof Beam',
    });
  }
  for (let i = 0; i < xCols.length - 1; i++) {
    const px = (xCols[i] + xCols[i + 1]) / 2;
    b.addBox(px - 0.16, px + 0.16, yBeamBot, yBeamTop, zCols[0] + beamHalf, zCols[1] - beamHalf, 'beam', 'steel', {
      label: 'Steel Roof Purlin',
    });
  }

  // 6 wide concrete roof slabs (3x2 grid, resting flush on beams/columns at y = 7.9..8.45)
  const xSplits = [-8.95, -2.8, 2.8, 8.95];
  const zSplits = [-5.35, 0.0, 5.35];
  for (let ix = 0; ix < xSplits.length - 1; ix++) {
    for (let iz = 0; iz < zSplits.length - 1; iz++) {
      b.addBox(xSplits[ix], xSplits[ix + 1], yBeamTop, ySlabTop, zSplits[iz], zSplits[iz + 1], 'slab', 'concrete', {
        label: 'Precast Concrete Roof Slab',
      });
    }
  }

  // Perimeter precast concrete walls + clerestory glass bands (North & South, 18 panels)
  const wallHalf = 0.22;
  for (const cz of zCols) {
    for (let i = 0; i < xCols.length - 1; i++) {
      const x0 = xCols[i] + cHalf;
      const x1 = xCols[i + 1] - cHalf;
      b.addBox(x0, x1, 0.0, yMid, cz - wallHalf, cz + wallHalf, 'wall', 'concreteDark', {
        anchored: true,
        label: 'Precast Perimeter Wall',
      });
      b.addBox(x0, x1, yMid, 6.0, cz - 0.08, cz + 0.08, 'facade', 'glass', {
        label: 'Clerestory Glass Strip',
      });
      b.addBox(x0, x1, 6.0, yBeamBot, cz - wallHalf, cz + wallHalf, 'wall', 'concreteDark', {
        label: 'Precast Spandrel Panel',
      });
    }
  }

  // Perimeter West & East gable walls (2 Z halves x 2 tiers x 2 sides = 8 panels)
  const endWallZ = [
    [zCols[0] + cHalf, 0.0],
    [0.0, zCols[1] - cHalf],
  ] as const;
  for (const cx of [xCols[0], xCols[xCols.length - 1]]) {
    for (const [z0, z1] of endWallZ) {
      b.addBox(cx - wallHalf, cx + wallHalf, 0.0, yMid, z0, z1, 'wall', 'concreteDark', {
        anchored: true,
        label: 'Precast End Wall (Lower)',
      });
      b.addBox(cx - wallHalf, cx + wallHalf, yMid, yBeamBot, z0, z1, 'wall', 'concreteDark', {
        label: 'Precast End Wall (Upper)',
      });
    }
  }

  // Roof parapet curb blocks (10 members)
  for (let i = 0; i < xSplits.length - 1; i++) {
    b.addBox(xSplits[i], xSplits[i + 1], ySlabTop, yParapetTop, -5.35, -4.95, 'wall', 'concreteDark', {
      label: 'Roof Parapet Wall',
    });
    b.addBox(xSplits[i], xSplits[i + 1], ySlabTop, yParapetTop, 4.95, 5.35, 'wall', 'concreteDark', {
      label: 'Roof Parapet Wall',
    });
  }
  for (let iz = 0; iz < zSplits.length - 1; iz++) {
    const z0 = zSplits[iz] === -5.35 ? -4.95 : zSplits[iz];
    const z1 = zSplits[iz + 1] === 5.35 ? 4.95 : zSplits[iz + 1];
    b.addBox(-8.95, -8.55, ySlabTop, yParapetTop, z0, z1, 'wall', 'concreteDark', {
      label: 'Roof Parapet Wall',
    });
    b.addBox(8.55, 8.95, ySlabTop, yParapetTop, z0, z1, 'wall', 'concreteDark', {
      label: 'Roof Parapet Wall',
    });
  }

  return {
    id: 'twin-pillars-warehouse',
    index: 2,
    title: 'Twin Pillars Warehouse',
    subtitle: 'Balanced Pancake Collapse',
    briefing:
      'Drop the wide concrete warehouse roof straight down between two flanking logistics depots. Unbalanced cuts will kick the slabs laterally into exclusion zones.',
    hint: 'Wire all 8 lower concrete columns onto Channel 1 (0.00s) so the entire roof pancakes evenly straight down.',
    budget: 11000,
    parBudget: 8000,
    clearanceHeight: 3.8,
    clearanceTargetPct: 82,
    maxCollateralDollars: 0,
    siteHalfSize: 38,
    defaultChannelDelays: [0.0, 0.2, 0.5, 1.0],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 0, y: 17, z: 30 },
        target: { x: 0, y: 4, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 16, y: 3.8, z: 22 },
        target: { x: 0, y: 4, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 0, y: 44, z: 5 },
        target: { x: 0, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'warehouse-west',
        name: 'West Depot',
        center: { x: -16.5, y: 3.2, z: 0 },
        halfExtents: { x: 3.2, y: 3.2, z: 6.5 },
        buildingStyle: 'warehouse',
        penaltyScale: 1.4,
        hasBuildingVisual: true,
      },
      {
        id: 'warehouse-east',
        name: 'East Depot',
        center: { x: 16.5, y: 3.2, z: 0 },
        halfExtents: { x: 3.2, y: 3.2, z: 6.5 },
        buildingStyle: 'warehouse',
        penaltyScale: 1.4,
        hasBuildingVisual: true,
      },
    ],
    dropZones: [
      {
        center: { x: 0, y: 0, z: 0 },
        halfExtents: { x: 11.5, z: 8.0 },
        label: 'Warehouse Footprint',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Contract 3: The Cantilever Annex
// ---------------------------------------------------------------------------

function buildCantileverAnnex(): ContractSpec {
  const b = new StructureBuilder();
  const floors = 5;
  const floorH = 3.4;
  const slabH = 0.34;
  const beamH = 0.36;
  const cHalf = 0.3;
  const bHalf = 0.2;

  const xs = [-3.6, 0.4, 4.4, 8.4];
  const zs = [-6.0, -2.0, 2.0, 6.0];

  // L-shape occupancy: spine (ix in [0,1], iz in [0,3]) + east wing (ix in [2,3], iz in [0,1])
  const hasNode = (ix: number, iz: number): boolean => {
    if (ix <= 1) return true;
    return iz <= 1;
  };
  const hasCell = (ix: number, iz: number): boolean => {
    if (ix === 0) return iz >= 0 && iz <= 2;
    return iz === 0 && (ix === 1 || ix === 2);
  };

  for (let f = 0; f < floors; f++) {
    const yPrevTop = f * floorH;
    const ySlabBot = (f + 1) * floorH - slabH;
    const ySlabTop = (f + 1) * floorH;
    const yBeamBot = ySlabBot - beamH;
    const colMat: MaterialType = f < 2 ? 'concrete' : 'concreteDark';

    // Columns
    for (let ix = 0; ix < xs.length; ix++) {
      for (let iz = 0; iz < zs.length; iz++) {
        if (!hasNode(ix, iz)) continue;
        const cx = xs[ix];
        const cz = zs[iz];
        b.addBox(cx - cHalf, cx + cHalf, yPrevTop, ySlabBot, cz - cHalf, cz + cHalf, 'column', colMat, {
          anchored: f === 0,
          label: f === 0 ? 'Ground Support Column' : 'Reinforced Concrete Column',
        });
      }
    }

    // Horizontal beams along X between active adjacent nodes
    for (let iz = 0; iz < zs.length; iz++) {
      for (let ix = 0; ix < xs.length - 1; ix++) {
        if (!hasNode(ix, iz) || !hasNode(ix + 1, iz)) continue;
        const cz = zs[iz];
        b.addBox(xs[ix] + cHalf, xs[ix + 1] - cHalf, yBeamBot, ySlabBot, cz - bHalf, cz + bHalf, 'beam', 'concrete', {
          label: 'Concrete Floor Beam',
        });
      }
    }

    // Horizontal beams along Z between active adjacent nodes
    for (let ix = 0; ix < xs.length; ix++) {
      for (let iz = 0; iz < zs.length - 1; iz++) {
        if (!hasNode(ix, iz) || !hasNode(ix, iz + 1)) continue;
        const cx = xs[ix];
        b.addBox(cx - bHalf, cx + bHalf, yBeamBot, ySlabBot, zs[iz] + cHalf, zs[iz + 1] - cHalf, 'beam', 'concrete', {
          label: 'Concrete Tie Beam',
        });
      }
    }

    // Floor slabs partitioned into flush L-shape sections (4 slabs per floor)
    // Spine north, spine south-1, spine south-2 + east wing
    b.addBox(xs[0] - cHalf, xs[1] + cHalf, ySlabBot, ySlabTop, zs[0] - cHalf, zs[1], 'slab', 'concrete', {
      label: 'Reinforced Concrete Slab',
    });
    b.addBox(xs[0] - cHalf, xs[1] + cHalf, ySlabBot, ySlabTop, zs[1], zs[2], 'slab', 'concrete', {
      label: 'Reinforced Concrete Slab',
    });
    b.addBox(xs[0] - cHalf, xs[1] + cHalf, ySlabBot, ySlabTop, zs[2], zs[3] + cHalf, 'slab', 'concrete', {
      label: 'Reinforced Concrete Slab',
    });
    b.addBox(xs[1] + cHalf, xs[3] + cHalf, ySlabBot, ySlabTop, zs[0] - cHalf, zs[1] + cHalf, 'slab', 'concrete', {
      label: 'Cantilever Wing Slab',
    });

    // Outer perimeter curtain-wall glass facade panels along X edges
    for (let iz = 0; iz < zs.length; iz++) {
      for (let ix = 0; ix < xs.length - 1; ix++) {
        if (!hasNode(ix, iz) || !hasNode(ix + 1, iz)) continue;
        const cellNorth = hasCell(ix, iz - 1);
        const cellSouth = hasCell(ix, iz);
        if (cellNorth && cellSouth) continue;
        const cz = zs[iz];
        b.addBox(xs[ix] + cHalf, xs[ix + 1] - cHalf, yPrevTop, yBeamBot, cz - 0.08, cz + 0.08, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
      }
    }

    // Outer perimeter curtain-wall glass facade panels along Z edges
    for (let ix = 0; ix < xs.length; ix++) {
      for (let iz = 0; iz < zs.length - 1; iz++) {
        if (!hasNode(ix, iz) || !hasNode(ix, iz + 1)) continue;
        const cellWest = hasCell(ix - 1, iz);
        const cellEast = hasCell(ix, iz);
        if (cellWest && cellEast) continue;
        const cx = xs[ix];
        b.addBox(cx - 0.08, cx + 0.08, yPrevTop, yBeamBot, zs[iz] + cHalf, zs[iz + 1] - cHalf, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
      }
    }
  }

  // Rooftop core/parapet cap strips (y = 17.0..17.65)
  const yRoof = floors * floorH;
  b.addBox(xs[0] - cHalf, xs[3] + cHalf, yRoof, yRoof + 0.65, zs[0] - cHalf, zs[0] + 0.05, 'wall', 'concreteDark', {
    label: 'Roof Parapet',
  });
  b.addBox(xs[0] - cHalf, xs[0] + 0.05, yRoof, yRoof + 0.65, zs[0] + 0.05, zs[3] + cHalf, 'wall', 'concreteDark', {
    label: 'Roof Parapet',
  });
  b.addBox(xs[0] + 0.05, xs[1] + cHalf, yRoof, yRoof + 0.65, zs[3] - 0.05, zs[3] + cHalf, 'wall', 'concreteDark', {
    label: 'Roof Parapet',
  });
  b.addBox(xs[3] - 0.05, xs[3] + cHalf, yRoof, yRoof + 0.65, zs[0] + 0.05, zs[1] + cHalf, 'wall', 'concreteDark', {
    label: 'Roof Parapet',
  });
  b.addBox(xs[1] + cHalf, xs[3] - 0.05, yRoof, yRoof + 0.65, zs[1] - 0.05, zs[1] + cHalf, 'wall', 'concreteDark', {
    label: 'Roof Parapet',
  });
  b.addBox(xs[1] - 0.05, xs[1] + cHalf, yRoof, yRoof + 0.65, zs[1] + cHalf, zs[3] - 0.05, 'wall', 'concreteDark', {
    label: 'Roof Parapet',
  });

  // Annex spans x in [-3.9, 8.7], z in [-6.3, 6.3], height = 17.65m.
  return {
    id: 'cantilever-annex',
    index: 3,
    title: 'The Cantilever Annex',
    subtitle: '2-Stage Timed Pull',
    briefing:
      'An L-shaped 5-story office annex hugs the active Glass Hospital Wing on the west side. Use a 2-stage timed fuse (0.00s → 0.45s) to rotate and drop the annex east into the lot.',
    hint: 'Sever the East (+X) wing ground columns on Ch 1 (0.00s) to initiate an eastward lean, then fire the West (-X) base columns on Ch 2 (0.45s).',
    budget: 14000,
    parBudget: 9200,
    clearanceHeight: 4.5,
    clearanceTargetPct: 82,
    maxCollateralDollars: 0,
    siteHalfSize: 40,
    defaultChannelDelays: [0.0, 0.45, 0.95, 1.5],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 18, y: 21, z: 32 },
        target: { x: 1, y: 7, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 24, y: 4.5, z: 20 },
        target: { x: 0, y: 8, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 2, y: 48, z: 4 },
        target: { x: 2, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'hospital-west',
        name: 'Glass Hospital Wing',
        center: { x: -11.8, y: 7.5, z: 0 },
        halfExtents: { x: 4.0, y: 7.5, z: 8.5 },
        buildingStyle: 'hospital',
        penaltyScale: 2.5,
        hasBuildingVisual: true,
      },
    ],
    dropZones: [
      {
        center: { x: 8.5, y: 0, z: 0 },
        halfExtents: { x: 11.5, z: 9.5 },
        label: 'East Drop Lot',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Contract 4: Old Steel Viaduct
// ---------------------------------------------------------------------------

function buildSteelViaduct(): ContractSpec {
  const b = new StructureBuilder();
  const bays = 8;
  const bayLen = 4.0;
  const startX = -16.0;
  const zRail = 2.8;
  const legHalf = 0.25;
  const chordHalf = 0.25;
  const yMid = 3.4;
  const yCapBot = 6.6;
  const yDeckBot = 7.2;
  const yDeckTop = 7.65;
  const yTopChordBot = 11.05;
  const yTopChordTop = 11.5;

  // 4 steel trestle bents at x = -12, -4, +4, +12 (24 members)
  const bentXs = [-12.0, -4.0, 4.0, 12.0];
  for (const bx of bentXs) {
    for (const sz of [-1, 1] as const) {
      const cz = sz * zRail;
      b.addBox(bx - legHalf, bx + legHalf, 0.0, yMid - 0.1, cz - legHalf, cz + legHalf, 'column', 'steel', {
        anchored: true,
        label: 'Steel Trestle Leg (Lower)',
      });
      b.addBox(bx - legHalf, bx + legHalf, yMid + 0.3, yCapBot, cz - legHalf, cz + legHalf, 'column', 'steel', {
        label: 'Steel Trestle Leg (Upper)',
      });
    }
    b.addBox(bx - legHalf, bx + legHalf, yMid - 0.1, yMid + 0.3, -zRail - legHalf, zRail + legHalf, 'beam', 'steel', {
      label: 'Steel Trestle Cross-Beam',
    });
    b.addBox(bx - legHalf, bx + legHalf, yCapBot, yDeckBot, -zRail - legHalf, zRail + legHalf, 'beam', 'steel', {
      label: 'Steel Cap Girder',
    });
  }

  // Intermediate transverse deck under-beams at non-bent stations (5 members)
  for (const bx of [-16.0, -8.0, 0.0, 8.0, 16.0]) {
    b.addBox(bx - 0.2, bx + 0.2, yCapBot, yDeckBot, -zRail + chordHalf, zRail - chordHalf, 'beam', 'steel', {
      label: 'Steel Deck Transom',
    });
  }

  // Bottom chords (16), concrete roadway deck slabs (8), top chords (16), diagonal trusses (16)
  for (let i = 0; i < bays; i++) {
    const x0 = startX + i * bayLen;
    const x1 = x0 + bayLen;
    const diagDir: 1 | -1 = i % 2 === 0 ? 1 : -1;

    for (const sz of [-1, 1] as const) {
      const cz = sz * zRail;
      b.addBox(x0, x1, yDeckBot, yDeckTop, cz - chordHalf, cz + chordHalf, 'truss', 'steel', {
        label: 'Steel Bottom Truss Chord',
      });
      b.addBox(x0, x1, yTopChordBot, yTopChordTop, cz - chordHalf, cz + chordHalf, 'truss', 'steel', {
        label: 'Steel Top Truss Chord',
      });
      b.addInscribedDiagonalXY(
        i === 0 ? x0 + 0.4 : x0 + 0.2,
        i === bays - 1 ? x1 - 0.4 : x1 - 0.2,
        yDeckTop,
        yTopChordBot,
        cz,
        0.26,
        0.13,
        diagDir,
        'truss',
        'steel',
        'Steel Diagonal Truss Brace',
      );
    }

    // Concrete deck slab flush between north and south bottom chords
    b.addBox(x0, x1, yDeckBot, yDeckTop, -zRail + chordHalf, zRail - chordHalf, 'slab', 'concreteDark', {
      label: 'Bridge Deck Slab',
    });
  }

  // Vertical steel truss posts (18) & overhead portal cross-braces (9)
  for (let i = 0; i <= bays; i++) {
    const vx = startX + i * bayLen;
    const halfW = 0.2;
    const px0 = i === 0 ? vx : i === bays ? vx - halfW * 2 : vx - halfW;
    const px1 = i === 0 ? vx + halfW * 2 : i === bays ? vx : vx + halfW;
    for (const sz of [-1, 1] as const) {
      const cz = sz * zRail;
      b.addBox(px0, px1, yDeckTop, yTopChordBot, cz - halfW, cz + halfW, 'truss', 'steel', {
        label: 'Steel Truss Vertical Post',
      });
    }
    b.addBox(px0, px1, yTopChordBot, yTopChordTop, -zRail + chordHalf, zRail - chordHalf, 'beam', 'steel', {
      label: 'Steel Overhead Cross-Brace',
    });
  }

  // Viaduct spans x in [-16.0, 16.0], z in [-3.05, 3.05], height = 11.5m.
  return {
    id: 'old-steel-viaduct',
    index: 4,
    title: 'Old Steel Viaduct',
    subtitle: 'Linear Shaped Charges',
    briefing:
      'Sever the 32m aging steel truss viaduct cleanly into its trench between two protected monumental concrete overpass piers and beside the active northern highway.',
    hint: 'Use Linear Shaped Charges (2) — C4 wastes blast on steel and risks sideways kick into the highway.',
    budget: 14000,
    parBudget: 8400,
    clearanceHeight: 5.0,
    clearanceTargetPct: 78,
    maxCollateralDollars: 0,
    siteHalfSize: 44,
    defaultChannelDelays: [0.0, 0.25, 0.6, 1.1],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 8, y: 18, z: 36 },
        target: { x: 0, y: 6, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 26, y: 4.5, z: 16 },
        target: { x: 0, y: 6.5, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 0, y: 50, z: 6 },
        target: { x: 0, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'pier-west',
        name: 'Protected West Pier',
        center: { x: -21.0, y: 6.2, z: 0 },
        halfExtents: { x: 2.0, y: 6.2, z: 4.5 },
        buildingStyle: 'pier',
        penaltyScale: 2.0,
        hasBuildingVisual: true,
      },
      {
        id: 'pier-east',
        name: 'Protected East Pier',
        center: { x: 21.0, y: 6.2, z: 0 },
        halfExtents: { x: 2.0, y: 6.2, z: 4.5 },
        buildingStyle: 'pier',
        penaltyScale: 2.0,
        hasBuildingVisual: true,
      },
      {
        id: 'highway-north',
        name: 'Active Highway',
        center: { x: 0, y: 0.25, z: -9.8 },
        halfExtents: { x: 24.0, y: 0.25, z: 2.8 },
        buildingStyle: 'road',
        penaltyScale: 1.8,
        hasBuildingVisual: false,
      },
    ],
    dropZones: [
      {
        center: { x: 0, y: 0, z: 0 },
        halfExtents: { x: 18.0, z: 5.5 },
        label: 'Viaduct Drop Trench',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Contract 5: The Glass Tower
// ---------------------------------------------------------------------------

function buildGlassTower(): ContractSpec {
  const b = new StructureBuilder();
  const floors = 8;
  const floorH = 3.2;
  const slabH = 0.32;
  const grid = [-6.0, -2.0, 2.0, 6.0];
  const cHalf = 0.3;
  const outer = 6.3;

  // Hollow central elevator core bounds (outer +/-1.8, thickness 0.42)
  const coreOut = 1.8;
  const coreIn = 1.38;

  for (let f = 0; f < floors; f++) {
    const yPrevTop = f * floorH;
    const ySlabBot = (f + 1) * floorH - slabH;
    const ySlabTop = (f + 1) * floorH;
    const anchored = f === 0;

    // 12 perimeter steel columns (skip 4 inner core nodes)
    for (let ix = 0; ix < grid.length; ix++) {
      for (let iz = 0; iz < grid.length; iz++) {
        const isPerimeter = ix === 0 || ix === 3 || iz === 0 || iz === 3;
        if (!isPerimeter) continue;
        const cx = grid[ix];
        const cz = grid[iz];
        b.addBox(cx - cHalf, cx + cHalf, yPrevTop, ySlabBot, cz - cHalf, cz + cHalf, 'column', 'steel', {
          anchored,
          label: 'Perimeter Steel Column',
        });
      }
    }

    // 4-wall hollow precast concrete core
    b.addBox(-coreOut, coreOut, yPrevTop, ySlabBot, -coreOut, -coreIn, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });
    b.addBox(-coreOut, coreOut, yPrevTop, ySlabBot, coreIn, coreOut, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });
    b.addBox(-coreOut, -coreIn, yPrevTop, ySlabBot, -coreIn, coreIn, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });
    b.addBox(coreIn, coreOut, yPrevTop, ySlabBot, -coreIn, coreIn, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });

    // 4 quadrant floor slabs so cutting the core first pulls every corner inward
    for (const [x0, x1] of [
      [-outer, 0],
      [0, outer],
    ] as const) {
      for (const [z0, z1] of [
        [-outer, 0],
        [0, outer],
      ] as const) {
        b.addBox(x0, x1, ySlabBot, ySlabTop, z0, z1, 'slab', 'concrete', {
          label: 'Concrete Floor Slab',
        });
      }
    }

    // 12 curtain-wall glass facade panels (3 bays x 4 faces)
    for (let i = 0; i < grid.length - 1; i++) {
      const p0 = grid[i] + cHalf;
      const p1 = grid[i + 1] - cHalf;
      for (const side of [-6.0, 6.0]) {
        b.addBox(p0, p1, yPrevTop, ySlabBot, side - 0.08, side + 0.08, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
        b.addBox(side - 0.08, side + 0.08, yPrevTop, ySlabBot, p0, p1, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
      }
    }
  }

  // Rooftop crown parapet (12 steel fascia segments)
  const yRoof = floors * floorH;
  for (let i = 0; i < grid.length - 1; i++) {
    const x0 = i === 0 ? -outer : grid[i];
    const x1 = i === grid.length - 2 ? outer : grid[i + 1];
    b.addBox(x0, x1, yRoof, yRoof + 0.65, -outer, -outer + 0.35, 'beam', 'steel', {
      label: 'Crown Parapet Fascia',
    });
    b.addBox(x0, x1, yRoof, yRoof + 0.65, outer - 0.35, outer, 'beam', 'steel', {
      label: 'Crown Parapet Fascia',
    });
    const z0 = i === 0 ? -outer + 0.35 : grid[i];
    const z1 = i === grid.length - 2 ? outer - 0.35 : grid[i + 1];
    b.addBox(-outer, -outer + 0.35, yRoof, yRoof + 0.65, z0, z1, 'beam', 'steel', {
      label: 'Crown Parapet Fascia',
    });
    b.addBox(outer - 0.35, outer, yRoof, yRoof + 0.65, z0, z1, 'beam', 'steel', {
      label: 'Crown Parapet Fascia',
    });
  }

  return {
    id: 'glass-tower',
    index: 5,
    title: 'The Glass Tower',
    subtitle: 'Center-Core Implosion',
    briefing:
      'Hemmed in on three sides by offices, residences, and a substation, this 8-story steel-and-glass tower must implode straight inward onto its own tight footprint.',
    hint: 'Collapse the lower central core walls first (Ch 1: 0.00s) to pull the perimeter inward, then clip the outer steel columns (Ch 2: 0.35s).',
    budget: 18000,
    parBudget: 12000,
    clearanceHeight: 5.5,
    clearanceTargetPct: 80,
    maxCollateralDollars: 0,
    siteHalfSize: 42,
    defaultChannelDelays: [0.0, 0.35, 0.75, 1.2],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 18, y: 24, z: 36 },
        target: { x: 0, y: 12, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 8, y: 5, z: 30 },
        target: { x: 0, y: 12, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 0, y: 56, z: 10 },
        target: { x: 0, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'office-west',
        name: 'West Office Block',
        center: { x: -14.0, y: 9.0, z: 0 },
        halfExtents: { x: 4.2, y: 9.0, z: 8.0 },
        buildingStyle: 'office',
        penaltyScale: 2.0,
        hasBuildingVisual: true,
      },
      {
        id: 'residential-east',
        name: 'East Apartments',
        center: { x: 14.0, y: 7.5, z: 0 },
        halfExtents: { x: 4.2, y: 7.5, z: 8.0 },
        buildingStyle: 'residential',
        penaltyScale: 2.2,
        hasBuildingVisual: true,
      },
      {
        id: 'substation-north',
        name: 'North Substation',
        center: { x: 0, y: 3.0, z: -14.2 },
        halfExtents: { x: 7.5, y: 3.0, z: 3.8 },
        buildingStyle: 'substation',
        penaltyScale: 1.8,
        hasBuildingVisual: true,
      },
    ],
    dropZones: [
      {
        center: { x: 0, y: 0, z: 0 },
        halfExtents: { x: 8.2, z: 8.2 },
        label: 'Tight Tower Footprint',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Contract 6: Silo Cluster (shared helper for Sandbox 'silos')
// ---------------------------------------------------------------------------

function populateSiloCluster(b: StructureBuilder): void {
  const centers: readonly [number, number][] = [
    [-5.0, -5.0],
    [5.0, -5.0],
    [-5.0, 5.0],
    [5.0, 5.0],
  ];
  const outerA = 2.65; // outer faces reach +/-7.65, inner gap = 4.70m
  const thick = 0.42;
  const baseH = 2.2;
  const upperTiers = 6;
  const tierH = 2.6;
  const roofBot = baseH + upperTiers * tierH; // 17.8
  const roofTop = roofBot + 0.5; // 18.3

  for (const [cx, cz] of centers) {
    // Anchored base tier
    b.addOctagonRing(cx, cz, 0.0, baseH, outerA, thick, 'silo', 'concreteDark', {
      anchored: true,
      label: 'Concrete Silo Base Ring',
    });

    // 6 upper precast concrete octagonal rings
    for (let t = 0; t < upperTiers; t++) {
      const y0 = baseH + t * tierH;
      const y1 = y0 + tierH;
      const mat: MaterialType = t % 2 === 0 ? 'concrete' : 'concreteDark';
      b.addOctagonRing(cx, cz, y0, y1, outerA, thick, 'silo', mat, {
        label: 'Precast Grain Silo Segment',
      });
    }

    // Overhanging roof deck slab resting flush on top ring
    b.addBox(cx - 2.55, cx + 2.55, roofBot, roofTop, cz - 2.55, cz + 2.55, 'slab', 'concreteDark', {
      label: 'Silo Roof Deck Cap',
    });
  }

  // Exact clear gap between adjacent cardinal silo faces is [-2.35, 2.35]
  const gapMin = -2.35;
  const gapMax = 2.35;

  // Helper to add a 4-piece steel skybridge between two silos
  const addSkybridgeX = (cz: number, yFloorBot: number, yRoofTop: number, label: string): void => {
    const slabH = 0.35;
    const hw = 0.85;
    const yFloorTop = yFloorBot + slabH;
    const yRoofBot = yRoofTop - slabH;
    b.addBox(gapMin, gapMax, yFloorBot, yFloorTop, cz - hw, cz + hw, 'skybridge', 'steel', { label });
    b.addBox(gapMin, gapMax, yRoofBot, yRoofTop, cz - hw, cz + hw, 'skybridge', 'steel', { label });
    b.addBox(gapMin, gapMax, yFloorTop, yRoofBot, cz - hw, cz - hw + 0.18, 'skybridge', 'steel', { label });
    b.addBox(gapMin, gapMax, yFloorTop, yRoofBot, cz + hw - 0.18, cz + hw, 'skybridge', 'steel', { label });
  };
  const addSkybridgeZ = (cx: number, yFloorBot: number, yRoofTop: number, label: string): void => {
    const slabH = 0.35;
    const hw = 0.85;
    const yFloorTop = yFloorBot + slabH;
    const yRoofBot = yRoofTop - slabH;
    b.addBox(cx - hw, cx + hw, yFloorBot, yFloorTop, gapMin, gapMax, 'skybridge', 'steel', { label });
    b.addBox(cx - hw, cx + hw, yRoofBot, yRoofTop, gapMin, gapMax, 'skybridge', 'steel', { label });
    b.addBox(cx - hw, cx - hw + 0.18, yFloorTop, yRoofBot, gapMin, gapMax, 'skybridge', 'steel', { label });
    b.addBox(cx + hw - 0.18, cx + hw, yFloorTop, yRoofBot, gapMin, gapMax, 'skybridge', 'steel', { label });
  };

  // High-level steel skybridge loop connecting all 4 silos (16 members)
  addSkybridgeX(-5.0, 14.8, 17.2, 'Overhead Steel Skybridge');
  addSkybridgeX(5.0, 14.8, 17.2, 'Overhead Steel Skybridge');
  addSkybridgeZ(-5.0, 14.8, 17.2, 'Overhead Steel Skybridge');
  addSkybridgeZ(5.0, 14.8, 17.2, 'Overhead Steel Skybridge');

  // Lower industrial conveyor galleries linking east/west pairs (8 members)
  addSkybridgeX(-5.0, 7.6, 9.6, 'Steel Conveyor Gallery');
  addSkybridgeX(5.0, 7.6, 9.6, 'Steel Conveyor Gallery');
}

function buildSiloCluster(): ContractSpec {
  const b = new StructureBuilder();
  populateSiloCluster(b);

  return {
    id: 'silo-cluster',
    index: 6,
    title: 'Silo Cluster',
    subtitle: 'Coupled Chain Collapse',
    briefing:
      'Four 18.3m octagonal concrete grain silos are tied together by overhead steel skybridges. Collapsing one silo tugs its neighbors—protect the western grain terminal and southern service road.',
    hint: 'Cut the linking steel skybridges with Shaped Charges first or sequence west-to-east C4 blasts on the lower silo base rings.',
    budget: 18000,
    parBudget: 12000,
    clearanceHeight: 5.0,
    clearanceTargetPct: 78,
    maxCollateralDollars: 0,
    siteHalfSize: 42,
    defaultChannelDelays: [0.0, 0.35, 0.75, 1.25],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 22, y: 24, z: 32 },
        target: { x: 0, y: 8, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 26, y: 4.5, z: 18 },
        target: { x: 0, y: 9, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 0, y: 50, z: 4 },
        target: { x: 0, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'grain-terminal-west',
        name: 'Grain Terminal',
        center: { x: -16.2, y: 4.5, z: 0 },
        halfExtents: { x: 4.2, y: 4.5, z: 9.0 },
        buildingStyle: 'warehouse',
        penaltyScale: 1.8,
        hasBuildingVisual: true,
      },
      {
        id: 'service-road-south',
        name: 'Service Road',
        center: { x: 0, y: 0.25, z: 14.5 },
        halfExtents: { x: 18.0, y: 0.25, z: 2.8 },
        buildingStyle: 'road',
        penaltyScale: 1.5,
        hasBuildingVisual: false,
      },
    ],
    dropZones: [
      {
        center: { x: 1.5, y: 0, z: 0 },
        halfExtents: { x: 11.5, z: 10.5 },
        label: 'Silo Yard Drop Zone',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Contract 7: The Leaning Crane
// ---------------------------------------------------------------------------

function buildLeaningCrane(): ContractSpec {
  const b = new StructureBuilder();
  const cx = -3.0;
  const cz = 0.0;

  // Unfinished concrete elevator shaft footing (y = 0..1.4, 4 anchored blocks)
  const fOut = 2.6;
  const fIn = 1.65;
  b.addBox(cx - fOut, cx + fOut, 0.0, 1.4, -fOut, -fIn, 'core', 'concreteDark', {
    anchored: true,
    label: 'Shaft Foundation Footing',
  });
  b.addBox(cx - fOut, cx + fOut, 0.0, 1.4, fIn, fOut, 'core', 'concreteDark', {
    anchored: true,
    label: 'Shaft Foundation Footing',
  });
  b.addBox(cx - fOut, cx - fIn, 0.0, 1.4, -fIn, fIn, 'core', 'concreteDark', {
    anchored: true,
    label: 'Shaft Foundation Footing',
  });
  b.addBox(cx + fIn, cx + fOut, 0.0, 1.4, -fIn, fIn, 'core', 'concreteDark', {
    anchored: true,
    label: 'Shaft Foundation Footing',
  });

  // 5 concrete shaft tiers with flush cap slabs (y = 1.4..18.15)
  const sOut = 2.2;
  const sIn = 1.75;
  const tierWallH = 3.0;
  const tierSlabH = 0.35;
  for (let i = 0; i < 5; i++) {
    const y0 = 1.4 + i * (tierWallH + tierSlabH);
    const y1 = y0 + tierWallH;
    const mat: MaterialType = i % 2 === 0 ? 'concrete' : 'concreteDark';
    b.addBox(cx - sOut, cx + sOut, y0, y1, -sOut, -sIn, 'core', mat, {
      label: 'Elevator Shaft Wall',
    });
    b.addBox(cx - sOut, cx + sOut, y0, y1, sIn, sOut, 'core', mat, {
      label: 'Elevator Shaft Wall',
    });
    b.addBox(cx - sOut, cx - sIn, y0, y1, -sIn, sIn, 'core', mat, {
      label: 'Elevator Shaft Wall',
    });
    b.addBox(cx + sIn, cx + sOut, y0, y1, -sIn, sIn, 'core', mat, {
      label: 'Elevator Shaft Wall',
    });
    b.addBox(cx - sOut - 0.15, cx + sOut + 0.15, y1, y1 + tierSlabH, -sOut - 0.15, sOut + 0.15, 'slab', 'concreteDark', {
      label: 'Concrete Collar Slab',
    });
  }

  // Bright yellow tower crane mast (y = 18.15..30.15, 5 lattice tiers)
  const mastBaseY = 18.15;
  const mastOff = 0.95;
  const legH = 0.14;
  const mastTierH = 2.4;
  const barH = 0.24;
  for (let i = 0; i < 5; i++) {
    const y0 = mastBaseY + i * mastTierH;
    const yBarBot = y0 + mastTierH - barH;
    const y1 = y0 + mastTierH;
    for (const sx of [-1, 1] as const) {
      for (const sz of [-1, 1] as const) {
        b.addBox(
          cx + sx * mastOff - legH,
          cx + sx * mastOff + legH,
          y0,
          yBarBot,
          cz + sz * mastOff - legH,
          cz + sz * mastOff + legH,
          'crane',
          'craneYellow',
          { label: 'Tower Crane Mast Leg' },
        );
      }
    }
    // 4 horizontal collar bars flush between/above legs
    b.addBox(cx - mastOff - legH, cx + mastOff + legH, yBarBot, y1, -mastOff - legH, -mastOff + legH, 'crane', 'craneYellow', {
      label: 'Tower Crane Mast Brace',
    });
    b.addBox(cx - mastOff - legH, cx + mastOff + legH, yBarBot, y1, mastOff - legH, mastOff + legH, 'crane', 'craneYellow', {
      label: 'Tower Crane Mast Brace',
    });
    b.addBox(cx - mastOff - legH, cx - mastOff + legH, yBarBot, y1, -mastOff + legH, mastOff - legH, 'crane', 'craneYellow', {
      label: 'Tower Crane Mast Brace',
    });
    b.addBox(cx + mastOff - legH, cx + mastOff + legH, yBarBot, y1, -mastOff + legH, mastOff - legH, 'crane', 'craneYellow', {
      label: 'Tower Crane Mast Brace',
    });
  }

  // Slewing turntable & operator cab (y = 30.15..32.65, flush face contact with jib + counter-jib!)
  const yCabBot = mastBaseY + 5 * mastTierH; // 30.15
  const yJibBot = yCabBot + 1.0; // 31.15
  const yJibTop = yJibBot + 1.5; // 32.65
  b.addBox(cx - 1.3, cx + 1.3, yCabBot, yJibBot, -1.1, 1.1, 'crane', 'steel', {
    label: 'Slewing Turntable Unit',
  });
  b.addBox(cx - 1.3, cx + 1.3, yJibBot, yJibTop, -0.85, 0.85, 'crane', 'craneYellow', {
    label: 'Turntable Jib Saddle Hub',
  });
  b.addBox(cx - 0.5, cx + 0.9, yCabBot, yJibBot + 0.6, 1.1, 2.25, 'crane', 'craneYellow', {
    label: 'Crane Operator Cab',
  });

  // Tower apex (cathead) flush atop saddle hub (y = 32.65..35.25)
  b.addBox(cx - 0.8, cx - 0.45, yJibTop, yJibTop + 2.2, -0.35, 0.35, 'crane', 'craneYellow', {
    label: 'Crane Apex Frame',
  });
  b.addBox(cx + 0.45, cx + 0.8, yJibTop, yJibTop + 2.2, -0.35, 0.35, 'crane', 'craneYellow', {
    label: 'Crane Apex Frame',
  });
  b.addBox(cx - 0.9, cx + 0.9, yJibTop + 2.2, yJibTop + 2.6, -0.45, 0.45, 'crane', 'craneYellow', {
    label: 'Crane Apex Cap',
  });

  // Main horizontal jib pointing +X (x = -1.7..12.1, 3 stiff bays x 4.6m)
  const jibStartX = cx + 1.3; // -1.7
  const jibBays = 3;
  const jibBayLen = 4.6;
  const jibZ = 0.58;
  const jibChord = 0.14;
  for (let i = 0; i < jibBays; i++) {
    const x0 = jibStartX + i * jibBayLen;
    const x1 = x0 + jibBayLen;
    for (const sz of [-1, 1] as const) {
      const czBar = sz * jibZ;
      b.addBox(x0, x1, yJibBot, yJibBot + jibChord * 2, czBar - jibChord, czBar + jibChord, 'crane', 'craneYellow', {
        label: 'Crane Jib Bottom Chord',
      });
      b.addBox(x0, x1, yJibTop - jibChord * 2, yJibTop, czBar - jibChord, czBar + jibChord, 'crane', 'craneYellow', {
        label: 'Crane Jib Top Chord',
      });
    }
  }
  for (let i = 0; i <= jibBays; i++) {
    const vx = jibStartX + i * jibBayLen;
    const px0 = i === 0 ? vx : i === jibBays ? vx - 0.24 : vx - 0.12;
    const px1 = i === 0 ? vx + 0.24 : i === jibBays ? vx : vx + 0.12;
    for (const sz of [-1, 1] as const) {
      const czBar = sz * jibZ;
      b.addBox(
        px0,
        px1,
        yJibBot + jibChord * 2,
        yJibTop - jibChord * 2,
        czBar - 0.12,
        czBar + 0.12,
        'crane',
        'craneYellow',
        { label: 'Crane Jib Vertical Strut' },
      );
    }
    b.addBox(
      px0,
      px1,
      yJibTop - jibChord * 2,
      yJibTop,
      -jibZ + jibChord,
      jibZ - jibChord,
      'crane',
      'craneYellow',
      { label: 'Crane Jib Cross-Tie' },
    );
  }

  // Diagonal steel forestay & backstay pendant bars from Crane Apex to Jib & Counter-Jib
  b.addInscribedDiagonalXY(
    cx + 0.9,
    jibStartX + 2 * jibBayLen,
    yJibTop,
    yJibTop + 2.55,
    0,
    0.16,
    0.12,
    -1,
    'crane',
    'steel',
    'Crane Forestay Pendant',
  );
  b.addInscribedDiagonalXY(
    cx - 1.3 - 5.5,
    cx - 0.9,
    yJibBot + 1.2,
    yJibTop + 2.55,
    0,
    0.16,
    0.12,
    1,
    'crane',
    'steel',
    'Crane Backstay Pendant',
  );

  // Counter-jib pointing -X (x = -10.3..-4.3, 2 bays x 3.0m)
  const cjEndX = cx - 1.3; // -4.3
  const cjStartX = cjEndX - 6.0; // -10.3
  const cjZ = 0.68;
  for (let i = 0; i < 2; i++) {
    const x0 = cjStartX + i * 3.0;
    const x1 = x0 + 3.0;
    for (const sz of [-1, 1] as const) {
      const czBar = sz * cjZ;
      b.addBox(x0, x1, yJibBot, yJibBot + 0.28, czBar - 0.14, czBar + 0.14, 'crane', 'craneYellow', {
        label: 'Counter-Jib Bottom Chord',
      });
      b.addBox(x0, x1, yJibBot + 0.92, yJibBot + 1.2, czBar - 0.14, czBar + 0.14, 'crane', 'craneYellow', {
        label: 'Counter-Jib Top Chord',
      });
    }
  }
  for (const vx of [cjStartX + 0.12, cjStartX + 3.0]) {
    for (const sz of [-1, 1] as const) {
      b.addBox(vx - 0.12, vx + 0.12, yJibBot + 0.28, yJibBot + 0.92, sz * cjZ - 0.12, sz * cjZ + 0.12, 'crane', 'craneYellow', {
        label: 'Counter-Jib Post',
      });
    }
  }
  b.addBox(cjStartX, cjStartX + 0.28, yJibBot + 0.28, yJibBot + 0.92, -cjZ + 0.14, cjZ - 0.14, 'crane', 'craneYellow', {
    label: 'Counter-Jib End Tie',
  });
  b.addBox(cjStartX + 0.28, cjStartX + 2.4, yJibBot + 0.28, yJibBot + 0.48, -cjZ + 0.14, cjZ - 0.14, 'crane', 'steel', {
    label: 'Counterweight Support Tray',
  });

  // 3 stacked concrete counterweight blocks on the counter-jib rear deck
  for (let i = 0; i < 3; i++) {
    const y0 = yJibBot + 1.2 + i * 0.7;
    b.addBox(cjStartX + 0.25, cjStartX + 2.35, y0, y0 + 0.7, -0.95, 0.95, 'counterweight', 'concreteDark', {
      label: 'Concrete Counterweight Block',
    });
  }

  // Forward trolley + hoist cable + suspended load block to bias lean down the drop alley
  b.addBox(6.8, 8.0, yJibBot - 0.42, yJibBot, -0.5, 0.5, 'crane', 'steel', {
    label: 'Crane Hoist Trolley',
  });
  b.addBox(7.3, 7.5, yJibBot - 4.42, yJibBot - 0.42, -0.1, 0.1, 'crane', 'steel', {
    label: 'Hoist Drop Line',
  });
  b.addBox(6.8, 8.0, yJibBot - 5.42, yJibBot - 4.42, -0.6, 0.6, 'counterweight', 'concreteDark', {
    label: 'Suspended Concrete Ballast',
  });

  return {
    id: 'leaning-crane',
    index: 7,
    title: 'The Leaning Crane',
    subtitle: 'Precarious Narrow Alley',
    briefing:
      'A condemned bright-yellow tower crane sits 34m high atop an unfinished elevator core inside a tight urban canyon. Drop the shaft and jib straight east down the alley.',
    hint: 'Hit the east shaft base wall with C4 and clip the yellow mast collar with a Shaped Charge to thread the jib neatly between the flanking towers.',
    budget: 14000,
    parBudget: 8200,
    clearanceHeight: 6.0,
    clearanceTargetPct: 78,
    maxCollateralDollars: 0,
    siteHalfSize: 44,
    defaultChannelDelays: [0.0, 0.3, 0.65, 1.1],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 20, y: 28, z: 36 },
        target: { x: 1, y: 16, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 26, y: 6, z: 16 },
        target: { x: -1, y: 18, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 2, y: 58, z: 6 },
        target: { x: 2, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'office-west',
        name: 'West Office Tower',
        center: { x: -17.5, y: 8.0, z: 0 },
        halfExtents: { x: 4.0, y: 8.0, z: 7.5 },
        buildingStyle: 'office',
        penaltyScale: 2.2,
        hasBuildingVisual: true,
      },
      {
        id: 'residential-north',
        name: 'North Apartments',
        center: { x: 2.0, y: 6.5, z: -9.2 },
        halfExtents: { x: 10.5, y: 6.5, z: 3.2 },
        buildingStyle: 'residential',
        penaltyScale: 2.4,
        hasBuildingVisual: true,
      },
      {
        id: 'office-south',
        name: 'South Commercial Block',
        center: { x: 2.0, y: 6.0, z: 9.2 },
        halfExtents: { x: 10.5, y: 6.0, z: 3.2 },
        buildingStyle: 'office',
        penaltyScale: 2.2,
        hasBuildingVisual: true,
      },
    ],
    dropZones: [
      {
        center: { x: 8.5, y: 0, z: 0 },
        halfExtents: { x: 14.5, z: 4.5 },
        label: 'Narrow Drop Alley',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Contract 8: Grand Central Complex
// ---------------------------------------------------------------------------

function buildGrandCentralComplex(): ContractSpec {
  const b = new StructureBuilder();
  const floors = 10;
  const floorH = 3.0;
  const slabH = 0.3;
  const halfSize = 3.8; // tower footprint 7.6m x 7.6m
  const cHalf = 0.45; // 0.9m corner columns
  const cOff = halfSize - cHalf; // 3.35m
  const coreOut = 1.5;
  const coreIn = 1.1;

  const towerDefs = [
    { cx: -8.5, name: 'West', innerDir: 1 as const },
    { cx: 8.5, name: 'East', innerDir: -1 as const },
  ];

  for (const tower of towerDefs) {
    const cx = tower.cx;
    for (let f = 0; f < floors; f++) {
      const yPrevTop = f * floorH;
      const ySlabBot = (f + 1) * floorH - slabH;
      const ySlabTop = (f + 1) * floorH;
      const anchored = f === 0;
      const colMat: MaterialType = f < 5 ? 'concrete' : 'steel';

      // 4 stout corner columns
      for (const sx of [-1, 1] as const) {
        for (const sz of [-1, 1] as const) {
          b.addBox(
            cx + sx * cOff - cHalf,
            cx + sx * cOff + cHalf,
            yPrevTop,
            ySlabBot,
            sz * cOff - cHalf,
            sz * cOff + cHalf,
            'column',
            colMat,
            {
              anchored,
              label: colMat === 'concrete' ? 'Reinforced Concrete Column' : 'High-Rise Steel Column',
            },
          );
        }
      }

      // 4-wall hollow central elevator core
      b.addBox(cx - coreOut, cx + coreOut, yPrevTop, ySlabBot, -coreOut, -coreIn, 'core', 'concreteDark', {
        anchored,
        label: `${tower.name} Tower Core Wall`,
      });
      b.addBox(cx - coreOut, cx + coreOut, yPrevTop, ySlabBot, coreIn, coreOut, 'core', 'concreteDark', {
        anchored,
        label: `${tower.name} Tower Core Wall`,
      });
      b.addBox(cx - coreOut, cx - coreIn, yPrevTop, ySlabBot, -coreIn, coreIn, 'core', 'concreteDark', {
        anchored,
        label: `${tower.name} Tower Core Wall`,
      });
      b.addBox(cx + coreIn, cx + coreOut, yPrevTop, ySlabBot, -coreIn, coreIn, 'core', 'concreteDark', {
        anchored,
        label: `${tower.name} Tower Core Wall`,
      });

      // 2 floor slabs split along X so both towers pull inward on core failure
      b.addBox(cx - halfSize, cx, ySlabBot, ySlabTop, -halfSize, halfSize, 'slab', 'concrete', {
        label: `${tower.name} Tower Floor Slab`,
      });
      b.addBox(cx, cx + halfSize, ySlabBot, ySlabTop, -halfSize, halfSize, 'slab', 'concrete', {
        label: `${tower.name} Tower Floor Slab`,
      });

      // Curtain-wall glass panels (skip inner skybridge portal faces on floors 5 & 6)
      const isBridgeFloor = f === 5 || f === 6;
      const span = cOff - cHalf; // 2.90m
      b.addBox(cx - span, cx + span, yPrevTop, ySlabBot, -cOff - 0.08, -cOff + 0.08, 'facade', 'glass', {
        label: 'Curtain-Wall Glass Panel',
      });
      b.addBox(cx - span, cx + span, yPrevTop, ySlabBot, cOff - 0.08, cOff + 0.08, 'facade', 'glass', {
        label: 'Curtain-Wall Glass Panel',
      });
      if (!(isBridgeFloor && tower.innerDir === -1)) {
        b.addBox(cx - cOff - 0.08, cx - cOff + 0.08, yPrevTop, ySlabBot, -span, span, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
      }
      if (!(isBridgeFloor && tower.innerDir === 1)) {
        b.addBox(cx + cOff - 0.08, cx + cOff + 0.08, yPrevTop, ySlabBot, -span, span, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
      }
    }

    // Rooftop crown parapet (4 steel beams) & mechanical penthouse (4 walls)
    const yRoof = floors * floorH;
    b.addBox(cx - halfSize, cx + halfSize, yRoof, yRoof + 0.8, -halfSize, -halfSize + 0.35, 'beam', 'steel', {
      label: 'Tower Crown Fascia',
    });
    b.addBox(cx - halfSize, cx + halfSize, yRoof, yRoof + 0.8, halfSize - 0.35, halfSize, 'beam', 'steel', {
      label: 'Tower Crown Fascia',
    });
    b.addBox(cx - halfSize, cx - halfSize + 0.35, yRoof, yRoof + 0.8, -halfSize + 0.35, halfSize - 0.35, 'beam', 'steel', {
      label: 'Tower Crown Fascia',
    });
    b.addBox(cx + halfSize - 0.35, cx + halfSize, yRoof, yRoof + 0.8, -halfSize + 0.35, halfSize - 0.35, 'beam', 'steel', {
      label: 'Tower Crown Fascia',
    });
    b.addBox(cx - 1.6, cx + 1.6, yRoof, yRoof + 2.0, -1.6, -1.25, 'wall', 'concreteDark', {
      label: 'Rooftop Mechanical Penthouse',
    });
    b.addBox(cx - 1.6, cx + 1.6, yRoof, yRoof + 2.0, 1.25, 1.6, 'wall', 'concreteDark', {
      label: 'Rooftop Mechanical Penthouse',
    });
    b.addBox(cx - 1.6, cx - 1.25, yRoof, yRoof + 2.0, -1.25, 1.25, 'wall', 'concreteDark', {
      label: 'Rooftop Mechanical Penthouse',
    });
    b.addBox(cx + 1.25, cx + 1.6, yRoof, yRoof + 2.0, -1.25, 1.25, 'wall', 'concreteDark', {
      label: 'Rooftop Mechanical Penthouse',
    });
  }

  // High-altitude steel skybridge spanning exact gap x = [-4.7, 4.7] across floors 6-7 (y = 14.7..21.0)
  const bxMin = -4.7;
  const bxMax = 4.7;
  const deckLevels: readonly [number, number][] = [
    [14.7, 15.0],
    [17.7, 18.0],
    [20.7, 21.0],
  ];
  for (const [y0, y1] of deckLevels) {
    // 2 steel deck plates split at x = 0
    b.addBox(bxMin, 0.0, y0, y1, -2.3, 2.3, 'skybridge', 'steel', {
      label: 'Skybridge Steel Deck Plate',
    });
    b.addBox(0.0, bxMax, y0, y1, -2.3, 2.3, 'skybridge', 'steel', {
      label: 'Skybridge Steel Deck Plate',
    });
    // 4 steel edge girders along north/south faces
    for (const [x0, x1] of [
      [bxMin, 0.0],
      [0.0, bxMax],
    ] as const) {
      b.addBox(x0, x1, y0, y1, -2.6, -2.3, 'skybridge', 'steel', {
        label: 'Steel Skybridge Girder',
      });
      b.addBox(x0, x1, y0, y1, 2.3, 2.6, 'skybridge', 'steel', {
        label: 'Steel Skybridge Girder',
      });
    }
  }
  for (const [y0, y1] of [
    [15.0, 17.7],
    [18.0, 20.7],
  ] as const) {
    // Center vertical steel posts + glass skybridge windows
    for (const sz of [-1, 1] as const) {
      const zMid = sz * 2.45;
      b.addBox(-0.18, 0.18, y0, y1, zMid - 0.15, zMid + 0.15, 'skybridge', 'steel', {
        label: 'Skybridge Steel Post',
      });
      b.addBox(bxMin, -0.18, y0, y1, zMid - 0.08, zMid + 0.08, 'facade', 'glass', {
        label: 'Skybridge Glass Panel',
      });
      b.addBox(0.18, bxMax, y0, y1, zMid - 0.08, zMid + 0.08, 'facade', 'glass', {
        label: 'Skybridge Glass Panel',
      });
    }
  }

  return {
    id: 'grand-central-complex',
    index: 8,
    title: 'Grand Central Complex',
    subtitle: 'Dual-Tower Skybridge Implosion',
    briefing:
      'Your capstone contract: bring down the twin 10-story towers and their 21m-high steel skybridge strictly inside the central corridor with zero collateral and a tight budget.',
    hint: 'Sever the steel skybridge girders with Shaped Charges on Ch 1 (0.00s), then drop both central elevator cores on Ch 2 (0.35s) followed by outer columns on Ch 3 (0.80s).',
    budget: 24000,
    parBudget: 16800,
    clearanceHeight: 6.5,
    clearanceTargetPct: 78,
    maxCollateralDollars: 0,
    siteHalfSize: 48,
    defaultChannelDelays: [0.0, 0.35, 0.8, 1.35],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: 18, y: 28, z: 46 },
        target: { x: 0, y: 14, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: 0, y: 6, z: 36 },
        target: { x: 0, y: 15, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 0, y: 64, z: 10 },
        target: { x: 0, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [
      {
        id: 'office-west',
        name: 'West Plaza Tower',
        center: { x: -19.2, y: 11.0, z: 0 },
        halfExtents: { x: 4.0, y: 11.0, z: 8.5 },
        buildingStyle: 'office',
        penaltyScale: 2.5,
        hasBuildingVisual: true,
      },
      {
        id: 'residential-east',
        name: 'East Residences',
        center: { x: 19.2, y: 10.5, z: 0 },
        halfExtents: { x: 4.0, y: 10.5, z: 8.5 },
        buildingStyle: 'residential',
        penaltyScale: 2.5,
        hasBuildingVisual: true,
      },
    ],
    dropZones: [
      {
        center: { x: 0, y: 0, z: 0 },
        halfExtents: { x: 14.0, z: 7.5 },
        label: 'Complex Footprint',
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Sandbox Preset Generators
// ---------------------------------------------------------------------------

function buildSandboxTower(b: StructureBuilder): void {
  const floors = 10;
  const floorH = 3.1;
  const slabH = 0.32;
  const outer = 6.2;
  const cHalf = 0.34;
  const cOff = outer - cHalf;
  const coreOut = 1.8;
  const coreIn = 1.38;

  for (let f = 0; f < floors; f++) {
    const yPrevTop = f * floorH;
    const ySlabBot = (f + 1) * floorH - slabH;
    const ySlabTop = (f + 1) * floorH;
    const anchored = f === 0;
    const colMat: MaterialType = f < 4 ? 'concrete' : 'steel';

    for (const sx of [-1, 1] as const) {
      for (const sz of [-1, 1] as const) {
        b.addBox(
          sx * cOff - cHalf,
          sx * cOff + cHalf,
          yPrevTop,
          ySlabBot,
          sz * cOff - cHalf,
          sz * cOff + cHalf,
          'column',
          colMat,
          { anchored, label: colMat === 'concrete' ? 'Reinforced Concrete Column' : 'Structural Steel Column' },
        );
      }
    }

    // 4-wall hollow concrete elevator core
    b.addBox(-coreOut, coreOut, yPrevTop, ySlabBot, -coreOut, -coreIn, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });
    b.addBox(-coreOut, coreOut, yPrevTop, ySlabBot, coreIn, coreOut, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });
    b.addBox(-coreOut, -coreIn, yPrevTop, ySlabBot, -coreIn, coreIn, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });
    b.addBox(coreIn, coreOut, yPrevTop, ySlabBot, -coreIn, coreIn, 'core', 'concreteDark', {
      anchored,
      label: 'Central Core Shear Wall',
    });

    // 4 quadrant floor slabs
    for (const [x0, x1] of [
      [-outer, 0],
      [0, outer],
    ] as const) {
      for (const [z0, z1] of [
        [-outer, 0],
        [0, outer],
      ] as const) {
        b.addBox(x0, x1, ySlabBot, ySlabTop, z0, z1, 'slab', 'concrete', {
          label: 'Concrete Floor Slab',
        });
      }
    }

    // 4 wide curtain-wall glass facade panels
    const span = cOff - cHalf;
    for (const side of [-cOff, cOff]) {
      b.addBox(-span, span, yPrevTop, ySlabBot, side - 0.08, side + 0.08, 'facade', 'glass', {
        label: 'Curtain-Wall Glass Panel',
      });
      b.addBox(side - 0.08, side + 0.08, yPrevTop, ySlabBot, -span, span, 'facade', 'glass', {
        label: 'Curtain-Wall Glass Panel',
      });
    }
  }

  // Crown fascia
  const yRoof = floors * floorH;
  b.addBox(-outer, outer, yRoof, yRoof + 0.75, -outer, -outer + 0.35, 'beam', 'steel', { label: 'Crown Parapet' });
  b.addBox(-outer, outer, yRoof, yRoof + 0.75, outer - 0.35, outer, 'beam', 'steel', { label: 'Crown Parapet' });
  b.addBox(-outer, -outer + 0.35, yRoof, yRoof + 0.75, -outer + 0.35, outer - 0.35, 'beam', 'steel', {
    label: 'Crown Parapet',
  });
  b.addBox(outer - 0.35, outer, yRoof, yRoof + 0.75, -outer + 0.35, outer - 0.35, 'beam', 'steel', {
    label: 'Crown Parapet',
  });
}

function buildSandboxBridge(b: StructureBuilder): void {
  const bays = 12;
  const bayLen = 4.0;
  const startX = -24.0;
  const zRail = 2.9;
  const legHalf = 0.25;
  const chordHalf = 0.25;
  const yMid = 3.5;
  const yCapBot = 6.8;
  const yDeckBot = 7.4;
  const yDeckTop = 7.85;
  const yTopChordBot = 11.25;
  const yTopChordTop = 11.7;

  // 5 steel trestle bents (30 members)
  for (const bx of [-20.0, -10.0, 0.0, 10.0, 20.0]) {
    for (const sz of [-1, 1] as const) {
      const cz = sz * zRail;
      b.addBox(bx - legHalf, bx + legHalf, 0.0, yMid - 0.1, cz - legHalf, cz + legHalf, 'column', 'steel', {
        anchored: true,
        label: 'Steel Bridge Pier Column',
      });
      b.addBox(bx - legHalf, bx + legHalf, yMid + 0.3, yCapBot, cz - legHalf, cz + legHalf, 'column', 'steel', {
        label: 'Steel Bridge Pier Column',
      });
    }
    b.addBox(bx - legHalf, bx + legHalf, yMid - 0.1, yMid + 0.3, -zRail - legHalf, zRail + legHalf, 'beam', 'steel', {
      label: 'Steel Cross-Beam',
    });
    b.addBox(bx - legHalf, bx + legHalf, yCapBot, yDeckBot, -zRail - legHalf, zRail + legHalf, 'beam', 'steel', {
      label: 'Steel Cap Girder',
    });
  }

  for (let i = 0; i < bays; i++) {
    const x0 = startX + i * bayLen;
    const x1 = x0 + bayLen;
    const diagDir: 1 | -1 = i % 2 === 0 ? 1 : -1;

    for (const sz of [-1, 1] as const) {
      const cz = sz * zRail;
      b.addBox(x0, x1, yDeckBot, yDeckTop, cz - chordHalf, cz + chordHalf, 'truss', 'steel', {
        label: 'Steel Bottom Truss Chord',
      });
      b.addBox(x0, x1, yTopChordBot, yTopChordTop, cz - chordHalf, cz + chordHalf, 'truss', 'steel', {
        label: 'Steel Top Truss Chord',
      });
      b.addInscribedDiagonalXY(
        i === 0 ? x0 + 0.4 : x0 + 0.2,
        i === bays - 1 ? x1 - 0.4 : x1 - 0.2,
        yDeckTop,
        yTopChordBot,
        cz,
        0.26,
        0.13,
        diagDir,
        'truss',
        'steel',
        'Steel Diagonal Truss Brace',
      );
    }

    b.addBox(x0, x1, yDeckBot, yDeckTop, -zRail + chordHalf, zRail - chordHalf, 'slab', 'concreteDark', {
      label: 'Bridge Deck Slab',
    });
  }

  for (let i = 0; i <= bays; i++) {
    const vx = startX + i * bayLen;
    const halfW = 0.2;
    const px0 = i === 0 ? vx : i === bays ? vx - halfW * 2 : vx - halfW;
    const px1 = i === 0 ? vx + halfW * 2 : i === bays ? vx : vx + halfW;
    for (const sz of [-1, 1] as const) {
      const cz = sz * zRail;
      b.addBox(px0, px1, yDeckTop, yTopChordBot, cz - halfW, cz + halfW, 'truss', 'steel', {
        label: 'Steel Truss Vertical Post',
      });
    }
    b.addBox(px0, px1, yTopChordBot, yTopChordTop, -zRail + chordHalf, zRail - chordHalf, 'beam', 'steel', {
      label: 'Steel Overhead Cross-Brace',
    });
  }
}

function buildSandboxCustom(b: StructureBuilder, config: SandboxConfig): void {
  const baysX = clampInt(config.gridWidth, 2, 6);
  const baysZ = clampInt(config.gridDepth, 2, 6);
  const floors = clampInt(config.floors, 2, 12);

  const baySize = 4.0;
  const floorH = 3.2;
  const slabH = 0.32;
  const cHalf = 0.3;

  const xs: number[] = [];
  for (let ix = 0; ix <= baysX; ix++) xs.push((ix - baysX / 2) * baySize);
  const zs: number[] = [];
  for (let iz = 0; iz <= baysZ; iz++) zs.push((iz - baysZ / 2) * baySize);

  const minX = xs[0] - cHalf;
  const maxX = xs[baysX] + cHalf;
  const minZ = zs[0] - cHalf;
  const maxZ = zs[baysZ] + cHalf;

  const fullColsPerFloor = (baysX + 1) * (baysZ + 1);
  const perimColsPerFloor = 2 * (baysX + baysZ);
  const useFullGrid = fullColsPerFloor * floors <= 260;

  // Estimate exact member counts upfront so total always stays cleanly <= MAX_SANDBOX_MEMBERS
  const colsTotal = (useFullGrid ? fullColsPerFloor : perimColsPerFloor) * floors;
  const canAddCoreWalls = !useFullGrid && MAX_SANDBOX_MEMBERS - colsTotal >= floors * 7 + 12;
  const coreTotal = canAddCoreWalls ? floors * 2 : 0;
  const remainingAfterCore = MAX_SANDBOX_MEMBERS - colsTotal - coreTotal;
  const canSplitSlabs = remainingAfterCore >= floors * 4 + 16;
  const slabsTotal = (canSplitSlabs ? 4 : 1) * floors;
  const remainingForGlass = remainingAfterCore - slabsTotal;
  const canUsePerBayGlass = remainingForGlass >= floors * perimColsPerFloor + 4;
  const canUseGlassBands = !canUsePerBayGlass && remainingForGlass >= floors * 4;
  const glassTotal = canUsePerBayGlass ? floors * perimColsPerFloor : canUseGlassBands ? floors * 4 : 0;
  const canAddCrown = colsTotal + coreTotal + slabsTotal + glassTotal + 4 <= MAX_SANDBOX_MEMBERS;

  for (let f = 0; f < floors; f++) {
    const yPrevTop = f * floorH;
    const ySlabBot = (f + 1) * floorH - slabH;
    const ySlabTop = (f + 1) * floorH;
    const anchored = f === 0;
    const colMat: MaterialType = f < Math.ceil(floors / 2) ? 'concrete' : 'steel';

    for (let ix = 0; ix <= baysX; ix++) {
      for (let iz = 0; iz <= baysZ; iz++) {
        const isPerim = ix === 0 || ix === baysX || iz === 0 || iz === baysZ;
        if (!useFullGrid && !isPerim) continue;
        const cx = xs[ix];
        const cz = zs[iz];
        b.addBox(cx - cHalf, cx + cHalf, yPrevTop, ySlabBot, cz - cHalf, cz + cHalf, 'column', colMat, {
          anchored,
          label: colMat === 'concrete' ? 'Reinforced Concrete Column' : 'Structural Steel Column',
        });
      }
    }

    // Optional central core walls on large perimeter-only custom grids
    if (canAddCoreWalls) {
      b.addBox(-1.6, 1.6, yPrevTop, ySlabBot, -1.6, -1.2, 'core', 'concreteDark', {
        anchored,
        label: 'Central Core Shear Wall',
      });
      b.addBox(-1.6, 1.6, yPrevTop, ySlabBot, 1.2, 1.6, 'core', 'concreteDark', {
        anchored,
        label: 'Central Core Shear Wall',
      });
    }

    // Floor slabs (split into quadrants when budget permits, otherwise single full slab)
    if (canSplitSlabs) {
      for (const [x0, x1] of [
        [minX, 0],
        [0, maxX],
      ] as const) {
        for (const [z0, z1] of [
          [minZ, 0],
          [0, maxZ],
        ] as const) {
          b.addBox(x0, x1, ySlabBot, ySlabTop, z0, z1, 'slab', 'concrete', {
            label: 'Concrete Floor Slab',
          });
        }
      }
    } else {
      b.addBox(minX, maxX, ySlabBot, ySlabTop, minZ, maxZ, 'slab', 'concrete', {
        label: 'Concrete Floor Slab',
      });
    }

    // Perimeter glass curtain walls
    if (canUsePerBayGlass) {
      for (let ix = 0; ix < baysX; ix++) {
        const x0 = xs[ix] + cHalf;
        const x1 = xs[ix + 1] - cHalf;
        b.addBox(x0, x1, yPrevTop, ySlabBot, zs[0] - 0.08, zs[0] + 0.08, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
        b.addBox(x0, x1, yPrevTop, ySlabBot, zs[baysZ] - 0.08, zs[baysZ] + 0.08, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
      }
      for (let iz = 0; iz < baysZ; iz++) {
        const z0 = zs[iz] + cHalf;
        const z1 = zs[iz + 1] - cHalf;
        b.addBox(xs[0] - 0.08, xs[0] + 0.08, yPrevTop, ySlabBot, z0, z1, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
        b.addBox(xs[baysX] - 0.08, xs[baysX] + 0.08, yPrevTop, ySlabBot, z0, z1, 'facade', 'glass', {
          label: 'Curtain-Wall Glass Panel',
        });
      }
    } else if (canUseGlassBands) {
      // Wide continuous glazing strips tucked inside the perimeter column faces
      b.addBox(xs[0] + cHalf, xs[baysX] - cHalf, yPrevTop, ySlabBot, zs[0] - 0.08, zs[0] + 0.08, 'facade', 'glass', {
        label: 'Curtain-Wall Glass Band',
      });
      b.addBox(
        xs[0] + cHalf,
        xs[baysX] - cHalf,
        yPrevTop,
        ySlabBot,
        zs[baysZ] - 0.08,
        zs[baysZ] + 0.08,
        'facade',
        'glass',
        { label: 'Curtain-Wall Glass Band' },
      );
      b.addBox(xs[0] - 0.08, xs[0] + 0.08, yPrevTop, ySlabBot, zs[0] + cHalf, zs[baysZ] - cHalf, 'facade', 'glass', {
        label: 'Curtain-Wall Glass Band',
      });
      b.addBox(
        xs[baysX] - 0.08,
        xs[baysX] + 0.08,
        yPrevTop,
        ySlabBot,
        zs[0] + cHalf,
        zs[baysZ] - cHalf,
        'facade',
        'glass',
        { label: 'Curtain-Wall Glass Band' },
      );
    }
  }

  // Rooftop crown fascia if under cap
  if (canAddCrown) {
    const yRoof = floors * floorH;
    b.addBox(minX, maxX, yRoof, yRoof + 0.65, minZ, minZ + 0.35, 'beam', 'steel', { label: 'Crown Parapet' });
    b.addBox(minX, maxX, yRoof, yRoof + 0.65, maxZ - 0.35, maxZ, 'beam', 'steel', { label: 'Crown Parapet' });
    b.addBox(minX, minX + 0.35, yRoof, yRoof + 0.65, minZ + 0.35, maxZ - 0.35, 'beam', 'steel', {
      label: 'Crown Parapet',
    });
    b.addBox(maxX - 0.35, maxX, yRoof, yRoof + 0.65, minZ + 0.35, maxZ - 0.35, 'beam', 'steel', {
      label: 'Crown Parapet',
    });
  }
}

export function getAllContracts(): ContractSpec[] {
  return [
    buildBrickChimney(),
    buildTwinPillarsWarehouse(),
    buildCantileverAnnex(),
    buildSteelViaduct(),
    buildGlassTower(),
    buildSiloCluster(),
    buildLeaningCrane(),
    buildGrandCentralComplex(),
  ];
}

export function generateSandboxContract(config: SandboxConfig): ContractSpec {
  const b = new StructureBuilder();
  let title = 'Sandbox: High-Rise Tower';
  let subtitle = '10-Story Steel & Glass Frame';
  let targetY = 14;
  let camDist = 42;
  let dropHalf = { x: 14, z: 14 };
  let siteHalfSize = 48;

  switch (config.preset) {
    case 'tower':
      buildSandboxTower(b);
      title = 'Sandbox: High-Rise Tower';
      subtitle = '10-Story Steel & Glass Frame';
      targetY = 14;
      camDist = 42;
      dropHalf = { x: 12, z: 12 };
      break;
    case 'bridge':
      buildSandboxBridge(b);
      title = 'Sandbox: Truss Viaduct';
      subtitle = '48m Steel Span Bridge';
      targetY = 6;
      camDist = 46;
      dropHalf = { x: 26, z: 8 };
      siteHalfSize = 54;
      break;
    case 'silos':
      populateSiloCluster(b);
      title = 'Sandbox: Silo Yard';
      subtitle = '4-Silo Industrial Cluster';
      targetY = 9;
      camDist = 38;
      dropHalf = { x: 13, z: 13 };
      break;
    case 'custom': {
      const w = clampInt(config.gridWidth, 2, 6);
      const d = clampInt(config.gridDepth, 2, 6);
      const f = clampInt(config.floors, 2, 12);
      buildSandboxCustom(b, config);
      title = `Sandbox: ${w}×${d} Frame`;
      subtitle = `${f}-Story Parametric Structure`;
      targetY = Math.max(6, f * 1.45);
      camDist = Math.max(30, Math.max(w, d) * 6.5 + f * 1.8);
      dropHalf = { x: w * 2.6 + 4, z: d * 2.6 + 4 };
      siteHalfSize = Math.max(46, Math.max(w, d) * 5 + 22);
      break;
    }
  }

  return {
    id: `sandbox-${config.preset}`,
    index: 0,
    title,
    subtitle,
    briefing:
      'Free Sandbox mode: unlimited explosives, adjustable gravity, zero collateral restrictions. Experiment freely with implosion timings and slow-motion collapses.',
    hint: 'Use unlimited charges across all 4 channels and press R at any time to restore the structure with your charges intact.',
    isSandbox: true,
    budget: 999999,
    parBudget: 999999,
    clearanceHeight: 5.0,
    clearanceTargetPct: 75,
    maxCollateralDollars: 999999,
    siteHalfSize,
    defaultChannelDelays: [0.0, 0.35, 0.75, 1.2],
    cameraPresets: [
      {
        name: 'Overview',
        position: { x: camDist * 0.55, y: targetY * 1.35 + 10, z: camDist * 0.85 },
        target: { x: 0, y: targetY, z: 0 },
      },
      {
        name: 'Witness Cam',
        position: { x: camDist * 0.65, y: 4.5, z: camDist * 0.45 },
        target: { x: 0, y: targetY, z: 0 },
      },
      {
        name: 'Top-Down',
        position: { x: 0, y: camDist * 1.25 + 12, z: 8 },
        target: { x: 0, y: 0, z: 0 },
      },
    ],
    members: b.members,
    exclusionZones: [],
    dropZones: [
      {
        center: { x: 0, y: 0, z: 0 },
        halfExtents: dropHalf,
        label: 'Sandbox Test Pad',
      },
    ],
  };
}
