// After a Godot upgrade: replace the Android build template in android/build with the one of the Godot
// this project uses. Without --apply it only lists what the project changed in the old template.
//
//   node .playdreams/scripts/android-template-replace.mjs [--project <dir>] [--apply]
//
// The old folder is renamed to android/build-<old version> and stays there. Your changes are listed,
// not carried over: Godot 4.8 moved files, so a merge would be a guess.
// Exit 0 done or nothing to do, 1 failed (the old template is still in place), 2 could not check.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import path from "node:path";
import { listAabEntries } from "./audit-package-io.mjs";
import { runGodotVersion } from "./engine-version.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { pickGodotBin, projectEngineVersion } from "./export-android.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import {
  compareTemplate,
  isTemplateOf,
  NOT_COMPARED,
  newPlace,
  swapTemplate,
  templatesDir,
  writeVersion,
} from "./lib/android-template-swap.mjs";
import { fullVersion } from "./lib/android-template-version.mjs";
import { loadEnvOrExit } from "./lib/env-layers.mjs";
import { repoRoot as repoRootFrom } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

const COMMAND = "node .playdreams/scripts/android-template-replace.mjs --apply";

const read = (file) => {
  try {
    return nodeFs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
};

/** The list as lines; `entries`: the names in the new template. */
function listed(d, entries) {
  const line = (f) => {
    const to = newPlace(f, entries);
    return `    ${f}${to ? `  ->  now ${to}` : ""}`;
  };
  const group = (title, files, show = line) =>
    files.length ? [`  ${title}:`, ...files.map(show)] : [];
  return [
    ...group("changed", d.changed),
    ...group("added", d.added),
    ...group("in libs, added by the project or by Godot", d.libs),
    ...group("removed", d.removed, (f) => `    ${f}`),
  ];
}

/** → { code, lines }. `godot`: the program that exports; `versionOf` and `fs` are test seams. */
export async function replaceTemplate({
  project,
  godot,
  apply = false,
  env = process.env,
  versionOf = runGodotVersion,
  fs = nodeFs,
}) {
  const say = (code, ...lines) => ({ code, lines });
  const build = path.join(project, "android", "build");
  const record = read(path.join(project, "android", ".build_version")).split(/\r?\n/)[0];
  const installed = fullVersion(record);
  const running = fullVersion(versionOf(godot));
  if (!running)
    return say(EXIT.unverifiable, `Godot did not answer (${godot}): check GODOT_BIN in .env`);
  if (record && !installed)
    return say(
      EXIT.unverifiable,
      "android/build comes from a template of your own: nothing to do here",
    );
  const there = fs.existsSync(build);
  if (!there && !record)
    return say(EXIT.pass, "no Android build template is installed: nothing to replace");
  if (there && installed === running)
    return say(EXIT.pass, `android/build is already from Godot ${running}: nothing to do`);

  const dir = templatesDir(godot, { env });
  const zipOf = (v) => (dir && v ? path.join(dir, v, "android_source.zip") : null);
  const zip = zipOf(running);
  if (!zip || !fs.existsSync(zip))
    return say(
      EXIT.unverifiable,
      `the export templates of Godot ${running} are not installed (looked for ${zip ?? "their folder"}). Install them in the Godot editor. Nothing was changed`,
    );
  const lines = [
    `android/build is from Godot ${installed ?? "?"}, this project uses Godot ${running}`,
  ];
  try {
    const entries = listAabEntries(zip);
    const oldZip = zipOf(installed);
    if (!there) lines.push("android/build is missing: only the new template is put in place");
    else if (isTemplateOf(build, zip)) {
      // An earlier run was interrupted after the new folder was in place.
      if (!apply)
        return say(
          EXIT.pass,
          ...lines,
          `the new template is in place already. Finish with: ${COMMAND}`,
        );
      writeVersion(project, running, fs);
      return say(EXIT.pass, `the new template was in place already: recorded as Godot ${running}`);
    } else if (!oldZip || !fs.existsSync(oldZip))
      lines.push(
        `your changes could not be compared: the export templates of Godot ${installed ?? "the old version"} are not installed`,
      );
    else {
      const d = compareTemplate(build, oldZip);
      const list = listed(d, entries);
      lines.push(
        ...(list.length
          ? ["What differs from the stock template of the old version:", ...list]
          : ["No changes of your own were found in it."]),
        NOT_COMPARED,
      );
    }
  } catch (e) {
    return say(EXIT.fail, ...lines, `could not compare: ${e.message}. Nothing was changed`);
  }
  if (!apply)
    return say(
      EXIT.pass,
      ...lines,
      `Nothing was changed. To replace the template and keep the old folder beside it: ${COMMAND}`,
    );
  try {
    const kept = await swapTemplate({ project, running, installed, zip, fs });
    lines.push(`[V] android/build is now the template of Godot ${running}`);
    if (kept) {
      const name = path.basename(kept);
      lines.push(
        `The old folder is android/${name}. Carry over by hand what you still need from the list, then delete it. Git may show it as new.`,
      );
    }
    return say(EXIT.pass, ...lines);
  } catch (e) {
    const busy = /EPERM|EBUSY|EACCES/.test(e.code ?? "")
      ? " Close Godot, Android Studio and running Gradle builds, then try again."
      : "";
    const state = e.placed
      ? "the new template is in place but not recorded, so run the command again"
      : "the old template was not replaced";
    return say(EXIT.fail, ...lines, `[X] ${e.message}: ${state}.${busy}`);
  }
}

export function parseArgs(argv, own) {
  const out = { project: own, apply: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--apply") out.apply = true;
    else if (argv[i] === "--project" && argv[i + 1] && !argv[i + 1].startsWith("--"))
      out.project = path.resolve(argv[++i]);
    else throw new Error(`unknown or incomplete argument "${argv[i]}" (--project <dir>, --apply)`);
  }
  return out;
}

if (isEntrypoint(import.meta.url)) {
  const root = repoRootFrom(import.meta.url);
  let args;
  try {
    args = parseArgs(process.argv.slice(2), resolveGameRoot(root));
  } catch (e) {
    console.error(`[android-template-replace] ${e.message}`);
    process.exit(EXIT.unverifiable);
  }
  loadEnvOrExit(root);
  const projectMajorMinor = projectEngineVersion(read(path.join(args.project, "project.godot")));
  const godot = pickGodotBin({ projectMajorMinor, env: process.env }).bin;
  const r = await replaceTemplate({ ...args, godot });
  (r.code ? console.error : console.log)(`[android-template-replace] ${r.lines.join("\n")}`);
  process.exitCode = r.code;
}
