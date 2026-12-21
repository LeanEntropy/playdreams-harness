import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs, buildOpts } from "./cli.mjs";

test("parseArgs splits positionals (command, name) from value/boolean flags", () => {
  const r = parseArgs(["run-tool", "ping", "--path", "/proj", "--raw"]);
  assert.equal(r.command, "run-tool");
  assert.equal(r.name, "ping");
  assert.equal(r.flags.path, "/proj");
  assert.equal(r.flags.raw, true);
});

test("parseArgs supports --flag=value form", () => {
  const r = parseArgs(["version", "--timeout=5000"]);
  assert.equal(r.flags.timeout, "5000");
});

test("parseArgs supports --input-file", () => {
  const r = parseArgs(["batch", "ops.json", "--input-file", "in.json"]);
  assert.equal(r.flags["input-file"], "in.json");
  assert.equal(r.name, "ops.json");
});

test("buildOpts maps --path/--url/--token/--timeout onto the opts object used by client.call", () => {
  const opts = buildOpts({ path: "/proj", url: "http://x", token: "tok", timeout: "1000" });
  assert.deepEqual(opts, { unityProjectPath: "/proj", url: "http://x", token: "tok", timeoutMs: 1000 });
});

test("buildOpts omits keys for flags that were not passed", () => {
  assert.deepEqual(buildOpts({}), {});
});
