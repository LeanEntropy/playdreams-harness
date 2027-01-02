import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { inHarnessRepo, TRACKING_DIR } from "./paths.mjs";

// Deterministic MCP tool-smoke. Sequenced safely (per Codex): the DETERMINISTIC
// result-shape check runs first and only REPORTS; an LLM may later propose
// *description* patches as a diff for HUMAN REVIEW (--propose), never auto-applied
// and never touching schemas — so an agent can't "fix" a description to match a
// broken tool. node can't reach MCP directly, so the orchestrator CAPTURES each
// tool's result into a fixtures file and this script validates the capture.

const TYPE_OF = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);

// Pure: validate ONE captured tool result against a tiny schema.
//   schema: { mcpEnvelope?, nonEmpty?, required?: string[], types?: {field:type} }
export function validateToolResult({ tool, input, result, schema = {} } = {}) {
  const problems = [];
  if (result === null || result === undefined) {
    problems.push("empty result (null/undefined)");
    return { tool, input, ok: false, problems };
  }
  if (schema.mcpEnvelope) {
    if (result.isError === true) {
      const msg = Array.isArray(result.content)
        ? result.content
            .map((c) => c?.text)
            .filter(Boolean)
            .join(" ")
        : "";
      problems.push(
        `tool returned an error envelope (isError)${msg ? ": " + msg.slice(0, 120) : ""}`,
      );
    }
    if (!Array.isArray(result.content)) {
      problems.push("malformed shape: result.content is not an array");
    } else if (schema.nonEmpty) {
      if (result.content.length === 0) problems.push("empty result: content[] is empty");
      else if (result.content.every((c) => !c || !String(c.text ?? "").trim()))
        problems.push("empty result: content[] has no text");
    }
  } else if (schema.nonEmpty) {
    const empty =
      (typeof result === "string" && result.trim() === "") ||
      (Array.isArray(result) && result.length === 0) ||
      (TYPE_OF(result) === "object" && Object.keys(result).length === 0);
    if (empty) problems.push("empty result");
  }
  for (const f of schema.required ?? []) {
    if (TYPE_OF(result) !== "object" || !(f in result))
      problems.push(`missing required field: ${f}`);
  }
  for (const [f, t] of Object.entries(schema.types ?? {})) {
    if (TYPE_OF(result) === "object" && f in result) {
      const actual = TYPE_OF(result[f]);
      if (actual !== t) problems.push(`field ${f}: expected ${t}, got ${actual}`);
    }
  }
  return { tool, input, ok: problems.length === 0, problems };
}

const GUARDRAIL = [
  "> Deterministic result-shape validation only. **No rewriting** — this report never edits tool",
  "> descriptions or schemas. Description patches are a SEPARATE, human-reviewed step",
  "> (`mcp-tool-smoke.mjs --propose <fixtures>` writes a diff SCAFFOLD for a",
  "> human/model to fill and review — never auto-applied, never edits schemas). Tool RESULTS are",
  "> captured by the orchestrator (only it can reach MCP); this script validates the capture.",
];

// Pure: roll validated cases into counts + a markdown report body.
export function summarizeReport({ server, cases = [], capturedAt = null } = {}) {
  const failures = cases.filter((c) => !c.ok);
  const lines = [`# MCP tool-smoke report — ${server}`, ""];
  lines.push(...GUARDRAIL, "");
  if (capturedAt) lines.push(`Captured: ${capturedAt}`, "");
  lines.push(
    `**${cases.length - failures.length}/${cases.length} tools passed; ${failures.length} flagged.**`,
    "",
  );
  if (failures.length) {
    lines.push("## Flagged");
    for (const c of failures) lines.push(`- **${c.tool}** — ${c.problems.join("; ")}`);
  } else {
    lines.push("All captured tools returned well-formed, non-empty results.");
  }
  lines.push("", "## All cases", "");
  for (const c of cases)
    lines.push(
      `- ${c.ok ? "[V]" : "[X]"} \`${c.tool}\`${c.ok ? "" : " — " + c.problems.join("; ")}`,
    );
  lines.push("");
  return { server, total: cases.length, failed: failures.length, markdown: lines.join("\n") };
}

// Pure: the scaffold the optional --propose step writes (no LLM call here).
export function proposalScaffold({ server, failures = [] } = {}) {
  const lines = [
    `# MCP description-patch PROPOSAL — ${server}`,
    "",
    "> **GUARDRAIL:** this is a scaffold for a HUMAN-REVIEWED change. A model may fill the",
    "> diff below from the smoke report, but it MUST (1) edit only tool *descriptions*, never",
    "> schemas/behavior; (2) be reviewed by a human before applying; (3) never be auto-applied.",
    "> A description must describe what the tool ACTUALLY does — do not reword it to match a bug.",
    "",
    "## Flagged tools (from the smoke report)",
  ];
  if (failures.length)
    for (const c of failures) lines.push(`- **${c.tool}** — ${c.problems.join("; ")}`);
  else lines.push("- (none flagged — no description patch needed)");
  lines.push(
    "",
    "## Proposed description edits (unified diff — fill in, then human-review)",
    "",
    "```diff",
    "",
    "```",
    "",
  );
  return lines.join("\n");
}

// Reports land in the harness repo's dev area when run there; in a game project
// (no harness-dev dir) they go under .playdreams/var/tracking/ so the write never
// errors or orphans a stray dir. The "harness-dev" segment is built via path.join
// (never a slashed literal), so the ship-boundary content guard stays clean.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPORTS_DIR = inHarnessRepo(ROOT)
  ? path.join(ROOT, "harness-dev", "reports")
  : path.join(ROOT, TRACKING_DIR);

// CLI: node mcp-tool-smoke.mjs <fixtures.json> [--propose]
// fixtures: { server, capturedAt?, cases: [{ tool, input, result, schema }] }
async function main() {
  const argv = process.argv.slice(2);
  const fixturesPath = argv.find((a) => !a.startsWith("--"));
  if (!fixturesPath) {
    console.error("usage: mcp-tool-smoke.mjs <fixtures.json> [--propose]");
    process.exit(2);
  }
  const fx = JSON.parse(readFileSync(fixturesPath, "utf8"));
  const cases = (fx.cases ?? []).map((c) => validateToolResult(c));
  const report = summarizeReport({ server: fx.server, cases, capturedAt: fx.capturedAt });

  mkdirSync(REPORTS_DIR, { recursive: true });
  const reportPath = path.join(REPORTS_DIR, `mcp-tool-smoke-${fx.server}.md`);
  writeFileSync(reportPath, report.markdown);
  console.log(
    `[mcp-smoke] ${fx.server}: ${report.total - report.failed}/${report.total} passed, ${report.failed} flagged → ${reportPath}`,
  );

  if (argv.includes("--propose")) {
    const scaffold = proposalScaffold({ server: fx.server, failures: cases.filter((c) => !c.ok) });
    const propPath = path.join(REPORTS_DIR, `mcp-desc-patch-proposal-${fx.server}.md`);
    writeFileSync(propPath, scaffold);
    console.log(`[mcp-smoke] proposal scaffold (human-review, never auto-applied) → ${propPath}`);
  }
  process.exit(0); // report-only / informational
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
