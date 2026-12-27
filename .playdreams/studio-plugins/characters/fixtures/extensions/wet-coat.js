// TEST FIXTURE, not a shipped extension: a game's own effect file (plan 2026-12-23, section 4).
// Ten fur shells, plus wetness as lower roughness and a darker coat.
import * as THREE from "three";

const SHELLS = 10;

function coatMaterial(base, uniforms) {
  const material = base.clone();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = `uniform float uWet;\n${shader.fragmentShader.replace(
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>
      roughnessFactor = mix(roughnessFactor, 0.12, uWet);
      diffuseColor.rgb *= mix(1.0, 0.55, uWet);`,
    )}`;
  };
  material.customProgramCacheKey = () => "wet-coat";
  return material;
}

function shellMaterial(base, uniforms, height, radius) {
  const material = base.clone();
  material.transparent = true;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, { uHeight: { value: height }, uRadius: { value: radius } });
    shader.vertexShader = `uniform float uFur, uHeight, uTime, uRadius;
    varying vec3 vCoat;
    ${shader.vertexShader.replace(
      "#include <begin_vertex>",
      `vCoat = position;
      vec3 transformed = position + normal * uFur * uHeight * uRadius;
      transformed.x += sin(uTime * 3.0 + position.y * 9.0 / uRadius) * uFur * uHeight * uHeight * uRadius * 0.4;`,
    )}`;
    shader.fragmentShader = `uniform float uHeight, uFur, uRadius;
    varying vec3 vCoat;
    ${shader.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      float strand = fract(sin(dot(floor(vCoat * 90.0 / uRadius), vec3(12.9, 78.2, 37.7))) * 43758.5);
      if (uFur <= 0.0 || strand < uHeight) discard;`,
    )}`;
  };
  material.customProgramCacheKey = () => "wet-coat-shell";
  return material;
}

export function mount({ root, values }) {
  const uniforms = { uWet: { value: 0 }, uFur: { value: 0 }, uTime: { value: 0 } };
  const coats = [];
  const shells = [];
  root.traverse((node) => {
    if (!node.isMesh) return;
    node.geometry.computeBoundingSphere();
    const radius = node.geometry.boundingSphere.radius;
    coats.push([node, node.material, coatMaterial(node.material, uniforms)]);
    for (let i = 1; i <= SHELLS; i++) {
      const material = shellMaterial(node.material, uniforms, i / SHELLS, radius);
      const shell = node.isSkinnedMesh
        ? new THREE.SkinnedMesh(node.geometry, material)
        : new THREE.Mesh(node.geometry, material);
      if (node.isSkinnedMesh) shell.bind(node.skeleton, node.bindMatrix);
      shells.push([node, shell]);
    }
  });
  for (const [node, , wet] of coats) node.material = wet;
  for (const [node, shell] of shells) node.parent.add(shell);
  const effect = {
    set(next) {
      uniforms.uWet.value = next.wetness;
      uniforms.uFur.value = next.fur;
    },
    tick(seconds) {
      uniforms.uTime.value = seconds;
    },
    dispose() {
      for (const [, shell] of shells) {
        shell.removeFromParent();
        shell.material.dispose();
      }
      for (const [node, base, wet] of coats) {
        node.material = base;
        wet.dispose();
      }
    },
    check: () => [{ ok: coats.length > 0, text: "Coat material found" }],
  };
  effect.set(values);
  return effect;
}
