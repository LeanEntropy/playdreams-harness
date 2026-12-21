import assert from "node:assert/strict";
import { test } from "node:test";
import { checksFor, dispatch } from "./pretool-dispatch.mjs";
import { decide } from "./ps-encoding-advisory.mjs";

const ps = (command) => ({ tool_name: "PowerShell", tool_input: { command } });

test("warns on Set-Content / Add-Content / Out-File without -Encoding utf8", () => {
  for (const c of [
    'Set-Content notes.md "a — b"',
    "Get-Content a | Add-Content b.txt",
    "$x | Out-File -FilePath o.md",
    "set-content f.md $v -Encoding Default",
    "Set-Content a.md x -Encoding utf8; Add-Content b.md y",
  ]) {
    const d = decide(ps(c));
    assert.equal(d.warn, true, c);
    assert.match(d.reason, /-Encoding utf8/);
  }
});

test("silent when every writer names a UTF-8 encoding, or the tool is not PowerShell", () => {
  for (const c of [
    "Set-Content a.md x -Encoding utf8",
    "$v | Out-File o.md -Encoding UTF8",
    "Add-Content -Encoding:utf8NoBOM -Path b.md -Value y",
    "Get-Content a.md",
  ])
    assert.equal(decide(ps(c)), null, c);
  assert.equal(decide({ tool_name: "Bash", tool_input: { command: "Set-Content a b" } }), null);
});

test("the dispatcher surfaces it as an advisory, never a block", () => {
  const p = ps('Set-Content n.md "—"');
  assert.ok(checksFor(p).some((c) => c.name === "ps-encoding-advisory"));
  const r = dispatch(p);
  assert.equal(r.block, false);
  assert.ok(r.advisories.some((a) => /-Encoding utf8/.test(a)));
});
