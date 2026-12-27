/**
 * Claude Code PreToolUse Hook: GDScript rules at write time.
 *
 * Runs the ONE rule file (validation-rules.json) through the ONE engine (lib/gdscript-rules.mjs)
 * on every .gd write: Godot-3 syntax, security, and the autoload class_name collision. No pattern
 * lives in this file.
 *
 * Write/Edit (`decide`): builds the resulting file (Edit: the file on disk with old_string replaced),
 * diffs it by line against the file before the write, and blocks only error findings the write
 * INTRODUCES: a finding is pre-existing only when its line is unchanged and the before-file has the
 * same rule on the mapped line. A legacy file stays editable as long as its flagged lines are left
 * alone. A new or unreadable file, or an Edit whose old_string is not on disk: every line counts as
 * changed. Warnings (threshold rules and the unresolved class_name check included) are advisories.
 * `# validate-allow: <rule-id>` acknowledges a finding on its line, or file-wide in the header.
 *
 * Editor bridge (`decideBridgeScript`): a bridge's script tools write .gd files outside Write/Edit;
 * the hook checks the lines the call synthesizes (all new code, so every error denies). WHICH tools
 * those are is adapter data (`toolPrefix` + `scriptWrites`), read by lib/bridge-script-tools.mjs.
 *
 * Web-scoped rules are skipped only when scope-state `targets` is a known non-web set. The class_name
 * rule reads the nearest ancestor project.godot `[autoload]`; when it cannot be read the check is an
 * unresolved warning, never a deny.
 *
 * Fails open: no rule file -> a `not-evaluated` hookgate event and the write proceeds. Only reads
 * files, never spawns. A non-.gd write reads nothing. Every evaluated .gd write logs ONE hookgate
 * event (gate "gdscript-rules", action block|warn|pass, rule ids), the passes too, so hit rates
 * have a denominator. A security acknowledgement the write adds is allowed and recorded in the
 * event's `waived` field.
 *
 * Also keeps the NON-BLOCKING D4 advisory: a synchronous FIRST scene transition inside a
 * boot/autoload `_ready()` body (blank screen on Android), on changed lines only
 * (lib/gdscript-boot-transition.mjs).
 */

import * as nodeFs from "node:fs";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { isEntrypoint } from "../scripts/entrypoint.mjs";
import {
  bridgeScriptKind,
  bridgeScriptLines,
  bridgeScriptTool,
} from "../scripts/lib/bridge-script-tools.mjs";
import {
  bootTransitionReason,
  detectBootSceneTransition,
} from "../scripts/lib/gdscript-boot-transition.mjs";
import { checkGdscript, loadGdscriptRules, readAutoloads } from "../scripts/lib/gdscript-rules.mjs";
import { mapUnchangedLines } from "../scripts/lib/line-diff.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { appendEvent } from "../scripts/telemetry.mjs";

export { bridgeScriptKind, bridgeScriptTool, detectBootSceneTransition };

export const GATE = "gdscript-rules";

function defaultLog(action, data, root) {
  try {
    appendEvent("hookgate", { gate: GATE, action, ...data }, { root });
  } catch {
    /* telemetry is optional */
  }
}

export function readTargets(fs, root) {
  try {
    const state = JSON.parse(
      fs.readFileSync(join(root, ".playdreams", "var", "state", "scope-state.json"), "utf8"),
    );
    return Array.isArray(state?.targets)
      ? state.targets.filter((t) => typeof t === "string")
      : undefined;
  } catch {
    return undefined;
  }
}

const firstLine = (s) => String(s ?? "").split("\n")[0];
const eventRuleId = (f) => (f.unresolved ? `${f.ruleId}:unresolved` : f.ruleId);
const posix = (p) => String(p).replaceAll("\\", "/");

function denyReason(errors) {
  const cats = new Set(errors.map((e) => e.ruleId.split("/")[0]));
  const what = [];
  if (
    errors.some(
      (e) => e.ruleId.startsWith("gdscript/") && e.ruleId !== "gdscript/class-name-autoload",
    )
  )
    what.push("Godot 3.x syntax");
  if (cats.has("security")) what.push("a security rule");
  if (errors.some((e) => e.ruleId === "gdscript/class-name-autoload"))
    what.push("a class_name that hides an autoload");
  return [
    `BLOCKED: ${what.join(", ") || "a GDScript rule"} on lines this write changed.`,
    "",
    ...errors.map((e) => `  Line ${e.line} [${e.ruleId}] ${e.message}. Use: ${firstLine(e.fix)}`),
    "",
    "Fix these lines and retry the write. A deliberate use can be acknowledged on its line (or in the",
    `file header) with \`# validate-allow: <rule-id>\`, e.g. \`# validate-allow: ${errors[0].ruleId}\`.`,
  ].join("\n");
}

function warnReason(warnings) {
  return [
    "WARN (gdscript-rules, not blocking):",
    ...warnings.map((w) => `  Line ${w.line} [${w.ruleId}] ${w.message}`),
  ].join("\n");
}

// The security findings an acknowledgement hides: raw findings (acks ignored) the normal run lacks.
function securitySuppressed(code, opts, normal) {
  const shown = new Set(normal.map(key));
  return checkGdscript(code, { ...opts, ignoreAcks: true }).findings.filter(
    (f) => f.ruleId.startsWith("security/") && !shown.has(key(f)),
  );
}
const key = (f) => `${f.ruleId}@${f.line}`;

/**
 * The findings `after` has and `before` (the old text, null when there is none) had not:
 * `{ introduced, waived }`, `waived` the security rules an added acknowledgement hides. Used here at
 * write time and by changed-scripts-check.mjs at turn end.
 */
export function compareGdscript({ before, after, path, autoloads, rules, targets }) {
  const opts = { rules, path, targets, autoloads };
  const afterFindings = checkGdscript(after, opts).findings;
  const afterSuppressed = securitySuppressed(after, opts, afterFindings);
  const afterLines = after.split("\n");
  // A finding is new unless its line is unchanged and the before-file has it on the mapped line.
  const isNew = (had, map) => (f) => {
    if (!map) return true;
    const k = map[f.line - 1];
    return k === undefined || k < 0 || !had.has(`${f.ruleId}@${k + 1}`);
  };
  let changed = isNew(null, null);
  let newlyWaived = changed;
  if (before !== null) {
    const beforeFindings = checkGdscript(before, opts).findings;
    const map = mapUnchangedLines(before.split("\n"), afterLines);
    changed = isNew(new Set(beforeFindings.map(key)), map);
    const beforeSuppressed = securitySuppressed(before, opts, beforeFindings);
    newlyWaived = isNew(new Set(beforeSuppressed.map(key)), map);
  }
  // An added `# validate-allow:` on a security rule is allowed by design, but recorded (owner
  // decision 1 keeps the escape; the waiver must show up in telemetry).
  const waived = [...new Set(afterSuppressed.filter(newlyWaived).map((f) => f.ruleId))];
  return { introduced: afterFindings.filter(changed), waived };
}

/** Evaluate a .gd write to `path`. Logs one event and returns the dispatcher decision. */
function evaluate({ path, log, extraAdvice = [], ...texts }) {
  const { introduced, waived } = compareGdscript({ path, ...texts });
  const errors = introduced.filter((f) => f.severity === "error");
  const warnings = introduced.filter((f) => f.severity !== "error");
  const rulesHit = introduced.map(eventRuleId);
  const waivedField = waived.length ? { waived } : {};
  if (errors.length > 0) {
    log("block", { rules: rulesHit, ...waivedField, file: posix(path) });
    return { block: true, reason: denyReason(errors), file: posix(path) };
  }
  const advice = [...(warnings.length ? [warnReason(warnings)] : []), ...extraAdvice];
  log(advice.length ? "warn" : "pass", { rules: rulesHit, ...waivedField });
  return advice.length ? { block: false, warn: true, reason: advice.join("\n") } : { block: false };
}

function context(deps) {
  const fs = deps.fs ?? nodeFs;
  const root = deps.root ?? HARNESS_ROOT;
  const log = deps.log ?? ((action, data) => defaultLog(action, data, root));
  return { fs, root, log };
}

/**
 * Write/Edit core. `deps` (tests): { fs, root, log(action, data) }.
 */
export function decide(payload, deps = {}) {
  const toolInput = payload?.tool_input ?? payload ?? {}; // wrapped (current) or flat (legacy)
  const filePath = toolInput.file_path ?? "";
  if (!filePath || extname(filePath).toLowerCase() !== ".gd") return { block: false };
  const isEdit = typeof toolInput.new_string === "string" && typeof toolInput.content !== "string";
  const code = isEdit ? toolInput.new_string : toolInput.content;
  // An Edit may delete text (empty new_string) and still unmask a finding; a Write of "" cannot.
  if (typeof code !== "string" || (!isEdit && code === "")) return { block: false };

  const { fs, root, log } = context(deps);
  const rules = loadGdscriptRules(root, { fs });
  if (!rules) {
    log("not-evaluated", { reason: "no rule file", file: posix(filePath) });
    return { block: false };
  }
  const abs = isAbsolute(filePath) ? filePath : resolve(payload?.cwd ?? process.cwd(), filePath);
  let before = null;
  try {
    before = fs.readFileSync(abs, "utf8");
  } catch {
    before = null; // new or unreadable: every line counts as changed
  }
  let after = code;
  if (isEdit) {
    const old = toolInput.old_string;
    if (before !== null && typeof old === "string" && old !== "" && before.includes(old)) {
      after = toolInput.replace_all
        ? before.split(old).join(code)
        : before.replace(old, () => code);
    } else {
      before = null; // old_string not on disk: check the new text, all of it changed
    }
  }
  const afterLines = after.split("\n");
  const map = before === null ? null : mapUnchangedLines(before.split("\n"), afterLines);
  const boot = detectBootSceneTransition(after).filter((f) => !map || map[f.line - 1] < 0);
  return evaluate({
    before,
    after,
    path: filePath,
    autoloads: readAutoloads(abs, { fs }),
    rules,
    targets: readTargets(fs, root),
    log,
    extraAdvice: boot.length ? [bootTransitionReason(boot)] : [],
  });
}

/**
 * Editor-bridge script create / modify core (routed by pretool-mcp-checks.mjs). The path is
 * projectPath + scriptPath; the lines the call synthesizes are all new code. `deps.bridgeRoot`
 * (tests) is where the adapters are read; default the harness root. With the shipped adapters
 * unreadable it still checks a script-shaped tool name, marks the event `bridgeAdapters:
 * "unreadable"` and warns, so a degraded lookup is visible instead of a silent pass.
 */
export function decideBridgeScript(payload, deps = {}) {
  const input = payload?.tool_input ?? {};
  const scriptPath = String(input.scriptPath ?? "").replace(/^res:\/\//, "");
  if (!scriptPath || extname(scriptPath).toLowerCase() !== ".gd") return { block: false };
  const tool = bridgeScriptTool(payload?.tool_name, deps.bridgeRoot);
  if (!tool) return { block: false };
  const { kind, degraded } = tool;
  const projectPath = typeof input.projectPath === "string" ? input.projectPath : "";
  const code = bridgeScriptLines(kind, input).join("\n");
  if (code === "") return { block: false };
  const { fs, root, log: baseLog } = context(deps);
  const log = degraded
    ? (action, data) => baseLog(action, { ...data, bridgeAdapters: "unreadable" })
    : baseLog;
  const rules = loadGdscriptRules(root, { fs });
  const path = projectPath ? join(projectPath, scriptPath) : scriptPath;
  if (!rules) {
    log("not-evaluated", { reason: "no rule file", file: posix(path) });
    return { block: false };
  }
  let autoloads = null;
  if (projectPath) {
    const probe = join(projectPath, "x.gd");
    autoloads = readAutoloads(probe, { fs, stopAt: dirname(probe) });
  }
  const d = evaluate({
    before: null,
    after: code,
    path,
    autoloads,
    rules,
    targets: readTargets(fs, root),
    log,
  });
  if (!degraded || d.block) return d;
  const note =
    "[gdscript] the shipped editor-bridge adapters could not be read; this script tool was checked by its name shape";
  return { ...d, warn: true, reason: d.reason ? `${d.reason}\n${note}` : note };
}

if (isEntrypoint(import.meta.url)) {
  const { readStdinJson, writeDeny } = await import("./hook-io.mjs");
  const payload = await readStdinJson();
  const d = bridgeScriptKind(payload?.tool_name) ? decideBridgeScript(payload) : decide(payload);
  if (d.block) {
    writeDeny(d.reason); // JSON deny + exit 0 — never exit 2 (see hook-io.mjs)
    process.exit(0);
  }
  if (d.warn && d.reason) process.stderr.write(`${d.reason}\n`);
  process.exit(0);
}
