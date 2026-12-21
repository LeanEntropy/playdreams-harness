// ac-untagged — the other direction of ac-coverage: every TEST that no acceptance criterion claims.
//
// ac-coverage.mjs answers "which AC has no tagged test". This answers "which test carries no
// `AC:` tag" — each hit is either a scratch check that became a permanent test file or a missing
// tag, and only the author knows which. That is why it is a LIST for a reviewer, never a block:
// `node ac-coverage.mjs --untagged [--json]` always exits 0. Same inherent limit as coverage: a
// scratch test someone tags looks legitimate; honest tagging is assumed, not proven.
//
// A declaration is "tagged" when a tag line resolves to it the way parseTestAcTags resolves names
// (nearest declaration searching UP from the tag, then a few lines DOWN) — so a trailing tag on
// the func line, a tag inside the body, and a tag written just above the func all count.
//
// JSON shape: { advisory: true, testsScanned, untagged: [{ file, line, testName }] } — `line` is
// 1-based, `file` is the path as scanned (relative when the tests dir was given relative).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { parseTestAcTags, TEST_FILE_EXTS } from "./ac-coverage.mjs";
import { resolveGameRoot } from "./game-dir.mjs";

const GD_DECL = /\bfunc\s+(test_\w+)/;
const CS_DECL = /\b(?:void|Task|IEnumerator)\s+(\w+)\s*\(/;
const CS_ATTR = /\[\s*(?:Test|UnityTest|TestCase|Theory|Fact)\b/;
const TS_DECL = /\b(?:it|test)\s*\(\s*["'`]([^"'`]+)["'`]/;

// The test declared on line i, or null. C# needs a test attribute within the three lines above,
// or every helper method in the fixture would be reported as an untagged test.
function declarationAt(lines, i) {
  const line = lines[i];
  let m = GD_DECL.exec(line);
  if (m) return m[1];
  m = TS_DECL.exec(line);
  if (m) return m[1];
  m = CS_DECL.exec(line);
  if (!m) return null;
  for (let j = i - 1; j >= Math.max(0, i - 3); j--) if (CS_ATTR.test(lines[j])) return m[1];
  return CS_ATTR.test(line) ? m[1] : null;
}

// --- pure: test file -> [{ file, line, testName }] ---------------------------------------------
export function findUntaggedTests(text, file) {
  const lines = String(text ?? "").split(/\r?\n/);
  const tagged = new Set(
    parseTestAcTags(text)
      .map((t) => t.testName)
      .filter(Boolean),
  );
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const name = declarationAt(lines, i);
    if (name && !tagged.has(name)) out.push({ file, line: i + 1, testName: name });
  }
  return out;
}

// --- I/O shell (mirrors ac-coverage's test walk) ---------------------------------------------
function walk(dir, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (TEST_FILE_EXTS.has(extname(p).toLowerCase())) acc.push(p);
  }
  return acc;
}

function defaultTestDirs(root) {
  const dirs = [];
  try {
    dirs.push(join(resolveGameRoot(root), "tests"));
  } catch {
    /* no config / unreadable — the repo-root fallback below still applies */
  }
  dirs.push(join(root, "tests"));
  return [...new Set(dirs)];
}

export function buildUntaggedReport({ root = ".", testsDirs } = {}) {
  const tDirs = (testsDirs ?? defaultTestDirs(root)).filter(existsSync);
  const files = tDirs.flatMap((d) => walk(d));
  const untagged = files.flatMap((f) => {
    let text = "";
    try {
      text = readFileSync(f, "utf8");
    } catch {
      return [];
    }
    return findUntaggedTests(text, f);
  });
  return { advisory: true, testsScanned: files.length, untagged };
}

export function printUntagged(r) {
  console.log(
    `ac-coverage --untagged (ADVISORY): ${r.testsScanned} test file(s), ${r.untagged.length} test(s) no AC claims`,
  );
  for (const u of r.untagged) console.log(`  ${u.file}:${u.line}  ${u.testName}`);
  if (r.untagged.length)
    console.log(
      "\nEach is a scratch check that became a permanent test, or a missing `# AC:` tag — ask which.",
    );
}
