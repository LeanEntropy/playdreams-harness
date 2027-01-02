// The user lets one build out without a check by typing one line, the way an upload is approved.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { SCOPE_STATE } from "../paths.mjs";
import {
  readRecords,
  recordHumanAck,
  recordLaunchSmoke,
  recordManifestGate,
  recordPackageAudit,
  recordPlaceholderGate,
  sha256File,
  verifyForUpload,
} from "../release-verify-record.mjs";
import { EXPORT_SMOKE } from "./build-verify-store.mjs";
import { recordPrompt } from "./owner-prompts.mjs";
import { approvalPhrase, mintApproval } from "./release-approval.mjs";
import { approveCommand } from "./release-terminal.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const DAY = 24 * 60 * 60 * 1000;

/** A build with every check, on the closed track, but without the ones in `without`. */
function build({ without = [] } = {}) {
  const root = makeTempDir("pd-exception-");
  const file = (name) => {
    const path = join(root, name);
    writeFileSync(path, name);
    return path;
  };
  const aab = file("game.aab");
  const artifactHash = sha256File(aab);
  const shot = file("shot.png");
  const shown = { screenshotPath: shot, screenshotHash: sha256File(shot) };
  const opts = { root };
  const base = { artifactHash, ok: true };
  recordManifestGate(
    {
      ...{ ...base, projectChecked: 2, checked: 9, manifestDigest: "sha256:m" },
      ...{ packageName: "com.example.game", versionCode: 7, platform: "android" },
      artifactKind: "aab",
    },
    opts,
  );
  recordPackageAudit({ ...base, projectChecked: 2, checked: 12, missing: [] }, opts);
  recordPlaceholderGate({ ...base, binding: "artifact", evaluatedTrack: "production" }, opts);
  if (!without.includes("launchSmoke"))
    recordLaunchSmoke({ ...base, blankFrameCheck: "pass", framesWalked: ["boot"], ...shown }, opts);
  if (!without.includes("tier3"))
    recordHumanAck({ ...base, who: "me", ts: "2026-07-23T00:00:00.000Z", ...shown }, opts);
  const verify = (over = {}) =>
    verifyForUpload({ artifactPath: aab, store: "play", track: "closed", root, ...over });
  return { root, verify };
}

const lineOf = (r) => {
  const id = /approve --manifest (rel_[0-9a-f]{24})`/.exec(r.reason)?.[1];
  return id && approvalPhrase(id);
};
function types(root, prompt, { record = true } = {}) {
  const payload = { hook_event_name: "UserPromptSubmit", prompt };
  if (record) recordPrompt(root, payload);
  return mintApproval(root, payload);
}

test("the refusal shows the command; confirmed by the user, the build may go to that track only", () => {
  const { root, verify } = build({ without: ["launchSmoke"] });
  const refused = verify();
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /Only the user can let this build go to closed without launchSmoke/);
  assert.equal(lineOf(verify()), lineOf(refused), "the same line every time");

  const said = types(root, lineOf(refused));
  assert.match(said.message, /com\.example\.game may go to closed without launchSmoke/);
  const allowed = verify();
  assert.equal(allowed.ok, true, allowed.reason);
  const { override } = readRecords(root).at(-1);
  assert.deepEqual(override.requirements, ["launchSmoke"], "the build's record says so");
  assert.ok(override.approvedBy && override.expiresAt);

  const other = verify({ track: "open" });
  assert.equal(other.ok, false);
  assert.notEqual(lineOf(other), lineOf(refused));
  assert.equal(verify({ now: () => new Date(Date.now() + 2 * DAY) }).ok, false, "a day later");
});

test("the user confirms it in their own terminal, never in the chat", async () => {
  const { root, verify } = build({ without: ["launchSmoke"] });
  const refused = verify();
  assert.doesNotMatch(refused.reason, /in the chat/);
  const manifest = /approve --manifest (rel_[0-9a-f]{24})`/.exec(refused.reason)[1];

  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = Object.assign(new PassThrough(), { isTTY: true });
  const confirm = (env) =>
    approveCommand({ args: { manifest }, releaseRoot: root, input, output, env });
  assert.equal((await confirm({ CODEX_THREAD_ID: "x" })).result.status, "own_terminal_required");
  assert.equal(verify().ok, false);
  input.write(`${approvalPhrase(manifest)}\n`);
  assert.equal((await confirm({})).result.status, "approved");
  const shown = String(output.read());
  assert.match(shown, /WITHOUT these checks, for 24 hours: launchSmoke/);
  assert.doesNotMatch(shown, /approves ONE upload/);
  assert.equal(verify().ok, true);
  assert.match(readRecords(root).at(-1).override.reason, /^typed in their own terminal/);
  assert.equal(verify({ track: "open" }).ok, false);
});

test("an approval that nobody typed does not count", () => {
  const { root, verify } = build({ without: ["launchSmoke"] });
  types(root, lineOf(verify()), { record: false });
  assert.equal(verify().ok, false);
});

test("no line when an exception can't help: another check has to be made first", () => {
  const { verify } = build({ without: ["launchSmoke", "tier3"] });
  const r = verify();
  assert.equal(r.ok, false);
  assert.equal(lineOf(r), undefined);
});

test("a second missing check asks for both, so the first yes is not lost", () => {
  const { root, verify } = build({ without: ["launchSmoke"] });
  types(root, lineOf(verify()));
  assert.equal(verify().ok, true);
  mkdirSync(join(root, ".playdreams/var/state"), { recursive: true });
  writeFileSync(join(root, SCOPE_STATE), JSON.stringify({ targets: ["android"] }));
  const rows = [{ target: "android", status: "unverifiable", reason: "no templates" }];
  writeFileSync(join(root, EXPORT_SMOKE), JSON.stringify({ status: "unverifiable", rows }));
  const again = verify();
  assert.equal(again.ok, false);
  assert.match(again.reason, /without exportSmoke, launchSmoke/);
  types(root, lineOf(again));
  assert.equal(verify().ok, true);
});
