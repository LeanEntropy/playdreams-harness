// What a Unity results file says — PURE. The NUnit XML of a -runTests run as cases (unity-test.mjs),
// and the link from a case to the test file that declares its class (lib/test-runners.mjs, for
// test-first).
//
// Pinned to files recorded from Unity 6000.7.0f1 with Test Framework 1.9.0
// (__fixtures__/unity/test-run/): a thrown exception carries label="Error" and a failed assertion no
// label. A failure without a label is still not the test's own assertion when a SetUp or TearDown
// failed or an unexpected error was logged; those are errors too. So is UnityEngine.Assertions.Assert,
// which throws: use NUnit's Assert in a test.
import { lex } from "./test-lexer.mjs";
import { csClasses } from "./test-lexer-cs.mjs";
import { timeLimits } from "./time-limits.mjs";

/** How long unity-test.mjs waits for one run; a first import can take many minutes. */
export const UNITY_TEST_TIMEOUT_MS = timeLimits().totalMs;

const NOT_OWN_ASSERTION =
  /^\s*(?:SetUp|TearDown|OneTimeSetUp|OneTimeTearDown) : |^\s*Unhandled log message: /;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
    name
      ? (ENTITIES[name] ?? all)
      : String.fromCodePoint(dec ? Number(dec) : Number.parseInt(hex, 16)),
  );
const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : null;
};

/**
 * NUnit3 results XML -> [{ assembly, name, method, cls, status, failure, message }], or null when the
 * file is cut short or its cases do not add up to its own total. `name` holds the parameters; status
 * is pass | fail | skip (skipped, ignored and inconclusive); failure is "assertion" | "error" on a fail.
 */
export function parseUnityResults(xml) {
  const blocks = [];
  // Test output may hold anything, tags included: take it out before reading the tags.
  const s = String(xml ?? "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, body) => {
    blocks.push(body);
    return `{cdata ${blocks.length - 1}}`;
  });
  const run = /<test-run\b[^>]*>/.exec(s);
  if (!run || !/<\/test-run>\s*$/.test(s)) return null;
  const cases = [];
  let assembly = null;
  const tags = /<test-suite\b([^>]*)>|<test-case\b([^>]*?)(?:\/>|>([\s\S]*?)<\/test-case>)/g;
  for (const m of s.matchAll(tags)) {
    if (m[1] !== undefined) {
      if (attr(m[1], "type") === "Assembly")
        assembly = String(attr(m[1], "name")).replace(/\.dll$/i, "");
      continue;
    }
    const why = /<failure>\s*<message>\s*\{cdata (\d+)\}/.exec(m[3] ?? "");
    const message = why ? blocks[Number(why[1])] : "";
    const status = { Passed: "pass", Failed: "fail" }[attr(m[2], "result")] ?? "skip";
    const own = attr(m[2], "label") === null && !NOT_OWN_ASSERTION.test(message);
    cases.push({
      assembly,
      name: attr(m[2], "fullname"),
      method: attr(m[2], "methodname"),
      cls: attr(m[2], "classname"),
      status,
      failure: status === "fail" ? (own ? "assertion" : "error") : null,
      message: message.trim(),
    });
  }
  return Number(attr(run[0], "total") ?? Number.NaN) === cases.length ? cases : null;
}

/**
 * Give each case the named file that declares its class. `files` = [{ file, text }].
 * -> { cases: [{ file, name, status, failure }] } with name = `<assembly>::<full name>`, or
 *    { problem } when a class is declared in no named file, or in two of them.
 */
export function linkCases(cases, files) {
  const owners = new Map();
  for (const { file, text } of files) {
    const lx = lex(text, "cs");
    if (lx.error) return { problem: `${file} cannot be read: ${lx.error}` };
    for (const c of new Set(csClasses(lx.masked))) owners.set(c, [...(owners.get(c) ?? []), file]);
  }
  const out = [];
  for (const c of cases) {
    // A generic class reads Name`1 or Name<Int32> in the results.
    const cls = String(c.cls ?? "").replace(/`\d+|<.*>|\[.*\]/g, "");
    const own = owners.get(cls) ?? [];
    if (own.length > 1)
      return {
        problem: `class ${cls} is declared in two named files (${own.join(", ")}): keep a test class in one file`,
      };
    if (!own.length)
      return {
        problem: `a test of class ${cls} ran, but no named test file declares that class: name its file in --tests, or narrow the run with unity-test.mjs --filter <class>`,
      };
    out.push({
      file: own[0],
      name: `${c.assembly}::${c.name}`,
      status: c.status,
      failure: c.failure,
    });
  }
  return { cases: out };
}
