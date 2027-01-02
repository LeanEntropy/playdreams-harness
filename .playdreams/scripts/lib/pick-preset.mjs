// pick-preset — which of several export presets for one platform a build uses when nobody named one. The
// obvious one is taken and said; only a real tie is left to the user.

const RELEASE = /release|store|prod/i;
const TEST = /debug|dev|test|smoke|demo/i;
const only = (list) => (list.length === 1 ? list[0] : null);

/**
 * The obvious preset of `presets` ({ name, runnable }), or null. For a release build: the only one named as
 * a release, before anything else. Then the only one, the one with Godot's default name, the only one not
 * named as a test build, the only one marked runnable.
 */
export function pickPreset(presets, { defaultName, release = false }) {
  const plain = presets.filter((p) => !TEST.test(p.name));
  return (
    only(presets) ||
    (release && only(plain.filter((p) => RELEASE.test(p.name)))) ||
    presets.find((p) => p.name === defaultName) ||
    only(plain) ||
    only(presets.filter((p) => p.runnable)) ||
    null
  );
}

/** For the log: ` (chosen from "A", "B")`, or "" when there was nothing to choose. */
export const chosenFrom = (among) =>
  among?.length > 1 ? ` (chosen from ${among.map((n) => `"${n}"`).join(", ")})` : "";
