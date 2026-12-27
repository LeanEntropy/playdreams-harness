// The art-profile dispatchers: art-pretool-dispatch runs exactly the art cores (the same decisions
// the full pretool-dispatch reaches for them), art-stop-dispatch is a retired no-op.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { studioPaths } from "../scripts/playdreams-mcp/studio-paths.mjs";
import { artChecksFor, artDispatch } from "./art-pretool-dispatch.mjs";
import { MALFORMED } from "./hook-io.mjs";
import { dispatch } from "./pretool-dispatch.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
// The sanctioned generator path (art-bypass-gate blocks a direct jen-generate-cli run).
const GEN = "node .playdreams/scripts/art-gen.mjs generate --prompt x --out a.png";

function withRoot(fn) {
  const root = makeTempDir("art-dispatch-");
  try {
    const token = studioPaths(root).linkToken;
    mkdirSync(dirname(token), { recursive: true });
    writeFileSync(token, "not-a-real-token\n");
    return fn(root, token);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const names = (p) => artChecksFor(p).map((c) => c.name);

test("routing: secret gates always; art cores by tool family; nothing else", () => {
  const always = ["block-secret-reads", "studio-secret-gate"];
  assert.deepEqual(names({ tool_name: "Read" }), always);
  assert.deepEqual(names({ tool_name: "Bash" }), [
    ...always,
    "art-record-guard",
    "art-actor-gate",
    "art-bypass-gate",
  ]);
  assert.deepEqual(names({ tool_name: "Write" }), [
    ...always,
    "art-record-guard",
    "art-actor-gate",
  ]);
  assert.deepEqual(names({ tool_name: "mcp__playdreams__art_generate_image" }), [
    ...always,
    "art-actor-gate",
  ]);
  assert.deepEqual(names({ tool_name: "mcp__playdreams__chat_reply" }), always);
});

test("the same decisions the full dispatcher reaches for these payloads", () =>
  withRoot((root, token) => {
    const cases = [
      { tool_name: "Read", tool_input: { file_path: join(root, ".env") }, cwd: root },
      { tool_name: "Read", tool_input: { file_path: token }, cwd: root },
      {
        tool_name: "Bash",
        tool_input: { command: "curl https://api.openai.com/v1/images/generations -d @x.json" },
        cwd: root,
      },
      { tool_name: "Bash", tool_input: { command: GEN }, agent_type: "jen", cwd: root },
      { tool_name: "Bash", tool_input: { command: "git status" }, cwd: root },
    ];
    const want = [true, true, true, false, false];
    cases.forEach((p, i) => {
      const art = artDispatch(p);
      const full = dispatch(p);
      assert.equal(art.block, want[i], `case ${i}`);
      assert.equal(art.block, full.block, `case ${i} parity`);
      assert.deepEqual(art.updatedInput, full.updatedInput, `case ${i} rewrite`);
    });
    assert.equal(
      artDispatch(cases[3]).updatedInput.command,
      `export PD_ART_ACTOR='agent:jen'; ${GEN}`,
    );
  }));

test("a throwing core is skipped; the first block wins", () => {
  const boom = {
    name: "boom",
    run: () => {
      throw new Error("x");
    },
  };
  const deny = { name: "deny", run: () => ({ block: true, reason: "no" }) };
  const r = artDispatch({ tool_name: "Read" }, [boom, deny, boom]);
  assert.deepEqual(r, { block: true, gate: "deny", message: "no" });
});

test("a secret gate that throws, and input that cannot be read, refuse the call", () => {
  for (const name of ["block-secret-reads", "studio-secret-gate"]) {
    const gate = artChecksFor({ tool_name: "Bash" }).find((c) => c.name === name);
    const boom = () => {
      throw new Error("x");
    };
    const r = artDispatch({ tool_name: "Bash" }, [{ ...gate, run: boom }]);
    assert.equal(r.block, true, name);
    assert.equal(r.gate, name);
  }
  assert.equal(artDispatch({ [MALFORMED]: true, raw: "{" }).block, true);
});

test("process: a deny is the JSON alone on stdout, exit 0", () =>
  withRoot((root, token) => {
    const r = spawnSync(process.execPath, [join(HERE, "art-pretool-dispatch.mjs")], {
      windowsHide: true,
      input: JSON.stringify({ tool_name: "Read", tool_input: { file_path: token }, cwd: root }),
      encoding: "utf8",
      env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: root },
    });
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, "deny");
  }));

test("the art dispatchers import no production gate", () => {
  for (const f of ["art-pretool-dispatch.mjs", "art-stop-dispatch.mjs"]) {
    const src = readFileSync(join(HERE, f), "utf8");
    const specs = [...src.matchAll(/from "([^"]+)"|import\("([^"]+)"\)/g)].map((m) => m[1] ?? m[2]);
    const allowed =
      /^(node:|\.\.\/scripts\/entrypoint\.mjs$|\.\/(art-[a-z-]+|block-secret-reads|studio-secret-gate|hook-io)\.mjs$)/;
    assert.deepEqual(
      specs.filter((s) => !allowed.test(s)),
      [],
      f,
    );
  }
});

test("art-stop-dispatch is retired: it prints nothing and exits 0", () => {
  const r = spawnSync(process.execPath, [join(HERE, "art-stop-dispatch.mjs")], {
    windowsHide: true,
    input: "{}",
    encoding: "utf8",
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});
