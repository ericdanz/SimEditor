import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface SceneSpawnMeta {
  source: string;
  xrPosition: [number, number, number];
  xrYawRad: number;
  desktopPosition: [number, number, number];
  desktopTarget: [number, number, number];
}

export interface LoadedSceneStats {
  url: string;
  meshCount: number;
  taggedCount: number;
  size: THREE.Vector3;
  spawn: SceneSpawnMeta | null;
}

const SHADOW_CAST_MESH_BUDGET = 120;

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
    const suffix = cacheBust ? `${url.includes('?') ? '&' : '?'}t=${Date.now()}` : '';
    const requestUrl = `${url}${suffix}`;
    const metaBase = url.replace(/\.(glb|gltf)$/i, '.meta.json');
    const metaUrl = `${metaBase}${suffix}`;

    const [gltf, spawn] = await Promise.all([
      this.loader.loadAsync(requestUrl),
      this.fetchSpawnMeta(metaUrl),
    ]);
    const nextRoot = gltf.scene;

    const meshes: THREE.Mesh[] = [];
    let taggedCount = 0;

    nextRoot.traverse((obj) => {
      if (obj.userData && typeof obj.userData.sim_id === 'string') {
        taggedCount += 1;
      }
      if (obj instanceof THREE.Mesh) {
        meshes.push(obj);
      }
    });

    // Keep real-time shadow casting on small scenes, and favor high Quest 3 FPS on dense industrial scenes
    const enableShadows = meshes.length <= SHADOW_CAST_MESH_BUDGET;
    for (const mesh of meshes) {
      mesh.castShadow = enableShadows;
      mesh.receiveShadow = enableShadows;
    }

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
      meshCount: meshes.length,
      taggedCount,
      size,
      spawn,
    };
  }

  private async fetchSpawnMeta(metaUrl: string): Promise<SceneSpawnMeta | null> {
    try {
      const res = await fetch(metaUrl);
      if (!res.ok) return null;
      const data = (await res.json()) as { spawn?: SceneSpawnMeta };
      return data.spawn ?? null;
    } catch {
      return null;
    }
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
