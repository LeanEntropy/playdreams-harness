// The Keys page at the model's boundary: studio_settings_get reports presence (and a value only
// for a registered non-secret key) with no canary, studio_settings_set refuses every env key, no
// tool module imports the env editor, the chat stores secret-shaped text redacted only, and the
// read gates cover the route and a declared publisher file whatever its name. Fake canaries only.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide as secretReads } from "../../hooks/block-secret-reads.mjs";
import { decide as studioGate } from "../../hooks/studio-secret-gate.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { invoke } from "./action-registry.mjs";
import { ENV_ROUTE } from "./approvals.mjs";
import { chatPost } from "./chat-routes.mjs";

const CANARY = "pdcanary_boundary_5e0b";
const SK = "sk-boundaryCanary0123456789abcd";

function home(envText) {
  const root = makeTempDir("env-boundary-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), "{}\n");
  writeFileSync(join(root, ".env"), envText);
  return root;
}
const deps = (root) => ({ studio: { repoRoot: root, cfg: {} }, env: {}, envSnapshot: {} });

test("studio_settings_get carries set / unset only: no value, layer, class or path", async () => {
  const root = home(`FIGMA_PAT=${CANARY}\nMY_TOKEN=${SK}\nGODOT_BIN=C:/${CANARY}/g.exe\n`);
  const r = await invoke("studio_settings_get", {}, { via: "mcp" }, { deps: deps(root) });
  const text = JSON.stringify(r);
  assert.ok(!text.includes(CANARY) && !text.includes(SK), "no value in the tool result");
  const env = Object.fromEntries(r.env.map((e) => [e.key, e]));
  for (const e of r.env) assert.deepEqual(Object.keys(e).sort(), ["group", "key", "set"], e.key);
  assert.equal(env.GODOT_BIN.group, "engine");
  assert.equal(typeof r.envMissing, "object", "missing names per group ride beside the list");
  for (const names of Object.values(r.envMissing))
    assert.ok(names.every((n) => env[n]?.set === false));
  assert.equal(env.FIGMA_PAT.set, true);
  assert.equal(env.MY_TOKEN.set, true);
  assert.equal(env.GODOT_BIN.set, true, "a shown path key reports set, never its path");
  assert.equal(env.OPENAI_API_KEY.set, false);
});

test("studio_settings_set refuses every env key, secret or not", async () => {
  const root = home("");
  for (const key of ["GODOT_BIN", "FIGMA_PAT", "MY_TOKEN", "env.GODOT_BIN"]) {
    const r = await invoke(
      "studio_settings_set",
      { changes: [{ key, value: "C:/x" }] },
      { via: "mcp" },
      { deps: deps(root) },
    ).catch((e) => ({ code: e.code, message: e.message }));
    assert.equal(r.code, "OWNER_ONLY_ENV", key);
    assert.match(r.message, /Keys page/, key);
    assert.doesNotMatch(r.message, new RegExp(["Settings", "Keys"].join(" > ")), key);
  }
  assert.equal(readFileSync(join(root, ".env"), "utf8"), "");
});

test("no tool module imports the env editor or the Keys route", () => {
  const dir = new URL("./", import.meta.url);
  const tools = readdirSync(dir).filter(
    (f) =>
      /^(actions-|.*-tools\.mjs$|action-registry|local-actions|chat-routes|studio-ui-actions)/.test(
        f,
      ) && !f.includes(".test."),
  );
  assert.ok(tools.length > 5);
  for (const f of tools) {
    const src = readFileSync(new URL(f, dir), "utf8");
    assert.doesNotMatch(
      src,
      /env-file-edit|env-file-commit|env-settings-routes|env-display|env-path-detect|\bENV_ROUTE\b/,
      f,
    );
  }
});

test("the chat refuses secret-shaped text once, then stores it redacted", () => {
  const stored = [];
  const sink = {
    accept: (m) => {
      stored.push(m);
      return { chatId: "c1" };
    },
  };
  const text = `here is my key ${SK} and ${CANARY}=x`;
  assert.throws(
    () => chatPost({ tabId: "t1", text }, sink),
    (e) => e.code === "SECRET_SHAPE" && !e.message.includes(SK),
  );
  assert.equal(stored.length, 0, "nothing stored on the first send");
  const r = chatPost({ tabId: "t1", text, secretOk: true }, sink);
  assert.equal(r.redacted, true);
  assert.ok(!stored[0].text.includes(SK), "the store holds the redacted text");
  assert.deepEqual(chatPost({ tabId: "t1", text: "make the sky bluer" }, sink), { chatId: "c1" });
  assert.equal(stored[1].text, "make the sky bluer");
});

test("studio-secret-gate blocks a session calling the Keys route", () => {
  const cwd = makeTempDir("env-gate-");
  const url = `http://127.0.0.1:5000${ENV_ROUTE}`;
  for (const p of [
    { tool_name: "Bash", tool_input: { command: `curl -X POST ${url} -d '{}'` } },
    { tool_name: "PowerShell", tool_input: { command: `Invoke-WebRequest ${url}` } },
    { tool_name: "WebFetch", tool_input: { url, prompt: "x" } },
  ])
    assert.equal(studioGate({ ...p, cwd }).block, true, p.tool_name);
});

test("block-secret-reads protects a declared publisher file named publisher.cfg", () => {
  const cwd = makeTempDir("env-pubguard-");
  const dir = makeTempDir("env-pubguard-dir-");
  const pub = join(dir, "publisher.cfg");
  writeFileSync(pub, "OPENAI_API_KEY=x\n");
  writeFileSync(join(cwd, ".env"), `PUBLISHER_ENV_FILE="${pub}"\n`);
  const p = (tool_name, tool_input) => secretReads({ tool_name, tool_input, cwd }).block;
  assert.equal(p("Read", { file_path: pub }), true);
  assert.equal(p("Bash", { command: `cat ${pub.replaceAll("\\", "/")}` }), true);
  assert.equal(p("Grep", { pattern: "x", path: pub }), true);
  assert.equal(p("Read", { file_path: join(dir, "notes.cfg") }), false, "only the declared file");
});
