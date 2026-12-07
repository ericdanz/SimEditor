import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const DESKTOP_MOVE_SPEED = 3.2;

export class DesktopControls {
  private readonly controls: OrbitControls;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly pressedKeys = new Set<string>();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly moveDelta = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  private readonly defaultPos = new THREE.Vector3(0, 1.65, 2.9);
  private readonly defaultTarget = new THREE.Vector3(0, 0.9, -0.6);

  constructor(camera: THREE.PerspectiveCamera, domElement: HTMLElement) {
    this.camera = camera;
    this.controls = new OrbitControls(camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxDistance = 30;
    this.controls.minDistance = 0.4;

    this.reset();

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
  }

  set enabled(value: boolean) {
    this.controls.enabled = value;
  }

  setDefaultView(pos: THREE.Vector3, target: THREE.Vector3, applyNow = true): void {
    this.defaultPos.copy(pos);
    this.defaultTarget.copy(target);
    if (applyNow) {
      this.reset();
    }
  }

  reset(): void {
    this.camera.position.copy(this.defaultPos);
    this.controls.target.copy(this.defaultTarget);
    this.controls.update();
  }

  update(deltaSeconds: number): void {
    if (!this.controls.enabled) return;

    this.moveDelta.set(0, 0, 0);

    if (this.pressedKeys.size > 0) {
      this.camera.getWorldDirection(this.forward);
      this.forward.y = 0;
      if (this.forward.lengthSq() > 1e-6) {
        this.forward.normalize();
      }
      this.right.crossVectors(this.forward, this.up).normalize();

      if (this.pressedKeys.has('KeyW')) this.moveDelta.add(this.forward);
      if (this.pressedKeys.has('KeyS')) this.moveDelta.sub(this.forward);
      if (this.pressedKeys.has('KeyD')) this.moveDelta.add(this.right);
      if (this.pressedKeys.has('KeyA')) this.moveDelta.sub(this.right);
      if (this.pressedKeys.has('KeyE')) this.moveDelta.y += 1;
      if (this.pressedKeys.has('KeyQ')) this.moveDelta.y -= 1;

      if (this.moveDelta.lengthSq() > 0) {
        this.moveDelta.normalize().multiplyScalar(DESKTOP_MOVE_SPEED * deltaSeconds);
        this.camera.position.add(this.moveDelta);
        this.controls.target.add(this.moveDelta);
      }
    }

    this.controls.update();
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (
      document.activeElement instanceof HTMLInputElement ||
      document.activeElement instanceof HTMLTextAreaElement
    ) {
      return;
    }
    if (event.code === 'KeyR') {
      this.reset();
      return;
    }
    this.pressedKeys.add(event.code);
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.pressedKeys.delete(event.code);
  };
}
