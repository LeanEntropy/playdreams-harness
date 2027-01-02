/**
 * GDScript Validation Service for Godot Game Engineering MCP
 *
 * A thin wrapper over the one rule engine, .playdreams/scripts/lib/gdscript-rules.mjs, which the
 * write-time hook also runs. This module reads its co-located validation-rules.json, maps the
 * engine's findings to the tool's issue shape and keeps the path-mode read constraints.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { appliesForTargets, checkGdscript } from "../../scripts/lib/gdscript-rules.mjs";
import type { ValidationIssue, ValidationResult, ValidationRule, ValidationRulesFile } from "./types";

/** Options for a validation run. */
export interface ValidateOptions {
  /**
   * The project's declared export targets (subset of web/android/ios), from
   * scope-state `targets`. `undefined`/empty = unknown, so web-scoped rules still
   * fire (conservative). A known non-web set (e.g. ["android"]) suppresses
   * `scope: "web"` rules — the browser-sandbox concerns don't apply off the web.
   */
  targets?: string[];
  /**
   * The project's autoload names from project.godot `[autoload]`. `undefined`/null = unknown:
   * a `class_name` then gives an unresolved warning, never an error.
   */
  autoloads?: Iterable<string> | null;
  /**
   * Path-mode only: the project root the file must stay within (defaults to the
   * server's cwd). A file resolving outside this root is rejected.
   */
  root?: string;
}

/** Path-mode read is refused (outside project / not a .gd / not a regular file / too big). */
export class FileValidationError extends Error {}

// Cap the path-mode read so a huge/pathological file cannot OOM or stall the SHARED MCP server.
// Real GDScript tops out well under this; a bigger .gd is refused, not read.
const MAX_GD_BYTES = 8 * 1024 * 1024;

// Resolved relative to THIS module so the bundled server reads its own
// co-located validation rules regardless of the launch cwd.
const RULES_PATH = fileURLToPath(
  new URL("./resources/validation-rules.json", import.meta.url),
);

let rulesCache: ValidationRulesFile | null = null;


/** Load and cache validation rules. */
function loadRules(): ValidationRulesFile {
  if (rulesCache) {
    return rulesCache;
  }
  const rules = JSON.parse(fs.readFileSync(RULES_PATH, "utf-8")) as ValidationRulesFile;
  rulesCache = rules;
  console.error(`[GodotEng] Loaded ${rules.rules.length} validation rules`);
  return rules;
}

/** Whether a rule applies given the project's declared targets (web rules off only off-web). */
export function ruleAppliesForTargets(rule: ValidationRule, targets?: string[]): boolean {
  return appliesForTargets(rule, targets);
}

interface EngineFinding {
  ruleId: string;
  severity: "error" | "warning";
  line: number;
  message: string;
}

/** Validate GDScript code against all rules. */
export function validateGdscript(
  code: string,
  filePath?: string,
  options?: ValidateOptions,
): ValidationResult {
  const rules = loadRules();
  const byId = new Map(rules.rules.map((r) => [r.id, r]));
  const autoloads = options?.autoloads == null ? null : [...options.autoloads];
  const { findings } = checkGdscript(code, {
    rules: rules.rules,
    path: filePath,
    targets: options?.targets,
    autoloads,
  }) as { findings: EngineFinding[] };

  const issues: ValidationIssue[] = findings.map((f) => ({
    rule_id: f.ruleId,
    severity: f.severity,
    line: f.line,
    message: f.message,
    wrong: byId.get(f.ruleId)?.wrong_example ?? "",
    correct: byId.get(f.ruleId)?.correct_example ?? "",
  }));
  const errorsCount = issues.filter((i) => i.severity === "error").length;
  return {
    valid: errorsCount === 0,
    issues,
    errors_count: errorsCount,
    warnings_count: issues.length - errorsCount,
  };
}

/** Format validation result into human-readable text. */
export function formatValidationResult(result: ValidationResult): string {
  if (result.valid && result.warnings_count === 0) {
    return "GDScript validation passed.";
  }

  const lines: string[] = [];

  if (result.valid) {
    lines.push("GDScript validation passed with warnings:", "");
    for (const issue of result.issues.filter((i) => i.severity === "warning")) {
      lines.push(`  Line ${issue.line}: ${issue.message}`);
      lines.push(`    Wrong:   ${issue.wrong}`);
      lines.push(`    Correct: ${issue.correct}`);
      lines.push("");
    }
  } else {
    lines.push("GDScript validation FAILED - Godot 3.x syntax detected:", "");
    for (const issue of result.issues.filter((i) => i.severity === "error")) {
      lines.push(`  Line ${issue.line}: ${issue.message}`);
      lines.push(`    Wrong:   ${issue.wrong}`);
      lines.push(`    Correct: ${issue.correct}`);
      lines.push("");
    }
    if (result.warnings_count > 0) {
      lines.push(`Also: ${result.warnings_count} warning(s) detected.`);
    }
  }

  return lines.join("\n");
}

/**
 * Path-mode: read a GDScript file server-side and validate the WHOLE file (idx57).
 * Lets a large script (~thousands of lines) be validated without the agent inlining it.
 *
 * The path is UNTRUSTED input to a shared server, so it is fully constrained before any read:
 * the real path (symlinks resolved) must stay inside the project root, be a regular `.gd` file,
 * and be within the size cap. Any violation throws FileValidationError and NOTHING is read — so a
 * `..`/symlink escape can't reach outside the project and a device/FIFO/huge file can't hang it.
 */
export function validateGdscriptFile(filePath: string, options?: ValidateOptions): ValidationResult {
  const root = options?.root ?? process.cwd();
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(root);
  } catch (e) {
    throw new FileValidationError(`project root is not accessible: ${String(e)}`);
  }

  // Resolve symlinks so an in-tree symlink pointing outside the project is caught by the
  // containment check below (and a dangling/looping link fails here rather than on read).
  let real: string;
  try {
    real = fs.realpathSync(path.resolve(realRoot, filePath));
  } catch (e) {
    throw new FileValidationError(`cannot resolve '${filePath}': ${String(e)}`);
  }

  const rel = path.relative(realRoot, real);
  // `..name` is a child, not an escape: only `..` itself or a `..<sep>` prefix leaves the root.
  if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new FileValidationError(`'${filePath}' resolves outside the project root`);
  }
  if (path.extname(real).toLowerCase() !== ".gd") {
    throw new FileValidationError(`'${filePath}' is not a .gd file`);
  }

  // stat AFTER realpath: rejects a directory, device, or FIFO (never read → no hang) and caps size.
  const st = fs.statSync(real);
  if (!st.isFile()) {
    throw new FileValidationError(`'${filePath}' is not a regular file`);
  }
  if (st.size > MAX_GD_BYTES) {
    throw new FileValidationError(
      `'${filePath}' is ${st.size} bytes, over the ${MAX_GD_BYTES}-byte validation cap`,
    );
  }

  const code = fs.readFileSync(real, "utf-8");
  return validateGdscript(code, filePath, options);
}

/**
 * Best-effort read of the project's declared export targets from scope-state,
 * resolved relative to the server's cwd (the project root). Returns `undefined`
 * when unknown/unreadable, so validation defaults to firing every rule.
 */
export function resolveProjectTargets(cwd: string = process.cwd()): string[] | undefined {
  try {
    const statePath = path.join(cwd, ".playdreams", "var", "state", "scope-state.json");
    const state = JSON.parse(fs.readFileSync(statePath, "utf-8")) as { targets?: unknown };
    if (Array.isArray(state.targets)) {
      return state.targets.filter((t): t is string => typeof t === "string");
    }
  } catch {
    /* unknown targets — fall through */
  }
  return undefined;
}

/** Clear caches (for testing/hot-reload). */
export function clearValidationCache(): void {
  rulesCache = null;
}
