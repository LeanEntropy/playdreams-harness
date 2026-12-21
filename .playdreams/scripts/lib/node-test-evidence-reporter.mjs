// A node:test custom reporter (plan 8.1 review fix #3): one JSON line per finished test case, with its
// file, full name path (suite > case), status and failure class. test-first.mjs's node adapter
// (lib/test-runners.mjs) passes it as `--test-reporter=<this file URL>` with a destination file, and
// reads which named acceptance files and cases ran and which ASSERTIONS failed.
//   failure: "assertion" (AssertionError / ERR_ASSERTION) | "error" (another throw inside a case)
//            | "infra" (the file itself failed: it did not load, or the process died outside a case)
const stacks = new Map(); // file -> names by nesting level

function failureOf(err) {
  if (!err) return null;
  const cause = err.cause;
  if (cause && typeof cause === "object") {
    if (cause.code === "ERR_ASSERTION" || cause.name === "AssertionError") return "assertion";
    return "error";
  }
  return "infra";
}

export default async function* evidenceReporter(source) {
  for await (const ev of source) {
    const d = ev.data ?? {};
    const file = d.file ?? "";
    if (ev.type === "test:start") {
      const st = stacks.get(file) ?? [];
      st.length = d.nesting ?? 0;
      st.push(d.name);
      stacks.set(file, st);
      continue;
    }
    if (ev.type !== "test:pass" && ev.type !== "test:fail") continue;
    if (d.details?.type === "suite") continue;
    const st = stacks.get(file) ?? [];
    const path = [...st.slice(0, d.nesting ?? 0), d.name].join(" > ");
    const status = d.skip || d.todo ? "skip" : ev.type === "test:pass" ? "pass" : "fail";
    const failure = status === "fail" ? failureOf(d.details?.error) : null;
    yield `${JSON.stringify({ file, name: path, nesting: d.nesting ?? 0, status, failure })}\n`;
  }
}
