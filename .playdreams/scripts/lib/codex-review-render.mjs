// codex-review-render — the printed side of a codex-review run: the legacy rerun command, the
// schema-output fallback, the compact findings report, the result block and the headline.
// Pure string building; re-exported by codex-review-output.mjs.

const shellArg = (a) => (/^[\w./:@=+,-]+$/.test(a) ? a : `'${a.replace(/'/g, "'\\''")}'`);

/** The command that reruns a review (its recorded wrapper args) in legacy output mode. */
export function legacyRerunCommand(args) {
  const argv = [...args, "--output-mode", "legacy", "--wait"];
  return ["node", ".playdreams/scripts/codex-review.mjs", ...argv].map(shellArg).join(" ");
}

/** What a schema run with invalid OUTPUT FORMAT prints. Never reruns: a rerun is a paid run. */
export function schemaFallback(meta) {
  return {
    reason:
      "schema output invalid (not JSON, or fails the schema): this run is unusable. Not rerun automatically (a rerun is a paid run). To rerun the same review in legacy mode:",
    command: meta.rerunArgs
      ? legacyRerunCommand(meta.rerunArgs)
      : "node .playdreams/scripts/codex-review.mjs <the same arguments> --output-mode legacy --wait",
  };
}

const SEVERITY_ORDER = ["P0", "P1", "P2", "P3"];
const indent = (s) => String(s).replace(/\r?\n/g, "\n      ");

/** A valid schema report as compact lines for an agent: findings by severity, one field a line. */
export function renderReport(s) {
  const lines = [`  summary: ${indent(s.summary)}`];
  const sorted = [...s.findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity),
  );
  for (const f of sorted) {
    const at = f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : "(no file)";
    const sec = f.section ? ` § ${f.section}` : "";
    lines.push(`  - ${f.severity}/${f.confidence} ${at}${sec}: ${indent(f.title)}`);
    lines.push(`      violates: ${indent(f.requirement)}`);
    lines.push(`      failure:  ${indent(f.scenario)}`);
    lines.push(`      fix:      ${indent(f.fix)}`);
  }
  for (const u of s.unconfirmed) lines.push(`  ? unconfirmed: ${indent(u)}`);
  return lines;
}

/** The run / verdict / fallback / findings block of the wrapper's printed result. */
export function resultLines(r, failMark) {
  const s = r.structured;
  const count = s ? `, ${s.findings.length} finding(s)` : "";
  const lines = [
    `  run:     ${r.validity?.status ?? "?"} (${r.meta.outputMode ?? "legacy"} output)${count}`,
    `  verdict: ${r.reviewVerdict ?? "(none stated)"}`,
  ];
  if (r.fallback) lines.push(`  ${failMark} ${r.fallback.reason}`, `    ${r.fallback.command}`);
  if (s && r.validity?.status === "valid") lines.push(...renderReport(s));
  return lines;
}

/**
 * The first line of a finished run's printed result. It names the REVIEW verdict first, so a reader
 * of the headline alone cannot take a valid run for a passing review: `[V]` only for a valid run
 * whose verdict is pass. An invalid run keeps the wrapper's status (the run itself failed).
 */
export function headline(r, mark, tool = "codex-review") {
  const m = r.meta;
  const by = `${m.mode} review by ${m.model} (${m.attestation ?? "attested"} ${m.tier}${m.role ? `, ${m.role}` : ""}, codex ${m.cliVersion ?? "?"})`;
  if (r.v.status !== "pass") return `${mark.fail} ${tool}: ${r.v.status} — ${by}`;
  const verdict = r.reviewVerdict;
  const n = r.structured ? ` (${r.structured.findings.length} finding(s))` : "";
  const sign = verdict === "pass" ? mark.pass : verdict ? mark.fail : mark.unverifiable;
  const said = verdict ? verdict.toUpperCase() : "NONE STATED";
  return `${sign} ${tool}: verdict ${said}${n} — valid run, ${by}`;
}
