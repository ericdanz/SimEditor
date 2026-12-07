import * as THREE from 'three';
import { XRHandModelFactory } from 'three/examples/jsm/webxr/XRHandModelFactory.js';

const MOVE_SPEED_MPS = 2.0;
const MOVE_DEADZONE = 0.16;
const SNAP_TURN_RAD = THREE.MathUtils.degToRad(30);
const SNAP_TRIGGER_THRESHOLD = 0.65;
const SNAP_RESET_THRESHOLD = 0.25;
const DEFAULT_RAY_LENGTH = 5.0;

export interface XRControllerSlot {
  index: number;
  controller: THREE.XRTargetRaySpace;
  grip: THREE.XRGripSpace;
  hand: THREE.XRHandSpace;
  ray: THREE.Line;
  rayMaterial: THREE.LineBasicMaterial;
  inputSource: XRInputSource | null;
}

export interface XRButtonCallbacks {
  onGazeMark?: () => void;
  onUndoNote?: () => void;
}

/**
 * Manages the WebXR player rig, Quest 3 hand tracking models, controller rays,
 * comfortable thumbstick locomotion, and alternative button shortcuts:
 * - Physical 6DOF walking works automatically via the headset tracking space.
 * - Left thumbstick: smooth head-directed walking on the horizontal floor plane.
 * - Right thumbstick (left/right): 30-degree snap turning.
 * - A / X button: mark the object you are currently looking at (gaze fallback).
 * - B / Y button: undo the most recent comment bubble.
 */
export class XRLocomotion {
  readonly rig = new THREE.Group();
  readonly slots: XRControllerSlot[] = [];

  private readonly renderer: THREE.WebGLRenderer;
  private readonly callbacks: XRButtonCallbacks;
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private snapReady = true;
  private readonly prevButtonStates = new Map<string, boolean>();

  constructor(
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera,
    initialPosition = new THREE.Vector3(0, 0, 2.3),
    callbacks: XRButtonCallbacks = {}
  ) {
    this.renderer = renderer;
    this.callbacks = callbacks;
    this.rig.name = 'XR_PlayerRig';
    this.rig.position.copy(initialPosition);
    this.rig.add(camera);

    this.setupInputs();
  }

  private setupInputs(): void {
    const handModelFactory = new XRHandModelFactory();

    const gripGeometry = new THREE.SphereGeometry(0.022, 12, 12);
    const gripMaterial = new THREE.MeshStandardMaterial({
      color: 0xdbe6f5,
      roughness: 0.4,
      metalness: 0.2,
    });

    for (let i = 0; i < 2; i += 1) {
      const controller = this.renderer.xr.getController(i);

      const rayGeometry = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, -1),
      ]);
      const rayMaterial = new THREE.LineBasicMaterial({
        color: 0x7cb7ff,
        transparent: true,
        opacity: 0.55,
      });
      const ray = new THREE.Line(rayGeometry, rayMaterial);
      ray.name = `ControllerRay_${i}`;
      ray.scale.z = DEFAULT_RAY_LENGTH;
      ray.visible = false;
      controller.add(ray);
      this.rig.add(controller);

      const grip = this.renderer.xr.getControllerGrip(i);
      const marker = new THREE.Mesh(gripGeometry, gripMaterial);
      marker.name = `ControllerGrip_${i}`;
      marker.visible = false;
      grip.add(marker);
      this.rig.add(grip);

      // Quest 3 hand tracking spheres model (fully offline, no external CDN fetches)
      const hand = this.renderer.xr.getHand(i);
      hand.add(handModelFactory.createHandModel(hand, 'spheres'));
      this.rig.add(hand);

      const slot: XRControllerSlot = {
        index: i,
        controller,
        grip,
        hand,
        ray,
        rayMaterial,
        inputSource: null,
      };
      this.slots.push(slot);

      controller.addEventListener('connected', (event) => {
        const inputSource = event.data as XRInputSource;
        slot.inputSource = inputSource;
        ray.visible = true;
        // Show sphere grip marker only for handheld controllers (hands already render joints)
        marker.visible = !inputSource.hand;
      });

      controller.addEventListener('disconnected', () => {
        slot.inputSource = null;
        ray.visible = false;
        marker.visible = false;
      });
    }
  }

  setRayVisual(slotIndex: number, hitDistance: number | null, hovering: boolean): void {
    const slot = this.slots[slotIndex];
    if (!slot || !slot.inputSource) return;

    slot.ray.scale.z = hitDistance !== null ? Math.max(0.05, hitDistance) : DEFAULT_RAY_LENGTH;
    slot.rayMaterial.color.setHex(hovering ? 0x5ce1ff : 0x7cb7ff);
    slot.rayMaterial.opacity = hovering ? 0.92 : 0.42;
  }

  reset(position = new THREE.Vector3(0, 0, 2.3), yawRad = 0): void {
    this.rig.position.copy(position);
    this.rig.rotation.set(0, yawRad, 0);
  }

  update(deltaSeconds: number): void {
    if (!this.renderer.xr.isPresenting) return;
    const session = this.renderer.xr.getSession();
    if (!session) return;

    const xrCamera = this.renderer.xr.getCamera();
    xrCamera.getWorldDirection(this.forward);
    this.forward.y = 0;
    if (this.forward.lengthSq() > 1e-6) {
      this.forward.normalize();
    } else {
      this.forward.set(0, 0, -1);
    }
    this.right.crossVectors(this.forward, this.up).normalize();

    for (const source of session.inputSources) {
      const gamepad = source.gamepad;
      if (!gamepad) continue;

      // Handle thumbstick locomotion
      if (gamepad.axes.length >= 2) {
        const stickX = gamepad.axes.length >= 4 ? gamepad.axes[2] : gamepad.axes[0];
        const stickY = gamepad.axes.length >= 4 ? gamepad.axes[3] : gamepad.axes[1];

        if (source.handedness === 'left') {
          const moveX = Math.abs(stickX) > MOVE_DEADZONE ? stickX : 0;
          const moveY = Math.abs(stickY) > MOVE_DEADZONE ? stickY : 0;
          if (moveX !== 0 || moveY !== 0) {
            this.rig.position.addScaledVector(this.right, moveX * MOVE_SPEED_MPS * deltaSeconds);
            this.rig.position.addScaledVector(this.forward, -moveY * MOVE_SPEED_MPS * deltaSeconds);
          }
        } else if (source.handedness === 'right') {
          if (this.snapReady && Math.abs(stickX) > SNAP_TRIGGER_THRESHOLD) {
            const direction = stickX > 0 ? -1 : 1;
            this.rig.rotation.y += direction * SNAP_TURN_RAD;
            this.snapReady = false;
          } else if (!this.snapReady && Math.abs(stickX) < SNAP_RESET_THRESHOLD) {
            this.snapReady = true;
          }
        }
      }

      // Alternative VR button shortcuts on Quest Touch Plus controllers:
      // buttons[4] = A (right) / X (left) -> Gaze mark
      // buttons[5] = B (right) / Y (left) -> Undo last note
      if (!source.hand && gamepad.buttons.length >= 6) {
        const handKey = source.handedness || 'none';
        const primaryKey = `${handKey}:primary`;
        const secondaryKey = `${handKey}:secondary`;

        const primaryPressed = Boolean(gamepad.buttons[4]?.pressed);
        const secondaryPressed = Boolean(gamepad.buttons[5]?.pressed);

        if (primaryPressed && !this.prevButtonStates.get(primaryKey)) {
          this.callbacks.onGazeMark?.();
        }
        if (secondaryPressed && !this.prevButtonStates.get(secondaryKey)) {
          this.callbacks.onUndoNote?.();
        }

        this.prevButtonStates.set(primaryKey, primaryPressed);
        this.prevButtonStates.set(secondaryKey, secondaryPressed);
      }
    }
  }
}
