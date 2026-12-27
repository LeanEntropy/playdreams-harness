// The host side of the engine pictures (plan 2026-12-23, Tasks 9 and 10): one preview per game folder,
// which is read from the settings each time, kept between requests because it holds the engine's single slot. The engine's own files are
// imported at the first picture, so a project of another engine never loads them.
//   enginePreview(repoRoot, engine) -> { draw(request), save(png) } | null
// Godot's also has open(scene), leave() and importNow({ still }): the page's own actions. One Godot is
// open at a time, so asking for another game's preview closes the last one.
import { characterGameRoot, gameFence } from "./characters-export-roots.mjs";
import { pngProblem, writeShot } from "./playdreams-mcp/capture-store.mjs";
import { decodePng } from "./png-codec.mjs";
import { resolveUnityDir } from "./unity-art-import.mjs";

const UNITY = "../engines/unity/mcp-wrap/character-preview.mjs";
const GODOT = "./characters-godot-preview.mjs";
const previews = new Map();
let godot = null; // { key, close }: the game whose Godot may be open
const leaving = new Set(); // the same of games that were left, until theirs is gone

/** The whole picture is decoded: a PNG header alone proves no picture. Null when it is fine. */
export function pictureProblem(png, { width, height }) {
  const bad = pngProblem(png);
  if (bad) return bad;
  try {
    const image = decodePng(png);
    if (image.width !== width || image.height !== height)
      return `the picture is ${image.width}x${image.height}, not ${width}x${height}`;
  } catch {
    return "the picture is damaged";
  }
  return null;
}

/** The engine's answer with its PNG checked. */
export async function checkedDraw(draw, request, name) {
  const answer = await draw(request);
  if (!answer.ok) return answer;
  const problem = pictureProblem(answer.png, request);
  return problem
    ? { ok: false, code: "BAD_PICTURE", error: `${name} sent no usable picture: ${problem}.` }
    : answer;
}

function unityPreview(project, load = () => import(UNITY)) {
  let bridge;
  return async ({ file, ...request }) => {
    try {
      bridge ??= (await load()).createCharacterPreview({ project });
    } catch {
      return {
        ok: false,
        code: "NO_BRIDGE",
        error: "The harness's Unity files are not installed. Update the harness.",
      };
    }
    const { id: _id, label: _label, ...rest } = request;
    const answer = await bridge.draw({ ...rest, prefab: file });
    if (!answer.ok) return answer;
    const { unity, ...picture } = answer;
    return { ...picture, version: unity };
  };
}

function godotPreview(repoRoot, gameDir, key, load = () => import(GODOT)) {
  let made;
  const preview = async () => {
    made ??= load().then((m) =>
      m.createGodotPreview({ repoRoot, gameDir, contain: gameFence(gameDir) }),
    );
    const mine = await made;
    for (const last of leaving) if (await last.close().catch(() => false)) leaving.delete(last);
    if (leaving.size) {
      const error = "Godot of the last game could not be closed.";
      return {
        ...mine,
        draw: async () => ({ ok: false, code: "STUCK", error }),
        open: async () => ({ ok: false }),
      };
    }
    godot = { key, close: () => mine.close() };
    return mine;
  };
  return {
    draw: (request) => checkedDraw(async (r) => (await preview()).draw(r), request, "Godot"),
    open: async (scene) => (await preview()).open(scene),
    leave: async () => (await made)?.leave(),
    importNow: async (ask) => (await preview()).importNow(ask),
  };
}

export function enginePreview(repoRoot, engine, { load } = {}) {
  const dir =
    engine === "godot"
      ? characterGameRoot(repoRoot)
      : engine === "unity"
        ? resolveUnityDir(repoRoot)
        : null;
  const key = `${engine}|${repoRoot}|${dir}`;
  if (godot && godot.key !== key) {
    leaving.add(godot);
    godot.close().catch(() => {});
    godot = null;
  }
  if (!dir) return null;
  if (!previews.has(key) || load) {
    const draw = engine === "unity" && unityPreview(dir, load);
    previews.set(key, {
      ...(draw
        ? { draw: (request) => checkedDraw(draw, request, "Unity") }
        : godotPreview(repoRoot, dir, key, load)),
      save: (png) => writeShot(repoRoot, "stage", png),
    });
  }
  return previews.get(key);
}
