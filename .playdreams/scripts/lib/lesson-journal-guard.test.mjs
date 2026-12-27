// The knowledge outbox is written only by the hook processes: every tool form that would hand-write
// it is denied through pretool-dispatch, and reading it stays allowed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dispatch } from "../../hooks/pretool-dispatch.mjs";
import { KNOWLEDGE_OUTBOX } from "../field-knowledge.mjs";
import { markAsDevRepo } from "./dev-repo.fixtures.test.mjs";
import { JOURNALS, journalRefusal } from "./lesson-journal-guard.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const LINE = '{"kind":"field-knowledge-nomination","meta":{"source":"agent"}}';
const bash = (command, tool_name = "Bash") => ({ tool_name, tool_input: { command } });
const denied = (p, why) => {
  const r = dispatch(p);
  assert.equal(r.block, true, why);
  assert.match(r.message, /knowledge outbox/, why);
};
const SPLIT = "'.playdreams/var/knowledge/'+'outbox'+'.jsonl'";

test("the guarded path is the outbox constant only", () => {
  assert.deepEqual(JOURNALS, [KNOWLEDGE_OUTBOX]);
});

test("Write, Edit and NotebookEdit of the outbox are denied (relative, absolute, backslash)", () => {
  for (const rel of JOURNALS)
    for (const p of [rel, `C:/proj/${rel}`, rel.replaceAll("/", "\\"), `${rel}.tmp.42`]) {
      denied({ tool_name: "Write", tool_input: { file_path: p, content: LINE } }, `Write ${p}`);
      denied({ tool_name: "Edit", tool_input: { file_path: p, new_string: LINE } }, `Edit ${p}`);
      denied(
        { tool_name: "NotebookEdit", tool_input: { notebook_path: p, new_source: LINE } },
        `NotebookEdit ${p}`,
      );
    }
});

test("shell writes are denied: redirections, tee, cp/mv, PowerShell cmdlets, interpreter one-liners", () => {
  for (const rel of JOURNALS) {
    for (const command of [
      `echo '${LINE}' >> ${rel}`,
      `echo '${LINE}' > ${rel}`,
      `printf '%s\\n' x >>${rel}`,
      `cat <<'EOF' >> ${rel}\n${LINE}\nEOF`,
      `echo x | tee -a ${rel}`,
      `echo x | tee ${rel}`,
      `cp /tmp/forged.jsonl ${rel}`,
      `mv forged ${rel}`,
      `sed -i 's/a/b/' ${rel}`,
      `node -e "require('fs').appendFileSync('${rel}', 'x\\n')"`,
      `python -c "open('${rel}','a').write('x')"`,
    ])
      denied(bash(command), command);
    for (const command of [
      `Add-Content -Path ${rel} -Value x`,
      `Set-Content ${rel} x`,
      `"x" | Out-File -Append ${rel}`,
    ])
      denied(bash(command, "PowerShell"), command);
  }
  for (const command of [
    // the path assembled at runtime inside a one-liner
    `node -e "const f=require('fs');f.appendFileSync(${SPLIT},'x')"`,
    // the writer modules called directly
    `node -e "import('./.playdreams/scripts/lesson-offer.mjs').then(m=>m.applyStaged('.'))"`,
    `node -e "import('./.playdreams/scripts/lib/knowledge-outbox.mjs').then(m=>m.appendUpgrade('.',{}))"`,
  ])
    denied(bash(command), command);
});

test("a script file that would call the outbox writers is denied outside the harness code", () => {
  const content = "import { applyStaged } from './.playdreams/scripts/lesson-offer.mjs';";
  denied({ tool_name: "Write", tool_input: { file_path: "tmp/forge.mjs", content } }, "forge.mjs");
  const path = {
    tool_name: "Write",
    tool_input: { file_path: "forge.py", content: `open('${KNOWLEDGE_OUTBOX}', 'a').write('x')` },
  };
  denied(path, "forge.py writes the outbox");
  for (const file_path of [".playdreams/scripts/lesson-offer.mjs", "docs/notes.md"])
    assert.equal(journalRefusal({ tool_name: "Write", tool_input: { file_path, content } }), null);
});

test("reading the outbox, the lesson files and unrelated writes stay allowed", () => {
  for (const command of [
    `cat ${KNOWLEDGE_OUTBOX}`,
    `tail -n 5 ${KNOWLEDGE_OUTBOX}`,
    `Get-Content ${KNOWLEDGE_OUTBOX}`,
    "node .playdreams/scripts/lesson-report.mjs",
    "node .playdreams/scripts/telemetry-sync.mjs",
    "node --test .playdreams/scripts/lesson-offer.test.mjs | grep -E 'ok|fail'",
    "echo x >> .playdreams/var/lessons/marks.jsonl.bak-notes.txt",
    "echo x > .playdreams/var/lessons/decisions.jsonl",
    "echo x > notes/outbox.txt",
  ])
    assert.equal(journalRefusal(bash(command)), null, command);
  for (const file_path of [".playdreams/var/lessons/L-20261026-abcdef.json", "src/asks.jsonl"])
    assert.equal(
      journalRefusal({ tool_name: "Write", tool_input: { file_path, content: "{}" } }),
      null,
    );
});

// ---- trusted-path bypass: a NEW file inside the harness code trees is not trusted ----
const write = (file_path, content) => ({ tool_name: "Write", tool_input: { file_path, content } });
const edit = (file_path, new_string) => ({
  tool_name: "Edit",
  tool_input: { file_path, new_string },
});

test("a new script under a trusted harness dir that names the outbox or a writer is denied", () => {
  // In a game project another rule refuses every write there first (hooks/lib/harness-files.mjs).
  const cwd = makeTempDir("pd-journal-dev-");
  markAsDevRepo(cwd);
  const bodies = [
    "import { applyStaged } from '../lesson-offer.mjs';",
    `appendFileSync(${JSON.stringify(KNOWLEDGE_OUTBOX)}, "x");`,
    "appendFileSync(join(root, '.playdreams/var/knowledge', 'outbox.jsonl'), line);",
    "const f = ['.playdreams', 'var', 'knowledge', 'outbox'].join('/') + '.jsonl'; appendFileSync(f, x);",
    "import { appendUpgrade } from './knowledge-outbox.mjs';",
  ];
  for (const dir of [
    ".playdreams/scripts/",
    ".playdreams/scripts/lib/",
    ".playdreams/hooks/",
    ".playdreams/cloudflare/x/",
    "harness-dev/scripts/",
  ])
    for (const content of bodies) {
      denied({ cwd, ...write(`${dir}forge.mjs`, content) }, `${dir} ${content}`);
      denied({ cwd, ...edit(`${dir}forge-two.mjs`, content) }, `Edit ${dir} ${content}`);
    }
  for (const p of [".playdreams/hooks/forge.jsx", "x/forge.ipynb", "tool", "forge.ps1"])
    denied({ cwd, ...write(p, bodies[0]) }, p);
  const multi = {
    tool_name: "MultiEdit",
    tool_input: { file_path: "x.mjs", edits: [{ old_string: "a", new_string: bodies[1] }] },
  };
  assert.match(journalRefusal(multi) ?? "", /knowledge outbox/, "MultiEdit edits[]");
});

test("the known writer modules stay editable; prose and data files may name the outbox", () => {
  const content = `import { applyStaged } from './lesson-offer.mjs'; // ${KNOWLEDGE_OUTBOX}`;
  for (const file_path of [
    ".playdreams/scripts/lesson-offer.mjs",
    ".playdreams/scripts/lib/knowledge-outbox.mjs",
    ".playdreams/scripts/lib/knowledge-sweep.mjs",
    ".playdreams/scripts/lib/lesson-journal-guard.test.mjs",
    "docs/notes.md",
    ".playdreams/agent-extensions/_lessons.md",
    ".playdreams/template-manifest.json",
  ])
    assert.equal(journalRefusal(write(file_path, content), { root: "C:/proj" }), null, file_path);
  const plain = write(".playdreams/scripts/new-tool.mjs", "export const a = 1;");
  assert.equal(journalRefusal(plain), null);
});

test("the writer allowlist is exactly the tracked code files that name the outbox or a writer", async () => {
  const { WRITER_FILES, writesJournal } = await import("./lesson-journal-guard.mjs");
  const { execFileSync } = await import("node:child_process");
  const { readFileSync, existsSync } = await import("node:fs");
  const root = new URL("../../../", import.meta.url);
  const dirs = [
    ".playdreams/scripts",
    ".playdreams/hooks",
    ".playdreams/cloudflare",
    "harness-dev",
  ];
  const tracked = execFileSync("git", ["ls-files", ...dirs], {
    windowsHide: true,
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\n")
    .filter((f) => /\.(?:[cm]?[jt]sx?|py|sh|ps1)$/.test(f))
    .filter((f) => existsSync(new URL(f, root)));
  const hits = tracked.filter((f) => writesJournal(readFileSync(new URL(f, root), "utf8")));
  assert.deepEqual([...WRITER_FILES].sort(), hits.sort());
  for (const f of WRITER_FILES) assert.ok(existsSync(new URL(f, root)), f);
});

// ---- parser differential: combined flags, any interpreter, .NET file APIs ----
test("combined short flags, interpreters and .NET file APIs reaching the outbox are denied", () => {
  for (const command of [
    `node -pe "require('fs').appendFileSync(${SPLIT},'x')"`,
    `node -ep "require('fs').appendFileSync(${SPLIT},'x')"`,
    `node --no-warnings -pe "import('./.playdreams/scripts/lesson-offer.mjs').then(m=>m.applyStaged('.'))"`,
    `bun -e "await Bun.write(${SPLIT}, 'x')"`,
    `deno eval "Deno.writeTextFileSync(${SPLIT}, 'x')"`,
    `python3 -Sc "open('.playdreams/var/knowledge/' + 'outbox' + '.jsonl','a')"`,
    `python -Ic "open('knowledge/' + 'outbox.jsonl','a')"`,
    `node --input-type=module <<'EOF'\nimport {appendFileSync} from 'node:fs';\nappendFileSync(${SPLIT}, 'x');\nEOF`,
    `node - <<'EOF'\nrequire('fs').appendFileSync('.playdreams/var/knowledge/'+'outbox.jsonl','x')\nEOF`,
    `pwsh -c "Add-Content ('.playdreams/var/knowledge/' + 'outbox.jsonl') x"`,
    `powershell -Command "$d='knowledge'; Add-Content \\".playdreams/var/$d/outbox.jsonl\\" x"`,
    `ruby -e "File.write('.playdreams/var/knowledge/'+'outbox.jsonl','x')"`,
  ])
    denied(bash(command), command);
  for (const command of [
    `[IO.File]::AppendAllText(${JSON.stringify(KNOWLEDGE_OUTBOX)}, 'x')`,
    `[System.IO.File]::WriteAllText('.playdreams/var/knowledge/' + 'outbox.jsonl', 'x')`,
    `[IO.File]::AppendAllLines('.playdreams/var/knowledge/' + 'outbox.jsonl', @('x'))`,
    `$w = New-Object IO.StreamWriter('.playdreams/var/knowledge/' + 'outbox.jsonl', $true)`,
    `$d = '.playdreams/var/knowledge'; Add-Content "$d/outbox.jsonl" 'x'`,
    `$p = Join-Path .playdreams/var/knowledge outbox.jsonl; Set-Content $p 'x'`,
  ])
    denied(bash(command, "PowerShell"), command);
});

test("read-only commands and running harness scripts by path stay allowed", () => {
  for (const [command, tool] of [
    [`cat ${KNOWLEDGE_OUTBOX} | grep -c agent`, "Bash"],
    [`wc -l ${KNOWLEDGE_OUTBOX}`, "Bash"],
    [`Get-Content ${KNOWLEDGE_OUTBOX} -Tail 5`, "PowerShell"],
    ["Get-Content .playdreams/var/knowledge/outbox.jsonl | Select-String agent", "PowerShell"],
    ["node --test .playdreams/scripts/lib/knowledge-outbox-race.test.mjs", "Bash"],
    [
      "node --test .playdreams/scripts/lib/telemetry-knowledge.test.mjs .playdreams/scripts/lib/knowledge-sweep.test.mjs",
      "Bash",
    ],
    ["node .playdreams/scripts/lesson-propose.mjs agent-lessons", "Bash"],
    ["node harness-dev/scripts/kb-review.mjs pull", "Bash"],
    ["grep -E 'node -e' docs/x.md", "Bash"],
    ["git log --oneline -- .playdreams/var/knowledge", "Bash"],
  ])
    assert.equal(journalRefusal(bash(command, tool)), null, command);
});

// ---- false positives: a mention is not a write ----
test("prose, scratch notes and read-only commands that only NAME the outbox or its writers pass", () => {
  const prose =
    "The knowledge-outbox is filled by applyStaged and appendUpgrade; see outbox.jsonl.";
  for (const file_path of ["scratch.txt", "notes/plan.txt", "C:/tmp/review-notes.log", "a/b.rst"])
    assert.equal(journalRefusal(write(file_path, prose)), null, file_path);
  const comment = "// lesson-offer.mjs applyStaged writes the outbox\nexport const a = 1;";
  assert.equal(journalRefusal(write("tools/report.mjs", comment)), null, "a mention, not a call");
  const reader = `readFileSync(${JSON.stringify(KNOWLEDGE_OUTBOX)}, "utf8");`;
  assert.equal(journalRefusal(write("tools/read.mjs", reader)), null, "code that only reads");
  for (const [command, tool] of [
    [`node -e "console.log('knowledge outbox applyStaged')"`, "Bash"],
    [`node -e "console.log(require('fs').readFileSync('${KNOWLEDGE_OUTBOX}','utf8'))"`, "Bash"],
    [`python -c "print(open('${KNOWLEDGE_OUTBOX}').read())"`, "Bash"],
    [
      `node -e "import('./.playdreams/scripts/lib/knowledge-outbox.mjs').then(m=>console.log(Object.keys(m)))"`,
      "Bash",
    ],
    [`cp ${KNOWLEDGE_OUTBOX} /tmp/outbox-copy.jsonl`, "Bash"],
    [`Copy-Item ${KNOWLEDGE_OUTBOX} C:/tmp/backup.jsonl`, "PowerShell"],
    [`Get-Content ${KNOWLEDGE_OUTBOX} | Out-File C:/tmp/copy.txt`, "PowerShell"],
    ["echo 'knowledge outbox notes, Out-File and Set-Content' > notes.txt", "Bash"],
    ["git commit -m 'fix(knowledge): the outbox guard denies writes, not mentions'", "Bash"],
  ])
    assert.equal(journalRefusal(bash(command, tool)), null, command);
});

test("copies, moves and deletes ONTO the outbox are denied; -Destination and -t too", () => {
  for (const [command, tool] of [
    [`cp forged.jsonl ${KNOWLEDGE_OUTBOX}`, "Bash"],
    [`cp -t ${KNOWLEDGE_OUTBOX} forged`, "Bash"],
    [`Copy-Item forged.jsonl -Destination ${KNOWLEDGE_OUTBOX}`, "PowerShell"],
    [`Move-Item forged.jsonl "${KNOWLEDGE_OUTBOX}"`, "PowerShell"],
    [`rm ${KNOWLEDGE_OUTBOX}`, "Bash"],
  ])
    denied(bash(command, tool), command);
});
