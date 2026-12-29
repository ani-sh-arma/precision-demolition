import * as THREE from 'three';
import './ui/styles.css';

import {
  CHARGE_CATALOG,
  IDENTITY_QUAT,
  type ChargeChannel,
  type ChargeType,
  type ContractSpec,
  type HoverInfo,
  type PlacedCharge,
  type Quat,
  type SandboxConfig,
  type SimulationPhase,
  type Vec3,
} from './types';
import { generateSandboxContract, getAllContracts } from './levels/contracts';
import {
  CollateralTracker,
  evaluateContractGrade,
  measureClearancePct,
  SettleDetector,
} from './levels/grader';
import { detonateCharge, FuseSequencer } from './physics/explosives';
import { initRapier, PhysicsWorld } from './physics/rapierWorld';
import { rotateVecByQuat, StructureGraph, worldToLocalPoint } from './physics/structureGraph';
import { createMaterialLibrary, type MaterialLibrary } from './render/pbrTextures';
import { SceneRig } from './render/sceneSetup';
import { InstancedStructureRenderer } from './render/instancedSync';
import { VfxManager } from './render/vfx';
import { SoundEngine } from './audio/sfx';
import { HudController, type HudState } from './ui/hud';

const FIXED_DT = 1 / 60;
const STORAGE_STARS_KEY = 'precision-demolition-stars-v1';

function loadSavedStars(): Record<string, number> {
  try {
    const raw = localStorage.getItem(STORAGE_STARS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, number>;
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function saveStars(stars: Record<string, number>): void {
  try {
    localStorage.setItem(STORAGE_STARS_KEY, JSON.stringify(stars));
  } catch {
    // Ignore storage quota errors
  }
}

class PrecisionDemolitionGame {
  private readonly canvas: HTMLCanvasElement;

  private readonly sceneRig: SceneRig;
  private readonly materials: MaterialLibrary;
  private readonly structureRenderer: InstancedStructureRenderer;
  private readonly vfx: VfxManager;
  private readonly sound: SoundEngine;
  private readonly hud: HudController;

  private readonly baseContracts: ContractSpec[];
  private sandboxConfig: SandboxConfig = {
    preset: 'tower',
    gridWidth: 4,
    gridDepth: 3,
    floors: 6,
    gravity: 9.81,
  };
  private allContractList: ContractSpec[] = [];
  private activeContract!: ContractSpec;

  private graph!: StructureGraph;
  private physics!: PhysicsWorld;
  private collateralTracker!: CollateralTracker;
  private readonly fuseSequencer = new FuseSequencer();
  private readonly settleDetector = new SettleDetector();

  private phase: SimulationPhase = 'build';
  private placedCharges: PlacedCharge[] = [];
  private nextChargeSeq = 1;
  private channelDelays: [number, number, number, number] = [0.0, 0.4, 0.85, 1.3];

  private selectedChargeType: ChargeType = 'c4';
  private selectedChannel: ChargeChannel = 0;
  private xrayEnabled = false;
  private slowMoEnabled = false;
  private instantFire = false;
  private flipKicker = false;
  private activeCameraPreset: 0 | 1 | 2 = 0;
  private countdownRemaining = 0;
  private lastCountdownInt = -1;
  private countdownText: string | null = null;
  private detonationElapsed = 0;
  private collateralAlertTimer = 0;

  private starsByContract: Record<string, number> = loadSavedStars();

  // Pointer & raycasting state (pre-allocated scratch objects)
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly pointerDownPos = new THREE.Vector2();
  private pointerDownButton = -1;
  private pointerInCanvas = false;
  private lastClientX = 0;
  private lastClientY = 0;
  private hoveredMemberId: number | null = null;
  private hoveredHitPoint: Vec3 | null = null;
  private hoveredHitNormal: Vec3 | null = null;

  // Zero-allocation loop scratch objects
  private readonly posScratch: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly quatScratch: Quat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly threeQuatScratch = new THREE.Quaternion();
  private readonly normalScratch = new THREE.Vector3();
  private readonly boxScratch = new THREE.Box3();
  private readonly rayHitScratch = new THREE.Vector3();
  private readonly transformScratch = {
    pos: { x: 0, y: 0, z: 0 } as Vec3,
    quat: { x: 0, y: 0, z: 0, w: 1 } as Quat,
  };
  private readonly speedTransformScratch = {
    pos: { x: 0, y: 0, z: 0 } as Vec3,
    quat: { x: 0, y: 0, z: 0, w: 1 } as Quat,
    speed: 0,
  };

  private accumulator = 0;
  private lastFrameMs = 0;
  private fpsFrames = 0;
  private fpsAccum = 0;
  private currentFps = 60;
  private telemetryTimer = 0;

  constructor(canvas: HTMLCanvasElement, hudRoot: HTMLElement) {
    this.canvas = canvas;

    this.sceneRig = new SceneRig(canvas);
    this.materials = createMaterialLibrary(this.sceneRig.renderer);
    this.structureRenderer = new InstancedStructureRenderer(this.sceneRig.scene, this.materials);
    this.vfx = new VfxManager(this.sceneRig.scene, this.materials.dustTexture);
    this.sound = new SoundEngine();

    this.baseContracts = getAllContracts();
    this.rebuildContractList();

    this.hud = new HudController(hudRoot, {
      onSelectChargeType: (type) => {
        this.sound.unlock();
        this.selectedChargeType = type;
        this.syncHudState();
      },
      onSelectChannel: (channel) => {
        this.sound.unlock();
        this.selectedChannel = channel;
        this.syncHudState();
      },
      onChangeChannelDelay: (channel, delaySec) => {
        this.channelDelays[channel] = Math.max(0, Math.min(4, Math.round(delaySec * 20) / 20));
        this.syncHudState();
      },
      onDetonate: () => {
        this.sound.unlock();
        this.triggerDetonation();
      },
      onReset: () => {
        this.sound.unlock();
        this.resetSimulationKeepCharges();
      },
      onClearCharges: () => {
        this.sound.unlock();
        this.clearAllCharges();
      },
      onToggleXRay: () => {
        this.sound.unlock();
        this.toggleXRay();
      },
      onToggleSlowMo: () => {
        this.sound.unlock();
        this.toggleSlowMo();
      },
      onToggleMute: () => {
        this.sound.unlock();
        this.sound.setMuted(!this.sound.isMuted());
        this.syncHudState();
      },
      onToggleInstantFire: () => {
        this.sound.unlock();
        this.instantFire = !this.instantFire;
        this.syncHudState();
      },
      onToggleFlipKicker: () => {
        this.sound.unlock();
        this.flipKicker = !this.flipKicker;
        this.syncHudState();
      },
      onSelectCameraPreset: (index) => {
        this.sound.unlock();
        this.applyCameraPreset(index, false);
      },
      onSelectContract: (contractId) => {
        this.sound.unlock();
        this.loadContractById(contractId);
      },
      onNextContract: () => {
        this.sound.unlock();
        this.loadNextContract();
      },
      onSandboxUpdate: (config, rebuild) => {
        this.sound.unlock();
        this.sandboxConfig = { ...config };
        this.hud.setSandboxConfig(this.sandboxConfig);
        if (rebuild && this.activeContract.isSandbox) {
          this.rebuildContractList();
          this.loadContract(generateSandboxContract(this.sandboxConfig), false);
        } else if (this.physics) {
          this.physics.setGravity(this.sandboxConfig.gravity);
          this.structureRenderer.updateStressColors(this.graph.stressArray, this.hoveredMemberId);
        }
      },
      onForceSettle: () => {
        if (this.phase === 'detonating') {
          this.finishAndGrade();
        }
      },
    });

    this.hud.setSandboxConfig(this.sandboxConfig);
    this.bindEvents();
    this.handleResize();

    // Load Contract 1 immediately
    this.loadContract(this.baseContracts[0], true);
  }

  private rebuildContractList(): void {
    const sandboxContract = generateSandboxContract(this.sandboxConfig);
    this.allContractList = [...this.baseContracts, sandboxContract];
  }

  private loadContractById(contractId: string): void {
    if (contractId.startsWith('sandbox')) {
      this.rebuildContractList();
      const sc = generateSandboxContract(this.sandboxConfig);
      this.loadContract(sc, true);
      return;
    }
    const found = this.baseContracts.find((c) => c.id === contractId);
    if (found) {
      this.loadContract(found, true);
    }
  }

  private loadNextContract(): void {
    if (this.activeContract.isSandbox) return;
    const idx = this.baseContracts.findIndex((c) => c.id === this.activeContract.id);
    if (idx >= 0 && idx + 1 < this.baseContracts.length) {
      this.loadContract(this.baseContracts[idx + 1], true);
    } else {
      this.loadContract(generateSandboxContract(this.sandboxConfig), true);
    }
  }

  private loadContract(contract: ContractSpec, resetCamera: boolean): void {
    this.activeContract = contract;
    this.placedCharges = [];
    this.channelDelays = [...contract.defaultChannelDelays];
    this.phase = 'build';
    this.countdownText = null;
    this.countdownRemaining = 0;
    this.detonationElapsed = 0;
    this.collateralAlertTimer = 0;
    this.hoveredMemberId = null;
    this.hoveredHitPoint = null;
    this.hoveredHitNormal = null;

    this.sceneRig.loadContractEnvironment(contract, this.materials);
    this.rebuildPhysicsWorld();

    this.hud.hideDebrief();
    this.hud.setContracts(this.allContractList, contract.id, this.starsByContract);
    this.hud.setContract(contract);
    this.hud.updateHover(null);

    if (resetCamera) {
      this.applyCameraPreset(0, true);
    }
    this.syncHudState();
    this.syncPlacedChargeVisuals();
  }

  private rebuildPhysicsWorld(): void {
    if (this.physics) {
      this.physics.dispose();
    }
    this.vfx.clearTransient();
    this.fuseSequencer.reset();
    this.settleDetector.reset();

    const gravityMag = this.activeContract.isSandbox ? this.sandboxConfig.gravity : 9.81;
    this.graph = new StructureGraph(this.activeContract.members);
    this.graph.solveStaticStress(gravityMag);
    this.physics = new PhysicsWorld(this.activeContract, this.graph, -gravityMag);
    this.collateralTracker = new CollateralTracker(this.activeContract.exclusionZones);

    this.structureRenderer.loadMembers(this.activeContract.members);
    this.structureRenderer.setXRayMode(this.xrayEnabled);
    this.structureRenderer.updateStressColors(this.graph.stressArray, this.hoveredMemberId);
    this.structureRenderer.setHoverHighlight(null);
  }

  /**
   * Instant Reset (R): Restores the intact structure while preserving ALL placed charges & fuse timings!
   */
  private resetSimulationKeepCharges(): void {
    this.phase = 'build';
    this.countdownRemaining = 0;
    this.lastCountdownInt = -1;
    this.countdownText = null;
    this.detonationElapsed = 0;
    this.collateralAlertTimer = 0;

    for (const c of this.placedCharges) {
      c.detonated = false;
    }

    this.rebuildPhysicsWorld();
    this.hud.hideDebrief();
    this.syncPlacedChargeVisuals();
    this.syncHudState();
    this.hud.showToast('Structure restored — charges & timers preserved', 'info');
  }

  private clearAllCharges(): void {
    if (this.phase !== 'build') {
      this.resetSimulationKeepCharges();
    }
    if (this.placedCharges.length === 0) return;
    this.placedCharges = [];
    this.sound.playChargeRemove();
    this.syncPlacedChargeVisuals();
    this.syncHudState();
  }

  private triggerDetonation(): void {
    if (this.phase === 'countdown' || this.phase === 'detonating') return;
    if (this.phase === 'settled') {
      this.resetSimulationKeepCharges();
    }
    if (this.placedCharges.length === 0) {
      this.hud.showToast('Place at least one charge on the structure first', 'warning');
      return;
    }

    this.hoveredMemberId = null;
    this.hoveredHitPoint = null;
    this.hoveredHitNormal = null;
    this.structureRenderer.setHoverHighlight(null);
    this.hud.updateHover(null);
    this.hud.hideDebrief();

    if (this.instantFire) {
      this.beginActiveDetonation();
    } else {
      this.phase = 'countdown';
      this.countdownRemaining = 1.65;
      this.lastCountdownInt = 4;
      this.countdownText = '3';
      this.syncHudState();
    }
  }

  private beginActiveDetonation(): void {
    this.phase = 'detonating';
    this.countdownText = null;
    this.detonationElapsed = 0;
    this.settleDetector.reset();
    this.collateralTracker.reset();
    this.fuseSequencer.arm(this.placedCharges, this.channelDelays);
    this.physics.setActive(true);
    this.sound.playCountdownTick(true);
    this.syncHudState();
  }

  private finishAndGrade(): void {
    if (this.phase === 'settled') return;
    this.phase = 'settled';
    this.countdownText = null;

    const clearancePct = this.computeCurrentClearance();
    const spentBudget = this.getSpentBudget();

    const result = evaluateContractGrade({
      contract: this.activeContract,
      clearancePct,
      collateralDollars: this.collateralTracker.getTotalDollars(),
      collateralViolations: this.collateralTracker.getViolations(),
      spentBudget,
      elapsedSimSeconds: this.detonationElapsed,
      jointsBroken: this.graph.getBrokenJointCount(),
      totalJoints: this.graph.getTotalJointCount(),
    });

    if (!this.activeContract.isSandbox && result.passed) {
      const prev = this.starsByContract[this.activeContract.id] ?? 0;
      if (result.stars > prev) {
        this.starsByContract[this.activeContract.id] = result.stars;
        saveStars(this.starsByContract);
        this.hud.setContracts(this.allContractList, this.activeContract.id, this.starsByContract);
      }
    }

    this.sound.playGradeResult(result.passed, result.stars);

    const hasNext =
      !this.activeContract.isSandbox &&
      this.baseContracts.findIndex((c) => c.id === this.activeContract.id) <
        this.baseContracts.length - 1;
    this.hud.showDebrief(result, hasNext);
    this.syncHudState();
  }

  private toggleXRay(): void {
    this.xrayEnabled = !this.xrayEnabled;
    this.structureRenderer.setXRayMode(this.xrayEnabled);
    this.structureRenderer.updateStressColors(this.graph.stressArray, this.hoveredMemberId);
    this.syncHudState();
  }

  private toggleSlowMo(): void {
    this.slowMoEnabled = !this.slowMoEnabled;
    this.sound.setSlowMo(this.slowMoEnabled);
    this.syncHudState();
  }

  private applyCameraPreset(index: 0 | 1 | 2, instant: boolean): void {
    this.activeCameraPreset = index;
    const preset = this.activeContract.cameraPresets[index];
    if (preset) {
      this.sceneRig.transitionToPreset(preset, instant);
    }
    this.syncHudState();
  }

  private getSpentBudget(): number {
    let total = 0;
    for (const c of this.placedCharges) {
      total += CHARGE_CATALOG[c.type].cost;
    }
    return total;
  }

  private getChargeCountsByChannel(): [number, number, number, number] {
    const counts: [number, number, number, number] = [0, 0, 0, 0];
    for (const c of this.placedCharges) {
      counts[c.channel]++;
    }
    return counts;
  }

  private syncHudState(): void {
    const state: HudState = {
      phase: this.phase,
      selectedChargeType: this.selectedChargeType,
      selectedChannel: this.selectedChannel,
      channelDelays: [...this.channelDelays],
      chargeCountsByChannel: this.getChargeCountsByChannel(),
      spentBudget: this.getSpentBudget(),
      totalCharges: this.placedCharges.length,
      xrayEnabled: this.xrayEnabled,
      slowMoEnabled: this.slowMoEnabled,
      muted: this.sound.isMuted(),
      instantFire: this.instantFire,
      flipKicker: this.flipKicker,
      activeCameraPreset: this.activeCameraPreset,
      countdownText: this.countdownText,
    };
    this.hud.setState(state);
  }

  private syncPlacedChargeVisuals(): void {
    const showWires = this.phase === 'build' || this.phase === 'countdown';
    this.vfx.syncPlacedCharges(
      this.placedCharges,
      (memberId) => {
        if (!this.physics.getBodyTransform(memberId, this.posScratch, this.quatScratch)) {
          return null;
        }
        this.transformScratch.pos.x = this.posScratch.x;
        this.transformScratch.pos.y = this.posScratch.y;
        this.transformScratch.pos.z = this.posScratch.z;
        this.transformScratch.quat.x = this.quatScratch.x;
        this.transformScratch.quat.y = this.quatScratch.y;
        this.transformScratch.quat.z = this.quatScratch.z;
        this.transformScratch.quat.w = this.quatScratch.w;
        return this.transformScratch;
      },
      showWires,
    );
  }

  private computeCurrentClearance(): number {
    return measureClearancePct(this.activeContract, this.graph, (memberId) => {
      if (!this.physics.getBodyTransform(memberId, this.posScratch, this.quatScratch)) {
        return null;
      }
      return this.posScratch.y;
    });
  }

  // ---------------------------------------------------------------------------
  // Input & Raycasting
  // ---------------------------------------------------------------------------

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointerleave', this.handlePointerLeave);
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  private readonly handleResize = (): void => {
    this.sceneRig.resize(window.innerWidth, window.innerHeight);
  };

  private readonly handleVisibilityChange = (): void => {
    if (!document.hidden) {
      this.lastFrameMs = performance.now();
    }
  };

  private readonly handlePointerMove = (e: PointerEvent): void => {
    const rect = this.canvas.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;
    this.pointerInCanvas = true;

    this.updateHoverRaycast();
  };

  private readonly handlePointerDown = (e: PointerEvent): void => {
    this.sound.unlock();
    this.pointerDownPos.set(e.clientX, e.clientY);
    this.pointerDownButton = e.button;
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    const moved = Math.hypot(
      e.clientX - this.pointerDownPos.x,
      e.clientY - this.pointerDownPos.y,
    );
    const btn = this.pointerDownButton;
    this.pointerDownButton = -1;

    // Ignore drags (orbit/pan)
    if (moved > 6) return;
    if (this.phase !== 'build') return;

    this.updateHoverRaycast();

    if (btn === 0 && this.hoveredMemberId !== null && this.hoveredHitPoint && this.hoveredHitNormal) {
      this.placeChargeAtHover(this.hoveredMemberId, this.hoveredHitPoint, this.hoveredHitNormal);
    } else if (btn === 2) {
      this.removeChargeNearHover();
    }
  };

  private readonly handlePointerLeave = (): void => {
    this.pointerInCanvas = false;
    this.hoveredMemberId = null;
    this.hoveredHitPoint = null;
    this.hoveredHitNormal = null;
    this.structureRenderer.setHoverHighlight(null);
    this.sceneRig.setHoveredExclusionZone(null);
    this.hud.updateHover(null);
  };

  private updateHoverRaycast(): void {
    if (!this.pointerInCanvas) return;

    this.raycaster.setFromCamera(this.pointerNdc, this.sceneRig.camera);

    // Check exclusion zone hover shields
    let hoveredZone: string | null = null;
    let closestZoneDist = Infinity;
    for (const z of this.activeContract.exclusionZones) {
      this.boxScratch.min.set(
        z.center.x - z.halfExtents.x,
        z.center.y - z.halfExtents.y,
        z.center.z - z.halfExtents.z,
      );
      this.boxScratch.max.set(
        z.center.x + z.halfExtents.x,
        z.center.y + z.halfExtents.y + 3.5,
        z.center.z + z.halfExtents.z,
      );
      const hit = this.raycaster.ray.intersectBox(this.boxScratch, this.rayHitScratch);
      if (hit) {
        const d = hit.distanceTo(this.sceneRig.camera.position);
        if (d < closestZoneDist) {
          closestZoneDist = d;
          hoveredZone = z.id;
        }
      }
    }
    this.sceneRig.setHoveredExclusionZone(hoveredZone);

    if (this.phase !== 'build') {
      if (this.hoveredMemberId !== null) {
        this.hoveredMemberId = null;
        this.structureRenderer.setHoverHighlight(null);
        this.hud.updateHover(null);
      }
      return;
    }

    const hits = this.raycaster.intersectObjects(this.structureRenderer.getRaycastTargets(), false);
    if (hits.length === 0 || hits[0].instanceId === undefined) {
      if (this.hoveredMemberId !== null) {
        this.hoveredMemberId = null;
        this.hoveredHitPoint = null;
        this.hoveredHitNormal = null;
        this.structureRenderer.setHoverHighlight(null);
        this.structureRenderer.updateStressColors(this.graph.stressArray, null);
        this.hud.updateHover(null);
      }
      return;
    }

    const hit = hits[0];
    const memberId = this.structureRenderer.resolveHit(hit.object, hit.instanceId!);
    if (memberId === null) return;

    const mInfo = this.graph.memberById.get(memberId);
    if (!mInfo || mInfo.shattered) return;

    // Transform face normal into world space using member's rotation
    const localFaceNormal = hit.face?.normal ?? new THREE.Vector3(0, 1, 0);
    this.physics.getBodyTransform(memberId, this.posScratch, this.quatScratch);
    this.threeQuatScratch.set(
      this.quatScratch.x,
      this.quatScratch.y,
      this.quatScratch.z,
      this.quatScratch.w,
    );
    this.normalScratch.copy(localFaceNormal).applyQuaternion(this.threeQuatScratch).normalize();

    this.hoveredMemberId = memberId;
    this.hoveredHitPoint = { x: hit.point.x, y: hit.point.y, z: hit.point.z };
    this.hoveredHitNormal = {
      x: this.normalScratch.x,
      y: this.normalScratch.y,
      z: this.normalScratch.z,
    };

    this.structureRenderer.setHoverHighlight(
      memberId,
      this.hoveredHitPoint,
      this.hoveredHitNormal,
      this.selectedChargeType,
      this.flipKicker,
    );
    this.structureRenderer.updateStressColors(this.graph.stressArray, memberId);

    const info: HoverInfo = {
      memberId,
      label: mInfo.spec.label ?? 'Structural Member',
      material: mInfo.spec.material,
      role: mInfo.spec.role,
      stressRatio: mInfo.stressRatio,
      massKg: mInfo.mass,
      screenX: this.lastClientX,
      screenY: this.lastClientY,
    };
    this.hud.updateHover(info);
  }

  private placeChargeAtHover(memberId: number, worldPoint: Vec3, worldNormal: Vec3): void {
    if (!this.physics.getBodyTransform(memberId, this.posScratch, this.quatScratch)) return;

    const localOffset = worldToLocalPoint(worldPoint, this.posScratch, this.quatScratch);
    const invQuat: Quat = {
      x: -this.quatScratch.x,
      y: -this.quatScratch.y,
      z: -this.quatScratch.z,
      w: this.quatScratch.w,
    };
    const localNormal = rotateVecByQuat(worldNormal, invQuat);
    const nLen = Math.hypot(localNormal.x, localNormal.y, localNormal.z) || 1;
    localNormal.x /= nLen;
    localNormal.y /= nLen;
    localNormal.z /= nLen;

    const charge: PlacedCharge = {
      id: `chg-${this.nextChargeSeq++}`,
      type: this.selectedChargeType,
      channel: this.selectedChannel,
      memberId,
      localOffset,
      localNormal,
      flipDirection: this.selectedChargeType === 'kicker' ? this.flipKicker : false,
      detonated: false,
    };

    this.placedCharges.push(charge);
    this.sound.playChargePlace(this.selectedChannel);
    this.syncPlacedChargeVisuals();
    this.syncHudState();

    const spent = this.getSpentBudget();
    if (!this.activeContract.isSandbox && spent > this.activeContract.budget) {
      this.hud.showToast(
        `Over contract budget ($${spent.toLocaleString()} / $${this.activeContract.budget.toLocaleString()})`,
        'warning',
      );
    }
  }

  private removeChargeNearHover(): void {
    if (this.placedCharges.length === 0) return;

    // 1. Prefer removing closest charge attached to the hovered member
    let removeIdx = -1;
    let bestDist = Infinity;

    if (this.hoveredHitPoint) {
      for (let i = 0; i < this.placedCharges.length; i++) {
        const c = this.placedCharges[i];
        if (!this.physics.getBodyTransform(c.memberId, this.posScratch, this.quatScratch)) continue;
        const off = rotateVecByQuat(c.localOffset, this.quatScratch);
        const wx = this.posScratch.x + off.x;
        const wy = this.posScratch.y + off.y;
        const wz = this.posScratch.z + off.z;
        const d = Math.hypot(
          wx - this.hoveredHitPoint.x,
          wy - this.hoveredHitPoint.y,
          wz - this.hoveredHitPoint.z,
        );
        const maxPick = c.memberId === this.hoveredMemberId ? 3.5 : 1.5;
        if (d < maxPick && d < bestDist) {
          bestDist = d;
          removeIdx = i;
        }
      }
    }

    if (removeIdx >= 0) {
      this.placedCharges.splice(removeIdx, 1);
      this.sound.playChargeRemove();
      this.syncPlacedChargeVisuals();
      this.syncHudState();
    }
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    // Ignore when typing inside inputs
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (e.code !== 'Space') return;
    }

    this.sound.unlock();

    switch (e.code) {
      case 'Space':
        e.preventDefault();
        this.triggerDetonation();
        break;
      case 'KeyR':
        e.preventDefault();
        this.resetSimulationKeepCharges();
        break;
      case 'KeyX':
        e.preventDefault();
        this.toggleXRay();
        break;
      case 'KeyT':
        e.preventDefault();
        this.toggleSlowMo();
        break;
      case 'KeyF':
        e.preventDefault();
        this.flipKicker = !this.flipKicker;
        this.updateHoverRaycast();
        this.syncHudState();
        break;
      case 'KeyQ':
        e.preventDefault();
        this.selectedChannel = ((this.selectedChannel + 3) % 4) as ChargeChannel;
        this.syncHudState();
        break;
      case 'KeyE':
        e.preventDefault();
        this.selectedChannel = ((this.selectedChannel + 1) % 4) as ChargeChannel;
        this.syncHudState();
        break;
      case 'Digit1':
        if (e.shiftKey || this.phase !== 'build') {
          this.applyCameraPreset(0, false);
        } else {
          this.selectedChargeType = 'c4';
          this.updateHoverRaycast();
          this.syncHudState();
        }
        break;
      case 'Digit2':
        if (e.shiftKey || this.phase !== 'build') {
          this.applyCameraPreset(1, false);
        } else {
          this.selectedChargeType = 'shaped';
          this.updateHoverRaycast();
          this.syncHudState();
        }
        break;
      case 'Digit3':
        if (e.shiftKey || this.phase !== 'build') {
          this.applyCameraPreset(2, false);
        } else {
          this.selectedChargeType = 'kicker';
          this.updateHoverRaycast();
          this.syncHudState();
        }
        break;
      case 'KeyC':
        e.preventDefault();
        this.applyCameraPreset(((this.activeCameraPreset + 1) % 3) as 0 | 1 | 2, false);
        break;
      case 'KeyM':
        this.sound.setMuted(!this.sound.isMuted());
        this.syncHudState();
        break;
      default:
        break;
    }
  };

  // ---------------------------------------------------------------------------
  // Main 60 FPS Loop
  // ---------------------------------------------------------------------------

  public start(): void {
    this.lastFrameMs = performance.now();
    this.sceneRig.renderer.setAnimationLoop(this.tick);
  }

  private readonly tick = (nowMs: number): void => {
    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    // FPS measurement
    this.fpsFrames++;
    this.fpsAccum += rawDt;
    if (this.fpsAccum >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      this.fpsFrames = 0;
      this.fpsAccum = 0;
    }

    const timeScale = this.slowMoEnabled ? 0.25 : 1.0;
    const simDt = rawDt * timeScale;

    if (this.collateralAlertTimer > 0) {
      this.collateralAlertTimer = Math.max(0, this.collateralAlertTimer - rawDt);
    }

    // Countdown handling
    if (this.phase === 'countdown') {
      this.countdownRemaining -= rawDt;
      const secInt = Math.ceil(this.countdownRemaining / 0.55);
      if (secInt !== this.lastCountdownInt && secInt >= 1) {
        this.lastCountdownInt = secInt;
        this.countdownText = String(Math.min(3, secInt));
        this.sound.playCountdownTick(false);
        this.syncHudState();
      }
      if (this.countdownRemaining <= 0) {
        this.beginActiveDetonation();
      }
    }

    // Active physics simulation fixed-step loop
    if (this.phase === 'detonating' || this.phase === 'settled') {
      this.accumulator += simDt;
      let steps = 0;
      while (this.accumulator >= FIXED_DT && steps < 4) {
        this.stepSimulation(FIXED_DT);
        this.accumulator -= FIXED_DT;
        steps++;
      }

      // Zero-allocation Rapier -> InstancedMesh matrix sync
      for (const m of this.graph.members) {
        if (m.shattered) continue;
        if (this.physics.getBodyTransform(m.spec.id, this.posScratch, this.quatScratch)) {
          this.structureRenderer.syncBodyTransform(
            m.spec.id,
            this.posScratch.x,
            this.posScratch.y,
            this.posScratch.z,
            this.quatScratch.x,
            this.quatScratch.y,
            this.quatScratch.z,
            this.quatScratch.w,
          );
        }
      }
      this.structureRenderer.commitMatrices();

      if (this.xrayEnabled) {
        this.structureRenderer.updateStressColors(this.graph.stressArray, null);
      }
      this.syncPlacedChargeVisuals();
    }

    // Update VFX & Camera
    this.vfx.update(simDt, this.sceneRig.camera);
    this.sceneRig.update(rawDt);
    this.sceneRig.render();

    // Update HUD telemetry at ~12 Hz to keep DOM overhead negligible
    this.telemetryTimer += rawDt;
    if (this.telemetryTimer >= 0.08) {
      this.telemetryTimer = 0;
      const clearance = this.computeCurrentClearance();
      this.hud.updateTelemetry(
        clearance,
        this.collateralTracker.getTotalDollars(),
        this.collateralAlertTimer > 0,
        this.currentFps,
        this.sceneRig.getDrawCalls(),
        this.graph.members.length,
        this.detonationElapsed,
      );
    }
  };

  private stepSimulation(dt: number): void {
    this.detonationElapsed += dt;

    // 1. Fire any charges due on the 4-channel millisecond sequencer
    const dueCharges = this.fuseSequencer.advance(this.detonationElapsed);
    for (const charge of dueCharges) {
      const blast = detonateCharge(charge, this.physics, this.graph);
      this.vfx.spawnBlast(blast);

      const camPos = this.sceneRig.camera.position;
      const dist = Math.hypot(
        blast.position.x - camPos.x,
        blast.position.y - camPos.y,
        blast.position.z - camPos.z,
      );
      this.sound.playBlast(charge.type, dist);

      const shakeStrength =
        charge.type === 'c4' ? 0.55 : charge.type === 'kicker' ? 0.45 : 0.22;
      this.sceneRig.addCameraShake(shakeStrength * Math.max(0.25, 1 - dist / 95));
    }

    // 2. Step Rapier3D physics + cascading joint fractures + impact events
    let snapsThisStep = 0;
    this.physics.stepFixed({
      onJointSnap: () => {
        snapsThisStep++;
      },
      onImpact: (ev) => {
        const camPos = this.sceneRig.camera.position;
        const dist = Math.hypot(
          ev.position.x - camPos.x,
          ev.position.y - camPos.y,
          ev.position.z - camPos.z,
        );
        this.sound.playDebrisImpact(ev.impulse, ev.material, dist);

        if (ev.shatteredGlass) {
          this.structureRenderer.hideMember(ev.memberId);
          const m = this.graph.memberById.get(ev.memberId);
          if (m) {
            this.vfx.spawnGlassShatter(
              ev.position,
              m.spec.halfExtents,
              m.spec.rotation ?? IDENTITY_QUAT,
            );
          }
        } else {
          const dustIntensity = Math.min(1.4, ev.impulse / 110_000);
          if (dustIntensity > 0.14) {
            this.vfx.spawnImpactDust(ev.position, dustIntensity, ev.material);
          }
        }
      },
    });

    if (snapsThisStep >= 2) {
      this.sound.playStructuralGroan(Math.min(1, snapsThisStep / 8));
    }

    // 3. Evaluate protected exclusion zone collateral sensors
    if (this.activeContract.exclusionZones.length > 0) {
      this.collateralTracker.evaluateStep(
        this.graph,
        (memberId) => {
          if (!this.physics.getBodyTransform(memberId, this.posScratch, this.quatScratch)) {
            return null;
          }
          this.speedTransformScratch.pos.x = this.posScratch.x;
          this.speedTransformScratch.pos.y = this.posScratch.y;
          this.speedTransformScratch.pos.z = this.posScratch.z;
          this.speedTransformScratch.quat.x = this.quatScratch.x;
          this.speedTransformScratch.quat.y = this.quatScratch.y;
          this.speedTransformScratch.quat.z = this.quatScratch.z;
          this.speedTransformScratch.quat.w = this.quatScratch.w;
          this.speedTransformScratch.speed = this.physics.getBodySpeed(memberId);
          return this.speedTransformScratch;
        },
        (zoneId) => {
          this.collateralAlertTimer = 1.1;
          this.sceneRig.flashExclusionZone(zoneId);
          this.sound.playCollateralAlarm();
        },
      );
    }

    // 4. Settle detection & grading
    if (this.phase === 'detonating') {
      const settled = this.settleDetector.update(
        dt,
        this.fuseSequencer.hasPendingCharges(),
        this.physics.getKineticSummary(),
      );
      if (settled) {
        this.finishAndGrade();
      }
    }
  }
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('viewport') as HTMLCanvasElement | null;
  const hudRoot = document.getElementById('hud-root');
  if (!canvas || !hudRoot) {
    throw new Error('Missing #viewport or #hud-root mount elements');
  }

  await initRapier();
  const game = new PrecisionDemolitionGame(canvas, hudRoot);
  game.start();
}

bootstrap().catch((err) => {
  console.error('Failed to bootstrap Precision Demolition:', err);
});
