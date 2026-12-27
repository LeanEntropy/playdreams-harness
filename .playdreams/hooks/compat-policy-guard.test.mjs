// compat-policy-guard: agent writes of the signed policy and its public keys are denied in every
// tool and path spelling; reads, git add/commit and the release step version.mjs --bump are not.
import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, PROTECTED } from "./compat-policy-guard.mjs";

const CWD = "/repo";
const write = (tool, file_path, platform = "linux") =>
  decide({ tool_name: tool, cwd: CWD, tool_input: { file_path } }, { platform }).block;
const sh = (tool, command) =>
  decide({ tool_name: tool, cwd: CWD, tool_input: { command } }, { platform: "linux" }).block;

test("a Write, Edit or NotebookEdit of any protected file is denied, in any path spelling", () => {
  for (const rel of PROTECTED)
    for (const tool of ["Write", "Edit", "NotebookEdit"]) {
      const key = tool === "NotebookEdit" ? "notebook_path" : "file_path";
      const d = decide({ tool_name: tool, cwd: CWD, tool_input: { [key]: rel } });
      assert.equal(d.block, true, `${tool} ${rel}`);
      assert.match(d.reason, /compat-policy-guard/);
    }
  assert.equal(write("Write", "/elsewhere/wt/.playdreams/compat-keys.json"), true, "a worktree");
  assert.equal(write("Edit", "C:\\Repo\\.PlayDreams\\Tool-Compat.json. ", "win32"), true);
  assert.equal(write("Edit", "./.playdreams/../.playdreams/tool-compat.sig.json"), true);
});

test("look-alikes are not this guard's business", () => {
  for (const p of [
    ".playdreams/schemas/tool-compat.schema.json",
    ".playdreams/scripts/tool-compat.mjs",
    "notes/tool-compat.json.md",
    "harness-dev/compat/README.md",
  ])
    assert.equal(write("Write", p), false, p);
});

test("shell writes of a protected file are denied, in both shell tools", () => {
  const cmds = [
    "echo {} > .playdreams/tool-compat.json",
    "cp /tmp/x.json harness-dev/compat/tool-compat.json",
    "Set-Content .playdreams/compat-keys.json '{}'",
    "git checkout HEAD~1 -- .playdreams/tool-compat.sig.json",
    "sed -i s/1/2/ harness-dev/compat/tool-compat.json",
    `node -e "require('fs').writeFileSync('.playdreams/'+'compat-keys.json','{}')"`,
    "cp x.json .playdreams/*.json",
    "mv a .playdreams/tool-compat.js?n",
    // Fail closed: any command naming one that is not a reader.
    "touch .playdreams/tool-compat.json",
    "python fix.py .playdreams/compat-keys.json",
    "node x.mjs harness-dev/compat/tool-compat.json",
    "git checkout -- .playdreams/tool-compat.json",
    "jq -i . .playdreams/tool-compat.json",
    // Security review 6: a substitution inside an allowlisted reader runs a command.
    "cat .playdreams/tool-compat.json $(rm .playdreams/compat-keys.json)",
    "cat `cp x .playdreams/tool-compat.json`",
    "cat <(cp x .playdreams/tool-compat.json)",
    "grep x .playdreams/tool-compat.json >(tee .playdreams/compat-keys.json)",
    "Get-Content .playdreams/tool-compat.json $(Remove-Item .playdreams/compat-keys.json)",
    "gc (Set-Content .playdreams/tool-compat.json x)",
    "git add -- .playdreams/tool-compat.json; cp x .playdreams/tool-compat.json",
    // Genuine writes the target parser must still see.
    "cp /tmp/tool-compat.json .playdreams/",
    "Copy-Item -Path x.json -Destination .playdreams/compat-keys.json",
    "tee .playdreams/compat-keys.json < x.json",
    "rm -f .playdreams/compat-keys.json",
    "Remove-Item .playdreams/tool-compat.sig.json",
    "bash -c 'cp x .playdreams/compat-keys.json'",
    "find . -name compat-keys.json -delete",
    "cd .playdreams && echo {} > compat-keys.json",
    "perl -pi -e s/1/2/ .playdreams/tool-compat.json",
    `python -c "open('.playdreams/compat-keys.json','w').write('{}')"`,
    `node -e "require('fs').writeFileSync('.playdreams/'+'compat-keys.json','{}')" && echo ok`,
  ];
  for (const c of cmds) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
});

test("reads, git add/commit, the release step and unrelated globs stay allowed", () => {
  const cmds = [
    "cat .playdreams/tool-compat.json",
    "Get-Content .playdreams/compat-keys.json",
    "git diff -- .playdreams/tool-compat.json",
    "git add -- .playdreams/tool-compat.json .playdreams/tool-compat.sig.json",
    "git commit -F msg.txt -- .playdreams/tool-compat.json .playdreams/tool-compat.sig.json",
    "node harness-dev/scripts/version.mjs --bump",
    "node harness-dev/scripts/compat.mjs verify",
    "node --test harness-dev/scripts/compat*.test.mjs",
    "ls .playdreams/*.mjs",
    "jq .serial .playdreams/tool-compat.json",
    "head -5 harness-dev/compat/tool-compat.json",
    "rg serial .playdreams/tool-compat.json",
    "git -C . log -- .playdreams/compat-keys.json",
    "git status .playdreams/tool-compat.json",
  ];
  for (const c of cmds) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), false, c);
});

test("field false positives: read-only commands and writes elsewhere are never denied", () => {
  const cmds = [
    // read-only commands over a project folder (some naming the protected files)
    "find dev/tools/patch-audit -name '*.json'",
    "find . -name compat-keys.json -print",
    "git show HEAD:.playdreams/compat-keys.json",
    "git show HEAD~1 -- .playdreams/tool-compat.json | head -40",
    "head -20 dev/tools/patch-audit/report.txt",
    `grep -rn "compat-keys.json" dev/tools/patch-audit/ 2>/dev/null | head -20`,
    `grep -n "verify(" dev/tools/patch-audit/check.mjs`,
    "cat .playdreams/tool-compat.json > /tmp/x.json",
    "git diff --output=x.txt -- .playdreams/tool-compat.json",
    "grep x .playdreams/tool-compat.json >(cat)",
    // writes in this repo that never touch the protected files
    `sed -i 's/"version": ".*"/"version": "1.2.3"/' package.json`,
    "sed -i 's/compat-keys.json/compat-keys.json (signed)/' .playdreams/scripts/test-run.mjs",
    `node -e "require('fs').writeFileSync('RELEASE-NOTES.md', 'Signed tool policy notes')"`,
    `python -c "print(open('RELEASE-NOTES.md').read())"`,
    "cat > RELEASE-NOTES.md <<'MD'\nnew .playdreams/compat-keys.json rotation\nMD",
    "echo 'see .playdreams/compat-keys.json' >> notes.md",
  ];
  for (const c of cmds) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), false, c);
});

test("security review: pipe-fed writers and writing 'readers' are denied", () => {
  const cmds = [
    // 1. a protected path fed down a pipe into a writer
    "echo .playdreams/compat-keys.json | xargs cp x",
    "ls .playdreams/tool-compat.json | xargs rm",
    "echo .playdreams/compat-keys.json | Set-Content -Path x.txt",
    "find . -name 'compat-*.json' | xargs truncate -s 0",
    // 2. readers that write
    "sort -o .playdreams/compat-keys.json x.json",
    "sort --output=.playdreams/compat-keys.json x.json",
    "uniq x.json .playdreams/tool-compat.json",
    "tree -o .playdreams/compat-keys.json",
    "sed -n 'w .playdreams/compat-keys.json' x.json",
    "sed 's/a/b/w .playdreams/tool-compat.json' x.json",
    `awk '{print > ".playdreams/compat-keys.json"}' x.json`,
    "find . -name x -fprint .playdreams/compat-keys.json",
  ];
  for (const c of cmds) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  for (const c of ["sort x.json | uniq -c", "find . -name compat-keys.json | head", "tree -L 2"])
    assert.equal(sh("Bash", c), false, c);
});

test("backstop: an uncertain parse that names a protected file is denied", () => {
  const cmds = [
    // unknown tools / scripts / eval / variables naming the file
    "./fix.sh .playdreams/compat-keys.json",
    "F=.playdreams/compat-keys.json; echo {} > $F",
    `eval "cp x .playdreams/compat-keys.json"`,
    `cat "$(cp x .playdreams/compat-keys.json)"`,
    `node -e "const p='.playdreams/'+process.argv[1]; require('fs').writeFileSync(p,'{}')" compat-keys.json`,
    `python -c "import os; p=os.path.join('.playdreams', 'compat-' + 'keys.json'); os.system('touch ' + p)"`,
    `node -e "require('child_process').execSync('cp x .playdreams/tool-compat.json')"`,
    "$f = Get-Item .playdreams/compat-keys.json; $f.Delete()",
    // any inline interpreter script naming a protected file, whatever its form
    `node -e "process.getBuiltinModule('fs').writeFileSync('.playdreams/compat-keys.json','{}')"`,
    `node -e "process.mainModule.require('fs').writeFileSync('.playdreams/compat-keys.json','{}')"`,
    `node -e "module._load('fs').rmSync('.playdreams/compat-keys.json')"`,
    `node -e "[].constructor.constructor('return process')().chdir('.playdreams')" && echo > compat-keys.json`,
    `node -e "const {linkSync}=require('fs'); linkSync('x','.playdreams/compat-keys.json')"`,
    `node -e "require('fs').chmodSync('.playdreams/compat-keys.json',0o666)"`,
    `node -e "require('fs').rmdirSync('.playdreams/tool-compat.json')"`,
    `python -c "__import__('os').remove('.playdreams/compat-keys.json')"`,
    `python -c "import importlib; importlib.import_module('os').remove('.playdreams/compat-keys.json')"`,
    `python -c "import os; getattr(os,'remove')('.playdreams/compat-keys.json')"`,
    `python -c "import subprocess; subprocess.Popen(['rm','.playdreams/compat-keys.json'])"`,
    `python -c "import os; os.chdir('.playdreams'); open('compat-keys.json','w')"`,
    `python -c "exec(compile('open(\\'.playdreams/compat-keys.json\\',\\'w\\')','x','exec'))"`,
    `python -c "m='w'; open('.playdreams/compat-keys.json', m)"`,
    `ruby -e "File.write('.playdreams/compat-keys.json','{}')"`,
    `pwsh -Command "[IO.File]::WriteAllText('.playdreams/compat-keys.json','{}')"`,
    `deno eval "Deno.writeTextFileSync('.playdreams/compat-keys.json','{}')"`,
    `node -e "const fs=require('fs'); fs['writeFileSync']('.playdreams/compat-keys.json','{}')"`,
    `node -e "const fs=require('fs'); fs.writeFileSync.call(fs,'.playdreams/compat-keys.json','{}')"`,
    `node -e "const fs=require('fs'); fs.writeSync(fs.openSync('.playdreams/compat-keys.json','w'),'{}')"`,
    `python -c "from pathlib import Path; p=Path('.playdreams'); (p/'compat-keys.json').write_text('{}')"`,
    "Invoke-Expression 'Remove-Item .playdreams/compat-keys.json'",
    // cd tracking through prefixes / control words, and PowerShell $( ) leaking location
    "builtin cd .playdreams; echo {} > compat-keys.json",
    "{ cd .playdreams; }; echo {} > compat-keys.json",
    "if true; then cd .playdreams; fi; touch compat-keys.json",
  ];
  for (const c of cmds) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  // Its name inside a sentence is no file.
  const note = `node -e "require('fs').writeFileSync('RELEASE-NOTES.md', 'see compat-keys.json')"`;
  assert.equal(sh("Bash", note), false);
});

test("the pretool dispatcher routes the guard for writes and shells", async () => {
  const { dispatch } = await import("./pretool-dispatch.mjs");
  const w = dispatch({
    tool_name: "Write",
    cwd: CWD,
    tool_input: { file_path: ".playdreams/compat-keys.json", content: "{}" },
  });
  assert.equal(w.block, true);
  const s = dispatch({
    tool_name: "Bash",
    cwd: CWD,
    tool_input: { command: "echo x > .playdreams/tool-compat.json" },
  });
  assert.equal(s.block, true);
});

test("security review 7: READERS holds only verbs that never write or run; the rest are judged", () => {
  const denied = [
    // readers with an output operand or flag: the operand is a write target
    "base64 -d x -o .playdreams/compat-keys.json",
    "base64 --output=.playdreams/tool-compat.json x",
    "xxd -r dump.hex .playdreams/compat-keys.json",
    "less -o .playdreams/compat-keys.json x",
    "less --log-file=.playdreams/compat-keys.json x",
    "more -O .playdreams/tool-compat.json x",
    // a scriptblock / hashtable expression in a pipeline cmdlet runs code: uncertain
    "gc x | Where-Object { Set-Content .playdreams/compat-keys.json x }",
    "gc x | where { [IO.File]::Delete('.playdreams/compat-keys.json') }",
    `gci .playdreams | Select-Object @{n='x';e={Remove-Item .playdreams/compat-keys.json}}`,
    "gc x | Measure-Object -Property { rm .playdreams/tool-compat.json }",
    // a flag that runs a command, or a verb no longer trusted as a reader
    "rg --pre ./w.sh x .playdreams/compat-keys.json",
    "less '+!touch y' .playdreams/compat-keys.json",
    "file -C -m .playdreams/compat-keys.json",
    "ag --pager 'tee .playdreams/compat-keys.json' x",
    "ack --output='$0' x .playdreams/compat-keys.json",
    "most .playdreams/compat-keys.json",
  ];
  for (const c of denied) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  const allowed = [
    "xxd .playdreams/compat-keys.json | head",
    "xxd -l 16 .playdreams/compat-keys.json",
    "base64 .playdreams/compat-keys.json",
    "base64 -w 0 .playdreams/compat-keys.json",
    "less -N .playdreams/tool-compat.json",
    "file .playdreams/compat-keys.json",
    "Get-Content .playdreams/compat-keys.json | ConvertFrom-Json",
    "gc .playdreams/compat-keys.json | Select-Object -First 5",
    "Get-ChildItem .playdreams | Where-Object Name -like 'compat*'",
    "gc .playdreams/tool-compat.json | Measure-Object -Line",
  ];
  for (const c of allowed) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), false, c);
});

test("security review 8: robocopy/xcopy operands and tree copies landing in .playdreams", () => {
  const denied = [
    "robocopy C:/x .playdreams compat-keys.json",
    "robocopy C:/x harness-dev/compat tool-compat.json /R:1",
    "cp -r /tmp/snap/.playdreams .",
    "cp -r snap/. .playdreams/",
    "robocopy snap .playdreams",
    "robocopy snap . /MIR",
    "xcopy snap .playdreams /E /I",
    "cp -r snap/. harness-dev/compat",
  ];
  for (const c of denied) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  for (const c of ["cp -r src dist", "cp -r .playdreams /tmp/backup", "robocopy build dist /E"])
    assert.equal(sh("Bash", c), false, c);
});

test("security review 9: the root resolved, robocopy moves, and glob brackets fail closed", () => {
  const denied = [
    "cp -r snap/.playdreams ./",
    'cp -r x "$PWD"',
    "cp -r snap/. /repo",
    "cp -r snap/. /repo/harness-dev",
    "cd sub && cp -r snap/. ..",
    "robocopy .playdreams D:/x compat-keys.json /MOV",
    "robocopy harness-dev/compat D:/x /MOVE",
    "cp x .playdreams/[!x]ompat-keys.json",
    "cp x .playdreams/{compat-keys,x}.json",
    // any glob or brace metacharacter fails closed: no glob is parsed
    "cp x .playdreams/[]x]",
    "cp x .playdreams/[!]x]",
    "cp x {.playdreams/compat-keys.json,y}",
    "cp -r /tmp/snap/.playd* .",
    "robocopy snap .play*",
    "cp -rT snap .",
    "cp -r --no-target-directory snap harness-dev/compat",
  ];
  for (const c of denied) for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  for (const c of ["cp -r src .", "cd /tmp && cp -r snap/. .", "cp -rT snap dist"])
    assert.equal(sh("Bash", c), false, c);
  // A globbed write target whose literal prefix is elsewhere is an ordinary path (review 14.5).
  assert.equal(sh("Bash", "cp x dist/[ab].txt"), false);
});

test("security review 10: abbreviated GNU long options on cp cannot hide the destination", () => {
  for (const c of [
    "cp -r --no-t snap .",
    "cp -r --no-target snap .playdreams",
    "cp --t=.playdreams compat-keys.json",
    "cp --targ .playdreams compat-keys.json",
    "cp --frobnicate x .playdreams/compat-keys.json",
  ])
    for (const t of ["Bash", "PowerShell"]) assert.equal(sh(t, c), true, c);
  assert.equal(sh("Bash", "cp --force a b"), false);
});

test("security review 11: cp short clusters carrying -t name the target directory", () => {
  const k = "compat-keys.json";
  const cmds = [`cp -rt .playdreams ${k}`, `cp -rt.playdreams ${k}`, `cp -at .playdreams ${k}`];
  for (const c of [...cmds, "cp -rT snap ."]) assert.equal(sh("Bash", c), true, c);
});
