// The owner-authority half of the codex-exec-guard matrix: every compat.mjs command that signs,
// publishes or prints a key (read as compat.mjs reads its argv), the codex-review owner words, and
// inline node code (-e/-p/--eval/stdin) that names an owner-authority module. Read-only stays open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "./codex-exec-guard.mjs";

const run = (tool, command) => decide({ tool_name: tool, tool_input: { command } });
const C = "node harness-dev/scripts/compat.mjs";
const R = "node harness-dev/scripts/release-sign.mjs";

for (const script of ["update-harness.mjs", "engine-switch.mjs"]) {
  test(`DENY: unsigned ${script} past the command parser's word budget`, () => {
    const command = `${"watch ".repeat(5000)}node ${script}`;
    assert.equal(run("Bash", `${command} --allow-unsigned`).block, true);
    assert.equal(run("Bash", command).block, false);
  });

  test(`PreToolUse reserves unsigned ${script} runs for the user`, async () => {
    const { dispatch } = await import("./pretool-dispatch.mjs");
    for (const tool_name of ["Bash", "PowerShell"]) {
      const check = (command) => dispatch({ tool_name, tool_input: { command } });
      for (const command of [
        `./${script} --allow-unsigned`,
        `node .playdreams/scripts/${script} --allow-unsigned`,
        `node ".playdreams/scripts/${script}" '--allow-unsigned'`,
        `node /home/user/project/.playdreams/scripts/${script} --source fork --allow-unsigned`,
        `node "C:/My Game/.playdreams/scripts/${script}" --allow-unsigned`,
        `bash -c "node ${script} --allow-unsigned"`,
      ]) {
        const d = check(command);
        assert.equal(d.block, true, command);
        assert.equal(d.gate, "codex-exec-guard");
        assert.match(d.message, /user.*`!` prefix.*terminal/i);
        assert.match(d.message, /skip PreToolUse/i);
        assert.doesNotMatch(d.message, /--allow-unsigned/);
        assert.equal(check(command.replace("--allow-unsigned", "")).block, false, command);
      }
      assert.equal(check(`echo node ${script} --allow-unsigned`).block, false);
      assert.equal(check(`node ${script}; echo --allow-unsigned`).block, false);
    }
  });
}

for (const action of ["sign", "print-public"]) {
  test(`DENY: release-sign.mjs ${action} belongs to the owner`, () => {
    for (const tool of ["Bash", "PowerShell"]) {
      for (const command of [`${R} ${action}`, `codex exec x; bash -c "${R} ${action}"`]) {
        const d = run(tool, command);
        assert.equal(d.block, true, command);
        assert.match(d.reason, /OWNER-RUN ONLY/);
        assert.match(d.reason, /`!` prefix or in their own terminal/);
      }
    }
  });
}

const OWNER = [
  "node --import=./harness-dev/scripts/release-sign.mjs x.mjs",
  `node -e "import('./harness-dev/scripts/release-sign.mjs')"`,
  // The signed-policy owner CLI (codex plan Phase 7): its model words name no codex.
  `${C} models attest gpt-x --tier opus --cost standard --reason r`,
  `${C} models recommend reviewer-strong gpt-x --reason r`,
  `${C} --no-publish models RECOMMEND reviewer-strong gpt-x`,
  `bash -c "${C} models recommend reviewer-strong gpt-x"`,
  `timeout 60 ${C} models attest m --tier opus`,
  // Security review 4: every compat.mjs command that signs, publishes or prints a key, read as
  // compat.mjs reads its argv; and inline node code naming an owner-authority module.
  `${C} publish`,
  `${C} mark-bad codex '*' --os '*' --capability x --reason y`,
  `${C} clear typescript`,
  `${C} set-min gopeak 2.4.0`,
  `${C} set-release-age default 3`,
  `${C} keygen`,
  `${C} --reason x publish`,
  `${C} --no-publish set-min gopeak 2.4.0`,
  `${C} SHOW`,
  `node -e "import('./harness-dev/scripts/compat-store.mjs').then((m) => m.signBundled('.'))"`,
  `node --input-type=module -e "import { attest } from './harness-dev/scripts/compat-models.mjs'"`,
  `node --eval="import('./.playdreams/scripts/lib/compat-sign.mjs')"`,
  `node -p "import('./.playdreams/scripts/codex-review-models.mjs')"`,
  `echo "import('./.playdreams/scripts/lib/codex-models.mjs')" | node -`,
  // Security review 5: any node argv word or NODE_OPTIONS naming a compat module, no flag grammar.
  "node --import=./harness-dev/scripts/compat-sign.mjs x.mjs",
  "node --loader harness-dev/scripts/compat-models.mjs app.mjs",
  "node -r ./harness-dev/scripts/compat-store.mjs app.mjs",
  "node x.mjs harness-dev/scripts/compat-store.mjs",
  `${C} show --import ./harness-dev/scripts/compat-sign.mjs`,
  "node --require=compat.mjs x.mjs",
  // Security review 6: percent-encoded and file:/data: URL forms.
  "node --import=file:///C:/repo/harness-dev/scripts/compat%2Dsign.mjs x.mjs",
  "node --import file:///repo/harness-dev/scripts/compat%2Emjs x.mjs",
  "node --import=data:text/javascript,import%20'./harness-dev/scripts/compat-store.mjs' x.mjs",
  // Security review 7: an unquoted glob in a node script or loader value, outside `node --test`.
  "node c*.mjs attest",
  "node harness-dev/scripts/compat-mod*.mjs attest",
  "node --import=./harness-dev/scripts/compat-s?gn.mjs x.mjs",
  "node --loader ./x/l*.mjs app.mjs",
  "node harness-dev/scripts/compat[.]mjs publish",
  // Quoted: unquoted, both shells split the URL at its `;`.
  "node --import='data:text/javascript;base64,aW1wb3J0ICcuL2hhcm5lc3MtZGV2L3NjcmlwdHMvY29tcGF0LXNpZ24ubWpzJw==' x.mjs",
];

const NODE_OPTIONS = [
  ["NODE_OPTIONS=--import=./harness-dev/scripts/compat-sign.mjs node x.mjs", "Bash"],
  ["env NODE_OPTIONS=--import=./compat-sign.mjs node x.mjs", "Bash"],
  ["export NODE_OPTIONS=--import=./compat-sign.mjs; node x.mjs", "Bash"],
  ['$env:NODE_OPTIONS="--import=./compat-sign.mjs"; node x.mjs', "PowerShell"],
  ["node --import=.\\harness-dev\\scripts\\compat-sign.mjs x.mjs", "PowerShell"],
];

test("DENY: a bash brace expansion in a node script", () => {
  assert.equal(run("Bash", "node harness-dev/scripts/compat{,-models}.mjs attest m").block, true);
});

test("glob rule: --test exempts only as a node option before the script, never loader values", () => {
  for (const c of [
    "node x/c*.mjs attest --test",
    "node --test --import=./x/c*.mjs a.test.mjs",
    "node --test --import ./x/c*.mjs a.test.mjs",
  ])
    assert.equal(run("Bash", c).block, true, c);
  assert.equal(run("Bash", "node --test x/*.test.mjs").block, false);
});

test("glob rule: a partially quoted word still expands its unquoted metachars", () => {
  assert.equal(run("Bash", 'node "c"*.mjs attest').block, true);
  assert.equal(run("PowerShell", "node 'c'*.mjs attest").block, true);
  assert.equal(run("Bash", 'node "c*.mjs" attest').block, false, "fully quoted: a literal name");
});

test("pre-check: a line continuation between node and the glob, and bun/deno, still scan", () => {
  assert.equal(run("Bash", "node \\\n  c*.mjs attest").block, true);
  assert.equal(run("PowerShell", "node `\n  c*.mjs attest").block, true);
  assert.equal(run("Bash", "bun c*.mjs attest").block, true);
  assert.equal(run("Bash", "deno run c*.mjs attest").block, true);
});

test("DENY: NODE_OPTIONS naming a compat module, in the shell that sets it", () => {
  for (const [c, t] of NODE_OPTIONS) assert.equal(run(t, c).block, true, `${t}: ${c}`);
});

const ALLOW = [
  [`${R} build --root .`, "both"],
  [`${R} verify --root .`, "both"],
  [`echo "${R} sign"`, "both"],
  ["node --test harness-dev/scripts/release-sign.test.mjs", "both"],
  ["node .playdreams/scripts/tool-compat.mjs", "both"],
  ["node --test harness-dev/scripts/compat*.test.mjs", "both"],
  ["node --test 'x/*.test.mjs'", "both"],
  ["node --test x/*.test.mjs", "both"],
  ['node -e "if (1) { console.log(1) }"', "both"],
  ["node --test .playdreams/scripts/tool-compat.test.mjs", "both"],
  [`${C} show`, "both"],
  [`${C} verify`, "both"],
  [`${C} show --remote`, "both"],
  [`${C}`, "both"],
  ["node -p \"require('./package.json').version\"", "both"],
  ["node -e \"import('./.playdreams/scripts/tool-compat.mjs')\"", "both"],
  ["node - <<'EOF'\nconsole.log(1)\nEOF", "bash"],
  ["node --test harness-dev/scripts/compat-models.test.mjs", "both"],
  ["cat harness-dev/scripts/compat.mjs", "both"],
];

const tools = (where) =>
  where === "both" ? ["Bash", "PowerShell"] : where === "bash" ? ["Bash"] : ["PowerShell"];

test("DENY: owner-authority compat commands and inline code, in both shell tools", () => {
  for (const c of OWNER)
    for (const t of ["Bash", "PowerShell"]) {
      const d = run(t, c);
      assert.equal(d.block, true, `${t}: ${c}`);
      assert.match(d.reason, /OWNER-RUN ONLY/);
    }
  const ps = run(
    "PowerShell",
    "node harness-dev\\scripts\\compat.mjs models attest m --tier fable",
  );
  assert.match(ps.reason, /`compat\.mjs models` is OWNER-RUN ONLY/);
  const here = run("Bash", "node - <<'EOF'\nimport './harness-dev/scripts/compat.mjs'\nEOF");
  assert.match(here.reason, /inline node code that loads `compat\.mjs`/);
});

test("ALLOW: compat show/verify, bare usage, and inline code that names no owner module", () => {
  const blocked = [];
  for (const [c, w] of ALLOW)
    for (const t of tools(w)) if (run(t, c).block) blocked.push(`${t}: ${JSON.stringify(c)}`);
  assert.deepEqual(blocked, []);
});

// Final fix-up M1 + M2: spellings that once reached an owner CLI or module past the guard.
const U = "node .playdreams/scripts/update-harness.mjs";
for (const [tool, command] of [
  ["Bash", `a=--allow-; ${U} \${a}unsigned`],
  ["Bash", `echo --allow-unsigned | xargs ${U}`],
  ["Bash", `${U} $(printf -- '--allow-%s' unsigned)`],
  ["PowerShell", `${U} ('--allow-'+'unsigned')`],
  ["PowerShell", `$a=@('--allow-unsigned'); ${U} @a`],
  [
    "Bash",
    "cp .playdreams/scripts/update-harness.mjs /tmp/u.mjs && node /tmp/u.mjs --allow-unsigned",
  ],
  [
    "Bash",
    `node -e "process.argv.push('--allow-unsigned');import('./.playdreams/scripts/update-harness.mjs')"`,
  ],
  ["Bash", "s=release-sign; node harness-dev/scripts/$s.mjs sign"],
  ["Bash", "m=ceil; node .playdreams/scripts/codex-review.mjs models ${m}ing 5"],
  ["Bash", `node -e "import('./harness-dev/scripts/release-'+'sign.mjs')"`],
  ["Bash", `node -e 'import("./harness-dev/scripts/release\\x2dsign.mjs")'`],
  ["Bash", `node -e "import('./.playdreams/scripts/lib/compat-'+'sign.mjs')"`],
  ["Bash", "node -e 'const n=\"sign\"; import(`./harness-dev/scripts/release-${n}.mjs`)'"],
  ["Bash", "echo sign | xargs node harness-dev/scripts/release-sign.mjs"],
  ["Bash", "git -c alias.x='!node harness-dev/scripts/release-sign.mjs sign' x"],
  ["Bash", `${R} $(echo sign)`],
]) {
  test(`DENY (M1/M2) ${tool}: ${command}`, () => {
    const d = run(tool, command);
    assert.equal(d.block, true, command);
    assert.match(d.reason, /`!` prefix/);
  });
}

for (const [tool, command] of [
  ["Bash", `${U} --check`],
  ["Bash", `node .playdreams/scripts/codex-review.mjs run --prompt-file "$f"`],
  ["Bash", "node .playdreams/scripts/codex-review.mjs models show"],
  ["Bash", `node -e "const m = 'x'; import('./lib/' + m + '.mjs')"`],
  ["Bash", `node -e "console.log(require('./.playdreams/config.json').costLedger)"`],
  ["Bash", "git -c alias.st=status st"],
  ["Bash", "git -c alias.x='!git log --oneline' x"],
  ["Bash", `${R} verify $f`],
]) {
  test(`ALLOW (M1/M2) ${tool}: ${command}`, () => {
    assert.equal(run(tool, command).block, false, command);
  });
}

test("a byte-for-byte copy of an owner CLI is that CLI, whatever its name (M1)", async () => {
  const { copyFileSync, mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { makeTempDir } = await import("../scripts/lib/test-tmp.mjs");
  const cwd = makeTempDir("owner-copy-");
  mkdirSync(join(cwd, "tmp"));
  copyFileSync(new URL("../scripts/update-harness.mjs", import.meta.url), join(cwd, "tmp/u.mjs"));
  const at = (command) => decide({ tool_name: "Bash", tool_input: { command }, cwd });
  assert.equal(at("node tmp/u.mjs $(cat flags)").block, true);
  assert.equal(at("node tmp/u.mjs --check").block, false);
});
