// An effect of this game. The game and the studio's Game look run this same file, so what you see
// there is what the game shows. This is a starting shape: it only darkens the character. Replace the
// two marked places with the real look, and keep the fields in extension.json in step.
//
// Rules: one plain .js file that imports only "three" and "three/addons/...". Change only what hangs
// under `root`. The default values must give the character as it was. `tick(seconds)` gets the time
// of the clip, also while it is paused, so never read a clock.

/** `root` is the character, `size` its rough size, `values` one value for each field. */
export function mount({ root, values }) {
  const uniforms = { uStrength: { value: 0 }, uTime: { value: 0 } };
  const swaps = [];
  const own = (base) => {
    const material = base.clone();
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      // 1. THE LOOK. uTime is there for movement.
      shader.fragmentShader = `uniform float uStrength, uTime;\n${shader.fragmentShader.replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        diffuseColor.rgb *= mix(1.0, 0.4, uStrength);`,
      )}`;
    };
    material.customProgramCacheKey = () => "__ID__";
    return material;
  };
  root.traverse((node) => {
    if (!node.isMesh) return;
    const before = node.material;
    node.material = Array.isArray(before) ? before.map(own) : own(before);
    swaps.push([node, before]);
  });
  const effect = {
    set(next) {
      // 2. THE FIELDS.
      uniforms.uStrength.value = next.strength;
    },
    tick(seconds) {
      uniforms.uTime.value = seconds;
    },
    dispose() {
      for (const [node, before] of swaps) {
        for (const material of [node.material].flat()) material.dispose();
        node.material = before;
      }
    },
    // Shown as advice in Export.
    check: () => [{ ok: swaps.length > 0, text: "The character has a mesh to work on" }],
  };
  effect.set(values);
  return effect;
}
