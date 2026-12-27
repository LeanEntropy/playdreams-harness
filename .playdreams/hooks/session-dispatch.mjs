// SessionStart dispatcher: ONE session hook process instead of three. Runs, in
// the old settings.json order: the resume banner (session-banner core), the
// detached telemetry flush, and the engine-version check — the latter now with
// the mtime-keyed `godot --version` cache (resolveEngineVersionCached), so the
// ~1s Godot exec happens only when the binary actually changed.
// Contract: stdout is injected as session context — plain text, or, when a daily notice is due,
// JSON {systemMessage (shown to the user), hookSpecificOutput.additionalContext (the banner)}; exit 0 always
// (SessionStart must never block); every section is individually fail-open.
// The banner, [measure], [engine], [tools] and [models] lines are collected and printed ONCE through fitSessionStart:
// Claude Code caps a hook's whole stdout, so the ceiling has to hold over all of it.

import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import { resolveProjectEngine } from "../scripts/game-dir.mjs";
import { spawn } from "../scripts/lib/env-child.mjs";
import { writeTrack } from "../scripts/ownership.mjs";
import { inHarnessRepo } from "../scripts/paths.mjs";
import { writeSessionRecord } from "../scripts/session-record.mjs";
import { fitSessionStart } from "./banner-fit.mjs";
import { liveSyncDeps, syncEngineVersion } from "./engine-version-sync.mjs";
import { installRootOf } from "./hook-coherence.mjs";
import { readStdinJson } from "./hook-io.mjs";
import { gather } from "./session-banner.mjs";
import { devDocLine, gitHooksLine, mcpTokenLine } from "./session-repo-checks.mjs";
import { flushTelemetry, telemetryDisclosure } from "./telemetry-flush.mjs";

// The engine-version check is GODOT-ONLY (it execs `godot --version`) and read-only: cross-engine
// noise in a Unity or web project. Fail CLOSED — an undetermined engine gets no Godot check either.
export function engineSyncEnabled(env, engine) {
  if (/^(0|false|no|off)$/i.test(env.HARNESS_ENGINE_AUTORECONCILE ?? "")) return false;
  return engine === "godot";
}

/**
 * The session id the runtime gave us: stdin first (`session_id` is on every hook payload),
 * CLAUDE_SESSION_ID as the fallback. Reading stdin is RACED against a short timer — a runtime
 * that attaches no stdin must not hang a SessionStart hook, which may never block.
 */
export async function resolveSessionId(opts = {}) {
  return (await resolveSessionInput(opts)).sessionId;
}

/** `{ sessionId, source }` from the SessionStart payload; `source` is startup|resume|clear|compact. */
export async function resolveSessionInput({
  stdin = process.stdin,
  env = process.env,
  ms = 500,
} = {}) {
  if (stdin?.isTTY) return { sessionId: env.CLAUDE_SESSION_ID || null, source: null };
  let timer;
  const input = await Promise.race([
    readStdinJson(stdin).catch(() => ({})),
    new Promise((r) => {
      timer = setTimeout(() => r({}), ms);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
  return {
    sessionId: input?.session_id || env.CLAUDE_SESSION_ID || null,
    source: typeof input?.source === "string" ? input.source : null,
  };
}

/** The [capability] status line (lib/capability-state.mjs): one small read, no spawn, never throws. */
export const capabilityPart = (root, opts) =>
  import("../scripts/lib/capability-state.mjs")
    .then((m) => m.capabilityBannerLine(root, opts))
    .catch(() => null);

/** stdout for SessionStart: the banner as-is, or the daily notice as systemMessage with the banner as context. */
export function sessionStartOutput(stdout, notice) {
  if (!notice) return stdout;
  return JSON.stringify({
    systemMessage: notice,
    ...(stdout
      ? { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: stdout } }
      : {}),
  });
}

/**
 * The post-update backstop: an update whose post-steps never completed for the installed commit
 * (an old updater, a crash, a failed step) gets them run now — DETACHED and never awaited, because
 * SessionStart has a 30 s limit — and one [update] line, or "" on a first install (nothing was
 * updated). Not in the harness dev repo. → line|""|null (null = nothing started).
 */
export async function postStepsPart(root, { spawnFn = spawn, env = process.env } = {}) {
  if (inHarnessRepo(root)) return null;
  const { postStepsPending } = await import("../scripts/post-update.mjs");
  const p = postStepsPending(root);
  if (!p.pending) return null;
  const runner = join(root, ".playdreams", "scripts", "post-update.mjs");
  if (!(spawnFn === spawn && env.NODE_TEST_CONTEXT)) {
    const child = spawnFn(process.execPath, [runner, "--root", root], {
      cwd: root,
      harnessChild: true, // a harness script: it resolves its own config
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref?.();
  }
  if (p.fresh) return "";
  return `[update] post-update steps for v${p.version} had not run — running them now (node .playdreams/scripts/post-update.mjs --status to check)`;
}

if (isEntrypoint(import.meta.url)) {
  // A session cd'd into a subfolder still roots its state at the installation (insights A11).
  const cwd = installRootOf(process.cwd());

  // 0. Record WHICH session this is, so nothing downstream has to guess it from an mtime.
  //    `session` also feeds the once-per-session [update] line (update-check.mjs).
  let session = { sessionId: null, source: null };
  try {
    const root = process.env.CLAUDE_PROJECT_DIR || cwd;
    session = await resolveSessionInput();
    if (session.sessionId) writeSessionRecord(root, { sessionId: session.sessionId });
  } catch {
    /* never block a session on its own bookkeeping */
  }

  // Every part of the stdout, by the class keys banner-fit.mjs budgets; printed once at the end.
  let parts = {};

  // 1. Resume banner parts (+ ownership-track reset). record:true logs the memory-status event.
  try {
    // Root passed EXPLICITLY: writeTrack does mkdirSync(recursive), so leaning on its
    // cwd-relative default is how a hook plants a stray `.playdreams/var/state/` tree in
    // whatever directory it happens to be standing in.
    writeTrack("orchestrator", cwd); // reset active track each session
    parts = gather(cwd, new Date(), { record: true }, session);
  } catch {
    /* never block a session on the banner */
  }

  // 1b. Measure-first exits (measurement.mjs): an overdue or sample-complete measurement says so.
  //     In-process, local-only (no spawn, no network); loaded defensively for a pre-fix project.
  try {
    const { measurementBanner } = await import("../scripts/measurement.mjs");
    const lines = measurementBanner(cwd);
    if (lines.length) parts.measure = lines.join("\n");
  } catch {
    /* never block a session on a measurement nudge */
  }

  // 1c. Harness DEV repo only: the owner's review-queue counts (insights, KB/lesson candidates).
  //     The module lives in the dev-only tree (never ships, so no static import); local reads only,
  //     its network refresh runs detached.
  try {
    const root = process.env.CLAUDE_PROJECT_DIR || cwd;
    if (inHarnessRepo(root)) {
      const mod = join(root, "harness-dev", "scripts", "queue-counts.mjs");
      const { queueLine } = await import(pathToFileURL(mod).href);
      const line = queueLine(root);
      if (line) parts.queue = line;
    }
  } catch {
    /* never block a session on the queue counts */
  }

  // 1d. Repo checks: the dev-doc pointer (only where the dev doc exists) and the
  //     .githooks self-install (only where .githooks/ exists), and the [mcp] HTTP-token check (A25:
  //     a token var MCP cannot see). File reads; git spawns only to fix.
  try {
    const root = process.env.CLAUDE_PROJECT_DIR || cwd;
    const lines = [devDocLine(root), gitHooksLine(root), mcpTokenLine(root)].filter(Boolean);
    if (lines.length) parts.repo = lines.join("\n");
  } catch {
    /* never block a session on the repo checks */
  }

  // 1d2. [mcp] the project's own hooks still matching old pd-* tool ids (lib/mcp-hook-matchers.mjs):
  //      three stats, the cached answer unless config/settings changed. Also shown on screen below.
  let hookWarn = null;
  try {
    const { hookMatcherLine } = await import("../scripts/lib/mcp-hook-matchers.mjs");
    const { legacyLayoutLine } = await import("../scripts/lib/mcp-legacy-layout.mjs");
    const r = process.env.CLAUDE_PROJECT_DIR || cwd; // M3.2: the old pd-* layout warns first
    hookWarn = legacyLayoutLine(r) || (await hookMatcherLine(r));
    if (hookWarn) parts.repo = [parts.repo, hookWarn].filter(Boolean).join("\n");
  } catch {
    /* never block a session on the hook-matcher check */
  }

  // 1e. Post-update backstop (postStepsPart): detached spawn, never awaited. Loaded defensively.
  let stepsStarted = false;
  try {
    const line = await postStepsPart(process.env.CLAUDE_PROJECT_DIR || cwd);
    stepsStarted = line !== null;
    if (line) parts.postSteps = line;
  } catch {
    /* never block a session on the post-update backstop */
  }
  // 1e2. [sign-in] only for a refused key; no key or a trial is never flagged (local reads only).
  const pdKey = await import("../scripts/lib/pd-key-banner.mjs").catch(() => null);
  parts.signIn = pdKey?.signInBannerLine(process.env.CLAUDE_PROJECT_DIR || cwd) || undefined;

  // 1f. Studio unread count (studio-inbox-context.mjs): one read of the chat inbox index, no write,
  //     no spawn. Loaded defensively (a project without the module stays silent).
  try {
    const { unreadBanner } = await import("../scripts/lib/studio-inbox-context.mjs");
    const line = unreadBanner(process.env.CLAUDE_PROJECT_DIR || cwd);
    if (line) parts.studio = line;
  } catch {
    /* never block a session on the studio count */
  }

  // 1g. Failed art provenance writes (art-registry-gate.mjs): at most one line, each failure once.
  //     Two small journal reads, no scan. Loaded defensively (a project without the module is silent).
  try {
    const { failureNotice } = await import("./art-registry-gate.mjs");
    const line = failureNotice({ cwd: process.env.CLAUDE_PROJECT_DIR || cwd });
    if (line) parts.art = line;
  } catch {
    /* never block a session on the art failure journals */
  }

  // 1h. [worktrees] merged linked worktrees awaiting cleanup (worktree-hygiene-core.mjs): zero spawns
  //     without linked worktrees or on a warm cache, two on a cold one. Read-only; loaded defensively.
  try {
    const { worktreesBanner } = await import("../scripts/lib/worktree-hygiene-core.mjs");
    const line = worktreesBanner(process.env.CLAUDE_PROJECT_DIR || cwd);
    if (line) parts.worktrees = line;
  } catch {
    /* never block a session on worktree hygiene */
  }

  // 1g2. [capability] harness change sets ready to report (status class: drops first).
  parts.capability = (await capabilityPart(process.env.CLAUDE_PROJECT_DIR || cwd)) ?? undefined;

  // 2. Telemetry flush — detached fire-and-forget (telemetry-flush's core; never throws).
  flushTelemetry();

  // 3. Engine-version check (engine-version-sync.mjs): tells, never changes the project. Godot only.
  let engineScreen = "";
  try {
    const root = process.env.CLAUDE_PROJECT_DIR || cwd;
    if (engineSyncEnabled(process.env, resolveProjectEngine(root))) {
      const { context, screen } = syncEngineVersion(liveSyncDeps(root));
      if (context) parts.engine = context;
      if (screen) engineScreen = `[PlayDreams] ${screen}`;
    }
  } catch (e) {
    // Never block a session on the version check — but never hide the failure either.
    parts.engine = `[engine] version check FAILED: ${e?.message ?? e}`;
  }

  // 4. [tools] — external tool currency (tool-currency-alerts.mjs), after the engine check so a warm
  //    engine-version cache is what it reads. Lines on `startup` only; caches only — no network and
  //    no spawn beyond the one shared detached scheduler launch. Loaded defensively (pre-fix project).
  try {
    const root = process.env.CLAUDE_PROJECT_DIR || cwd;
    const { toolsSessionParts } = await import("../scripts/tool-currency-alerts.mjs");
    Object.assign(parts, toolsSessionParts(root, { source: session.source }));
  } catch {
    /* never block a session on tool currency */
  }

  let stdout = "";
  try {
    stdout = fitSessionStart(parts) || "";
  } catch {
    /* never block a session on the banner */
  }

  // 5. The daily notice (daily-notice.mjs): shown ON SCREEN via systemMessage. Lazy and fail-open.
  let notice = null;
  try {
    const { sessionStartNotice } = await import("../scripts/lib/daily-notice.mjs");
    notice = await sessionStartNotice(process.env.CLAUDE_PROJECT_DIR || cwd, {
      source: session.source,
      migrationRunning: stepsStarted,
    });
  } catch {
    /* never block a session on the daily notice */
  }

  // 5b. On screen too: another Godot than the game's, the [mcp] hook-matcher warning (not on compact),
  //     the one-time telemetry notice.
  try {
    const { colorNotice } = await import("../scripts/lib/daily-notice.mjs");
    const warn = hookWarn && session.source !== "compact" ? `[PlayDreams] ${hookWarn}` : null;
    const tel = await telemetryDisclosure(process.env.CLAUDE_PROJECT_DIR || cwd);
    const lines = [engineScreen, warn].filter(Boolean).map((l) => colorNotice(l));
    notice = [notice, ...lines, tel].filter(Boolean).join("\n");
  } catch {
    /* never block a session on the on-screen notices */
  }

  try {
    const out = sessionStartOutput(stdout, notice);
    if (out) console.log(out);
  } catch {
    /* never block a session on the banner */
  }

  process.exit(0);
}
