import * as THREE from 'three';
import type { BubbleActionTarget, CommentBubbleManager } from './commentBubbles';
import { formatObjectName } from './commentBubbles';
import type { CreateNoteInput, NoteSource, SceneNote } from './types';
import type { XRLocomotion } from './xrLocomotion';

interface RayHitInfo {
  mesh: THREE.Mesh;
  targetObject: THREE.Object3D;
  objectName: string;
  blenderName?: string;
  simId?: string;
  simCategory?: string;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

interface PillHitInfo {
  mesh: THREE.Mesh;
  target: BubbleActionTarget;
  distance: number;
}

interface HighlightBackup {
  material: THREE.MeshStandardMaterial;
  emissive: THREE.Color;
  emissiveIntensity: number;
}

const PINCH_COOLDOWN_MS = 280;
const MAX_PICK_DISTANCE = 14;

const ACTION_LABELS: Record<BubbleActionTarget['action'], string> = {
  resolve: '✓ Resolve',
  undo: '↩ Undo',
  apply: '✦ Apply to Scene',
  dismiss: '× Dismiss',
};

/**
 * Handles raycasting against both 3D comment action pills (Resolve/Undo/Apply/Dismiss)
 * and 3D scene objects via:
 * - Meta Quest 3 Hand Pinch (thumb + index finger -> WebXR `select`)
 * - Meta Quest 3 Controller Trigger (WebXR `select`)
 * - Head Gaze fallback (A/X button in VR or M on desktop)
 * - Desktop mouse click (short click without dragging)
 */
export class ObjectMarker {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sceneRoot: THREE.Object3D;
  private readonly bubbles: CommentBubbleManager;
  private readonly xrLocomotion: XRLocomotion;
  private readonly onMarked?: (note: SceneNote) => void;
  private readonly onHoverChanged?: (label: string | null) => void;
  private readonly onBeforeMark?: () => boolean;
  private readonly onActionPillSelected?: (target: BubbleActionTarget) => void;

  private readonly raycaster = new THREE.Raycaster();
  private readonly tempMatrix = new THREE.Matrix4();
  private readonly tempOrigin = new THREE.Vector3();
  private readonly tempDirection = new THREE.Vector3();
  private readonly tempNormal = new THREE.Vector3();
  private readonly normalMatrix = new THREE.Matrix3();
  private readonly lookUp = new THREE.Vector3(0, 0, 1);
  private readonly pointerNdc = new THREE.Vector2();

  private readonly reticle: THREE.Group;
  private readonly lastMarkTimeBySlot = new Map<number, number>();
  private hoveredMesh: THREE.Mesh | null = null;
  private hoveredPillLabel: string | null = null;
  private highlightBackups: HighlightBackup[] = [];
  private desktopPointerActive = false;
  private pointerDownPos = { x: 0, y: 0 };
  private audioCtx: AudioContext | null = null;

  constructor(options: {
    scene: THREE.Scene;
    renderer: THREE.WebGLRenderer;
    camera: THREE.PerspectiveCamera;
    sceneRoot: THREE.Object3D;
    bubbles: CommentBubbleManager;
    xrLocomotion: XRLocomotion;
    onMarked?: (note: SceneNote) => void;
    onHoverChanged?: (label: string | null) => void;
    onBeforeMark?: () => boolean;
    onActionPillSelected?: (target: BubbleActionTarget) => void;
  }) {
    this.renderer = options.renderer;
    this.camera = options.camera;
    this.sceneRoot = options.sceneRoot;
    this.bubbles = options.bubbles;
    this.xrLocomotion = options.xrLocomotion;
    this.onMarked = options.onMarked;
    this.onHoverChanged = options.onHoverChanged;
    this.onBeforeMark = options.onBeforeMark;
    this.onActionPillSelected = options.onActionPillSelected;

    this.raycaster.far = MAX_PICK_DISTANCE;

    this.reticle = new THREE.Group();
    this.reticle.name = 'SimEditor_HoverReticle';
    this.reticle.visible = false;

    const ringGeo = new THREE.RingGeometry(0.022, 0.036, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x5ce1ff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
      depthTest: true,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    this.reticle.add(ring);

    const centerGeo = new THREE.CircleGeometry(0.008, 16);
    const centerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.95,
    });
    const center = new THREE.Mesh(centerGeo, centerMat);
    center.position.z = 0.001;
    this.reticle.add(center);

    options.scene.add(this.reticle);

    this.bindXRSelectEvents();
    this.bindDesktopEvents();
  }

  private bindXRSelectEvents(): void {
    for (const slot of this.xrLocomotion.slots) {
      slot.controller.addEventListener('select', (event) => {
        const now = performance.now();
        const prev = this.lastMarkTimeBySlot.get(slot.index) ?? 0;
        if (now - prev < PINCH_COOLDOWN_MS) return;
        this.lastMarkTimeBySlot.set(slot.index, now);

        if (this.onBeforeMark?.()) {
          return;
        }

        const inputSource = (event.data as XRInputSource | undefined) ?? slot.inputSource;
        const actuator = inputSource?.gamepad?.hapticActuators?.[0] as
          | { pulse?: (value: number, duration: number) => Promise<boolean> }
          | undefined;

        // Priority 1: Check if user pinched/pulled trigger on a 3D Resolve/Undo/Apply/Dismiss pill
        const pillHit = this.raycastPillsFromObject(slot.controller);
        if (pillHit) {
          actuator?.pulse?.(0.4, 30);
          this.playActionChime(pillHit.target.action);
          this.onActionPillSelected?.(pillHit.target);
          return;
        }

        // Priority 2: Mark the 3D scene object (controller/hand ray, fallback to head gaze)
        const isHand = Boolean(inputSource?.hand);
        const source: NoteSource = isHand ? 'hand-pinch' : 'controller-trigger';
        const hit = this.raycastSceneFromObject(slot.controller) ?? this.raycastSceneFromGaze();
        if (!hit) return;

        actuator?.pulse?.(0.35, 35);
        void this.commitHit(hit, source);
      });
    }
  }

  private bindDesktopEvents(): void {
    const dom = this.renderer.domElement;

    dom.addEventListener('pointermove', (event) => {
      if (this.renderer.xr.isPresenting) return;
      const rect = dom.getBoundingClientRect();
      this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      this.desktopPointerActive = true;
    });

    dom.addEventListener('pointerleave', () => {
      this.desktopPointerActive = false;
      if (!this.renderer.xr.isPresenting) {
        this.clearAllHover();
      }
    });

    dom.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || this.renderer.xr.isPresenting) return;
      this.pointerDownPos = { x: event.clientX, y: event.clientY };
    });

    dom.addEventListener('pointerup', (event) => {
      if (event.button !== 0 || this.renderer.xr.isPresenting) return;
      const dx = event.clientX - this.pointerDownPos.x;
      const dy = event.clientY - this.pointerDownPos.y;
      if (Math.hypot(dx, dy) > 5) return;

      if (this.onBeforeMark?.()) {
        return;
      }

      const rect = dom.getBoundingClientRect();
      this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

      // Priority 1: Tappable 3D action pills
      const pillHit = this.raycastPillsFromPointer();
      if (pillHit) {
        this.playActionChime(pillHit.target.action);
        this.onActionPillSelected?.(pillHit.target);
        return;
      }

      // Priority 2: Scene mesh
      const hit = this.raycastSceneFromPointer();
      if (!hit) return;
      void this.commitHit(hit, 'desktop-click');
    });

    window.addEventListener('keydown', (event) => {
      if (
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (event.code === 'KeyM') {
        void this.markFromGaze();
      } else if ((event.metaKey || event.ctrlKey) && event.code === 'KeyZ') {
        event.preventDefault();
        void this.bubbles.undoLastNote();
      }
    });
  }

  async markFromGaze(): Promise<SceneNote | null> {
    const hit = this.raycastSceneFromGaze();
    if (!hit) return null;
    return this.commitHit(hit, 'gaze');
  }

  update(): void {
    if (this.renderer.xr.isPresenting) {
      let bestPill: PillHitInfo | null = null;
      let bestHit: RayHitInfo | null = null;
      let anyActiveRay = false;

      for (const slot of this.xrLocomotion.slots) {
        if (!slot.inputSource) continue;
        anyActiveRay = true;

        const pillHit = this.raycastPillsFromObject(slot.controller);
        if (pillHit) {
          this.xrLocomotion.setRayVisual(slot.index, pillHit.distance, true);
          if (!bestPill || pillHit.distance < bestPill.distance) {
            bestPill = pillHit;
          }
          continue;
        }

        const hit = this.raycastSceneFromObject(slot.controller);
        this.xrLocomotion.setRayVisual(slot.index, hit ? hit.distance : null, Boolean(hit));
        if (hit && (!bestHit || hit.distance < bestHit.distance)) {
          bestHit = hit;
        }
      }

      if (bestPill) {
        this.applyPillHover(bestPill);
        return;
      }

      if (!anyActiveRay) {
        bestHit = this.raycastSceneFromGaze();
      }

      if (bestHit) {
        this.bubbles.setHoveredPill(null);
        this.hoveredPillLabel = null;
        this.applySceneHover(bestHit);
      } else {
        this.clearAllHover();
      }
      return;
    }

    if (this.desktopPointerActive) {
      const pillHit = this.raycastPillsFromPointer();
      if (pillHit) {
        this.applyPillHover(pillHit);
        return;
      }

      const hit = this.raycastSceneFromPointer();
      if (hit) {
        this.bubbles.setHoveredPill(null);
        this.hoveredPillLabel = null;
        this.applySceneHover(hit);
      } else {
        this.clearAllHover();
      }
    }
  }

  private setRayFromObject(originObj: THREE.Object3D): void {
    originObj.updateWorldMatrix(true, false);
    this.tempMatrix.identity().extractRotation(originObj.matrixWorld);
    this.tempOrigin.setFromMatrixPosition(originObj.matrixWorld);
    this.tempDirection.set(0, 0, -1).applyMatrix4(this.tempMatrix).normalize();
    this.raycaster.set(this.tempOrigin, this.tempDirection);
  }

  private raycastPillsFromObject(originObj: THREE.Object3D): PillHitInfo | null {
    this.setRayFromObject(originObj);
    return this.intersectPills();
  }

  private raycastPillsFromPointer(): PillHitInfo | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    return this.intersectPills();
  }

  private intersectPills(): PillHitInfo | null {
    const pillMeshes = this.bubbles.getActionPillMeshes();
    if (pillMeshes.length === 0) return null;

    const hits = this.raycaster.intersectObjects(pillMeshes, false);
    for (const hit of hits) {
      if (!(hit.object instanceof THREE.Mesh)) continue;
      const target = this.bubbles.getActionForMesh(hit.object);
      if (target) {
        return {
          mesh: hit.object,
          target,
          distance: hit.distance,
        };
      }
    }
    return null;
  }

  private raycastSceneFromObject(originObj: THREE.Object3D): RayHitInfo | null {
    this.setRayFromObject(originObj);
    return this.intersectScene();
  }

  private raycastSceneFromGaze(): RayHitInfo | null {
    const activeCam = this.renderer.xr.isPresenting ? this.renderer.xr.getCamera() : this.camera;
    activeCam.getWorldPosition(this.tempOrigin);
    activeCam.getWorldDirection(this.tempDirection);
    this.raycaster.set(this.tempOrigin, this.tempDirection);
    return this.intersectScene();
  }

  private raycastSceneFromPointer(): RayHitInfo | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    return this.intersectScene();
  }

  private intersectScene(): RayHitInfo | null {
    const hits = this.raycaster.intersectObject(this.sceneRoot, true);
    for (const hit of hits) {
      if (!(hit.object instanceof THREE.Mesh) || !hit.object.visible) continue;

      const mesh = hit.object;
      const target = this.resolveSemanticObject(mesh);
      const blenderName =
        typeof target.userData?.sim_blender_name === 'string'
          ? target.userData.sim_blender_name
          : typeof mesh.userData?.sim_blender_name === 'string'
            ? mesh.userData.sim_blender_name
            : undefined;
      const objectName = blenderName || target.name || mesh.name || 'Unnamed Object';
      const simId =
        typeof target.userData?.sim_id === 'string' ? target.userData.sim_id : undefined;
      const simCategory =
        typeof target.userData?.sim_category === 'string'
          ? target.userData.sim_category
          : undefined;

      if (hit.face) {
        this.normalMatrix.getNormalMatrix(mesh.matrixWorld);
        this.tempNormal.copy(hit.face.normal).applyMatrix3(this.normalMatrix).normalize();
      } else {
        this.tempNormal.set(0, 1, 0);
      }

      return {
        mesh,
        targetObject: target,
        objectName,
        blenderName,
        simId,
        simCategory,
        point: hit.point.clone(),
        normal: this.tempNormal.clone(),
        distance: hit.distance,
      };
    }
    return null;
  }

  private resolveSemanticObject(mesh: THREE.Mesh): THREE.Object3D {
    let curr: THREE.Object3D | null = mesh;
    while (curr && curr !== this.sceneRoot) {
      if (curr.userData && typeof curr.userData.sim_id === 'string') {
        return curr;
      }
      if (curr.name && !curr.name.startsWith('Scene')) {
        return curr;
      }
      curr = curr.parent;
    }
    return mesh;
  }

  private applyPillHover(hit: PillHitInfo): void {
    this.reticle.visible = false;
    if (this.hoveredMesh) {
      this.restoreHighlight();
      this.hoveredMesh = null;
    }
    this.bubbles.setHoveredPill(hit.mesh);
    this.renderer.domElement.style.cursor = 'pointer';

    const label = ACTION_LABELS[hit.target.action];
    if (this.hoveredPillLabel !== label) {
      this.hoveredPillLabel = label;
      this.onHoverChanged?.(label);
    }
  }

  private applySceneHover(hit: RayHitInfo): void {
    this.renderer.domElement.style.cursor = 'crosshair';
    this.reticle.visible = true;
    this.reticle.position.copy(hit.point).addScaledVector(hit.normal, 0.008);
    this.reticle.quaternion.setFromUnitVectors(this.lookUp, hit.normal);

    if (this.hoveredMesh === hit.mesh) return;
    this.restoreHighlight();

    this.hoveredMesh = hit.mesh;
    const materials = Array.isArray(hit.mesh.material) ? hit.mesh.material : [hit.mesh.material];
    for (const mat of materials) {
      if (mat instanceof THREE.MeshStandardMaterial) {
        this.highlightBackups.push({
          material: mat,
          emissive: mat.emissive.clone(),
          emissiveIntensity: mat.emissiveIntensity,
        });
        mat.emissive.setHex(0x2d7ef7);
        mat.emissiveIntensity = Math.max(mat.emissiveIntensity, 0.35);
      }
    }

    this.onHoverChanged?.(formatObjectName(hit.objectName));
  }

  private clearAllHover(): void {
    this.renderer.domElement.style.cursor = 'default';
    this.reticle.visible = false;
    this.bubbles.setHoveredPill(null);
    let changed = false;

    if (this.hoveredMesh) {
      this.restoreHighlight();
      this.hoveredMesh = null;
      changed = true;
    }
    if (this.hoveredPillLabel) {
      this.hoveredPillLabel = null;
      changed = true;
    }
    if (changed) {
      this.onHoverChanged?.(null);
    }
  }

  private restoreHighlight(): void {
    for (const backup of this.highlightBackups) {
      backup.material.emissive.copy(backup.emissive);
      backup.material.emissiveIntensity = backup.emissiveIntensity;
    }
    this.highlightBackups = [];
  }

  private async commitHit(hit: RayHitInfo, source: NoteSource): Promise<SceneNote | null> {
    this.playTone(580, 880, 0.11);

    const activeCam = this.renderer.xr.isPresenting ? this.renderer.xr.getCamera() : this.camera;
    const camPos = new THREE.Vector3();
    const camQuat = new THREE.Quaternion();
    activeCam.getWorldPosition(camPos);
    activeCam.getWorldQuaternion(camQuat);
    const camFwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camQuat).normalize();
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camQuat).normalize();

    const localPos = hit.targetObject.worldToLocal(hit.point.clone());
    const payload: CreateNoteInput = {
      objectName: hit.objectName,
      blenderName: hit.blenderName,
      simId: hit.simId,
      simCategory: hit.simCategory,
      worldPosition: [
        Number(hit.point.x.toFixed(4)),
        Number(hit.point.y.toFixed(4)),
        Number(hit.point.z.toFixed(4)),
      ],
      surfaceNormal: [
        Number(hit.normal.x.toFixed(4)),
        Number(hit.normal.y.toFixed(4)),
        Number(hit.normal.z.toFixed(4)),
      ],
      localPosition: [
        Number(localPos.x.toFixed(4)),
        Number(localPos.y.toFixed(4)),
        Number(localPos.z.toFixed(4)),
      ],
      cameraPosition: [
        Number(camPos.x.toFixed(4)),
        Number(camPos.y.toFixed(4)),
        Number(camPos.z.toFixed(4)),
      ],
      cameraForward: [
        Number(camFwd.x.toFixed(4)),
        Number(camFwd.y.toFixed(4)),
        Number(camFwd.z.toFixed(4)),
      ],
      cameraRight: [
        Number(camRight.x.toFixed(4)),
        Number(camRight.y.toFixed(4)),
        Number(camRight.z.toFixed(4)),
      ],
      source,
    };

    const created = await this.bubbles.createNote(payload);
    if (created) {
      this.onMarked?.(created);
    }
    return created;
  }

  private playActionChime(action: BubbleActionTarget['action']): void {
    if (action === 'resolve') {
      this.playTone(660, 1046, 0.14);
    } else if (action === 'undo') {
      this.playTone(540, 360, 0.14);
    } else if (action === 'apply') {
      this.playTone(480, 740, 0.13);
    } else {
      this.playTone(420, 320, 0.09);
    }
  }

  private playTone(startHz: number, endHz: number, durationSec: number): void {
    try {
      const AudioContextCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextCtor) return;
      if (!this.audioCtx) {
        this.audioCtx = new AudioContextCtor();
      }
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume();
      }

      const now = this.audioCtx.currentTime;
      const osc = this.audioCtx.createOscillator();
      const gain = this.audioCtx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(startHz, now);
      osc.frequency.exponentialRampToValueAtTime(endHz, now + durationSec * 0.7);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + durationSec);

      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + durationSec + 0.01);
    } catch {
      // Optional audio feedback
    }
  }
}
