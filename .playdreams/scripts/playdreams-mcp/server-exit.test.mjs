// The server's process ends once its input closes, whatever its start-up has reached by then.
// studio-runtime-stop.test.mjs proves that nothing of the studio is left open.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { exitOf } from "./hosted-testkit.mjs";

// How long a busy machine may take: a real studio start took 5.2 s on an idle laptop.
const START_MS = 30_000;
const EXIT_MS = 20_000;
const SERVER = join(dirname(fileURLToPath(import.meta.url)), "server.mjs");

/** The studio runs in a git project; without one its worker reports that it failed. */
function project(git) {
  const root = makeTempDir("pd-mcp-exit-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), '{"engine":"godot"}');
  if (git)
    execFileSync("git", ["init", "-q"], { cwd: root, windowsHide: true, env: spawnEnvForTests() });
  return root;
}

function start(root, env = {}) {
  const child = spawn(process.execPath, [SERVER], {
    env: spawnEnvForTests({ ...process.env, HARNESS_PROJECT_DIR: root, ...env }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const waiting = new Map();
  let buf = "";
  child.stdout.on("data", (c) => {
    buf += c;
    const lines = buf.split("\n");
    buf = lines.pop();
    for (const m of lines.map((l) => JSON.parse(l))) waiting.get(m.id)?.(m.result);
  });
  let id = 0;
  const request = (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return { child, request };
}

async function settled({ request }) {
  const end = Date.now() + START_MS;
  while (Date.now() < end) {
    const r = await request("tools/call", { name: "pd_status", arguments: {} });
    const { role } = JSON.parse(r.content[0].text);
    if (role !== "starting") return role;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("the studio did not settle in 30 s");
}

const MOMENTS = {
  "at once": async () => {},
  "after the first answer": (s) => s.request("initialize"),
  "300 ms into the studio's start": async (s) => {
    await s.request("initialize");
    await new Promise((r) => setTimeout(r, 300));
  },
  "once the studio settled": async (s, git) => {
    await s.request("initialize");
    assert.equal(await settled(s), git ? "host" : "standalone");
  },
};

const STILL_OPEN = /still open after the input closed: (.*); exiting/;
// A studio left running holds one of these; it is never the leftover connection of a slow moment.
const STUDIO_OPEN = /Worker|MessagePort|Server/;

/** Null when the last resort never spoke, else what it named. Throws at once when that is the studio. */
function leftOpen(stderr) {
  const open = STILL_OPEN.exec(stderr)?.[1] ?? null;
  assert.doesNotMatch(open ?? "", STUDIO_OPEN, "part of the studio was still open");
  return open;
}

/** Run a case; when the last resort had to end it, once more with a new server. Twice is a leak. */
async function endsByItself(run, log) {
  const first = leftOpen(await run());
  if (first === null) return;
  log(`first try, still open: ${first}`);
  const second = leftOpen(await run());
  assert.equal(second, null, `still open twice: first ${first}, then ${second}`);
}

for (const git of [true, false])
  for (const [when, reach] of Object.entries(MOMENTS))
    test(`input closes ${when} (${git ? "studio runs" : "studio can't start"}): the server exits`, (t) =>
      endsByItself(
        async () => {
          const s = start(project(git));
          const exit = exitOf(s.child);
          try {
            await reach(s, git);
            s.child.stdin.end();
            assert.equal(await exit.after(EXIT_MS), 0);
            return exit.stderr();
          } finally {
            s.child.kill("SIGKILL");
          }
        },
        (line) => t.diagnostic(line),
      ));

test("a leftover is forgiven once and printed; twice, or part of the studio, fails", async () => {
  const says = (what) => `[playdreams] still open after the input closed: ${what}; exiting\n`;
  const run = async (...outputs) => {
    const log = [];
    let runs = 0;
    const error = await endsByItself(
      async () => outputs[runs++],
      (line) => log.push(line),
    ).then(
      () => null,
      (e) => e.message,
    );
    return { runs, log, error };
  };
  assert.deepEqual(await run(""), { runs: 1, log: [], error: null });
  const once = await run(says("TCPSocketWrap"), "");
  assert.deepEqual(once, { runs: 2, log: ["first try, still open: TCPSocketWrap"], error: null });
  const twice = await run(says("TCPSocketWrap"), says("Timeout"));
  assert.match(twice.error, /still open twice: first TCPSocketWrap, then Timeout/);
  for (const part of ["Worker", "MessagePort", "TCPServerWrap", "PipeServerWrap"]) {
    const r = await run(says(`TCPSocketWrap, ${part}`), "");
    assert.equal(r.runs, 1, part);
    assert.match(r.error, /part of the studio was still open/, part);
  }
});

test("something else keeps the process open: it still exits, and says what was open", async () => {
  const root = project(false);
  const stray = join(root, "stray.mjs");
  writeFileSync(stray, "setInterval(() => {}, 1000);");
  const s = start(root, {
    NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${pathToFileURL(stray).href}`,
  });
  const exit = exitOf(s.child);
  try {
    await s.request("initialize");
    s.child.stdin.end();
    assert.equal(await exit.after(EXIT_MS), 0);
    assert.match(exit.stderr(), /still open after the input closed: .*Timeout.*; exiting/);
  } finally {
    s.child.kill("SIGKILL");
  }
});
