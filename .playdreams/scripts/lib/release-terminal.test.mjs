// An upload approved in the person's own terminal: once, for one exact file, store and track. Never
// from inside an agent. No store and no network: the gate is what every uploader asks.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { HARNESS_ROOT } from "../paths.mjs";
import { spawnSync } from "./env-child.mjs";
import { approvalPhrase, readApprovalRows } from "./release-approval.mjs";
import { authorizeUpload } from "./release-commands.mjs";
import { recordOutcome, releaseGate } from "./release-gate.mjs";
import { buildManifest, writeManifest } from "./release-manifest.mjs";
import { approveCommand } from "./release-terminal.mjs";
import { makeTempDir, spawnEnvForTests } from "./test-tmp.mjs";

const FIELDS = {
  store: "play",
  app: "com.example.game",
  track: "internal",
  operation: "lane:publish_listing",
  binarySha256: "a".repeat(64),
};
function project() {
  const root = makeTempDir("release-terminal-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams/config.json"), "{}");
  const manifest = buildManifest(FIELDS);
  writeManifest(root, manifest);
  return { root, manifest };
}
/** `approve --manifest <id>` in a terminal where the person types `line`. */
async function approve({ root, manifest }, { line = approvalPhrase(manifest.id), env = {} } = {}) {
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  input.write(`${line}\n`);
  const args = { manifest: manifest.id };
  const r = await approveCommand({ args, releaseRoot: root, input, output, env });
  return { ...r, shown: String(output.read() ?? "") };
}
// As a lane without a file asks: writes, gates and spends, and makes no copy.
const send = (root, manifest) =>
  authorizeUpload({ releaseRoot: root, manifest, cmd: "lane-approval" });

test("approved in the terminal, it goes through once and not twice", async () => {
  const p = project();
  const asked = send(p.root, p.manifest);
  assert.equal(asked.result.status, "approval_required");
  assert.match(asked.result.next, new RegExp(`approve --manifest ${p.manifest.id}`));

  const said = await approve(p);
  assert.equal(said.code, 0, JSON.stringify(said.result));
  assert.equal(said.result.status, "approved");
  assert.match(said.shown, /play com\.example\.game track internal/, "says what is approved");
  assert.equal((await approve(p)).result.status, "approved", "asked again: nothing new");
  assert.equal(readApprovalRows(p.root).filter((r) => r.kind === "minted").length, 1);

  const sent = send(p.root, p.manifest);
  assert.equal(sent.ok, true, JSON.stringify(sent.result));
  recordOutcome(p.root, sent.approval, 0);
  assert.equal(send(p.root, p.manifest).ok, false);
  const again = await approve(p);
  assert.equal(again.result.status, "already_landed");
  assert.equal(again.shown, "", "nothing is asked for an upload that is done");
});

test("another file, track or store needs its own approval", async () => {
  const p = project();
  await approve(p);
  for (const other of [
    { binarySha256: "b".repeat(64) },
    { track: "production" },
    { store: "apple", track: "app-store" },
  ])
    assert.equal(
      send(p.root, buildManifest({ ...FIELDS, ...other })).result.status,
      "approval_required",
      JSON.stringify(other),
    );
});

test("inside an agent's session nothing is asked and nothing is approved", async () => {
  for (const env of [{ CODEX_THREAD_ID: "made-up" }, { CLAUDECODE: "1" }]) {
    const p = project();
    const r = await approve(p, { env });
    assert.equal(r.code, 1);
    assert.equal(r.result.status, "own_terminal_required");
    assert.equal(r.shown, "");
    assert.equal(readApprovalRows(p.root).length, 0);
  }
});

test("another line, or only Enter, approves nothing", async () => {
  for (const line of ["", "yes", `approve release rel_${"0".repeat(24)}`]) {
    const p = project();
    assert.equal((await approve(p, { line })).result.status, "not_approved");
    assert.equal(readApprovalRows(p.root).length, 0);
  }
});

test("an unknown id is named, and nothing is asked", async () => {
  const { root } = project();
  const r = await approve({ root, manifest: { id: `rel_${"0".repeat(24)}` } });
  assert.equal(r.result.status, "no_manifest");
});

test("the refusal names the person's own terminal, never the chat", () => {
  const p = project();
  const { next } = releaseGate(p.root, p.manifest.id);
  assert.match(next, /own terminal/);
  assert.doesNotMatch(next, /in the chat/);
});

test("the command itself: without a terminal it answers with the way on", () => {
  const p = project();
  const script = join(HARNESS_ROOT, ".playdreams/scripts/store-deploy.mjs");
  const args = [script, "approve", "--manifest", p.manifest.id, "--project", p.root];
  const env = spawnEnvForTests();
  const r = spawnSync(process.execPath, args, { cwd: p.root, env, encoding: "utf8" });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(JSON.parse(r.stdout).status, "own_terminal_required", r.stdout);
  assert.equal(readApprovalRows(p.root).length, 0);
});
