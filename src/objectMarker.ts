import * as THREE from 'three';
import type { CommentBubbleManager } from './commentBubbles';
import { formatObjectName } from './commentBubbles';
import type { CreateNoteInput, NoteSource, SceneNote } from './types';
import type { XRLocomotion } from './xrLocomotion';

interface RayHitInfo {
  mesh: THREE.Mesh;
  targetObject: THREE.Object3D;
  objectName: string;
  simId?: string;
  simCategory?: string;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

interface HighlightBackup {
  material: THREE.MeshStandardMaterial;
  emissive: THREE.Color;
  emissiveIntensity: number;
}

const PINCH_COOLDOWN_MS = 280;
const MAX_PICK_DISTANCE = 14;

/**
 * Handles raycasting, hover reticle/highlighting, and placing 3D comment bubbles via:
 * - Meta Quest 3 Hand Pinch (thumb + index finger -> WebXR `select`)
 * - Meta Quest 3 Controller Trigger (WebXR `select`)
 * - Head Gaze fallback (A/X button in VR or M/Space on desktop)
 * - Desktop mouse click (short click without dragging)
 */
export class ObjectMarker {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sceneRoot: THREE.Object3D;
  private readonly bubbles: CommentBubbleManager;
  private readonly xrLocomotion: XRLocomotion;
  private readonly onMarked?: (note: SceneNote) => void;
  private readonly onHoverChanged?: (objectName: string | null) => void;
  private readonly onBeforeMark?: () => boolean;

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
    onHoverChanged?: (objectName: string | null) => void;
    /** Return true to consume the select/click action (e.g., to stop active voice recording). */
    onBeforeMark?: () => boolean;
  }) {
    this.renderer = options.renderer;
    this.camera = options.camera;
    this.sceneRoot = options.sceneRoot;
    this.bubbles = options.bubbles;
    this.xrLocomotion = options.xrLocomotion;
    this.onMarked = options.onMarked;
    this.onHoverChanged = options.onHoverChanged;
    this.onBeforeMark = options.onBeforeMark;

    this.raycaster.far = MAX_PICK_DISTANCE;

    // Glowing surface reticle ring + center dot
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
        const isHand = Boolean(inputSource?.hand);
        const source: NoteSource = isHand ? 'hand-pinch' : 'controller-trigger';

        // Raycast from pinching hand / controller; if it misses, fall back to head gaze
        const hit = this.raycastFromObject(slot.controller) ?? this.raycastFromGaze();
        if (!hit) return;

        // Brief haptic feedback for Quest controllers
        const actuator = inputSource?.gamepad?.hapticActuators?.[0] as
          | { pulse?: (value: number, duration: number) => Promise<boolean> }
          | undefined;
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
        this.clearHover();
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
      // Ignore orbit drags
      if (Math.hypot(dx, dy) > 5) return;

      if (this.onBeforeMark?.()) {
        return;
      }

      const rect = dom.getBoundingClientRect();
      this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

      const hit = this.raycastFromPointer();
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
    const hit = this.raycastFromGaze();
    if (!hit) return null;
    return this.commitHit(hit, 'gaze');
  }

  update(): void {
    if (this.renderer.xr.isPresenting) {
      let bestHit: RayHitInfo | null = null;
      let anyActiveRay = false;

      for (const slot of this.xrLocomotion.slots) {
        if (!slot.inputSource) continue;
        anyActiveRay = true;
        const hit = this.raycastFromObject(slot.controller);
        this.xrLocomotion.setRayVisual(slot.index, hit ? hit.distance : null, Boolean(hit));
        if (hit && (!bestHit || hit.distance < bestHit.distance)) {
          bestHit = hit;
        }
      }

      // If no hands or controllers are visible, fall back to subtle gaze targeting
      if (!anyActiveRay) {
        bestHit = this.raycastFromGaze();
      }

      if (bestHit) {
        this.applyHover(bestHit);
      } else {
        this.clearHover();
      }
      return;
    }

    // Desktop hover preview
    if (this.desktopPointerActive) {
      const hit = this.raycastFromPointer();
      if (hit) {
        this.applyHover(hit);
      } else {
        this.clearHover();
      }
    }
  }

  private raycastFromObject(originObj: THREE.Object3D): RayHitInfo | null {
    originObj.updateWorldMatrix(true, false);
    this.tempMatrix.identity().extractRotation(originObj.matrixWorld);
    this.tempOrigin.setFromMatrixPosition(originObj.matrixWorld);
    this.tempDirection.set(0, 0, -1).applyMatrix4(this.tempMatrix).normalize();

    this.raycaster.set(this.tempOrigin, this.tempDirection);
    return this.intersectScene();
  }

  private raycastFromGaze(): RayHitInfo | null {
    const activeCam = this.renderer.xr.isPresenting ? this.renderer.xr.getCamera() : this.camera;
    activeCam.getWorldPosition(this.tempOrigin);
    activeCam.getWorldDirection(this.tempDirection);
    this.raycaster.set(this.tempOrigin, this.tempDirection);
    return this.intersectScene();
  }

  private raycastFromPointer(): RayHitInfo | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    return this.intersectScene();
  }

  private intersectScene(): RayHitInfo | null {
    const hits = this.raycaster.intersectObject(this.sceneRoot, true);
    for (const hit of hits) {
      if (!(hit.object instanceof THREE.Mesh) || !hit.object.visible) continue;

      const mesh = hit.object;
      const target = this.resolveSemanticObject(mesh);
      const objectName = target.name || mesh.name || 'Unnamed Object';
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

  private applyHover(hit: RayHitInfo): void {
    // Snap reticle flush to hit surface normal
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

  private clearHover(): void {
    this.reticle.visible = false;
    if (this.hoveredMesh) {
      this.restoreHighlight();
      this.hoveredMesh = null;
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
    this.playConfirmChime();

    const localPos = hit.targetObject.worldToLocal(hit.point.clone());
    const payload: CreateNoteInput = {
      objectName: hit.objectName,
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
      source,
    };

    const created = await this.bubbles.createNote(payload);
    if (created) {
      this.onMarked?.(created);
    }
    return created;
  }

  /** Subtle spatial-UI pop sound when placing a comment bubble. */
  private playConfirmChime(): void {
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
      osc.frequency.setValueAtTime(580, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.12);

      osc.connect(gain);
      gain.connect(this.audioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.13);
    } catch {
      // Audio feedback is optional
    }
  }
}
