// @policy-test
// Wiring drift guard: every non-test hook in .playdreams/hooks/ must be
// reachable from .claude/settings.json — either wired directly, or routed
// through a wired dispatcher (pretool/stop/session), traced via its imports.
// A hook file that is never reachable silently does nothing (the same drift
// class the template-manifest completeness test closes for shipping).
// Allowlist below is for hooks deliberately outside the wiring (none today);
// add to it consciously, never by omission.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// Hermetic: the developer's own auto-memory settings must never reach these assertions.
process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";

const HOOKS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HOOKS_DIR, "..", "..");

// Hooks that intentionally exist without any settings.json reachability, each with its reason.
const UNWIRED_ALLOWLIST = new Map([
  [
    "art-stop-dispatch.mjs",
    "retired no-op stub: it keeps shipping so the authoritative art-profile settings merge drops " +
      "old Stop wiring to it, and an art install whose settings cannot be rewritten keeps a working hook",
  ],
  // This walker follows hook -> hook imports only. verify-feature-gate.mjs reaches these two through
  // scripts/lib/done-proof.mjs; verify-feature-gate.test.mjs fails if either stops running.
  ["art-verdict-gate.mjs", "a check of the turn-end gate, called from scripts/lib/done-proof.mjs"],
  ["footage-remedy.mjs", "message text for the turn-end gate, used by scripts/lib/done-proof.mjs"],
]);

// Matches both static (`from "./x.mjs"`) and dynamic (`import("./x.mjs")`)
// same-dir imports — how the dispatchers route to their cores.
const LOCAL_IMPORT_RE = /["'`]\.\/([\w-]+\.mjs)["'`]/g;

// The set of hook files reachable from settings.json: directly referenced ones
// plus everything they (transitively) import from the hooks dir.
export function reachableHooks({ settingsText, readHook }) {
  const direct = [...settingsText.matchAll(/\.playdreams\/hooks\/([\w-]+\.mjs)/g)].map((m) => m[1]);
  const seen = new Set();
  const queue = [...direct];
  while (queue.length) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    let src = "";
    try {
      src = readHook(f);
    } catch {
      continue; // ghost reference — caught by its own test below
    }
    for (const m of src.matchAll(LOCAL_IMPORT_RE)) queue.push(m[1]);
  }
  return seen;
}

export function unwiredHooks({ hookFiles, reachable, allowlist = UNWIRED_ALLOWLIST }) {
  return hookFiles.filter((f) => !allowlist.has(f) && !reachable.has(f));
}

const hookFiles = readdirSync(HOOKS_DIR).filter(
  (f) => f.endsWith(".mjs") && !f.endsWith(".test.mjs"),
);
const settingsText = readFileSync(path.join(REPO_ROOT, ".claude", "settings.json"), "utf8");
const readHook = (f) => readFileSync(path.join(HOOKS_DIR, f), "utf8");
// An engine track's own settings (engines/<e>/settings.json — web) wire hooks too.
const ENGINES = path.join(REPO_ROOT, ".playdreams", "engines");
const trackSettingsText = readdirSync(ENGINES)
  .map((e) => path.join(ENGINES, e, "settings.json"))
  .flatMap((p) => {
    try {
      return [readFileSync(p, "utf8")];
    } catch {
      return [];
    }
  })
  .join("\n");
// So do the install profiles' own settings (profiles/<p>/settings.json — art).
const PROFILES = path.join(REPO_ROOT, ".playdreams", "profiles");
const profileSettingsText = readdirSync(PROFILES)
  .map((p) => readFileSync(path.join(PROFILES, p, "settings.json"), "utf8"))
  .join("\n");
const reachable = reachableHooks({
  settingsText: `${settingsText}\n${trackSettingsText}\n${profileSettingsText}`,
  readHook,
});

test("every non-test hook is reachable from .claude/settings.json (wired or dispatcher-routed)", () => {
  const missing = unwiredHooks({ hookFiles, reachable });
  assert.deepEqual(
    missing,
    [],
    `unreachable hooks (wire in settings.json, route via a dispatcher, or add to UNWIRED_ALLOWLIST): ${missing.join(", ")}`,
  );
});

test("the three dispatchers are wired and route to every consolidated core", () => {
  for (const d of ["pretool-dispatch.mjs", "stop-dispatch.mjs", "session-dispatch.mjs"]) {
    assert.ok(settingsText.includes(`.playdreams/hooks/${d}`), `${d} must be wired directly`);
  }
  const routes = {
    // A14: only the always-on gates are static here; the tool groups load lazily by tool name
    // (pretool-dispatch-lazy.test.mjs pins the group map), so their cores are checked per group.
    "pretool-dispatch.mjs": ["block-secret-reads.mjs", "stash-scope-gate.mjs"],
    "pretool-write-checks.mjs": [
      "guard-generated.mjs",
      "validate-gdscript.mjs",
      "engine-gate.mjs",
      "ownership-guard.mjs",
      "template-scan-gate.mjs",
      "web-decidable-rules.mjs",
    ],
    "pretool-shell-checks.mjs": ["ownership-guard.mjs", "teardown-leak-gate.mjs"],
    "pretool-mcp-checks.mjs": ["mcp-action-gate.mjs", "unity-mcp-action-gate.mjs"],
    // The Task|Agent cores, sequenced in their own module for pretool-dispatch's 300-line cap.
    "dispatch-tool-checks.mjs": [
      "studio-listener-gate.mjs",
      "memory-replay-gate.mjs",
      "model-routing-gate.mjs",
      "feature-contract-gate.mjs",
      "ownership-grant.mjs",
    ],
    "stop-dispatch.mjs": [
      "reconcile-detect.mjs",
      "verify-feature-gate.mjs",
      "gdd-balancing-gate.mjs",
      "teardown-leak-gate.mjs",
      "projection-drift-gate.mjs",
      "skill-draft-gate.mjs",
      "changed-scripts-check.mjs",
    ],
    "session-dispatch.mjs": [
      "session-banner.mjs",
      "telemetry-flush.mjs",
      "engine-version-sync.mjs",
    ],
  };
  for (const [dispatcher, cores] of Object.entries(routes)) {
    const src = readHook(dispatcher);
    for (const core of cores) {
      assert.ok(src.includes(`./${core}`), `${dispatcher} must import ${core}`);
      // IMPORTING IS NOT ROUTING, and this row used to conflate them. `src.includes("./x.mjs")`
      // passes on ANY import — including one that pulls in a pure helper and calls no decision
      // function at all — so it would have stayed green if the core had been gutted. That is
      // exactly the class of green-check-over-nothing this suite exists to catch, living in the
      // suite itself. Routing means the dispatcher CALLS something it imported from the core.
      assert.ok(
        boundNames(src, core).some((n) => callsSymbol(src, n)),
        `${dispatcher} imports ${core} but never CALLS anything from it — an import is not a route`,
      );
    }
  }
});

// The local names a module's import statement binds in `src` — default, namespace, or named
// (with `as` aliases resolved to the local side, which is the name a call site would use). A
// destructured awaited import (`const { a: b } = await import("./x.mjs")`, how stop-dispatch loads
// its gates after the dev-repo off-switch) binds the same way, `:` playing the part of `as`.
export function boundNames(src, moduleFile) {
  const file = moduleFile.replace(".", "\\.");
  const dyn = new RegExp(
    `(?:const|let)\\s*\\{([^}]*)\\}\\s*=\\s*await\\s+import\\(\\s*["'][^"']*${file}["']\\s*\\)`,
  ).exec(src);
  if (dyn)
    return dyn[1]
      .split(",")
      .map((part) => part.split(":").pop().trim())
      .filter(Boolean);
  const m = new RegExp(`import\\s+([^;]*?)\\s+from\\s+["'][^"']*${file}["']`).exec(src);
  if (!m) return [];
  const clause = m[1].trim();
  const names = [];
  const braced = /\{([^}]*)\}/.exec(clause);
  if (braced)
    for (const part of braced[1].split(","))
      if (part.trim())
        names.push(
          part
            .split(/\s+as\s+/)
            .pop()
            .trim(),
        );
  const lead = clause
    .replace(/\{[^}]*\}/, "")
    .replace(/^\*\s+as\s+/, "")
    .replace(/,/g, "")
    .trim();
  if (lead) names.push(lead);
  return names.filter(Boolean);
}

// Is this bound name actually invoked? Import lines are stripped first, so `import { f }` cannot
// itself satisfy "f is called".
//
// ONE ALIAS HOP IS FOLLOWED, because these dispatchers route through an injectable seam rather than
// calling the import directly: `function dispatch({ reconcileFn = runReconcileDetect }) { …
// reconcileFn(cwd) … }`. That is still routing — the import is what runs by default — and a check
// that missed it would report every dispatcher as unwired. Deleting the CALL while keeping both the
// import and the default parameter still fails, which is the regression this is here to catch.
export function callsSymbol(src, name) {
  const body = src
    .split(/\r?\n/)
    .filter((l) => !/^\s*import\b/.test(l))
    .join("\n");
  if (new RegExp(`\\b${name}\\s*\\(`).test(body)) return true;
  const aliases = [...body.matchAll(new RegExp(`(\\w+)\\s*=\\s*${name}\\b`, "g"))].map((m) => m[1]);
  return aliases.some((a) => new RegExp(`\\b${a}\\s*\\(`).test(body));
}

test("STRENGTHENED ROW, DEMONSTRATED FIRING: an import kept while the routing is deleted now FAILS", () => {
  // The exact regression the old row could not see, run against synthetic sources rather than
  // asserted about. First: the shape that used to pass and must now fail.
  const importOnly = [
    'import { blockPayload as driftBlockPayload } from "./projection-drift-gate.mjs";',
    "export function dispatch() { return null; }",
  ].join("\n");
  assert.ok(importOnly.includes("./projection-drift-gate.mjs"), "the OLD assertion passes on this");
  assert.deepEqual(
    boundNames(importOnly, "projection-drift-gate.mjs"),
    ["driftBlockPayload"],
    "the alias is the name a call site would use",
  );
  assert.deepEqual(
    boundNames(
      'const { blockPayload: driftBlockPayload } = await import("./projection-drift-gate.mjs");',
      "projection-drift-gate.mjs",
    ),
    ["driftBlockPayload"],
    "an awaited destructured import binds its local names too",
  );
  assert.equal(
    boundNames(importOnly, "projection-drift-gate.mjs").some((n) => callsSymbol(importOnly, n)),
    false,
    "the NEW assertion must fail on an import that routes nothing",
  );

  // And the real thing still passes, so the strengthening is not just stricter — it is correct.
  const real = readHook("stop-dispatch.mjs");
  assert.ok(
    boundNames(real, "projection-drift-gate.mjs").some((n) => callsSymbol(real, n)),
    "stop-dispatch really does call what it imports from the drift gate",
  );
});

test("the drift ROUTE itself is asserted, not just the payload helper it borrows", () => {
  // stop-dispatch takes only the pure `blockPayload` from projection-drift-gate.mjs; the decision
  // comes from `checkDrift`. So "routes to projection-drift-gate" is, on its own, a weaker claim
  // than it reads as — name the actual check too, or deleting it leaves every row above green.
  const src = readHook("stop-dispatch.mjs");
  assert.ok(src.includes("checkDrift"), "the drift check must be imported by name");
  assert.ok(callsSymbol(src, "driftFn") || callsSymbol(src, "checkDrift"), "…and actually invoked");
});

test("B19: dispatch tools reach pretool-dispatch and SubagentStop clears ownership grants", () => {
  const hooks = JSON.parse(settingsText).hooks;
  const pre = hooks.PreToolUse.find((h) =>
    h.hooks.some((c) => c.command.includes("pretool-dispatch")),
  );
  for (const tool of ["Task", "Agent", "NotebookEdit"])
    assert.ok(new RegExp(`^(?:${pre.matcher})$`).test(tool), tool);
  const stop = (hooks.SubagentStop ?? []).flatMap((h) => h.hooks.map((c) => c.command));
  assert.ok(stop.some((c) => c.includes(".playdreams/hooks/ownership-grant.mjs")));
});

test("feature feedback capture: ArtifactComments reaches log-dispatch, prompts reach prompt-record", () => {
  const hooks = JSON.parse(settingsText).hooks;
  const post = hooks.PostToolUse.find((h) =>
    h.hooks.some((c) => c.command.includes("log-dispatch")),
  );
  assert.ok(new RegExp(`^(?:${post.matcher})$`).test("ArtifactComments"));
  const ups = (hooks.UserPromptSubmit ?? []).flatMap((h) => h.hooks.map((c) => c.command));
  assert.ok(ups.some((c) => c.includes(".playdreams/hooks/prompt-record.mjs")));
});

test("settings.json references no hook file that does not exist", () => {
  const referenced = [...settingsText.matchAll(/\.playdreams\/hooks\/([\w-]+\.mjs)/g)].map(
    (m) => m[1],
  );
  const present = new Set(hookFiles);
  const ghosts = [...new Set(referenced.filter((f) => !present.has(f)))];
  assert.deepEqual(ghosts, [], `settings.json references missing hooks: ${ghosts.join(", ")}`);
});

test("allowlist entries actually exist (no stale allowlist)", () => {
  const stale = [...UNWIRED_ALLOWLIST.keys()].filter((f) => !hookFiles.includes(f));
  assert.deepEqual(stale, [], `stale allowlist entries: ${stale.join(", ")}`);
});

// Pure-core sanity: the reachability walker follows dispatcher imports and the
// detector flags a hook outside the graph.
test("reachableHooks walks dispatcher imports transitively; unwiredHooks flags the rest", () => {
  const files = {
    "dispatch.mjs": 'import { decide } from "./core-a.mjs"; await import("./io.mjs");',
    "core-a.mjs": 'import "./io.mjs";',
    "io.mjs": "",
    "orphan.mjs": "",
  };
  const r = reachableHooks({
    settingsText: '"command": "node \\"$D/.playdreams/hooks/dispatch.mjs\\""',
    readHook: (f) => {
      if (!(f in files)) throw new Error("ENOENT");
      return files[f];
    },
  });
  assert.deepEqual([...r].sort(), ["core-a.mjs", "dispatch.mjs", "io.mjs"]);
  assert.deepEqual(
    unwiredHooks({ hookFiles: Object.keys(files), reachable: r, allowlist: new Set() }),
    ["orphan.mjs"],
  );
});
