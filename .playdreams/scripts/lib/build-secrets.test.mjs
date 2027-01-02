import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { decide } from "../../hooks/self-unlock-guard.mjs";
import { run } from "../secret-in-build.mjs";
import {
  ASIDE,
  CI_REL,
  LOCAL_REL,
  secretCheck,
  stableName,
  stopMessage,
  unconfirmed,
} from "./build-secrets.mjs";
import { knownSecrets, scanSource } from "./secret-scan.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const KEY = { file: ".env.production", name: "OPENAI_API_KEY", sure: true };
const VALUE = "aB3dE5gH7jK9mN1pQ4sT6vW8yZ0cF2hJ";
const setup = (platform = "web", env = {}) => {
  const root = makeTempDir("build-secrets-");
  const said = [];
  return { root, said, check: secretCheck({ root, platform, env, warn: (m) => said.push(m) }) };
};
// The line from the message, as the user types it.
const type = (root, message, more = []) => {
  const args = /secret-in-build\.mjs (.*)$/m.exec(message)[1];
  const words = [...args.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  words[words.indexOf("<why>")] = "a test key";
  return run([...words, ...more], root);
};

test("a secret stops the build, and the line in the message lets exactly one build go on", () => {
  const { root, said, check } = setup();
  const stop = check.before([KEY]);
  assert.match(stop, /STOPPED: a password or key is inside this web build/);
  assert.match(stop, /OPENAI_API_KEY in \.env\.production/);
  assert.equal(type(root, stop).status, "pass");
  assert.equal(check.before([KEY]), null);
  assert.match(said.join(), /OPENAI_API_KEY is inside the app/);
  assert.equal(
    check.after([{ ...KEY, file: "assets/index-9fK2ab3c.js" }], []),
    null,
    "same secret",
  );
  check.done();
  assert.ok(check.before([KEY]), "the next build asks again");
});

test("in a Codex session the yes is typed in the user's own terminal, not inside Codex", () => {
  const { root, check } = setup();
  const env = { CODEX_THREAD_ID: "t" };
  const stop = stopMessage({ platform: "web", findings: [KEY], env });
  assert.match(stop, /terminal of your own/);
  assert.doesNotMatch(stop, /! node/);
  const args = ["record-unverified", "--platform", "web", "--step", "build", "--reason", "x"];
  const refused = run(args, root, env);
  assert.notEqual(refused.status, "pass");
  assert.match(JSON.stringify(refused), /not inside Codex/);
  assert.ok(check.before([KEY]), "nothing was recorded");
});

test("another finding, another platform and the upload each ask again", () => {
  const { root, check } = setup();
  type(root, check.before([KEY]));
  for (const other of [
    { ...KEY, name: "GEMINI_API_KEY" },
    { ...KEY, file: "src/main.ts" },
  ])
    assert.ok(check.before([other]));
  const open = (platform, step) =>
    unconfirmed(root, { platform, step, findings: [KEY], env: {} }).length;
  assert.equal(open("web", "build"), 0);
  assert.equal(open("web", "upload"), 1);
  assert.equal(open("android", "build"), 1);
});

test("a platform without the finding builds, and a doubtful one is only a warning", () => {
  assert.equal(setup("android").check.before([]), null);
  const { said, check } = setup();
  assert.equal(check.before([{ file: "a.ts", name: "VITE_API_TOKEN", sure: false }]), null);
  assert.match(said[0], /may hold a password or key/);
});

test("found in the finished app: it is set aside, not deleted", () => {
  const { root, check } = setup("android");
  const app = join(root, "game.aab");
  writeFileSync(app, "app");
  const stop = check.after(
    [{ file: "base/assets/x.json", name: "a private key", sure: true }],
    [app],
  );
  assert.match(stop, /set aside in .*do-not-use-contains-a-secret/);
  assert.ok(!existsSync(app));
  assert.equal(readFileSync(join(root, ASIDE, "game.aab"), "utf8"), "app");
});

test("on CI only what the owner committed beforehand counts, and it lasts", () => {
  const { root, check } = setup("ios", { CI: "true" });
  const stop = check.before([KEY]);
  assert.match(stop, /For CI/);
  assert.equal(type(root, stop, ["--ci"]).status, "pass");
  assert.ok(existsSync(join(root, CI_REL)));
  assert.ok(!existsSync(join(root, LOCAL_REL)));
  assert.equal(check.before([KEY]), null);
  check.done();
  assert.equal(check.before([KEY]), null);
  const here = secretCheck({ root, platform: "ios", env: {}, warn() {} });
  assert.ok(here.before([KEY]), "not on this computer");
});

test("the command wants real words, and the agent may not run it or write its file", () => {
  const { root, check } = setup();
  const args = ["record-unverified", "--platform", "web", "--file", "a", "--name", "b", "--reason"];
  assert.equal(run([...args, "<why>"], root).status, "fail");
  assert.equal(run([...args.slice(0, 1), "--platform", "tv"], root).status, "fail");
  const line = /! (node .*)$/m.exec(check.before([KEY]))[1];
  const bash = (command) => decide({ tool_name: "Bash", tool_input: { command }, cwd: root });
  assert.match(bash(line).reason, /password or key.*USER's/);
  assert.equal(bash(`echo '{}' > ${LOCAL_REL}`).block, true);
  assert.equal(bash(`cat ${LOCAL_REL}`).block, false);
  const write = { tool_name: "Write", tool_input: { file_path: join(root, CI_REL), content: "" } };
  assert.equal(decide({ ...write, cwd: root }).block, true);
});

test("what is kept and shown holds names only", () => {
  const root = makeTempDir("build-secrets-scan-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("src/a.ts", `const k = "${VALUE}";`);
  put("src/.env.local", "X=1");
  put("google-services.json", "{}");
  const env = { env: { OPENAI_API_KEY: VALUE }, scrub: new Set(["OPENAI_API_KEY"]) };
  const found = scanSource(root, knownSecrets(root, { env }));
  assert.deepEqual(found.map((f) => `${f.file}: ${f.name}`).sort(), [
    "src/.env.local: the file .env.local",
    "src/a.ts: OPENAI_API_KEY",
  ]);
  const check = secretCheck({ root, platform: "web", env: {}, warn() {} });
  const stop = check.before(found);
  type(root, stop);
  assert.doesNotMatch(stop + readFileSync(join(root, LOCAL_REL), "utf8"), new RegExp(VALUE));
});

test("a bundler's hash does not make a finding new", () => {
  assert.equal(stableName("assets\\index-9fK2ab3c.js"), "assets/index-*.js");
  assert.equal(stableName("src/main.ts"), "src/main.ts");
});
