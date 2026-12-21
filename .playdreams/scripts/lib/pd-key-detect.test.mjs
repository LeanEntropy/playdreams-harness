// detectLogin with a fake `run`: nothing here spawns ssh, gh or git, or reaches the network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { main } from "../pd-key.mjs";
import { detectLogin } from "./pd-key-detect.mjs";

const fail = { status: 1, stdout: "", stderr: "" };
const missing = { status: null, stdout: "", stderr: "", error: new Error("ENOENT") };

// answers: { ssh, gh, gitConfig, remote } — each a run result; anything unset fails.
function fakeRun(answers = {}) {
  const calls = [];
  const run = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    if (cmd === "ssh") return answers.ssh ?? fail;
    if (cmd === "gh") return answers.gh ?? missing;
    if (cmd === "git" && args.includes("github.user")) return answers.gitConfig ?? fail;
    if (cmd === "git" && args.includes("remote")) return answers.remote ?? fail;
    return fail;
  };
  return { run, calls };
}
const ok = (stdout) => ({ status: 0, stdout: `${stdout}\n`, stderr: "" });
const greeting = (login) => ({
  status: 1,
  stdout: "",
  stderr: `Hi ${login}! You've successfully authenticated, but GitHub does not provide shell access.\n`,
});
const fetchFn = () => {
  throw new Error("detection must not call the network");
};

test("the ssh greeting wins", async () => {
  const f = fakeRun({ ssh: greeting("alice"), gh: ok("other") });
  assert.deepEqual(await detectLogin({ run: f.run, root: "/r", fetchFn }), {
    login: "alice",
    source: "ssh",
  });
  assert.ok(!f.calls.some((c) => c.cmd === "gh"), "gh must not run after an ssh greeting");
});

test("ssh runs in batch mode with a timeout and never prompts", async () => {
  const f = fakeRun({ ssh: greeting("alice") });
  await detectLogin({ run: f.run, root: "/r" });
  const ssh = f.calls.find((c) => c.cmd === "ssh");
  assert.ok(ssh, "ssh was run");
  for (const a of ["-o", "BatchMode=yes", "ConnectTimeout=10", "git@github.com"])
    assert.ok(ssh.args.includes(a), `ssh argv has ${a}`);
  assert.equal(ssh.opts.stdio[0], "ignore", "stdin is ignored");
  assert.ok(ssh.opts.timeout > 0 && ssh.opts.timeout <= 10000, "timeout is at most 10 s");
  for (const c of f.calls) assert.equal(c.opts.stdio[0], "ignore", `${c.cmd} ignores stdin`);
});

test("each source works on its own, in order", async () => {
  assert.deepEqual(await detectLogin({ run: fakeRun({ gh: ok("alice2") }).run, root: "/r" }), {
    login: "alice2",
    source: "gh",
  });
  const f3 = fakeRun({ gitConfig: ok("alice3"), remote: ok("https://github.com/zed/x.git") });
  assert.deepEqual(await detectLogin({ run: f3.run, root: "/r" }), {
    login: "alice3",
    source: "git-config",
  });
  const f4 = fakeRun({ remote: ok("https://github.com/alice4/game.git") });
  assert.deepEqual(await detectLogin({ run: f4.run, root: "/my root" }), {
    login: "alice4",
    source: "remote",
  });
  const remoteCall = f4.calls.find((c) => c.args.includes("remote"));
  assert.deepEqual(remoteCall.args, ["-C", "/my root", "remote", "get-url", "origin"]);
  const f5 = fakeRun({ remote: ok("git@github.com:alice5/x.git") });
  assert.deepEqual(await detectLogin({ run: f5.run, root: "/r" }), {
    login: "alice5",
    source: "remote",
  });
});

test("a non-GitHub remote is not a hint", async () => {
  assert.equal(
    await detectLogin({
      run: fakeRun({ remote: ok("https://gitlab.com/a/b.git") }).run,
      root: "/r",
    }),
    null,
  );
  assert.equal(
    await detectLogin({
      run: fakeRun({ remote: ok("https://github.com.evil.example/a/b.git") }).run,
      root: "/r",
    }),
    null,
  );
});

test("a deploy-key greeting or a malformed gh answer is not a login", async () => {
  const f = fakeRun({ ssh: greeting("owner/repo"), gh: ok("not a login!") });
  assert.equal(await detectLogin({ run: f.run, root: "/r" }), null);
});

test("detection makes no network call and never reads a gh token", async () => {
  let fetched = 0;
  const f = fakeRun({});
  await detectLogin({
    run: f.run,
    root: "/r",
    fetchFn: () => {
      fetched++;
    },
  });
  assert.equal(fetched, 0);
  assert.ok(f.calls.length >= 4, "every source was tried");
  for (const c of f.calls) assert.ok(!c.args.join(" ").includes("auth token"), "no gh token read");
  const gh = f.calls.find((c) => c.cmd === "gh");
  assert.deepEqual(gh.args, ["api", "user", "--jq", ".login"]);
});

test("CLI: detect-login prints the login as JSON, or none, and exits 0", async () => {
  const lines = [];
  const out = (l) => lines.push(l);
  const err = () => {};
  const code = await main(["detect-login"], {
    env: {},
    out,
    err,
    run: fakeRun({ ssh: greeting("alice") }).run,
  });
  assert.equal(code, 0);
  assert.deepEqual(lines, ['{"login":"alice","source":"ssh"}']);
  lines.length = 0;
  assert.equal(await main(["detect-login"], { env: {}, out, err, run: fakeRun({}).run }), 0);
  assert.deepEqual(lines, ["none"]);
});
