// @policy-test
// PlayDreams never saves or loads project files outside the project directory (owner rule,
// 2026-11-15). Project scratch goes to .playdreams/var/tmp, regenerable data to .playdreams/var/cache
// (lib/project-tmp.mjs). This scans every shipped code and prose file under .playdreams/ for a path
// into OS temp, the home dir or a user-profile dir and fails on any hit not in the allowlist below.
// Owner decisions: (1) the harness update clone stays one machine-wide cache; (2) test-suite
// fixtures may use OS temp, so test files are exempt. Everything else allowlisted is NOT project
// data (an installed SDK, a binary, a credential, another tool's own store, a path classifier).
// Every allowlist entry must still match a hit, so a stale exemption fails too.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { HARNESS_ROOT } from "./paths.mjs";

const ROOT = resolve(HARNESS_ROOT);
const CODE_EXT = /\.(mjs|cjs|js|ts|mts|py|cs|sh|ps1)$/;
const EXEMPT = [
  /(^|\/)(_deps|node_modules)\//,
  /^\.playdreams\/var\//,
  /\.(test|spec)\.[a-z]+$/,
  /fixture/i,
  /\/Tests\/(EditMode|PlayMode)\/[^/]+\.cs$/, // shipped Unity NUnit test templates (decision 2)
  /^\.playdreams\/scripts\/lib\/test-tmp\.mjs$/, // the test suite's temp helper (decision 2)
];

const OUT_RE = "(TEMP|TMP|TMPDIR|APPDATA|LOCALAPPDATA|USERPROFILE|HOME)";
export const CODE_PATTERNS = [
  /\btmpdir\(/,
  /\bhomedir\(/,
  /\bGetTempPath\b/,
  /\bgettempdir\b/,
  /\btempfile\.\w+\((?![^)]*\bdir=)/,
  /\bapp\.tempdir\b/,
  /expanduser\(\s*["']~/,
  new RegExp(`\\benv(\\.|\\[["'])${OUT_RE}\\b`),
  new RegExp(`environ(\\.get\\(|\\[)\\s*["']${OUT_RE}["']`),
  /["'`]\/tmp\b/,
];
export const PROSE_PATTERNS = [
  /(^|[\s`"'(=])\/tmp(\/|["'`\s]|$)/,
  /%TEMP%/,
  /\$env:TEMP\b/,
  /tempfile\.mkdtemp\(\)/,
  /\bapp\.tempdir\b/,
];

const NOT_PROJECT = "machine-level, not project data:";
const allow = (file, re, reason) => [file, { re, reason }];
// file -> { re, reason }: every hit in the file must match `re`, and `re` must match a hit.
export const CODE_ALLOWLIST = new Map([
  allow(
    "hooks/lib/harness-files.mjs",
    /inTemp = \(d\) => .*tmpdir\(\)/,
    "classifier: is this folder a scratch copy of the release? Stores nothing",
  ),
  allow(
    "scripts/lib/guard-later-testkit.mjs",
    /["'`]\/tmp\b/,
    "command texts the guard tests judge; none of them is run",
  ),
  allow(
    "scripts/lib/shell-find-targets.mjs",
    /"\/tmp\/pd-mktemp"/,
    "classifier: a stand-in name for the folder of `mktemp -d` while the guard reads a command; stores nothing",
  ),
  allow(
    "scripts/lib/only-reads.mjs",
    /"\/tmp\/pd-mktemp"/,
    "classifier: a stand-in name for the folder of `mktemp` while the guard reads a command; stores nothing",
  ),
  allow(
    "scripts/lib/bundle-folder.mjs",
    /\[os\.homedir\(\), "~\/"\]/,
    "cuts the home folder out of the hand-off texts; stores nothing there",
  ),
  allow(
    "scripts/generator-spend.mjs",
    /within\(tmpdir\(\)/,
    "compares paths only, writes nothing there: a test may spend only from a temp project",
  ),
  allow(
    "scripts/lib/harness-cache.mjs",
    /homedir\(|tmpdir\(/,
    "owner decision 1: the harness update clone is one machine-wide cache of harness code",
  ),
  allow(
    "scripts/game-dir-doctor.mjs",
    /tmpdir\(/,
    "a transient move test: --prove copies the game dir to a uniquely named OS-temp dir, deletes it in finally on every path (an in-project copy would let an ancestor node_modules pass a broken web prototype)",
  ),
  allow(
    "scripts/realgpu-perf/lib/lock-state.mjs",
    /tmpdir\(/,
    `${NOT_PROJECT} one GPU per machine: the perf/capture browser lock is machine-wide and shared with other projects' runs; its record is pid/lease/task label only`,
  ),
  allow(
    "scripts/lib/codex-lock.mjs",
    /homedir\(/,
    `${NOT_PROJECT} the lock serialises Codex across projects; its record is pid/nonce/startedAt only, no project paths (run dirs live in var/cache)`,
  ),
  allow(
    "scripts/android-toolchain.mjs",
    /homedir\(|env\.(LOCALAPPDATA|APPDATA)/,
    `${NOT_PROJECT} the installed Android SDK and the per-user debug keystore`,
  ),
  allow(
    "scripts/android-doctor.mjs",
    /homedir\(|env\.APPDATA/,
    `${NOT_PROJECT} the per-user Godot/Android debug keystore`,
  ),
  allow(
    "scripts/preflight.mjs",
    /env\.(APPDATA|HOME)/,
    `${NOT_PROJECT} Godot's per-user export templates`,
  ),
  allow(
    "scripts/jen-frames-ffmpeg.mjs",
    /env\.(LOCALAPPDATA|USERPROFILE)/,
    `${NOT_PROJECT} locates the ffmpeg binary (winget/scoop)`,
  ),
  allow(
    "scripts/lib/env-path-detect-editors.mjs",
    /homedir\(|env\.(LOCALAPPDATA|USERPROFILE|APPDATA)/,
    `${NOT_PROJECT} locates installed Godot and Unity editors (winget/scoop/Unity Hub) for Keys page path autofill; file checks only, nothing stored`,
  ),
  allow(
    "scripts/store-image-baker.mjs",
    /env\.(LOCALAPPDATA|USERPROFILE|HOME)/,
    `${NOT_PROJECT} locates Chrome and the Playwright browser cache`,
  ),
  allow(
    "scripts/lib/pd-key-file.mjs",
    /homedir\(/,
    `${NOT_PROJECT} the per-user PD key credential store`,
  ),
  allow(
    "hooks/lib/key-path-glob.mjs",
    /homedir\(/,
    `${NOT_PROJECT} resolves credential paths in order to PROTECT them`,
  ),
  allow(
    "scripts/lib/studio-jen-state.mjs",
    /homedir\(/,
    `${NOT_PROJECT} READS Claude Code's config dir to check a saved Jen conversation still exists before resuming it; writes nothing`,
  ),
  allow(
    "hooks/session-repo-checks.mjs",
    /homedir\(/,
    `${NOT_PROJECT} reads the user's ~/.gitconfig`,
  ),
  allow(
    "scripts/lib/capability-tokens.mjs",
    /homedir\(/,
    `${NOT_PROJECT} reads the user's global git configs (~/.gitconfig, XDG) for the git user names a capability report must scrub; read only`,
  ),
  allow(
    "scripts/lib/codex-catalog.mjs",
    /homedir\(/,
    `${NOT_PROJECT} the Codex CLI's own model cache, read only`,
  ),
  allow(
    "scripts/lib/env-path-policy.mjs",
    /homedir\(/,
    "policy: the home dir is a DENIED root for the publisher-file check; nothing is stored",
  ),
  allow(
    "scripts/lib/tool-apply-global.mjs",
    /tmpdir\(/,
    "npm cwd only (keeps npm from walking into a parent monorepo); nothing is stored there",
  ),
  allow(
    "scripts/lib/temp-write.mjs",
    /tmpdir\(|["']\/tmp/,
    "classifier: decides whether a write target is temp; stores nothing",
  ),
  allow(
    "scripts/reference-corpus.mjs",
    /tmpdir\(/,
    "classifier: isVolatileRoot refuses OS temp as a citation root; stores nothing",
  ),
  allow(
    "hooks/transcript-locate.mjs",
    /homedir\(/,
    `${NOT_PROJECT} Claude Code's own transcript store`,
  ),
  allow(
    "scripts/transcript-index.mjs",
    /homedir\(/,
    `${NOT_PROJECT} Claude Code's own transcript store`,
  ),
  allow(
    "scripts/lib/lesson-backfill.mjs",
    /homedir\(/,
    `${NOT_PROJECT} Claude Code's own transcript store`,
  ),
  allow(
    "engines/unity/agent-extensions/unity-skills/scenario-unity-expert/scripts/ut_live.py",
    /expanduser/,
    `${NOT_PROJECT} locates the installed Unity CLI`,
  ),
  allow(
    "engines/unity/agent-extensions/unity-skills/scenario-unity-expert/scripts/ut_env.py",
    /expanduser/,
    `${NOT_PROJECT} the Unity licence file, read only`,
  ),
]);
export const PROSE_ALLOWLIST = new Map([
  allow("skills/video-read/SKILL.md", /%TEMP%/, "a prohibition: frames must NOT live under %TEMP%"),
]);

const isComment = (l) => /^\s*(\/\/|\*|\/\*|#(?!!))/.test(l);

/** Hits in `text`: [{ line, text }] for lines matching any pattern (comment lines skipped for code). */
export function scanText(text, patterns, { code = true } = {}) {
  const out = [];
  text.split("\n").forEach((l, i) => {
    if (code && isComment(l)) return;
    if (patterns.some((re) => re.test(l))) out.push({ line: i + 1, text: l.trim() });
  });
  return out;
}

/** Failures for one scan: unallowed hits plus allowlist entries that matched nothing. */
export function judge(hitsByFile, allowlist) {
  const failures = [];
  const used = new Set();
  for (const [file, hits] of hitsByFile) {
    const entry = allowlist.get(file);
    for (const h of hits) {
      if (entry?.re.test(h.text)) used.add(file);
      else failures.push(`.playdreams/${file}:${h.line}  ${h.text}`);
    }
  }
  for (const file of allowlist.keys())
    if (!used.has(file))
      failures.push(`stale allowlist entry (matches nothing): .playdreams/${file}`);
  return failures;
}

function shipped(filter) {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ".playdreams"],
    { windowsHide: true, cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return out.split("\0").filter((f) => f && filter(f) && !EXEMPT.some((re) => re.test(f)));
}

function scanFiles(files, patterns, code) {
  const byFile = new Map();
  for (const f of files) {
    let text;
    try {
      text = readFileSync(join(ROOT, f), "utf8");
    } catch {
      continue; // deleted in the working tree
    }
    const hits = scanText(text, patterns, { code });
    if (hits.length) byFile.set(f.replace(/^\.playdreams\//, ""), hits);
  }
  return byFile;
}

const PROSE_ROOTS =
  /^\.playdreams\/(skills|agent-extensions|personas|engines\/[^/]+\/(skills|agent-extensions))\/|^\.playdreams\/harness-doctrine\.md$/;

test("shipped code writes no project data outside the project", () => {
  const files = shipped((f) => CODE_EXT.test(f));
  assert.ok(files.length > 500, `scan set implausibly small: ${files.length}`);
  const failures = judge(scanFiles(files, CODE_PATTERNS, true), CODE_ALLOWLIST);
  assert.deepEqual(
    failures,
    [],
    `out-of-project storage:\n${failures.join("\n")}\nUse lib/project-tmp.mjs (makeProjectTempDir / projectCacheDir).`,
  );
});

test("shipped prose never sends an agent to OS temp", () => {
  const files = shipped((f) => f.endsWith(".md") && PROSE_ROOTS.test(f));
  assert.ok(files.length > 100, `scan set implausibly small: ${files.length}`);
  const failures = judge(scanFiles(files, PROSE_PATTERNS, false), PROSE_ALLOWLIST);
  assert.deepEqual(
    failures,
    [],
    `prose pointing outside the project:\n${failures.join("\n")}\nPoint it at .playdreams/var/tmp/.`,
  );
});

test("the scanner catches each pattern and skips comments", () => {
  const probe = [
    "const a = tmpdir();",
    "const b = homedir();",
    "x = process.env.LOCALAPPDATA;",
    'const d = "/tmp/x";',
    "d = tempfile.mkdtemp()",
    'p = os.environ.get("HOME")',
    'q = os.path.expanduser("~/x")',
    "string p = Path.GetTempPath();",
    "// tmpdir() in a comment is prose",
    "ok = tempfile.mkdtemp(prefix='a', dir=root)",
  ].join("\n");
  assert.deepEqual(
    scanText(probe, CODE_PATTERNS).map((h) => h.line),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
  assert.deepEqual(
    scanText("unzip x -d /tmp/aab\nsee %TEMP%\nfine: .playdreams/var/tmp/x", PROSE_PATTERNS, {
      code: false,
    }).map((h) => h.line),
    [1, 2],
  );
});

test("judge flags an unallowed hit and a stale allowlist entry", () => {
  const allowlist = new Map([
    ["a.mjs", { re: /homedir\(/, reason: "r" }],
    ["gone.mjs", { re: /x/, reason: "r" }],
  ]);
  const hits = new Map([
    [
      "a.mjs",
      [
        { line: 1, text: "homedir()" },
        { line: 2, text: "tmpdir()" },
      ],
    ],
  ]);
  const f = judge(hits, allowlist);
  assert.equal(f.length, 2);
  assert.match(f[0], /a\.mjs:2/);
  assert.match(f[1], /stale.*gone\.mjs/);
  for (const m of [CODE_ALLOWLIST, PROSE_ALLOWLIST])
    for (const [k, v] of m) assert.ok(v.reason.length > 10, `allowlist entry ${k} needs a reason`);
});
