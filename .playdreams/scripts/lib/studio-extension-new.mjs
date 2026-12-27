// The `new` command of studio-extension.mjs: a game's extension folder and a first version of its
// effect, from the plugin's extension-template/<engine>/. It never replaces a file.
//   createExtension({ root, engine, name, label, effect }) -> { ok, id, written: [rel], next: [line] } | { ok: false, error }
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { pathProblem } from "../../studio-plugins/characters/server/extension-stage.mjs";
import { characterGameRoot, gameFence } from "../characters-export-roots.mjs";
import { resolveUnityDir } from "../unity-art-import.mjs";
import { extensionFolders } from "./studio-extension-folders.mjs";

const TEMPLATES = fileURLToPath(
  new URL("../../studio-plugins/characters/extension-template/", import.meta.url),
);
const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ()&+.,'-]{0,59}$/;
// Windows keeps these names for devices, with any extension and in any folder.
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const isDevice = (path) => path.split("/").some((part) => DEVICE.test(part.split(".")[0].trim()));
const UNITY_PATH = /^[A-Za-z0-9_][A-Za-z0-9_. -]*(\/[A-Za-z0-9_][A-Za-z0-9_. -]*)*$/;
const no = (error) => ({ ok: false, error });
const slash = (p) => p.replaceAll("\\", "/");

function plan({ root, engine, slug, className, effect }) {
  if (engine === "web") {
    const game = characterGameRoot(root);
    if (!game) return { error: "There is no active prototype, so there is no game to put it in." };
    const file = effect ?? slash(join(relative(root, game), "src", `${slug}.js`));
    const refused = pathProblem(file);
    if (refused) return { error: refused };
    return {
      game,
      effect: file,
      files: { "effect.js": file, "effect.d.ts": file.replace(/\.js$/, ".d.ts") },
      next: [
        `Write the look in ${file}, and use it in the game: mount() when the character spawns, tick() each frame.`,
      ],
    };
  }
  if (effect && !UNITY_PATH.test(effect))
    return { error: "--effect is not a project path like Assets/Scripts/WetCoatEffect.cs." };
  const unity = resolveUnityDir(root);
  const file = effect ?? slash(join(relative(root, unity), "Assets/Scripts", `${className}.cs`));
  if (!file.endsWith(`/${className}.cs`))
    return {
      error: `--effect must end in ${className}.cs: Unity wants the class and file names equal.`,
    };
  return {
    game: unity,
    effect: file,
    files: { "CharacterEffect.cs": file },
    next: [
      `Name your shader's properties in ${file}, and add the component to the character's prefab.`,
      "Point preview.prefab at that prefab. {id} stands for the character.",
    ],
  };
}

export function createExtension({ root, engine, name, label, effect }) {
  if (engine === "godot")
    return no(
      'There is no Godot template. See "Write extension.json by hand" in .playdreams/studio-plugins/characters/INTEGRATION.md.',
    );
  if (engine !== "web" && engine !== "unity")
    return no("This project's engine is not known. Use --engine web or --engine unity.");
  const slug = String(name ?? "").replace(/^local-/, "");
  const id = `local-${slug}`;
  if (!NAME.test(slug) || id.length > 64)
    return no("Give a short name in lower case, with dashes, such as wet-coat.");
  if (isDevice(slug) || isDevice(slash(effect ?? "")))
    return no("Windows keeps names such as aux, con and nul for itself. Give another name.");
  const words = slug.split("-");
  const title = label ?? words.join(" ").replace(/^./, (c) => c.toUpperCase());
  if (!LABEL.test(title))
    return no("--label may have up to 60 plain letters, digits, spaces and simple punctuation.");
  // Always ...Effect: a plain Light, Cloth or Values would hide a class of Unity or of the template.
  const className = `${words.map((w) => w.replace(/^./, (c) => c.toUpperCase())).join("")}Effect`;
  const p = plan({ root, engine, slug, className, effect: effect && slash(effect) });
  if (p.error) return no(p.error);

  const folder = join(extensionFolders(root, engine).game, id);
  if (!gameFence(root)(folder))
    return no(".playdreams/studio-extensions is a link or not a folder. Nothing was written.");
  const targets = [["extension.json", join(folder, "extension.json")]];
  const inGame = gameFence(p.game);
  for (const [from, to] of Object.entries(p.files)) {
    if (!inGame(join(root, to))) return no(`${to} is outside the game, or behind a link.`);
    targets.push([from, join(root, to)]);
  }
  const taken = [folder, ...targets.map(([, to]) => to)].find((path) => existsSync(path));
  if (taken) return no(`${slash(relative(root, taken))} is already there. Nothing was written.`);
  const fill = (text) =>
    text
      .replaceAll("__ID__", () => id)
      .replaceAll("__LABEL__", () => title)
      .replaceAll("__EFFECT__", () => p.effect)
      .replaceAll("__CLASS__", () => className);
  for (const [from, to] of targets) {
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, fill(readFileSync(join(TEMPLATES, engine, from), "utf8")), { flag: "wx" });
  }
  return {
    ok: true,
    id,
    written: targets.map(([, to]) => slash(relative(root, to))),
    next: [
      ...p.next,
      "Change the fields in extension.json to the settings you need.",
      `node .playdreams/scripts/studio-extension.mjs check ${id} --live`,
    ],
  };
}
