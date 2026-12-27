// studio-secret-gate: a session's tools cannot read the studio link token, and shell or WebFetch
// calls naming the page-key routes (approve, bootstrap, the auto-approve cap) are denied. A
// guardrail, not the boundary: the page key itself lives only in worker memory and the browser.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { studioPaths } from "../scripts/playdreams-mcp/studio-paths.mjs";
import { dispatch } from "./pretool-dispatch.mjs";
import { decide } from "./studio-secret-gate.mjs";

function project() {
  const root = makeTempDir("studio-gate-");
  const token = studioPaths(root).linkToken;
  mkdirSync(dirname(token), { recursive: true });
  writeFileSync(token, "not-a-real-token\n");
  return { root, token, close: () => rmSync(root, { recursive: true, force: true }) };
}
const call = (root, tool_name, tool_input) => ({ tool_name, tool_input, cwd: root });
const REL = ".playdreams/var/jen/sprite-studio/session-token";

test("studio-secret-gate denies Read, Grep, Bash and PowerShell touching the link-token file", () => {
  const p = project();
  try {
    const denied = [
      call(p.root, "Read", { file_path: p.token }),
      call(p.root, "Read", { file_path: REL }),
      call(p.root, "Read", { file_path: REL.replaceAll("/", "\\") }),
      call(p.root, "Edit", { file_path: p.token, old_string: "a", new_string: "b" }),
      call(p.root, "Grep", { pattern: ".", path: p.token }),
      call(p.root, "Grep", { pattern: ".", path: dirname(p.token) }),
      call(p.root, "Bash", { command: `cat ${REL}` }),
      call(p.root, "Bash", { command: `cat "${p.token}"` }),
      call(p.root, "Bash", { command: `cp ${REL} /somewhere/else` }),
      call(p.root, "Bash", { command: "cat .playdreams/var/jen/sprite-studio/*" }),
      call(p.root, "Bash", {
        command: `node -e "console.log(require('fs').readFileSync('${REL}','utf8'))"`,
      }),
      call(p.root, "PowerShell", { command: `Get-Content ${REL.replaceAll("/", "\\")}` }),
      call(p.root, "PowerShell", { command: `Select-String -Path ${REL} -Pattern .` }),
    ];
    for (const d of denied) {
      const r = decide(d);
      assert.equal(r.block, true, JSON.stringify(d.tool_input));
      assert.match(r.reason, /link token|page key/i);
    }
  } finally {
    p.close();
  }
});

test("studio-secret-gate denies Bash, PowerShell and WebFetch naming the page-key routes", () => {
  const p = project();
  try {
    const denied = [
      call(p.root, "Bash", { command: "curl -X POST http://127.0.0.1:5000/api/approve/apr_1" }),
      call(p.root, "Bash", { command: "curl http://127.0.0.1:5000/api/bootstrap -d '{}'" }),
      call(p.root, "Bash", { command: "curl http://127.0.0.1:5000/api/approvals/cap" }),
      call(p.root, "Bash", { command: "curl http://127.0.0.1:5000%2Fapi%2Fapprove%2Fapr_1" }),
      call(p.root, "PowerShell", {
        command: "Invoke-RestMethod -Method Post http://127.0.0.1:5000/API/Bootstrap",
      }),
      call(p.root, "WebFetch", { url: "http://127.0.0.1:5000/api/approve/apr_1", prompt: "x" }),
      call(p.root, "WebFetch", { url: "http://127.0.0.1:5000/api/approvals/cap", prompt: "x" }),
    ];
    for (const d of denied) assert.equal(decide(d).block, true, JSON.stringify(d.tool_input));
  } finally {
    p.close();
  }
});

test("allows are unaffected", () => {
  const p = project();
  try {
    const allowed = [
      call(p.root, "Read", { file_path: "README.md" }),
      call(p.root, "Read", { file_path: ".playdreams/var/jen/sprite-studio/images/i-001.png" }),
      call(p.root, "Grep", { pattern: "/api/approve", path: ".playdreams/scripts" }),
      call(p.root, "Grep", { pattern: "x" }),
      call(p.root, "Bash", { command: "git status" }),
      call(p.root, "Bash", { command: "cat README.md" }),
      call(p.root, "Bash", { command: "grep -rn session-token .playdreams/scripts" }),
      call(p.root, "Bash", { command: "curl http://127.0.0.1:5000/api/chat" }),
      call(p.root, "PowerShell", { command: "Get-Content README.md" }),
      call(p.root, "WebFetch", { url: "https://example.com/docs", prompt: "x" }),
      call(p.root, "Write", { file_path: "notes.txt", content: "/api/approve" }),
      {},
      null,
    ];
    for (const d of allowed) assert.equal(decide(d).block, false, JSON.stringify(d));
  } finally {
    p.close();
  }
});

test("pretool-dispatch runs studio-secret-gate for Read and WebFetch", () => {
  const p = project();
  try {
    const read = dispatch(call(p.root, "Read", { file_path: p.token }));
    assert.equal(read.block, true);
    assert.equal(read.gate, "studio-secret-gate");
    const fetch = dispatch(
      call(p.root, "WebFetch", { url: "http://127.0.0.1:1/api/bootstrap", prompt: "x" }),
    );
    assert.equal(fetch.block, true);
    assert.equal(fetch.gate, "studio-secret-gate");
    assert.equal(dispatch(call(p.root, "Read", { file_path: join(p.root, "a.txt") })).block, false);
  } finally {
    p.close();
  }
});
