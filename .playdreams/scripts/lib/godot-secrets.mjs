// godot-secrets — the check for passwords and keys around one Godot export (lib/build-secrets.mjs). Before
// it, the files that this preset packs; after it, the finished app. Only what goes into this platform's app
// counts, so a file that one preset leaves out does not hold up that platform.
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  godotGlobMatches,
  parsePresets,
  splitExcludeFilter,
  stripQuotes,
} from "../lint-export-presets.mjs";
import { sha256File } from "../release-verify-core.mjs";
import { appendMerged } from "../release-verify-writer.mjs";
import { secretCheck } from "./build-secrets.mjs";
import { knownSecrets, scanArchive, scanSource, scanTree, tidy } from "./secret-scan.mjs";

// What Godot packs by itself. Anything else goes in only when the preset's include filter names it.
const RESOURCE = /(?:^project\.godot|\.(?:gd|cs|tscn|tres|json|gdshader|gdshaderinc))$/i;
const NOT_GAME = /^(?:\.[^/]*|node_modules|android|ios|\.export)\/$/;
/** Firebase's own files, whose key belongs in the app. */
export const APP_FILES = [
  "google-services.json",
  "GoogleService-Info.plist",
  "android/google-services.json",
  "android/build/google-services.json",
  "ios/GoogleService-Info.plist",
  "Assets/google-services.json",
  "Assets/GoogleService-Info.plist",
];

/** Which files stay out of the pack: `skip(rel, path)` for scanSource. */
export function notPacked(project, presetName) {
  const file = join(project, "export_presets.cfg");
  const { presets } = parsePresets(existsSync(file) ? readFileSync(file, "utf8") : "");
  const preset = [...presets.values()].find((p) => stripQuotes(p.name ?? "") === presetName) ?? {};
  const [out, also] = [preset.exclude_filter, preset.include_filter].map(splitExcludeFilter);
  const hit = (list, rel) => list.some((glob) => godotGlobMatches(glob, rel));
  return (rel, path) => {
    if (rel.endsWith("/")) return NOT_GAME.test(rel) || existsSync(join(path, ".gdignore"));
    return hit(out, rel) || !(RESOURCE.test(rel) || hit(also, rel));
  };
}

/**
 * → { before(), after(target), record(file), done(), found }. before() and after() print the message and
 * end the program when the user has to decide, or answer false when `exit` returns. after() takes the
 * finished file or folder, record() the release file.
 */
export function godotSecrets({ root, project, preset, platform, tag, exit = process.exit }) {
  const warn = (text) => console.error(`[${tag}] WARNING: ${text}`);
  const known = knownSecrets(root, { appFiles: APP_FILES.map((f) => join(project, f)) });
  const check = secretCheck({ root, platform, warn });
  const halt = (message) => {
    if (!message) return true;
    console.error(`[${tag}] ${message}`);
    exit(1);
    return false;
  };
  const self = {
    /** What is inside the finished app, for the upload to ask about again. */
    found: [],
    before: () => halt(check.before(tidy(scanSource(project, known, notPacked(project, preset))))),
    after(target, files = [target]) {
      let found;
      try {
        found = /\.(?:aab|apk|ipa|zip)$/i.test(target)
          ? scanArchive(target, known)
          : scanTree(target, known, { skip: (rel) => /\.(?:xc)?framework\/$/.test(rel) });
      } catch (e) {
        warn(`${basename(target)} was not searched for passwords and keys: ${e?.message ?? e}`);
        return true;
      }
      found = tidy(found);
      self.found = found.filter((f) => f.sure).map(({ file, name }) => ({ file, name }));
      return halt(check.after(found, files));
    },
    record: (file) => appendMerged(sha256File(file), { secretsInApp: self.found }, { root }),
    done: check.done,
  };
  return self;
}
