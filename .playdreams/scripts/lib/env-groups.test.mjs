// @policy-test
// The Keys group registry (Keys plan 2.4): `.env.example` is the single source of the page's rows
// and their order — the flattened registry equals the file's key order (EXAMPLE_EXEMPT aside, each
// with a reason), every row key is registered, the group order is pinned, every template assignment
// is registered, every env READ in shipped code registered or allowlisted with a reason, aliases
// under their canonical key's group, and the deprecated telemetry flags are no rows.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { EXAMPLE_FILES } from "./env-catalogue.mjs";
import {
  CUSTOM_GROUP,
  compareKeys,
  EXAMPLE_EXEMPT,
  GROUP_IDS,
  groupLabel,
  groupOf,
  PAGE_KEYS,
  placeOf,
  STRIP_ONLY,
} from "./env-groups.mjs";
import { ALIASES, KEY_LISTS } from "./env-keys.mjs";
import { DEPRECATED_SWITCHES } from "./telemetry-switch.mjs";

const PD = fileURLToPath(new URL("../../", import.meta.url));
const ROOT = join(PD, "..");
const REGISTERED = Object.values(KEY_LISTS).flat();
const ASSIGN = /^\s*#?\s*([A-Z_][A-Z0-9_]*)\s*=/gm;
const exampleKeys = () => [
  ...new Set(
    [...readFileSync(join(ROOT, ".env.example"), "utf8").matchAll(ASSIGN)].map((m) => m[1]),
  ),
];

test("the page's rows are exactly .env.example's keys, in the file's order", () => {
  const fromFile = exampleKeys().filter((k) => !STRIP_ONLY.includes(k));
  const rows = PAGE_KEYS.filter((k) => !(k in EXAMPLE_EXEMPT));
  assert.deepEqual(rows, fromFile, "reorder env-groups.mjs (or the file) until they match");
  assert.deepEqual(
    [...PAGE_KEYS].sort(compareKeys),
    [...PAGE_KEYS],
    "compareKeys keeps that order",
  );
});

test("every row key appears in .env.example, unless exempt with a reason", () => {
  const inFile = new Set(exampleKeys());
  const extra = PAGE_KEYS.filter((k) => !inFile.has(k));
  assert.deepEqual(extra, Object.keys(EXAMPLE_EXEMPT), "a row with no .env.example line");
  for (const [k, why] of Object.entries(EXAMPLE_EXEMPT)) assert.ok(why.length > 20, k);
  for (const k of ["ELEVEN_LABS_KEY", "TRIPO_API_KEY", "MESHY_API_KEY"])
    assert.ok(inFile.has(k) && PAGE_KEYS.includes(k), k);
});

test("every row key is registered once; PUBLISHER_ENV_FILE is never a row", () => {
  assert.equal(new Set(PAGE_KEYS).size, PAGE_KEYS.length, "a key in two places");
  assert.deepEqual(
    PAGE_KEYS.filter((k) => !REGISTERED.includes(k)),
    [],
    "a group names an unregistered key",
  );
  assert.ok(!PAGE_KEYS.includes("PUBLISHER_ENV_FILE"));
  assert.equal(groupOf("PUBLISHER_ENV_FILE"), null, "never a row, never a Custom Parameter");
});

test("the sharing switches sit together in the PlayDreams group, telemetry first", () => {
  const i = PAGE_KEYS.indexOf("HARNESS_TELEMETRY");
  assert.deepEqual(PAGE_KEYS.slice(i, i + 2), ["HARNESS_TELEMETRY", "PLAYDREAMS_REPORT_INSIGHTS"]);
  assert.equal(groupOf("PLAYDREAMS_REPORT_INSIGHTS"), "playdreams");
});

test("lesson sharing is paused: no Keys row and no .env.example entry for its switch", () => {
  assert.ok(!PAGE_KEYS.includes("PLAYDREAMS_SHARE_LESSONS"), "no Keys page row");
  assert.notEqual(groupOf("PLAYDREAMS_SHARE_LESSONS"), "playdreams");
  const example = readFileSync(join(ROOT, ".env.example"), "utf8");
  assert.doesNotMatch(example, /PLAYDREAMS_SHARE_LESSONS|Agent lessons/);
});

test("telemetry: only HARNESS_TELEMETRY is a row; the deprecated flags are not", () => {
  assert.equal(groupOf("HARNESS_TELEMETRY"), "playdreams");
  for (const k of DEPRECATED_SWITCHES) {
    assert.ok(!PAGE_KEYS.includes(k), k);
    assert.equal(groupOf(k), "custom", `${k} set by hand still shows, as a Custom Parameter`);
  }
  assert.deepEqual(
    PAGE_KEYS.filter((k) => k.startsWith("HARNESS_TELEMETRY")),
    ["HARNESS_TELEMETRY"],
  );
});

test("the group order and labels are pinned", () => {
  assert.deepEqual(GROUP_IDS, [
    "playdreams",
    "engine",
    "platforms",
    "ai",
    "jen",
    "civcharts",
    "services",
    "tools",
    "custom",
  ]);
  assert.deepEqual(GROUP_IDS.map(groupLabel), [
    "PlayDreams",
    "Engine",
    "App stores",
    "AI models",
    "Jen (art director)",
    "CivCharts",
    "Studio accounts",
    "Other tools",
    "Custom Parameters",
  ]);
  assert.equal(CUSTOM_GROUP.label, "Custom Parameters");
  assert.equal(PAGE_KEYS[0], "PLAYDREAMS_MCP_TOKEN", "the PlayDreams key comes first");
});

test("every assignment in the env templates is registered", () => {
  const known = new Set([...REGISTERED, ...Object.keys(ALIASES)]);
  for (const f of EXAMPLE_FILES) {
    const text = readFileSync(join(ROOT, f), "utf8");
    const names = [...text.matchAll(ASSIGN)].map((m) => m[1]);
    assert.ok(names.length > 5, f);
    assert.deepEqual(
      names.filter((n) => !known.has(n)),
      [],
      `${f} assigns an unregistered key`,
    );
  }
});

test("aliases show under their canonical key's group; an unknown name is custom", () => {
  for (const [old, canon] of Object.entries(ALIASES)) {
    assert.equal(groupOf(old), groupOf(canon), old);
    if (PAGE_KEYS.includes(canon)) assert.notEqual(groupOf(old), "custom", old);
  }
  assert.equal(groupOf("MY_OWN_THING"), "custom");
  assert.equal(groupOf("UNITY_EDITOR"), "custom", "registered, not in .env.example: no row");
  assert.deepEqual(placeOf("GODOT_BIN"), { group: "engine", sub: "Godot and Blender" });
  assert.deepEqual(placeOf("PLAYDREAMS_MCP_TOKEN_FILE"), { group: "playdreams", sub: "" });
  // An agent's own settings sit in its section; the provider keys it uses stay under AI models.
  assert.deepEqual(placeOf("JEN_GEMINI_MODEL"), { group: "jen", sub: "" });
  assert.equal(groupOf("SPRITE_STUDIO_MAX_USD_PER_DAY"), "jen");
  assert.equal(groupOf("GEMINI_API_KEY"), "ai");
  assert.deepEqual(
    PAGE_KEYS.filter((k) => k.startsWith("JEN_") && groupOf(k) !== "jen"),
    [],
    "every Jen row is in Jen's section",
  );
});

// Env names shipped code reads that are not Keys rows: OS, runtime, CI, Claude Code, test seams and
// maintainer switches. A new user-facing variable must be registered (and grouped) instead.
const INTERNAL_ENV = {
  XCODE_SDK_FLOOR: "set by the iOS workflow file itself, for verify-ipa.mjs",
  APPDATA: "OS folder",
  LOCALAPPDATA: "OS folder",
  USERPROFILE: "OS folder",
  HOME: "OS folder",
  XDG_CONFIG_HOME: "OS folder",
  XDG_DATA_HOME: "OS folder",
  PATH: "OS search path",
  USER: "OS user name",
  USERNAME: "OS user name",
  USERDOMAIN: "OS user domain (icacls principal)",
  DISPLAY: "OS display (headless detection)",
  WAYLAND_DISPLAY: "OS display (headless detection)",
  SSH_CONNECTION: "remote-shell detection",
  SSH_TTY: "remote-shell detection",
  CI: "CI detection",
  GITHUB_ACTIONS: "CI detection",
  GITHUB_ACTOR: "CI metadata",
  GITHUB_EVENT_NAME: "CI metadata",
  GITHUB_OUTPUT: "CI step output file",
  GITHUB_RUN_ATTEMPT: "CI metadata",
  GITHUB_RUN_ID: "CI metadata",
  GITHUB_TOKEN: "CI / gh CLI credential, owned by GitHub, never a Keys row",
  GH_TOKEN: "gh CLI credential, owned by gh, never a Keys row",
  GIT_CEILING_DIRECTORIES: "git child-process scoping",
  GIT_CONFIG_GLOBAL: "git child-process scoping",
  CLAUDE_PROJECT_DIR: "set by Claude Code",
  CLAUDE_SESSION_ID: "set by Claude Code",
  CLAUDE_CODE_SESSION_ID: "set by Claude Code",
  CLAUDE_CODE_PROJECT_DIR_NAME: "set by Claude Code",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "Claude Code setting",
  CLAUDE_CONFIG_DIR: "Claude Code setting",
  CLAUDE_PID: "set by Claude Code",
  CLAUDE_CODE_ENTRYPOINT:
    "set by Claude Code (cli, sdk-*): budget-session.mjs refuses SDK sessions",
  CLAUDE_SCRATCHPAD_DIR: "set by Claude Code",
  CODEX_BIN: "maintainer Codex review CLI",
  CODEX_HOME: "maintainer Codex review CLI",
  CODEX_REVIEW_LOCK: "maintainer Codex review CLI",
  CODEX_REVIEW_RUNS: "maintainer Codex review CLI",
  NODE_TEST_CONTEXT: "node test runner",
  PLAYDREAMS_TEST_CHILD: "test seam",
  PLAYDREAMS_TMP_DIR: "test seam",
  PLAYDREAMS_TXN_CRASH_AT: "test seam",
  PLAYDREAMS_LEAKAGE_CANARY_CONFIG: "test seam",
  PD_STUDIO_PLUGINS:
    "maintainer switch: local opt-in for dev-only studio plugins (dev overlay only)",
  PD_MCP_PROBE: "child-process marker",
  PD_POST_STEPS_CHILD: "child-process marker",
  PD_SWEEP_ROOT: "maintainer corpus sweep",
  PD_ART_ACTOR: "art-actor stamp set by the harness for its children",
  PD_ART_BY: "art-actor stamp set by the harness for its children",
  PLAYDREAMS_ACTOR: "actor stamp set by the harness for its children",
  PLAYDREAMS_SCRATCH_DIR: "session scratch folder set by the harness",
  PLAYDREAMS_WEB_CAPTURE_KEEP:
    "deprecated alias of PLAYDREAMS_SCREENSHOT_RETENTION (lib/screenshot-retention.mjs), not documented",
  GPU_LOCK: "machine-wide GPU lock path override (realgpu-perf, postcards), not a key",
  PLAYDREAMS_AUTH_URL: "maintainer override of the hosted sign-in service",
  PLAYDREAMS_TRIAL: "maintainer trial-banner override",
  PLAYDREAMS_REFERENCE_ACCESS: "reference-lane session switch",
  PLAYDREAMS_REFERENCE_ROOTS: "reference-lane session switch",
  HARNESS_COMPAT_URL: "maintainer override of the compatibility feed",
  HARNESS_ENGINE_AUTORECONCILE: "OS-env switch for the engine auto-reconcile hook",
  HARNESS_GITHOOKS_AUTOSET: "OS-env switch for the dev-checkout git hooks",
  COMPANION_BUILD_URL: "set by the Companion build for its own child",
  CLAUDECODE: "set by Claude Code",
  PD_UPDATE_TAKEOVER: "set by lib/update-bridge.mjs for the new updater it starts",
  NO_COLOR: "terminal colour convention",
  HARNESS_NOTICE_FORCE: "maintainer test of the notice channel",
  PD_ART_VIA: "art-actor stamp set by the harness for its children",
  PLAYDREAMS_ANCHORS: "ablation switch for the transcript-anchors hook",
  PLAYDREAMS_CHANNEL_FLAG: "set by studio-launch.mjs for its claude child",
  PLAYDREAMS_ISOLATE_USER: "runner switch (also a CLI flag and a config field)",
  PLAYDREAMS_STUDIO_WAKE: "OS-env switch: 0 = the studio-rewake hook never waits (claude -p runs)",
  PLAYDREAMS_STUDIO_LAUNCH: "set by studio-jen-run.mjs for the dedicated Jen claude child",
  SYSTEMROOT: "Windows system dir (finds powershell.exe for the Jen terminal)",
  GRADLE_OPTS: "Gradle's own variable, kept while one flag is added (lib/mobile-upgrade.mjs)",
  PLAYDREAMS_VERSION_CODE: "set by the JS game release command for its Gradle child",
  SPRITE_STUDIO_MAX_CLIP_BYTES: "advanced clip-size override read from the OS env",
};

const READ =
  /\b(?:process\.env|env)(?:\??\.([A-Z_][A-Z0-9_]*)|\??\.?\[\s*["']([A-Z_][A-Z0-9_]*)["']\s*\])(?![A-Za-z0-9_])/g;

function shippedSources() {
  const dirs = [join(PD, "scripts"), join(PD, "hooks")];
  for (const e of readdirSync(join(PD, "engines"))) dirs.push(join(PD, "engines", e, "mcp-wrap"));
  const out = [];
  const walk = (d) => {
    let items;
    try {
      items = readdirSync(d);
    } catch {
      return;
    }
    for (const n of items) {
      if (n === "node_modules" || n === "vendor" || n.startsWith(".")) continue;
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(mjs|js|cjs)$/.test(n) && !/\.test\.|testkit|^test-/.test(n)) out.push(p);
    }
  };
  for (const d of dirs) walk(d);
  return out;
}

test("read scan: every env name shipped code reads is registered or allowlisted", () => {
  const known = new Set([...REGISTERED, ...Object.keys(ALIASES), "PLAYDREAMS_PUBLISHER_KEYS"]);
  const files = shippedSources();
  assert.ok(files.length > 100, "the scan reached the shipped tree");
  const stray = new Map();
  for (const f of files)
    for (const m of readFileSync(f, "utf8").matchAll(READ)) {
      const k = m[1] ?? m[2];
      if (!known.has(k) && !(k in INTERNAL_ENV)) stray.set(k, f.slice(PD.length));
    }
  assert.deepEqual(Object.fromEntries(stray), {}, "register and group these, or allowlist them");
  for (const [k, why] of Object.entries(INTERNAL_ENV)) assert.ok(why.length > 3, k);
});
