// Which tests of a GUT run failed, by name, and whether the user has accepted exactly those. Used by
// /upgrade-engine, where one failure the user already knows must not decide everything.
const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const HOOK_FAIL = /before_all\/after_all assert failed/;

/** GUT's output as lines without colour codes. */
export const plainLines = (output) =>
  String(output ?? "")
    .replace(ANSI, "")
    .split(/\r?\n/);

/** The failing tests in GUT's run summary: [{ id: "tests/x.gd::test_y", messages }]. */
export function failingTests(output) {
  const lines = plainLines(output);
  const found = new Map();
  let script = null;
  let name = null;
  for (const raw of lines.slice(lines.findLastIndex((l) => l.trim() === "= Run Summary") + 1)) {
    const line = raw.trim();
    if (/^(?:-+ )?Totals\b/.test(line)) break;
    if (/^res:\/\/\S+$/.test(line)) {
      script = line.slice("res://".length);
      name = null;
      continue;
    }
    const t = /^- (\S+)$/.exec(line);
    if (t) name = t[1];
    const f = /^\[Failed\]:?\s*(.*)$/i.exec(line);
    if (!f || !script) continue;
    const id = `${script}::${HOOK_FAIL.test(f[1]) ? "before_all/after_all" : name}`;
    found.set(id, [...(found.get(id) ?? []), f[1]]);
  }
  return [...found].map(([id, messages]) => ({ id, messages }));
}

/**
 * Judge a failed suite run (run-smoke's JSON result) against what the user accepted.
 * → null when it is not a question of failing tests (a crash, a timeout, a warning, a count that
 * does not add up): nothing to accept there. Else { tests, errors, open, ok }: `open` are the
 * failing tests nobody accepted.
 */
export function judgeSuite(result, { accept = [], acceptErrors = false } = {}) {
  if (result?.status !== "ran" && result?.status !== "failing_tests") return null;
  const tests = failingTests(result.output);
  const named = tests.filter((t) => !t.id.endsWith("::before_all/after_all")).length;
  if (!tests.length || named !== (result.collected?.failing ?? 0)) return null;
  if (result.warnings && result.warnings.ok !== true) return null;
  const bare = (id) => id.split("::")[1];
  const said = (id) =>
    accept.includes(id) ||
    (accept.includes(bare(id)) && tests.filter((t) => bare(t.id) === bare(id)).length === 1);
  const errors = result.errors ?? [];
  const open = tests.map((t) => t.id).filter((id) => !said(id));
  return { tests, errors, open, ok: !open.length && (!errors.length || acceptErrors) };
}

/** The failures as text, and the exact command that accepts them once the user has said yes. */
export function failureReport(j, { total, command }) {
  const out = [`${j.tests.length} of ${total ?? "?"} tests failed:`];
  for (const t of j.tests) {
    out.push(`  - ${t.id}${j.open.includes(t.id) ? "" : " (accepted)"}`);
    for (const m of t.messages.slice(0, 3)) out.push(`      ${m}`);
  }
  if (j.errors.length) out.push(`${j.errors.length} engine error line(s) in the same run:`);
  for (const e of j.errors.slice(0, 10)) out.push(`  ${e}`);
  if (j.errors.length > 10) out.push(`  ... and ${j.errors.length - 10} more`);
  const flags = j.tests.map((t) => ` --accept-failing "${t.id}"`).join("");
  out.push(
    "Claude: show the user these names and ask. Only if the user accepts every one as already known, run:",
    `  ${command}${flags}${j.errors.length ? " --accept-errors" : ""}`,
  );
  return out.join("\n");
}
