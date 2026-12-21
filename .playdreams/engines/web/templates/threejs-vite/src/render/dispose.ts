// Disposal discipline. three.js does NOT garbage-collect GPU resources — every
// geometry, material and texture holds a WebGL handle that leaks until you call
// .dispose(). This walks an Object3D subtree and releases all three, so a restart
// (reseed rebuilds the arena) never accumulates GPU memory across rounds.
// Lifted from the LeanEntropy/threejs-phaser-game-skills fork (MIT).

import type * as THREE from "three";

export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((object: THREE.Object3D) => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : mesh.material
        ? [mesh.material]
        : [];
    for (const material of materials) {
      disposeMaterial(material);
    }
  });
}

function disposeMaterial(material: THREE.Material): void {
  // Release any texture maps the material references before the material itself.
  const values = Object.values(material as unknown as Record<string, unknown>);
  for (const value of values) {
    if (isThreeTexture(value)) {
      value.dispose();
    }
  }
  material.dispose();
}

function isThreeTexture(value: unknown): value is THREE.Texture {
  return Boolean(
    value && typeof value === "object" && (value as { isTexture?: boolean }).isTexture,
  );
}
