// Insights A12(b): the guard parsed redirect/heredoc write targets but not interpreter one-liners,
// so `python -c "open('scripts/player.gd','w')..."` wrote another track's file unchecked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { interpreterWriteTargets } from "../scripts/lib/interpreter-write-targets.mjs";
import { decide } from "./ownership-guard.mjs";

const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });
const ps = (command) => ({ tool_name: "PowerShell", tool_input: { command } });

test("interpreter one-liners that write a literal path name it as a write target", () => {
  const cases = [
    [`python -c "open('scripts/player.gd','w').write('x')"`, ["scripts/player.gd"]],
    [`python3 -c 'import pathlib; pathlib.Path("scripts/a.gd").write_text("x")'`, ["scripts/a.gd"]],
    [`node -e "require('fs').writeFileSync('scripts/b.gd','x')"`, ["scripts/b.gd"]],
    [`node --eval "fs.appendFileSync(\\"scripts/c.gd\\", 'y')"`, ["scripts/c.gd"]],
    [`python - <<'EOF'\nopen("scripts/d.gd", "w").write("x")\nEOF`, ["scripts/d.gd"]],
    [
      `node - <<EOF\nrequire("fs").copyFileSync("a.txt", "scenes/ui/menu.tscn")\nEOF`,
      ["a.txt", "scenes/ui/menu.tscn"],
    ],
  ];
  for (const [cmd, want] of cases) assert.deepEqual(interpreterWriteTargets(cmd), want, cmd);
});

test("reads, non-interpreter commands and non-path strings name nothing", () => {
  for (const cmd of [
    `python -c "print(open('scripts/player.gd').read())"`,
    `node -e "console.log(require('fs').readFileSync('scripts/b.gd','utf8'))"`,
    `node scripts/tool.mjs --write scripts/b.gd`,
    `python -c "open(p,'w').write('hello world')"`,
  ])
    assert.deepEqual(interpreterWriteTargets(cmd), [], cmd);
});

test("the guard refuses a persona's one-liner write to another track's file", () => {
  const cmd = `python -c "open('scripts/player.gd','w').write('x')"`;
  assert.equal(decide(bash(cmd), { track: "jen" }).block, true);
  assert.equal(decide(ps(cmd), { track: "jen" }).block, true);
  assert.equal(
    decide(bash(`node -e "require('fs').writeFileSync('scenes/ui/menu.tscn','x')"`), {
      track: "civi",
    }).block,
    true,
  );
  assert.equal(
    decide(bash(`node -e "require('fs').writeFileSync('scenes/ui/menu.tscn','x')"`), {
      track: "jen",
    }).block,
    false,
  );
  assert.equal(decide(bash(cmd), { track: "orchestrator" }).block, false);
});

// terra review (Wave 3 fix round): adjacent literals concatenated or joined inside the one-liner
// are folded and judged as one path. A path COMPUTED at runtime (decoded, read from a variable the
// script builds from non-literals) is NOT caught: a documented known gap, pinned so a change to it
// is a deliberate one. The guard is best-effort and advisory (see its header).
test("concatenated and joined literals fold into the path they build", () => {
  const cases = [
    [`python -c "p='scripts/'+'player.gd'; open(p,'w').write('x')"`, "scripts/player.gd"],
    [`python -c "import os; open(os.path.join('scripts','player.gd'),'w')"`, "scripts/player.gd"],
    [
      `python -c "from pathlib import Path; (Path('scripts') / 'player.gd').write_text('x')"`,
      "scripts/player.gd",
    ],
    [
      `node -e "const p=require('path'); require('fs').writeFileSync(p.join('scripts', 'player.gd'), 'x')"`,
      "scripts/player.gd",
    ],
    [
      `node -e "require('fs').writeFileSync('scripts/' + 'player' + '.gd', 'x')"`,
      "scripts/player.gd",
    ],
  ];
  for (const [cmd, want] of cases) {
    assert.ok(interpreterWriteTargets(cmd).includes(want), cmd);
    assert.equal(decide(bash(cmd), { track: "jen" }).block, true, cmd);
  }
});

test("KNOWN GAP (documented): a computed or encoded path is not caught", () => {
  const encoded = `python -c "import base64; open(base64.b64decode('c2NyaXB0cy9wbGF5ZXIuZ2Q=').decode(),'w')"`;
  const computed = `node -e "const d=process.argv[1]; require('fs').writeFileSync(d+'/player.gd','x')" scripts`;
  for (const cmd of [encoded, computed]) {
    assert.deepEqual(interpreterWriteTargets(cmd), [], cmd);
    assert.equal(decide(bash(cmd), { track: "jen" }).block, false, cmd);
  }
});
