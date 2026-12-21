// Jen launch ids and modes are validated at every entry point: a "-"-prefixed id, an id with a
// space or a mode off the allowlist is refused; a valid UUID passes and is bound as one token.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";
import { jenTools } from "../playdreams-mcp/jen-tools.mjs";
import { main } from "../studio-jen.mjs";
import { runWrapper } from "../studio-jen-run.mjs";
import {
  idProblem,
  jenArgv,
  jenArgvProblem,
  jenOpen,
  REOPEN_PROMPT,
  START_PROMPT,
} from "./studio-jen.mjs";
import { withLock, writeTicket } from "./studio-jen-state.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const UUID = "3f2b8c1e-9a4d-4e5f-8b7a-1c2d3e4f5a6b";
const DASH = "--dangerously-skip-permissions";
const SPACE = "abc --permission-mode bypassPermissions";
const tmp = () => makeTempDir("jen-argv-");

test("idProblem: UUID passes; leading dash, space, empty and non-strings fail", () => {
  assert.equal(idProblem(UUID), null);
  assert.equal(idProblem("my_session-1"), null);
  for (const bad of [DASH, "-x", SPACE, "", "a".repeat(129), "a/b", null, 5])
    assert.match(idProblem(bad), /invalid session id/);
});

test("jenArgv binds each value to its flag and throws on a bad id or mode", () => {
  assert.deepEqual(jenArgv({ sessionId: UUID, mode: "acceptEdits" }), [
    `--session-id=${UUID}`,
    "--permission-mode=acceptEdits",
    START_PROMPT,
  ]);
  assert.deepEqual(jenArgv({ resumeId: UUID }), [`--resume=${UUID}`, REOPEN_PROMPT]);
  assert.throws(() => jenArgv({ resumeId: DASH }), /invalid resume id/);
  assert.throws(() => jenArgv({ sessionId: SPACE }), /invalid session id/);
  assert.throws(() => jenArgv({ sessionId: UUID, mode: "yolo" }), /invalid permission mode/);
});

test("jenArgvProblem accepts only the exact shape jenArgv builds", () => {
  assert.equal(jenArgvProblem(jenArgv({ sessionId: UUID, mode: "plan" })), null);
  assert.equal(jenArgvProblem(jenArgv({ resumeId: UUID })), null);
  assert.ok(jenArgvProblem(["--resume", DASH, REOPEN_PROMPT]));
  assert.ok(jenArgvProblem([`--resume=${DASH}`, REOPEN_PROMPT]));
  assert.ok(jenArgvProblem([`--session-id=${SPACE}`, START_PROMPT]));
  assert.ok(jenArgvProblem([`--session-id=${UUID}`, "--permission-mode=yolo", START_PROMPT]));
  assert.ok(jenArgvProblem([`--session-id=${UUID}`, DASH, START_PROMPT]));
  assert.ok(jenArgvProblem([`--session-id=${UUID}`, "other prompt"]));
  assert.ok(jenArgvProblem(null));
});

test("jenOpen refuses a bad resume id and accepts a UUID (dry run)", async () => {
  const root = tmp();
  try {
    const o = { dryRun: true, config: {}, platform: "linux", env: { DISPLAY: ":0" } };
    o.resolve = (c) => (c === "xterm" ? "/abs/xterm" : null);
    for (const bad of [DASH, SPACE, ""]) {
      const r = await jenOpen(root, { ...o, resumeId: bad });
      assert.equal(r.ok, false);
      assert.match(r.error, /invalid resume id/);
    }
    const ok = await jenOpen(root, { ...o, resumeId: UUID });
    assert.equal(ok.ok, true, ok.error);
    assert.equal(ok.argv[0], `--resume=${UUID}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("studio_jen_open refuses a bad resume_id before opening; a UUID reaches open", async () => {
  const seen = [];
  const open = async (_root, o) => {
    seen.push(o.resumeId);
    return { ok: true, state: "starting" };
  };
  const t = jenTools({ root: "/r", runtime: null, env: {}, open }).find(
    (x) => x.name === "studio_jen_open",
  );
  for (const bad of [DASH, SPACE, ""]) {
    const r = await t.handler({ resume_id: bad });
    assert.equal(r.ok, false);
    assert.match(r.error, /invalid resume id/);
  }
  assert.deepEqual(seen, []);
  assert.equal((await t.handler({ resume_id: UUID })).ok, true);
  assert.deepEqual(seen, [UUID]);
});

test("CLI open refuses a bad or missing --resume-id and starts nothing", async () => {
  const root = tmp();
  try {
    for (const args of [["--resume-id", DASH], ["--resume-id", SPACE], ["--resume-id"]]) {
      const errs = [];
      const out = [];
      const code = await main(["open", ...args, "--dry-run"], {
        root,
        out: (s) => out.push(s),
        err: (s) => errs.push(s),
      });
      assert.equal(code, 1);
      assert.match([...out, ...errs].join("\n"), /invalid resume id/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the wrapper refuses a ticket whose argv smuggles a flag, and never launches", async () => {
  const root = tmp();
  try {
    for (const argv of [
      [`--resume=${DASH}`, REOPEN_PROMPT],
      ["--resume", "x", "--permission-mode", "bypassPermissions", REOPEN_PROMPT],
      [`--session-id=${UUID}`, "--permission-mode=yolo", START_PROMPT],
    ]) {
      let gen = 0;
      withLock(root, (s) => {
        gen = s.generation + 1;
        return { state: { ...s, generation: gen } };
      });
      const t = writeTicket(root, { generation: gen, argv, channel: false, cwd: root });
      withLock(root, (s) => ({ state: { ...s, pending: { ticketId: t.id, generation: gen } } }));
      const logs = [];
      let launched = false;
      const code = await runWrapper(t.id, {
        root,
        launch: async () => {
          launched = true;
          return 0;
        },
        log: (s) => logs.push(s),
      });
      assert.equal(launched, false);
      assert.notEqual(code, 0);
      assert.match(logs.join("\n"), /refused the ticket/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
