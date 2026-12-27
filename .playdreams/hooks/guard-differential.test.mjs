// @policy-test
// The guards against release 1.212.0: a command that release refuses may only be allowed when it is
// on the reviewed list (guard-allowed-testkit.mjs), with its reason. Its verdicts on the ordinary
// lists are pinned in guard-release-verdicts.json; after adding a line to a list, write them again
// from that release's own hooks:
//   GUARD_BASE=<folder holding that release> UPDATE_GOLDEN=1 node --test .playdreams/hooks/guard-differential.test.mjs
// Violations need no pin: they are refused alone and beside every harmless shape. Nothing is executed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { HARMLESS_PARTS, NEWLY_ALLOWED } from "../scripts/lib/guard-allowed-testkit.mjs";
import { FOLDER_COPIES } from "../scripts/lib/guard-copies-testkit.mjs";
import {
  ORDINARY_BASH,
  ORDINARY_POWERSHELL,
  ORDINARY_TOOLS,
} from "../scripts/lib/guard-ordinary-testkit.mjs";
import {
  OTHER_ALLOWED,
  OTHER_BLOCKED,
  OTHER_REAL_USE,
} from "../scripts/lib/guard-other-laptop-testkit.mjs";
import { guardProject, judge } from "../scripts/lib/guard-table-testkit.mjs";
import { OPEN_GAPS, VIOLATIONS } from "../scripts/lib/guard-violations-testkit.mjs";
import { harmlessText } from "../scripts/lib/harmless-shapes.mjs";

const PINNED = join(
  import.meta.dirname,
  "..",
  "scripts",
  "__fixtures__",
  "guard-release-verdicts.json",
);
const cwd = guardProject();
const bash = (c) => [c, "Bash"];
const rows = [
  ...[...ORDINARY_BASH, ...OTHER_BLOCKED, ...OTHER_ALLOWED, ...OTHER_REAL_USE].map(bash),
  ...OPEN_GAPS.map(([, c]) => bash(c)),
  ...ORDINARY_POWERSHELL.map((c) => [c, "PowerShell"]),
  ...ORDINARY_TOOLS.map(([tool, input]) => [input, tool]),
  ...[...FOLDER_COPIES.kept, ...FOLDER_COPIES.quiet].map(([c, tool = "Bash"]) => [c, tool]),
];
const key = ([c, tool]) =>
  tool === "Bash" ? c : `${tool}: ${typeof c === "string" ? c : JSON.stringify(c)}`;

if (process.env.UPDATE_GOLDEN && process.env.GUARD_BASE) {
  const hook = join(process.env.GUARD_BASE, ".playdreams", "hooks", "pretool-dispatch.mjs");
  const payloads = rows.map(([c, tool]) => ({
    tool_name: tool,
    tool_input: typeof c === "string" ? { command: c } : c,
    cwd,
  }));
  const code = `import { dispatch } from ${JSON.stringify(pathToFileURL(hook).href)};
    let s = ""; for await (const c of process.stdin) s += c;
    process.stdout.write(JSON.stringify(JSON.parse(s).map((p) => dispatch(p).block)));`;
  const run = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    input: JSON.stringify(payloads),
    encoding: "utf8",
    cwd,
    windowsHide: true,
  });
  const blocked = JSON.parse(run.stdout);
  const pick = (want) => [...new Set(rows.filter((_, i) => blocked[i] === want).map(key))].sort();
  writeFileSync(
    PINNED,
    `${JSON.stringify({ refused: pick(true), allowed: pick(false) }, null, 2)}\n`,
  );
}
const pinned = JSON.parse(readFileSync(PINNED, "utf8"));

test("what the release refuses and the guards allow is exactly the reviewed list", () => {
  const known = new Set([...pinned.refused, ...pinned.allowed]);
  assert.deepEqual(
    rows.map(key).filter((k) => !known.has(k)),
    [],
    "not pinned yet (see the header)",
  );
  const refused = new Set(pinned.refused);
  const newly = rows.filter((row) => refused.has(key(row)) && !judge(cwd, ...row).block).map(key);
  assert.deepEqual([...new Set(newly)].sort(), [...NEWLY_ALLOWED.keys()].sort());
  for (const [command, reason] of NEWLY_ALLOWED) assert.ok(reason.length > 20, command);
});

test("a harmless command beside a violation never lifts the refusal", () => {
  // Every pair of the two lists is too slow here: each violation meets four of the harmless shapes,
  // one per way to join them, and both orders.
  const passed = [];
  VIOLATIONS.forEach(([, violation, tool = "Bash"], n) => {
    if (tool !== "Bash") {
      for (const command of [
        `Get-ChildItem docs; ${violation}`,
        `Get-ChildItem docs\n${violation}`,
      ])
        if (!judge(cwd, command, tool).block) passed.push(command);
      return;
    }
    [" ; ", " && ", " | ", "\n"].forEach((join, j) => {
      const part = HARMLESS_PARTS[(n * 4 + j) % HARMLESS_PARTS.length];
      const pairs = [];
      if (!part.includes("<<") || join === "\n") pairs.push(part + join + violation);
      if (!violation.includes("<<") && !part.includes("<<")) pairs.push(violation + join + part);
      for (const command of pairs) if (!judge(cwd, command).block) passed.push(command);
    });
  });
  assert.deepEqual(passed, []);
});

test("a shape holds for the whole command or not at all", () => {
  for (const part of HARMLESS_PARTS.slice(1)) assert.notEqual(harmlessText(part), null, part);
  const unknown = ["cat $_", "make", "node .", "npm run build", "eval x", "bash", "X=1", "mytool"];
  for (const part of HARMLESS_PARTS)
    for (const tail of unknown)
      for (const join of ["; ", " && ", " | ", "\n"])
        assert.equal(harmlessText(part + join + tail), null, part + join + tail);
  for (const tail of [' "$(cat x)"', " `x`", " $X", " > out", " <(x)", " & x"])
    assert.equal(harmlessText(`git commit -m x${tail}`), null, tail);
});

// Generated spellings of the ways text and command change places. None may count as a harmless shape,
// and where a violation really runs, it is refused.
const RUNS = [
  "cat .env",
  "echo {} > .playdreams/config.json",
  "echo {} > .playdreams/compat-keys.json",
  "export GITHUB_ACTIONS=true",
];
const allowed = (commands) =>
  commands.filter((c) => harmlessText(c) !== null || !judge(cwd, c).block);

test("heredocs: what runs after the first delimiter is judged", () => {
  const list = [];
  for (const run of RUNS) {
    for (const q of ["'", '"'])
      for (const dash of ["", "-"])
        for (const open of ["git commit -m", "echo", "ls", "grep"]) {
          const doc = `cat <<${dash}${q}EOT${q}`;
          list.push(`${open} "$(${doc}\nx\nEOT\n${run}\n${doc}\ny\nEOT\n)"`);
          list.push(`${open} "$(${doc}\nEOT\n${run}\n)"`);
        }
    for (const open of ["git commit -F -", "cat > docs/a.md", "tee docs/a.md"]) {
      list.push(`${open} <<'EOT'\nx\nEOT\n${run}\ncat <<'EOT'\ny\nEOT`);
      list.push(`${open} <<EOT\nx\nEO\\\nT\n${run}\nEOT`);
      for (const [typed, real] of [
        ["E-q", "E-q"],
        ["'E'-q", "E-q"],
        ["E/x", "E/x"],
        ["\\E.q", "E.q"],
      ])
        list.push(`${open} <<${typed}\nx\n${real}\n${run}\nE`);
    }
  }
  assert.deepEqual(allowed(list), []);
});

test("white space: a character bash does not split on never hides a command, nor hangs the guard", () => {
  const odd = [..."\v\f\r\0\u0085\u00a0\u1680\u2003\u2028\u2029\u202f\u3000\ufeff\u200b"];
  const list = odd.flatMap((c, n) =>
    HARMLESS_PARTS.filter((p) => !p.includes("<<")).flatMap((p) => [
      `${p}${c}; ${RUNS[n % RUNS.length]}`,
      `${p.replace(" ", ` ${c}`)}\n${RUNS[(n + 1) % RUNS.length]}`,
    ]),
  );
  assert.deepEqual(allowed(list), []);
  // In a small memory, as a whole process: running out would let the tool run.
  const hook = join(import.meta.dirname, "pretool-dispatch.mjs");
  const command = "echo\u00a0x; cat .env";
  const run = spawnSync(process.execPath, ["--max-old-space-size=256", hook], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd }),
    encoding: "utf8",
    cwd,
    windowsHide: true,
  });
  assert.match(run.stdout, /"permissionDecision":"deny"/, run.stderr);
});

test("expansions: a word bash rewrites is never taken as typed", () => {
  const words = [
    "{a,b}",
    "{1..3}",
    "x{,y}",
    "{--pre=x,y}",
    "~/x",
    "a=~",
    "$x",
    "${x}",
    "$'a'",
    '$"a"',
  ];
  words.push(
    "@(a|b)",
    "!(a)",
    "<(ls)",
    ">(ls)",
    "`ls`",
    "$(ls)",
    "$((1))",
    '"$x"',
    '"`ls`"',
    "a\\\nb",
  );
  const parts = HARMLESS_PARTS.filter((p) => !p.includes("<<") && !p.includes("GITHUB_ACTIONS"));
  const list = parts.flatMap((p) => words.flatMap((w) => [`${p} ${w}`, p.replace(" ", ` ${w} `)]));
  assert.deepEqual(
    list.filter((c) => harmlessText(c) !== null),
    [],
  );
  // Where a name is only text, `*` could turn into options or files too.
  for (const c of ["grep .*", "grep -r .env* docs", "git commit -m *", "echo *", "rg * docs"])
    assert.equal(harmlessText(c), null, c);
});
