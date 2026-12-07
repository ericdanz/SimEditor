import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface LoadedSceneStats {
  url: string;
  meshCount: number;
  taggedCount: number;
  size: THREE.Vector3;
}

export class SceneManager {
  private readonly loader = new GLTFLoader();
  private readonly container = new THREE.Group();
  private currentRoot: THREE.Object3D | null = null;

  constructor(parentScene: THREE.Scene) {
    this.container.name = 'SimEditor_LoadedScene';
    parentScene.add(this.container);
  }

  get root(): THREE.Group {
    return this.container;
  }

  async load(url: string, cacheBust = false): Promise<LoadedSceneStats> {
    const requestUrl = cacheBust ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
    const gltf = await this.loader.loadAsync(requestUrl);
    const nextRoot = gltf.scene;

    let meshCount = 0;
    let taggedCount = 0;

    nextRoot.traverse((obj) => {
      if (obj.userData && typeof obj.userData.sim_id === 'string') {
        taggedCount += 1;
      }
      if (obj instanceof THREE.Mesh) {
        meshCount += 1;
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    if (this.currentRoot) {
      this.container.remove(this.currentRoot);
      this.disposeObject(this.currentRoot);
    }

    this.currentRoot = nextRoot;
    this.container.add(nextRoot);

    const bounds = new THREE.Box3().setFromObject(nextRoot);
    const size = new THREE.Vector3();
    bounds.getSize(size);

    return {
      url,
      meshCount,
      taggedCount,
      size,
    };
  }

  private disposeObject(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.geometry?.dispose();

      const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const material of materials) {
        if (!material) continue;
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture) {
            value.dispose();
          }
        }
        material.dispose();
      }
    });
  }
}
