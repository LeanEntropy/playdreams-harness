/**
 * Analysis Action Handlers
 *
 * Read-only handlers for project analysis tools:
 * get_project_index, validate_project.
 */

import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";

import { indexProject } from "../_deps/code-intelligence/project-indexer";
import { ensureParserReady } from "../_deps/code-intelligence/tree-sitter-parser";
import {
  buildDependencyGraph,
  getImpactAnalysis,
  findAffectedBySignal,
} from "../_deps/code-intelligence/dependency-graph";
import { validateGdscript } from "../validation-service";
import { parseAutoloads } from "../../../scripts/lib/gdscript-rules.mjs";
import { findGodotExecutable, validateGodotExecutable } from "../_deps/godot/config";
import { matchSolutions } from "../_deps/godot/build-analyzer/solution-matcher";
import type {
  ExtractedError,
  ErrorCategory,
} from "../_deps/godot/build-analyzer/types";
import { actionSuccess, actionError } from "./resource-actions";

type ToolResult = {
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
};

export async function handleGetProjectIndex(args: unknown): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path) return actionError("Missing required parameter: project_path");

    await ensureParserReady();
    const index = indexProject(a.project_path as string);

    return actionSuccess({
      summary: index.summary,
      scriptsCount: index.scripts.length,
      scenesCount: index.scenes.length,
      autoloads: index.autoloads,
      signalFlows: index.signalFlows,
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}

/** Recursively find all .gd files in a directory. */
async function findGdFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name.endsWith(".gd")) {
      const parent = (entry as unknown as { parentPath?: string }).parentPath ?? dir;
      results.push(path.join(parent, entry.name));
    }
  }
  return results;
}

/** Run Godot headless and capture error/warning lines. */
function runHeadlessValidation(
  projectPath: string,
): Promise<{ errors: string[]; warnings: string[] }> {
  return new Promise((resolve) => {
    const godot = findGodotExecutable();
    if (godot === null) {
      resolve({ errors: validateGodotExecutable(null).errors, warnings: [] });
      return;
    }
    execFile(godot, ["--headless", "--path", projectPath, "--quit"], { timeout: 30_000 }, (_err, stdout, stderr) => {
      const combined = `${stdout}\n${stderr}`;
      const lines = combined.split(/\r?\n/);
      const errors = lines.filter((l) => /ERROR:/i.test(l));
      const warnings = lines.filter((l) => /WARNING:/i.test(l));
      resolve({ errors, warnings });
    });
  });
}

export async function handleValidateProject(args: unknown): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path) return actionError("Missing required parameter: project_path");

    const projectPath = a.project_path as string;
    const includeHeadless = (a.include_headless as boolean) ?? false;

    // Validate all .gd files
    const gdFiles = await findGdFiles(projectPath);
    let autoloads: string[] | null = null;
    try {
      autoloads = parseAutoloads(await readFile(path.join(projectPath, "project.godot"), "utf-8"));
    } catch {
      autoloads = null; // unknown: a class_name gives an unresolved warning, never an error
    }
    const gdscriptIssues: Array<{ file: string; issues: unknown[] }> = [];
    let allValid = true;

    for (const filePath of gdFiles) {
      const code = await readFile(filePath, "utf-8");
      const relative = path.relative(projectPath, filePath);
      const result = validateGdscript(code, relative, { autoloads });
      if (!result.valid) allValid = false;
      if (result.issues.length > 0) {
        gdscriptIssues.push({ file: relative, issues: result.issues });
      }
    }

    // Optional headless validation
    let headlessErrors: string[] = [];
    let headlessWarnings: string[] = [];
    if (includeHeadless) {
      const headless = await runHeadlessValidation(projectPath);
      headlessErrors = headless.errors;
      headlessWarnings = headless.warnings;
      if (headlessErrors.length > 0) allValid = false;
    }

    return actionSuccess({
      valid: allValid,
      gdscript_issues: gdscriptIssues,
      headless_errors: headlessErrors,
      headless_warnings: headlessWarnings,
      files_checked: gdFiles.length,
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Handle get_dependency_graph — trace impact of changes to a file.
 */
export async function handleGetDependencyGraph(
  args: unknown,
): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path)
      return actionError("Missing required parameter: project_path");

    const projectPath = a.project_path as string;
    const target = a.target as string | undefined;
    const maxHops = Math.min(Number(a.max_hops) || 3, 5);

    await ensureParserReady();
    const index = indexProject(projectPath);

    if (target) {
      const impact = getImpactAnalysis(index, target, maxHops);
      return actionSuccess({
        target: impact.target,
        directImpact: impact.directImpact,
        indirectImpact: impact.indirectImpact,
        signalChains: impact.signalChains,
        summary: impact.summary,
      });
    }

    // No target — return full graph summary
    const edges = buildDependencyGraph(index);
    const edgesByType: Record<string, number> = {};
    for (const edge of edges) {
      edgesByType[edge.type] = (edgesByType[edge.type] || 0) + 1;
    }

    return actionSuccess({
      totalEdges: edges.length,
      edgesByType,
      scripts: index.scripts.length,
      scenes: index.scenes.length,
      signalFlows: index.signalFlows.length,
      hint: "Provide a 'target' parameter (script or scene path) for impact analysis of a specific file.",
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Handle diagnose_build_error — parse Godot build output and return structured diagnostics.
 */
export async function handleDiagnoseBuildError(
  args: unknown,
): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.error_log)
      return actionError("Missing required parameter: error_log");

    const errorLog = a.error_log as string;
    const buildType = (a.build_type as string) ?? "unknown";
    const projectPath = a.project_path as string | undefined;

    const lines = errorLog.split(/\r?\n/);
    type Diagnostic = {
      category: string;
      severity: "error" | "warning" | "info";
      file?: string;
      line?: number;
      message: string;
      suggestion: string;
      /** Full raw log line that produced this diagnostic (matcher context). */
      raw?: string;
    };
    const diagnostics: Diagnostic[] = [];

    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;

      // GDScript parse errors: "res://path.gd:42 - Parse Error: ..."
      const parseMatch = line.match(
        /^(?:res:\/\/)?(.+?\.gd):(\d+)\s*[-–]\s*(?:Parse Error|Error):\s*(.+)/i,
      );
      if (parseMatch) {
        diagnostics.push({
          category: "gdscript_parse",
          severity: "error",
          file: parseMatch[1],
          line: Number(parseMatch[2]),
          message: parseMatch[3],
          suggestion: suggestGdscriptFix(parseMatch[3]),
          raw: line,
        });
        continue;
      }

      // Scene/resource errors: "ERROR: ... res://path"
      const resourceMatch = line.match(
        /ERROR:.*(?:Failed to load|Resource not found|Cannot open).*?(res:\/\/[\w/.+-]+)/i,
      );
      if (resourceMatch) {
        diagnostics.push({
          category: "resource_missing",
          severity: "error",
          file: resourceMatch[1].replace("res://", ""),
          message: line,
          suggestion:
            "Check that the resource path exists and has correct casing. Paths are case-sensitive on export.",
        });
        continue;
      }

      // Cyclic dependency
      if (/cyclic/i.test(line)) {
        diagnostics.push({
          category: "cyclic_dependency",
          severity: "error",
          message: line,
          suggestion:
            "Break the dependency cycle by using @onready, load() instead of preload(), or restructuring inheritance.",
        });
        continue;
      }

      // Web export specific: threads, SharedArrayBuffer
      if (
        /threads?\s+(?:not\s+)?supported|SharedArrayBuffer/i.test(line) &&
        (buildType === "export_web" || buildType === "unknown")
      ) {
        diagnostics.push({
          category: "web_export",
          severity: "error",
          message: line,
          suggestion:
            "Use single-threaded export for web. In Export Presets, disable 'Thread Support'. Ensure COOP/COEP headers are set by the hosting server.",
        });
        continue;
      }

      // GDExtension / module not found (web)
      if (/module.*not found|GDExtension.*not.*supported/i.test(line)) {
        diagnostics.push({
          category: "web_export",
          severity: "error",
          message: line,
          suggestion:
            "GDExtensions are not supported in web exports. Provide a pure-GDScript fallback or remove the dependency.",
        });
        continue;
      }

      // Identifier not found
      if (/identifier.*not found|not declared/i.test(line)) {
        const fileMatch = line.match(/(?:res:\/\/)?(.+?\.gd)/);
        diagnostics.push({
          category: "gdscript_reference",
          severity: "error",
          file: fileMatch?.[1],
          message: line,
          suggestion:
            "Check autoload registration in project.godot, verify class_name declarations, and ensure the script is saved.",
        });
        continue;
      }

      // Script inherits from non-existent class
      if (/inherits.*(?:non-?existent|not found)/i.test(line)) {
        diagnostics.push({
          category: "inheritance",
          severity: "error",
          message: line,
          suggestion:
            "The parent class or script is missing. Check that the base class file exists and has a class_name declaration.",
        });
        continue;
      }

      // Generic ERROR lines
      if (/^(?:ERROR|SCRIPT ERROR):/i.test(line)) {
        diagnostics.push({
          category: "generic",
          severity: "error",
          message: line,
          suggestion:
            "Review the error context. Run validate_project with include_headless=true for deeper diagnostics.",
        });
        continue;
      }

      // WARNING lines
      if (/^WARNING:/i.test(line)) {
        diagnostics.push({
          category: "warning",
          severity: "warning",
          message: line,
          suggestion:
            "Warnings don't block builds but may cause runtime issues. Review and fix if related to the build failure.",
        });
      }
    }

    // If we have a project path, try to trace dependencies for affected files
    let impactedFiles: string[] = [];
    if (projectPath) {
      try {
        const affectedScripts = [
          ...new Set(diagnostics.map((d) => d.file).filter(Boolean)),
        ] as string[];
        if (affectedScripts.length > 0) {
          await ensureParserReady();
          const index = indexProject(projectPath);
          for (const script of affectedScripts.slice(0, 5)) {
            const impact = getImpactAnalysis(index, script, 2);
            impactedFiles.push(...impact.directImpact);
          }
          impactedFiles = [...new Set(impactedFiles)];
        }
      } catch {
        // Non-critical — dependency tracing is best-effort
      }
    }

    const errors = diagnostics.filter((d) => d.severity === "error");
    const warnings = diagnostics.filter((d) => d.severity === "warning");

    // Enrich with curated solutions from the bundled build-error-knowledge.
    // The regex diagnostics above remain the baseline; this layer adds
    // explained, step-by-step solution guides when the curated knowledge base
    // has a high-confidence match for the detected error(s). Best-effort:
    // any failure here leaves the regex baseline intact.
    let curatedSolutions: Array<{
      solutionId: string;
      title: string;
      category: string;
      confidence: number;
      description: string;
      steps: Array<{ title: string; description: string; applicableWhen?: string }>;
      claudeHint: string | null;
      preventionTips: string[];
      relatedErrors: string[];
      eligibleForInjection: boolean;
      solutionFile: string;
    }> = [];
    try {
      const extracted = errors.map(toExtractedError);
      const matched = await matchSolutions(extracted);
      curatedSolutions = matched.map((s) => ({
        solutionId: s.solutionId,
        title: s.title,
        category: s.category,
        confidence: s.confidence,
        description: s.description,
        steps: s.steps,
        claudeHint: s.claudeHint,
        preventionTips: s.preventionTips,
        relatedErrors: s.relatedErrors,
        eligibleForInjection: s.eligibleForInjection,
        solutionFile: s.solutionFile,
      }));
    } catch {
      // Non-critical — curated enrichment is additive over the regex baseline.
    }

    return actionSuccess({
      build_type: buildType,
      total_errors: errors.length,
      total_warnings: warnings.length,
      diagnostics,
      impacted_files: impactedFiles,
      // Curated, explained solutions sourced from the bundled
      // build-error-knowledge base (empty if no high-confidence match).
      curated_solutions: curatedSolutions,
      knowledge_source:
        curatedSolutions.length > 0 ? "build-error-knowledge" : "regex-baseline",
      fix_order_hint:
        errors.length > 0
          ? "Fix in dependency order: base classes and autoloads first, then scripts that depend on them."
          : "No errors found in the provided log.",
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Map a regex-parsed diagnostic category to a build-error-knowledge taxonomy
 * category. Falls back to "unknown" so the matcher still scores on
 * pattern/keyword overlap when the category is ambiguous.
 */
function toTaxonomyCategory(diagnosticCategory: string): ErrorCategory {
  switch (diagnosticCategory) {
    case "gdscript_parse":
    case "gdscript_reference":
    case "inheritance":
      return "gdscript";
    case "resource_missing":
      return "resource";
    case "web_export":
      return "export";
    case "cyclic_dependency":
      return "scene";
    default:
      return "unknown";
  }
}

/**
 * Adapt a regex-parsed diagnostic into the ExtractedError shape consumed by
 * the solution-matcher. The matcher scores primarily on pattern/keyword
 * overlap against `message`/`rawOutput`, so unmatched categories still match.
 */
function toExtractedError(d: {
  category: string;
  file?: string;
  line?: number;
  message: string;
  raw?: string;
}): ExtractedError {
  // Prefer the full raw log line for pattern scoring (the parsed `message` may
  // be a sub-capture that drops pattern keywords like "Parse Error:").
  const rawOutput =
    d.raw && d.raw !== d.message ? [d.raw, d.message] : [d.message];
  return {
    category: toTaxonomyCategory(d.category),
    errorType: d.category,
    file: d.file ?? null,
    line: d.line ?? null,
    column: null,
    message: d.message,
    rawOutput,
    severity: "high",
    source: "stdout_pattern",
    matchedPatterns: [],
  };
}

/** Map common GDScript parse error messages to fix suggestions. */
function suggestGdscriptFix(errorMsg: string): string {
  const lower = errorMsg.toLowerCase();
  if (lower.includes("expected \":\""))
    return 'Add a colon after the function parameter. Example: func foo(x: int):';
  if (lower.includes("expected \"(\""))
    return "Check function call syntax. Parentheses are required for function calls.";
  if (lower.includes("indentation"))
    return "Fix indentation. GDScript uses tab-based indentation. Mixing tabs and spaces causes parse errors.";
  if (lower.includes("await") && lower.includes("async"))
    return "Mark the function as returning a signal/coroutine, or remove the await keyword.";
  if (lower.includes("unexpected token"))
    return "Check for missing colons, parentheses, or incorrect syntax near this line.";
  if (lower.includes("type") && lower.includes("cannot"))
    return "Type mismatch. Check that the assigned value matches the declared type.";
  if (lower.includes("already declared"))
    return "A variable or function with this name already exists in scope. Rename one of them.";
  return "Review the error message and check GDScript syntax rules for the project's Godot version (4.6+).";
}

/**
 * Handle get_signal_flow — analyze signal emission and connection patterns.
 */
export async function handleGetSignalFlow(
  args: unknown,
): Promise<ToolResult> {
  try {
    const a = args as Record<string, unknown>;
    if (!a.project_path)
      return actionError("Missing required parameter: project_path");

    const projectPath = a.project_path as string;
    const signalName = a.signal_name as string | undefined;

    await ensureParserReady();
    const index = indexProject(projectPath);

    if (signalName) {
      const affected = findAffectedBySignal(index, signalName);
      const flow = index.signalFlows.find((f) => f.signal === signalName);
      return actionSuccess({
        signal: signalName,
        found: !!flow,
        emitters: flow?.emitters ?? [],
        handlers: flow?.handlers ?? [],
        affectedScripts: {
          emitterScripts: affected.emitters.map((s) => s.path),
          handlerScripts: affected.handlers.map((s) => s.path),
        },
      });
    }

    // No specific signal — return all signal flows
    return actionSuccess({
      totalSignals: index.signalFlows.length,
      signals: index.signalFlows.map((f) => ({
        signal: f.signal,
        emitterCount: f.emitters.length,
        handlerCount: f.handlers.length,
        emitters: f.emitters,
        handlers: f.handlers,
      })),
    });
  } catch (error) {
    return actionError(error instanceof Error ? error.message : String(error));
  }
}
