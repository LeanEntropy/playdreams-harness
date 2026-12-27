// /upgrade-engine <version> --report: what to look at before a Godot upgrade. Reads files only: it starts
// no Godot and changes nothing. Everything it says is information; it decides nothing.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { BUILD_OUTPUT_SKIP, readGdextensions, readJavaPlugins } from "../audit-package-io.mjs";
import { gameFileVersion, reconcileVersionStores } from "../engine-reconcile.mjs";
import { templateState } from "./android-template-version.mjs";
import {
  classifyVersion,
  compareEngineVersions,
  invalidVersionMessage,
  parseEngineVersion,
} from "./engine-version.mjs";
import { spawnSync } from "./env-child.mjs";
import { mainCheckout } from "./worktree-main.mjs";

const DELTAS = ".playdreams/engines/godot/agent-extensions/coding-standards.md";
const MAX = 20;
const compare = (a, b) => compareEngineVersions("godot", a, b);
const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};
const short = (lines) =>
  lines.length > MAX ? [...lines.slice(0, MAX), `... and ${lines.length - MAX} more`] : lines;

/** The harness's own notes for every step from `from` up to `to`, as they are written there. */
export function engineChanges(text, from, to) {
  if (from && compare(from, to) === 0) return [`The game is on Godot ${to} already.`];
  if (from && compare(from, to) > 0)
    return [
      `Godot ${to} is older than the game's ${from}: the harness has no list for going back.`,
    ];
  const steps = String(text)
    .replaceAll("\r\n", "\n")
    .split(/^(?=## )/m)
    .map((body) => ({ body, step: /^## Godot (\d+\.\d+) → (\d+\.\d+)/.exec(body) }))
    .filter(({ step }) => step && compare(step[2], to) <= 0)
    .filter(({ step }) => (from ? compare(step[2], from) > 0 : step[2] === to));
  const out = steps.map((s) => s.body.trim());
  if (!steps.some(({ step }) => step[2] === to))
    out.push(`The harness has no list for Godot ${to} yet: read Godot's own migration guide.`);
  return out;
}

/** Native plugins and what they say about Godot versions. */
export function nativePlugins(game, to) {
  // Hidden folders hold the harness, caches and worktrees, never a plugin of the game.
  const skip = { has: (name) => name.startsWith(".") || BUILD_OUTPUT_SKIP.has(name) };
  const declared = (text, key) =>
    new RegExp(`^\\s*compatibility_${key}\\s*=\\s*"?(\\d+\\.\\d+)`, "m").exec(text)?.[1];
  const extensions = readGdextensions(game, { skip }).map(({ relPath, text }) => {
    const [min, max] = [declared(text, "minimum"), declared(text, "maximum")];
    const range = [min && `from Godot ${min}`, max && `up to ${max}`].filter(Boolean).join(" ");
    const off = (min && compare(min, to) > 0) || (max && compare(max, to) < 0);
    return `${relPath}: ${range || "names no Godot version"}${off ? `. That leaves out ${to}` : ""}`;
  });
  const android = readJavaPlugins(game, { skip }).map(
    (name) => `${name} (Android): the file does not say which Godot it fits`,
  );
  const all = [...extensions, ...android];
  return all.length
    ? [...all, `Ask each plugin's author, or read its page, whether it works with Godot ${to}.`]
    : ["none found"];
}

const CI_FILES = [
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "bitbucket-pipelines.yml",
  ".circleci/config.yml",
  "Jenkinsfile",
  "Dockerfile",
];

/** Lines of CI files that seem to name a Godot version, as "file:line (version)"; never the line itself. */
function ciVersions(top) {
  const flows = join(top, ".github", "workflows");
  const own = existsSync(flows)
    ? readdirSync(flows)
        .filter((f) => /\.ya?ml$/.test(f))
        .map((f) => `.github/workflows/${f}`)
    : [];
  return [...own, ...CI_FILES].flatMap((rel) => {
    const text = read(join(top, rel));
    if (!/godot/i.test(text)) return [];
    return text.split(/\r?\n/).flatMap((line, i) => {
      const found = /godot|version/i.test(line) && /(?<![\d.])4\.\d+(?:\.\d+)?(?![\d.])/.exec(line);
      return found ? [`${rel}:${i + 1} (${found[0]})`] : [];
    });
  });
}

/** Every known place that names the Godot version, and who changes it. */
export function versionPlaces(root, game, to) {
  const stores = reconcileVersionStores({
    root,
    majorMinor: to,
    allowDowngrade: true,
    dryRun: true,
  });
  const out = stores.failed
    ? [`cannot be read: ${stores.failed}`]
    : (stores.pending ?? []).map((f) => `${f}: /upgrade-engine changes it after its checks`);
  const { installed } = templateState(game, null);
  if (installed)
    out.push(
      `android/build: the build template of Godot ${installed}. Replace it: node .playdreams/scripts/android-template-replace.mjs`,
    );
  const ci = ciVersions(mainCheckout(root)?.checkout ?? root);
  out.push(...short(ci).map((l) => `${l}: change it yourself`));
  if (!ci.length) out.push("no Godot version found in the usual CI files");
  return out;
}

const INPUTS = ["addons", "bin", "android/plugins", "export_presets.cfg"];
const KEY_FILE = [".env"]; // looked up by name, never opened

/** In a worktree: git-ignored files the game needs that only the main checkout has. Names only. */
export function missingHere(root, game, { git = spawnSync } = {}) {
  const at = mainCheckout(root);
  if (!at?.worktree) return null;
  const twin = (dir) => join(at.root, relative(at.checkout, dir));
  const args = ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"];
  const r = git("git", ["-C", twin(game), ...args, "--", ...INPUTS], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const listed = r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
  // Git can name a folder and a file in it: the folder is enough.
  const names = listed.filter(
    (n) => !listed.some((d) => d !== n && d.endsWith("/") && n.startsWith(d)),
  );
  const out = short(names.filter((n) => !existsSync(join(game, n))).map((n) => `${n}: copy it`));
  if (r.status !== 0) out.push("git did not list the main checkout's ignored files");
  for (const name of KEY_FILE)
    if (
      !existsSync(join(root, name)) &&
      [twin(root), at.root].some((d) => existsSync(join(d, name)))
    )
      out.push(`${name}: not needed here, the harness reads the main checkout's`);
  return out.length ? out : ["nothing"];
}

/** → { ok, message }; not ok only when `version` is none that Godot has. */
export function upgradeReport({ root, game, version, git }) {
  const to = parseEngineVersion("godot", version)?.key;
  const known = to && classifyVersion("godot", to, { root });
  if (!known || known === "invalid" || known === "below-floor")
    return { ok: false, message: `[upgrade-engine] ${invalidVersionMessage("godot", version)}` };
  const from = gameFileVersion(root);
  const list = (title, lines) => `${title}\n${lines.map((l) => `  - ${l}`).join("\n")}`;
  const missing = missingHere(root, game, { git });
  return {
    ok: true,
    message: [
      `[upgrade-engine] Before moving from Godot ${from ?? "(unknown)"} to ${to}. This only reads files: nothing was changed and no Godot was started.`,
      list("Native plugins to check:", nativePlugins(game, to)),
      list("Places that name the Godot version:", versionPlaces(root, game, to)),
      ...(missing
        ? [
            list(
              `Ignored by git and missing in this worktree (looked at ${INPUTS.join(", ")}):`,
              missing,
            ),
          ]
        : []),
      "What changed in Godot (written for Claude; ask it what matters for this game):",
      ...engineChanges(read(join(root, DELTAS)), from, to),
    ].join("\n\n"),
  };
}
