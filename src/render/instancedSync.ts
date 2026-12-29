import * as THREE from 'three';
import {
  CHARGE_CATALOG,
  type ChargeType,
  type MaterialType,
  type StructuralMemberSpec,
  type Vec3,
} from '../types';
import type { MaterialLibrary } from './pbrTextures';

const MATERIAL_ORDER: readonly MaterialType[] = [
  'concrete',
  'concreteDark',
  'steel',
  'brick',
  'glass',
  'craneYellow',
];

const MATERIAL_INDEX: Record<MaterialType, number> = {
  concrete: 0,
  concreteDark: 1,
  steel: 2,
  brick: 3,
  glass: 4,
  craneYellow: 5,
};

const MAX_CAPACITY_PER_MAT = 600;

export class InstancedStructureRenderer {
  public readonly group = new THREE.Group();

  private readonly _unitBox = new THREE.BoxGeometry(1, 1, 1);
  private readonly _meshes: THREE.InstancedMesh[] = [];
  private readonly _pbrMaterials: THREE.MeshStandardMaterial[] = [];
  private readonly _xrayOpaqueMat: THREE.MeshStandardMaterial;
  private readonly _xrayGlassMat: THREE.MeshStandardMaterial;
  private readonly _dirtyMatrices = new Uint8Array(MATERIAL_ORDER.length);
  private readonly _dirtyColors = new Uint8Array(MATERIAL_ORDER.length);
  private readonly _memberIdsBySlot: Int32Array[] = [];

  // Fast flat O(1) lookup tables keyed by memberId (fallback Map for sparse IDs)
  private _useFlatLookup = true;
  private _slotMatIdx = new Int8Array(0);
  private _slotInstIdx = new Int32Array(0);
  private _slotHidden = new Uint8Array(0);
  private _slotHX = new Float32Array(0);
  private _slotHY = new Float32Array(0);
  private _slotHZ = new Float32Array(0);
  private _slotPX = new Float32Array(0);
  private _slotPY = new Float32Array(0);
  private _slotPZ = new Float32Array(0);
  private _slotQX = new Float32Array(0);
  private _slotQY = new Float32Array(0);
  private _slotQZ = new Float32Array(0);
  private _slotQW = new Float32Array(0);

  private _sparseMap = new Map<
    number,
    {
      matIdx: number;
      instIdx: number;
      hidden: boolean;
      hx: number;
      hy: number;
      hz: number;
      px: number;
      py: number;
      pz: number;
      qx: number;
      qy: number;
      qz: number;
      qw: number;
    }
  >();

  private _loadedMemberIds: number[] = [];
  private _xrayEnabled = false;
  private _lastHoveredMemberId: number | null = null;

  // Hover highlight outline & directional placement reticle
  private readonly _hoverOutline: THREE.LineSegments;
  private readonly _hoverOutlineMat: THREE.LineBasicMaterial;
  private readonly _reticleGroup: THREE.Group;
  private readonly _reticleRing: THREE.Mesh;
  private readonly _reticleRingMat: THREE.MeshBasicMaterial;
  private readonly _reticleArrow: THREE.Group;
  private readonly _reticleArrowMat: THREE.MeshBasicMaterial;

  // Pre-allocated scratch math objects (ZERO per-frame heap allocations)
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3();
  private readonly _color = new THREE.Color();
  private readonly _baseWhite = new THREE.Color(0xffffff);
  private readonly _hoverWarmTint = new THREE.Color(0xfff1cc);
  private readonly _stressBlue = new THREE.Color(0x2563eb);
  private readonly _stressCyan = new THREE.Color(0x06b6d4);
  private readonly _stressAmber = new THREE.Color(0xf59e0b);
  private readonly _stressRed = new THREE.Color(0xef4444);
  private readonly _zeroScale = new THREE.Vector3(0, 0, 0);
  private readonly _zAxis = new THREE.Vector3(0, 0, 1);
  private readonly _yAxis = new THREE.Vector3(0, 1, 0);
  private readonly _normalVec = new THREE.Vector3();
  private readonly _pushDir = new THREE.Vector3();

  constructor(scene: THREE.Scene, library: MaterialLibrary) {
    this.group.name = 'structure-instanced-group';
    scene.add(this.group);

    this._xrayOpaqueMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.08,
      transparent: true,
      opacity: 0.94,
    });
    this._xrayGlassMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.05,
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
    });

    for (let m = 0; m < MATERIAL_ORDER.length; m++) {
      const matType = MATERIAL_ORDER[m];
      const mat = library.materials[matType];
      this._pbrMaterials.push(mat);

      const mesh = new THREE.InstancedMesh(this._unitBox, mat, MAX_CAPACITY_PER_MAT);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = matType !== 'glass';
      mesh.receiveShadow = true;
      mesh.userData.materialType = matType;

      // Pre-initialize instanceColor buffer so normal mode renders true PBR (0xffffff)
      for (let i = 0; i < MAX_CAPACITY_PER_MAT; i++) {
        mesh.setColorAt(i, this._baseWhite);
      }
      if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }

      this._meshes.push(mesh);
      this._memberIdsBySlot.push(new Int32Array(MAX_CAPACITY_PER_MAT));
      this.group.add(mesh);
    }

    // Crisp wireframe highlight around hovered member
    const edgesGeo = new THREE.EdgesGeometry(this._unitBox);
    this._hoverOutlineMat = new THREE.LineBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.95,
      depthTest: true,
    });
    this._hoverOutline = new THREE.LineSegments(edgesGeo, this._hoverOutlineMat);
    this._hoverOutline.visible = false;
    this._hoverOutline.renderOrder = 10;
    this.group.add(this._hoverOutline);

    // Surface placement reticle + directional thrust arrow
    this._reticleGroup = new THREE.Group();
    this._reticleGroup.visible = false;
    this._reticleGroup.renderOrder = 12;

    const ringGeo = new THREE.RingGeometry(0.28, 0.42, 28);
    this._reticleRingMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    this._reticleRing = new THREE.Mesh(ringGeo, this._reticleRingMat);
    this._reticleRing.renderOrder = 12;
    this._reticleGroup.add(this._reticleRing);

    this._reticleArrow = new THREE.Group();
    this._reticleArrowMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    const shaftGeo = new THREE.CylinderGeometry(0.055, 0.055, 1.1, 10);
    shaftGeo.translate(0, 0.55, 0);
    const shaft = new THREE.Mesh(shaftGeo, this._reticleArrowMat);
    shaft.renderOrder = 13;
    const headGeo = new THREE.ConeGeometry(0.18, 0.42, 12);
    headGeo.translate(0, 1.25, 0);
    const head = new THREE.Mesh(headGeo, this._reticleArrowMat);
    head.renderOrder = 13;
    this._reticleArrow.add(shaft);
    this._reticleArrow.add(head);
    this._reticleArrow.visible = false;
    this._reticleGroup.add(this._reticleArrow);

    this.group.add(this._reticleGroup);
  }

  public loadMembers(members: StructuralMemberSpec[]): void {
    const counts = new Int32Array(MATERIAL_ORDER.length);
    this._loadedMemberIds = new Array(members.length);
    this._sparseMap.clear();
    this._lastHoveredMemberId = null;
    this._hoverOutline.visible = false;
    this._reticleGroup.visible = false;

    let maxId = 0;
    for (let i = 0; i < members.length; i++) {
      const id = members[i].id;
      this._loadedMemberIds[i] = id;
      if (id > maxId) maxId = id;
    }

    this._useFlatLookup = maxId < 4096;
    if (this._useFlatLookup) {
      const len = maxId + 1;
      this._slotMatIdx = new Int8Array(len).fill(-1);
      this._slotInstIdx = new Int32Array(len).fill(-1);
      this._slotHidden = new Uint8Array(len);
      this._slotHX = new Float32Array(len);
      this._slotHY = new Float32Array(len);
      this._slotHZ = new Float32Array(len);
      this._slotPX = new Float32Array(len);
      this._slotPY = new Float32Array(len);
      this._slotPZ = new Float32Array(len);
      this._slotQX = new Float32Array(len);
      this._slotQY = new Float32Array(len);
      this._slotQZ = new Float32Array(len);
      this._slotQW = new Float32Array(len).fill(1);
    }

    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      const matIdx = MATERIAL_INDEX[member.material];
      const instIdx = counts[matIdx];
      if (instIdx >= MAX_CAPACITY_PER_MAT) continue;
      counts[matIdx]++;

      const mesh = this._meshes[matIdx];
      this._memberIdsBySlot[matIdx][instIdx] = member.id;

      const qx = member.rotation?.x ?? 0;
      const qy = member.rotation?.y ?? 0;
      const qz = member.rotation?.z ?? 0;
      const qw = member.rotation?.w ?? 1;

      if (this._useFlatLookup) {
        const id = member.id;
        this._slotMatIdx[id] = matIdx;
        this._slotInstIdx[id] = instIdx;
        this._slotHidden[id] = 0;
        this._slotHX[id] = member.halfExtents.x;
        this._slotHY[id] = member.halfExtents.y;
        this._slotHZ[id] = member.halfExtents.z;
        this._slotPX[id] = member.position.x;
        this._slotPY[id] = member.position.y;
        this._slotPZ[id] = member.position.z;
        this._slotQX[id] = qx;
        this._slotQY[id] = qy;
        this._slotQZ[id] = qz;
        this._slotQW[id] = qw;
      } else {
        this._sparseMap.set(member.id, {
          matIdx,
          instIdx,
          hidden: false,
          hx: member.halfExtents.x,
          hy: member.halfExtents.y,
          hz: member.halfExtents.z,
          px: member.position.x,
          py: member.position.y,
          pz: member.position.z,
          qx,
          qy,
          qz,
          qw,
        });
      }

      this._pos.set(member.position.x, member.position.y, member.position.z);
      this._quat.set(qx, qy, qz, qw);
      this._scale.set(
        member.halfExtents.x * 2,
        member.halfExtents.y * 2,
        member.halfExtents.z * 2
      );
      this._mat4.compose(this._pos, this._quat, this._scale);
      mesh.setMatrixAt(instIdx, this._mat4);
      mesh.setColorAt(instIdx, this._baseWhite);
    }

    for (let m = 0; m < MATERIAL_ORDER.length; m++) {
      const mesh = this._meshes[m];
      mesh.count = counts[m];
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
      }
      this._dirtyMatrices[m] = 0;
      this._dirtyColors[m] = 0;
    }
  }

  public syncBodyTransform(
    memberId: number,
    px: number,
    py: number,
    pz: number,
    qx: number,
    qy: number,
    qz: number,
    qw: number
  ): void {
    if (this._useFlatLookup) {
      if (memberId < 0 || memberId >= this._slotMatIdx.length) return;
      const matIdx = this._slotMatIdx[memberId];
      if (matIdx < 0 || this._slotHidden[memberId]) return;
      const instIdx = this._slotInstIdx[memberId];

      this._slotPX[memberId] = px;
      this._slotPY[memberId] = py;
      this._slotPZ[memberId] = pz;
      this._slotQX[memberId] = qx;
      this._slotQY[memberId] = qy;
      this._slotQZ[memberId] = qz;
      this._slotQW[memberId] = qw;

      this._pos.set(px, py, pz);
      this._quat.set(qx, qy, qz, qw);
      this._scale.set(
        this._slotHX[memberId] * 2,
        this._slotHY[memberId] * 2,
        this._slotHZ[memberId] * 2
      );
      this._mat4.compose(this._pos, this._quat, this._scale);
      this._meshes[matIdx].setMatrixAt(instIdx, this._mat4);
      this._dirtyMatrices[matIdx] = 1;
      return;
    }

    const entry = this._sparseMap.get(memberId);
    if (!entry || entry.hidden) return;
    entry.px = px;
    entry.py = py;
    entry.pz = pz;
    entry.qx = qx;
    entry.qy = qy;
    entry.qz = qz;
    entry.qw = qw;

    this._pos.set(px, py, pz);
    this._quat.set(qx, qy, qz, qw);
    this._scale.set(entry.hx * 2, entry.hy * 2, entry.hz * 2);
    this._mat4.compose(this._pos, this._quat, this._scale);
    this._meshes[entry.matIdx].setMatrixAt(entry.instIdx, this._mat4);
    this._dirtyMatrices[entry.matIdx] = 1;
  }

  public hideMember(memberId: number): void {
    if (this._useFlatLookup) {
      if (memberId < 0 || memberId >= this._slotMatIdx.length) return;
      const matIdx = this._slotMatIdx[memberId];
      if (matIdx < 0) return;
      this._slotHidden[memberId] = 1;
      this._pos.set(0, -1000, 0);
      this._quat.set(0, 0, 0, 1);
      this._mat4.compose(this._pos, this._quat, this._zeroScale);
      this._meshes[matIdx].setMatrixAt(this._slotInstIdx[memberId], this._mat4);
      this._dirtyMatrices[matIdx] = 1;
      return;
    }

    const entry = this._sparseMap.get(memberId);
    if (!entry) return;
    entry.hidden = true;
    this._pos.set(0, -1000, 0);
    this._quat.set(0, 0, 0, 1);
    this._mat4.compose(this._pos, this._quat, this._zeroScale);
    this._meshes[entry.matIdx].setMatrixAt(entry.instIdx, this._mat4);
    this._dirtyMatrices[entry.matIdx] = 1;
  }

  public commitMatrices(): void {
    for (let m = 0; m < MATERIAL_ORDER.length; m++) {
      if (this._dirtyMatrices[m]) {
        this._meshes[m].instanceMatrix.needsUpdate = true;
        this._dirtyMatrices[m] = 0;
      }
    }
  }

  public setXRayMode(enabled: boolean): void {
    if (this._xrayEnabled === enabled) return;
    this._xrayEnabled = enabled;

    for (let m = 0; m < MATERIAL_ORDER.length; m++) {
      const matType = MATERIAL_ORDER[m];
      const mesh = this._meshes[m];
      if (enabled) {
        mesh.material = matType === 'glass' ? this._xrayGlassMat : this._xrayOpaqueMat;
      } else {
        mesh.material = this._pbrMaterials[m];
        for (let i = 0; i < mesh.count; i++) {
          mesh.setColorAt(i, this._baseWhite);
        }
        if (mesh.instanceColor) {
          mesh.instanceColor.needsUpdate = true;
        }
      }
    }
  }

  public updateStressColors(stressByMemberId: Float32Array, hoveredMemberId: number | null): void {
    if (!this._xrayEnabled) {
      // Only touch instance colors when hover changed in PBR mode
      if (hoveredMemberId === this._lastHoveredMemberId) return;

      if (this._lastHoveredMemberId !== null) {
        this._setMemberColor(this._lastHoveredMemberId, this._baseWhite);
      }
      if (hoveredMemberId !== null) {
        this._setMemberColor(hoveredMemberId, this._hoverWarmTint);
      }
      this._lastHoveredMemberId = hoveredMemberId;
      this._commitColors();
      return;
    }

    this._lastHoveredMemberId = hoveredMemberId;

    for (let i = 0; i < this._loadedMemberIds.length; i++) {
      const id = this._loadedMemberIds[i];
      const rawStress = id >= 0 && id < stressByMemberId.length ? stressByMemberId[id] : 0;
      const s = rawStress < 0 ? 0 : rawStress > 1.2 ? 1.2 : rawStress;

      // 0.0 deep cool blue -> 0.35 cyan -> 0.65 amber -> 0.85+ critical red
      if (s <= 0.35) {
        this._color.lerpColors(this._stressBlue, this._stressCyan, s / 0.35);
      } else if (s <= 0.65) {
        this._color.lerpColors(this._stressCyan, this._stressAmber, (s - 0.35) / 0.3);
      } else {
        const t = Math.min(1, (s - 0.65) / 0.2);
        this._color.lerpColors(this._stressAmber, this._stressRed, t);
      }

      if (hoveredMemberId === id) {
        this._color.lerp(this._baseWhite, 0.28);
      }

      this._setMemberColor(id, this._color);
    }

    this._commitColors();
  }

  public setHoverHighlight(
    memberId: number | null,
    hitPoint?: Vec3,
    hitNormal?: Vec3,
    activeChargeType?: ChargeType,
    flipKicker?: boolean
  ): void {
    if (memberId === null) {
      this._hoverOutline.visible = false;
      this._reticleGroup.visible = false;
      return;
    }

    let hx = 0;
    let hy = 0;
    let hz = 0;
    let px = 0;
    let py = 0;
    let pz = 0;
    let qx = 0;
    let qy = 0;
    let qz = 0;
    let qw = 1;
    let valid = false;

    if (this._useFlatLookup) {
      if (memberId >= 0 && memberId < this._slotMatIdx.length && this._slotMatIdx[memberId] >= 0 && !this._slotHidden[memberId]) {
        hx = this._slotHX[memberId];
        hy = this._slotHY[memberId];
        hz = this._slotHZ[memberId];
        px = this._slotPX[memberId];
        py = this._slotPY[memberId];
        pz = this._slotPZ[memberId];
        qx = this._slotQX[memberId];
        qy = this._slotQY[memberId];
        qz = this._slotQZ[memberId];
        qw = this._slotQW[memberId];
        valid = true;
      }
    } else {
      const entry = this._sparseMap.get(memberId);
      if (entry && !entry.hidden) {
        hx = entry.hx;
        hy = entry.hy;
        hz = entry.hz;
        px = entry.px;
        py = entry.py;
        pz = entry.pz;
        qx = entry.qx;
        qy = entry.qy;
        qz = entry.qz;
        qw = entry.qw;
        valid = true;
      }
    }

    if (!valid) {
      this._hoverOutline.visible = false;
      this._reticleGroup.visible = false;
      return;
    }

    const chargeColor = activeChargeType ? CHARGE_CATALOG[activeChargeType].colorHex : 0xfacc15;
    this._hoverOutlineMat.color.setHex(chargeColor);
    this._hoverOutline.position.set(px, py, pz);
    this._hoverOutline.quaternion.set(qx, qy, qz, qw);
    this._hoverOutline.scale.set(hx * 2 + 0.08, hy * 2 + 0.08, hz * 2 + 0.08);
    this._hoverOutline.visible = true;

    if (hitPoint && hitNormal) {
      this._normalVec.set(hitNormal.x, hitNormal.y, hitNormal.z);
      if (this._normalVec.lengthSq() > 0.0001) {
        this._normalVec.normalize();
      } else {
        this._normalVec.set(0, 1, 0);
      }

      this._reticleGroup.position.set(
        hitPoint.x + this._normalVec.x * 0.06,
        hitPoint.y + this._normalVec.y * 0.06,
        hitPoint.z + this._normalVec.z * 0.06
      );
      this._reticleGroup.visible = true;

      this._reticleRingMat.color.setHex(chargeColor);
      this._reticleRing.quaternion.setFromUnitVectors(this._zAxis, this._normalVec);

      if (activeChargeType === 'kicker') {
        this._reticleArrowMat.color.setHex(chargeColor);
        const sign = flipKicker ? 1 : -1;
        this._pushDir.copy(this._normalVec).multiplyScalar(sign).normalize();
        this._reticleArrow.quaternion.setFromUnitVectors(this._yAxis, this._pushDir);
        this._reticleArrow.visible = true;
      } else {
        this._reticleArrow.visible = false;
      }
    } else {
      this._reticleGroup.visible = false;
    }
  }

  public getRaycastTargets(): THREE.InstancedMesh[] {
    const targets: THREE.InstancedMesh[] = [];
    for (let m = 0; m < this._meshes.length; m++) {
      if (this._meshes[m].count > 0) {
        targets.push(this._meshes[m]);
      }
    }
    return targets;
  }

  public resolveHit(mesh: THREE.Object3D, instanceId: number): number | null {
    if (instanceId < 0) return null;
    for (let m = 0; m < this._meshes.length; m++) {
      if (this._meshes[m] === mesh) {
        if (instanceId >= this._meshes[m].count) return null;
        const memberId = this._memberIdsBySlot[m][instanceId];
        if (this._useFlatLookup) {
          if (memberId >= 0 && memberId < this._slotHidden.length && this._slotHidden[memberId]) {
            return null;
          }
        } else {
          const entry = this._sparseMap.get(memberId);
          if (entry?.hidden) return null;
        }
        return memberId;
      }
    }
    return null;
  }

  private _setMemberColor(memberId: number, color: THREE.Color): void {
    if (this._useFlatLookup) {
      if (memberId < 0 || memberId >= this._slotMatIdx.length) return;
      const matIdx = this._slotMatIdx[memberId];
      if (matIdx < 0) return;
      this._meshes[matIdx].setColorAt(this._slotInstIdx[memberId], color);
      this._dirtyColors[matIdx] = 1;
      return;
    }
    const entry = this._sparseMap.get(memberId);
    if (!entry) return;
    this._meshes[entry.matIdx].setColorAt(entry.instIdx, color);
    this._dirtyColors[entry.matIdx] = 1;
  }

  private _commitColors(): void {
    for (let m = 0; m < MATERIAL_ORDER.length; m++) {
      if (this._dirtyColors[m]) {
        const mesh = this._meshes[m];
        if (mesh.instanceColor) {
          mesh.instanceColor.needsUpdate = true;
        }
        this._dirtyColors[m] = 0;
      }
    }
  }

  public dispose(): void {
    this._unitBox.dispose();
    this._xrayOpaqueMat.dispose();
    this._xrayGlassMat.dispose();
    this._hoverOutline.geometry.dispose();
    this._hoverOutlineMat.dispose();
    this._reticleRing.geometry.dispose();
    this._reticleRingMat.dispose();
    this._reticleArrow.traverse((child) => {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
      }
    });
    this._reticleArrowMat.dispose();
    this.group.parent?.remove(this.group);
  }
}
