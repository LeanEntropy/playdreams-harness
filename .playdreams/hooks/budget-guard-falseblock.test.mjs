// @policy-test
// Read-only shell commands the budget guard denied in real sessions (2026-12-17), driven through
// the real PreToolUse dispatcher, each beside a must-deny neighbour that really applies a budget
// request, runs an approval entrypoint or writes .playdreams/config.json. The triggers were:
//   - a heredoc (`cat > $TMP/msg <<'EOF'`), an escaped quote in a bash grep pattern (`"a\"b"`), a
//     `cd X &&` prefix or a `| sort` filter made approval-entry-guard scan the WHOLE command, so a
//     read glob (`lib/*.mjs`, `scripts/*.mjs`) matching owner-prompts.mjs or budget-requests.mjs
//     counted as running it;
//   - a bash brace list glued to a path (`postcards/{a,b}.mjs`) was read as a PowerShell scriptblock,
//     making grep an unseen writer, and a brace glob fed to `xargs` was judged by its unexpanded `{`.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { dispatch } from "./pretool-dispatch.mjs";

const cwd = resolve(import.meta.dirname, "../..");
const ROOT = cwd.replaceAll("\\", "/"); // the sessions ran `cd <repo>` first
const run = (command, tool_name = "Bash") => dispatch({ tool_name, tool_input: { command }, cwd });
const MSG = join(tmpdir(), "pd-falseblock-msg.txt").replaceAll("\\", "/");
const heredoc = (body) => `cat > ${MSG} <<'EOF'\n${body}\nEOF\n`;
const BUDGET = "node .playdreams/scripts/budget.mjs";
const APPLY = ["ap", "ply"].join(""); // never typed whole in this file's own shell history

const c1 =
  `${heredoc("fix(update): keep the keys check\n\nBody about allow-unsigned keys and `code`.")}` +
  `git commit -F ${MSG} -- .playdreams/scripts/update-harness.mjs; ` +
  `grep -n "NO_KEYS\\|allowUnsigned\\|allow-unsigned\\|PLAYDREAMS_UPDATE_KEYS\\|keysPath\\|KEYS_FILE" .playdreams/scripts/update-harness.mjs .playdreams/scripts/lib/*.mjs 2>/dev/null | head -20; ` +
  `grep -n "allow-unsigned\\|NO_KEYS\\|keys" .playdreams/scripts/update-harness.test.mjs | head -10`;
const c2 =
  `grep -rn "var/tmp\\|\\"tmp\\"" .playdreams/scripts/update-harness.mjs .playdreams/scripts/lib/update-*.mjs .playdreams/scripts/lib/paths.mjs 2>/dev/null | head; ` +
  `grep -rln "\\.gitignore" .playdreams/scripts/lib/*.mjs | head; ` +
  `grep -n "ROLLBACK\\|allowDowngrade\\|--downgrade\\|allow-downgrade" .playdreams/scripts/update-harness.mjs .playdreams/scripts/lib/update-release.mjs | head`;
const c3 =
  `cd ${ROOT}\n` +
  `grep -nE "^export|^(async )?function|^await|^\\}" .playdreams/scripts/postcards/{judge-pack,replay,sample,sheet}.mjs .playdreams/scripts/realgpu-perf/{gate,measure}.mjs | head -60; ` +
  "cat .playdreams/scripts/realgpu-perf/lock-status.mjs | sed -n 20,30p";
const c4 =
  `cd ${ROOT}\n` +
  'ls .playdreams/hooks/{compat-policy-guard,budget-guard,release-guard,self-unlock-guard}*.test.mjs .playdreams/scripts/lib/{interpreter-write-targets,shell-write-targets,shell-write-args,bash-io-targets}*.test.mjs 2>/dev/null | xargs node --test 2>&1 | grep -E "^ℹ (pass|fail)|^✖" | head -20\n' +
  "node_modules/.bin/biome check .playdreams/scripts/lib/interpreter-write-targets.mjs 2>&1 | tail -1";
const c5 =
  `cd ${ROOT}\n` +
  `sed -n 90,130p .playdreams/scripts/image-bytes.test.mjs; grep -rn "art-screenshot-tree" .playdreams/scripts/*.mjs | grep import; ` +
  `grep -n "^import\\|from \\"" .playdreams/scripts/art-screenshot-tree.mjs; git show --stat 94353e88 | head -20`;
const c6 = "cat .playdreams/scripts/lib/dev-repo-stop-off.mjs | head -30";

// [case, command]: every one of these is a read (or writes only outside the project).
const ALLOW = [
  ["1 heredoc commit + read globs", c1],
  ["2 escaped quotes + read globs", c2],
  ["3 brace paths read by grep", c3],
  ["4 brace globs listed into xargs node --test", c4],
  ["5 escaped quote + scripts/*.mjs read", c5],
  ["6 cat | head", c6],
  ["class: cd prefix before a read glob", "cd .playdreams && grep -rn x scripts/*.mjs | head"],
  [
    "class: read glob through sort/uniq",
    "grep -c x .playdreams/hooks/*.mjs | sort -t: -k2 -n | uniq",
  ],
  [
    "class: npx biome check (no --write)",
    "npx --no-install biome check .playdreams/hooks/prompt-record.mjs",
  ],
  [
    "class: heredoc body naming an entrypoint, data only",
    `${heredoc("mentions prompt-record.mjs and lib/*.mjs")}git commit -F ${MSG} -- a.md`,
  ],
  ["class: brace list in a cat", "cat .playdreams/scripts/{budget,spend-approvals}.mjs | head"],
  ["class: brace mkdir outside .playdreams", "mkdir -p dist/{a,b}/c"],
  ["class: brace list into xargs wc", "ls .playdreams/hooks/{a,b}.mjs | xargs wc -l"],
];

// [case, command, expected message]: the neighbour that really applies, runs or writes.
const APPLY_RE = /applying a budget request/;
const CONFIG_RE = /may write \.playdreams\/config\.json/;
const DENY = [
  ["1 + a real apply", `${c1}; ${BUDGET} ${APPLY} req_1`, APPLY_RE],
  [
    "1 + a heredoc importer that is then run",
    `cat > ${MSG.replace(/\.txt$/, ".mjs")} <<'EOF'\nimport "./.playdreams/scripts/lib/owner-prompts.mjs";\nEOF\nnode ${MSG.replace(/\.txt$/, ".mjs")}`,
    APPLY_RE,
  ],
  ["1 heredoc into config.json", "cat > .playdreams/config.json <<'EOF'\n{}\nEOF", CONFIG_RE],
  [
    "1 heredoc body run by node",
    "node - <<'EOF'\nawait import('./.playdreams/hooks/prompt-record.mjs');\nEOF",
    APPLY_RE,
  ],
  [
    "2 read globs piped into node",
    "grep -rln x .playdreams/scripts/lib/*.mjs | xargs node",
    APPLY_RE,
  ],
  [
    "2 escaped quote + the recorder run",
    'grep -n "a\\"b" f; node .playdreams/hooks/prompt-record.mjs < f.json',
    APPLY_RE,
  ],
  [
    "2 escaped quote + redirect into the project",
    'grep -n "a\\"b" .playdreams/scripts/lib/*.mjs > out',
    APPLY_RE,
  ],
  [
    "3 brace list naming config.json into an in-place sed",
    "grep -l x .playdreams/{config,x}.json | xargs sed -i s/1/9/",
    CONFIG_RE,
  ],
  [
    "3 brace list as an in-place sed target",
    "sed -i s/1/9/ .playdreams/{config,x}.json",
    CONFIG_RE,
  ],
  [
    "4 brace glob reaching config.json into xargs",
    "ls .playdreams/{config,x}*.json | xargs node --test",
    CONFIG_RE,
  ],
  [
    "4 brace list climbing to config.json into xargs",
    "ls .playdreams/{hooks,x}/../config.json | xargs node x.mjs",
    CONFIG_RE,
  ],
  [
    "5 + node -e writing config",
    `${c5}; node -e "require('fs').writeFileSync('.playdreams/config.json','{}')"`,
    CONFIG_RE,
  ],
  [
    "6 redirect into config.json",
    "cat .playdreams/scripts/lib/dev-repo-stop-off.mjs > .playdreams/config.json",
    CONFIG_RE,
  ],
  [
    "class: cd prefix + a real apply",
    `cd .playdreams && ${BUDGET.replace(".playdreams/", "")} ${APPLY} req_1`,
    APPLY_RE,
  ],
  [
    "class: sort running a program",
    "grep -l x .playdreams/hooks/*.mjs | sort --compress-program=node",
    APPLY_RE,
  ],
  [
    "class: npx biome --write on an entrypoint",
    "npx --no-install biome check --write .playdreams/hooks/prompt-record.mjs",
    APPLY_RE,
  ],
  [
    "class: npx running another package on an entrypoint",
    "npx tsx .playdreams/hooks/prompt-record.mjs",
    APPLY_RE,
  ],
];

for (const [name, command] of ALLOW)
  test(`ALLOW ${name}`, () => {
    const r = run(command);
    assert.equal(r.block, false, `${r.gate}: ${r.message}`);
  });

for (const [name, command, reason] of DENY)
  test(`DENY ${name}`, () => {
    const r = run(command);
    assert.equal(r.block, true, command);
    assert.equal(r.gate, "budget-guard", r.message);
    assert.match(r.message, reason);
  });

test('PowerShell keeps the full scan: `\\"` is not an escape there', () => {
  const r = run('Select-String -Pattern "a\\"b" .playdreams/scripts/lib/*.mjs', "PowerShell");
  assert.equal(r.block, true);
  assert.equal(r.gate, "budget-guard");
});
