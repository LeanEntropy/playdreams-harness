// Test fixtures for capability reporting: a scratch game project under the repo's gitignored
// .tmp/cap-* with harness member files, the shipped vocabulary and a settled scan state, plus a
// linked-worktree shape and an in-process CLI runner. Never used at runtime.
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./capability-report.mjs";
import { VOCABULARY_FILE } from "./lib/capability-prose.mjs";
import { foldScan, lineHashes, readState, writeState } from "./lib/capability-state.mjs";

export const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const HOUR = 3_600_000;
export const T0 = Date.parse("2026-11-01T08:00:00.000Z");
export const NOW = T0 + 30 * HOUR;
export const SET_ID = "0123456789abcdef";
export const GENERAL = Object.freeze({
  scope: "general",
  area: "art-studio",
  capability: "Rig-based skeletal animation for generated characters",
  approach:
    "Bakes 2D sprite sheets from 3D poses at 60fps (eight directions). Each pose is rendered from a fixed camera and trimmed to a shared frame size.",
});
export const AREA_FILES = Object.freeze({
  "art-studio": ".playdreams/scripts/art-rig-bake.mjs",
  export: ".playdreams/scripts/export-rig-sheet.mjs",
  hooks: ".playdreams/hooks/rig-notice.mjs",
  companion: ".playdreams/scripts/companion-rig.mjs",
});

export function put(root, rel, content) {
  const p = join(root, rel);
  nodeFs.mkdirSync(dirname(p), { recursive: true });
  nodeFs.writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content));
}

/** A new empty directory under .tmp/cap-<tag>-*; the caller removes it. */
export function tmpParent(tag) {
  const tmp = join(REPO, ".tmp");
  nodeFs.mkdirSync(tmp, { recursive: true });
  return nodeFs.mkdtempSync(join(tmp, `cap-${tag}-`));
}

export const fileText = (tag, n = 25) =>
  Array.from({ length: n }, (_, i) => `export const ${tag}Step${i} = ${i} * 7; // ${tag} ${i}`)
    .join("\n")
    .concat("\n");

/** A fixture game project at <parent>/<name>, its own git root, with the shipped vocabulary. */
export function gameProject(parent, { name = "starlance", harness = false } = {}) {
  const root = join(parent, name);
  put(root, ".git/HEAD", "ref: refs/heads/main\n");
  put(root, ".git/config", "[core]\n\tbare = false\n");
  put(root, VOCABULARY_FILE, nodeFs.readFileSync(join(REPO, VOCABULARY_FILE), "utf8"));
  if (harness) {
    put(root, "package.json", { name: "playdreams-harness" });
    put(root, ".playdreams/personas/civi/x.md", "x");
  }
  return root;
}

/** A game project with settled pending sets in `areas` (two complete scans 21 h apart). */
export function project(parent, { areas = ["art-studio"], name, harness } = {}) {
  const root = gameProject(parent, { name, harness });
  const groups = new Map();
  for (const area of areas) {
    const rel = AREA_FILES[area];
    const text = fileText(area.replace(/-/g, ""));
    put(root, rel, text);
    const member = { rel, status: "added", hash: `h-${area}`, lines: 25, churn: 25 };
    groups.set(area, [{ ...member, origin: "managed", lineHashes: lineHashes(text) }]);
  }
  let n = 0;
  const randomId = () => (areas.length === 1 ? SET_ID : `${SET_ID.slice(0, 15)}${n++}`);
  let state = foldScan(null, groups, { now: T0, version: "1", complete: true, randomId });
  state = foldScan(state, groups, { now: T0 + 21 * HOUR, version: "1", complete: true, randomId });
  writeState(root, state);
  return root;
}

/** A linked worktree of `main` (git metadata files only, no spawn). */
export function worktree(main) {
  const wt = join(dirname(main), "wt");
  put(main, ".git/worktrees/wt/commondir", "../..\n");
  put(main, ".git/worktrees/wt/HEAD", "ref: refs/heads/main\n");
  put(wt, ".git", `gitdir: ${join(main, ".git/worktrees/wt")}\n`);
  return wt;
}

export const docFor = (root, reports = [GENERAL], area = "art-studio") => {
  const set = readState(root).sets[area];
  return { set: set.setId, key: set.key, reports };
};

/** Run the CLI in-process; returns { code, out, err }. */
export function cli(root, argv, { doc, cwd = root, lock, env = {}, now = NOW } = {}) {
  const out = [];
  const err = [];
  const code = run(argv, {
    cwd,
    env,
    now,
    randomInt: (min) => min + 1000,
    readStdin: () => (typeof doc === "string" ? doc : JSON.stringify(doc)),
    out: (s) => out.push(s),
    err: (s) => err.push(s),
    ctxOpts: { home: root, env: {} },
    ...(lock ? { lock } : {}),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}
