import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import { test } from "node:test";
import {
  API_TIMEOUT_MS,
  checkArtifact,
  checkChannel,
  checkToken,
  explainSlackError,
  fetchBounded,
  MAX_FILE_BYTES,
  slackApi,
  uploadTimeoutMs,
} from "./lib/slack-api.mjs";
import { readState } from "./lib/slack-retention.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { deliver, main, parseArgs } from "./slack-deliver.mjs";

// A Slack workspace is not available to a test, so the whole flow is exercised through an injected
// fetch. What is worth asserting is exactly what cost time in the field: the three-step order, the
// error TRANSLATIONS (Slack's own strings describe a setup mistake in words that read like a code
// bug), the per-channel retention record, the rule that a failed prune never fails a delivery — and
// that no call in the flow can hang forever.

const ok = (json) => ({ ok: true, json: async () => json });

function fakeSlack({ failComplete = false, failDelete = null, uploadOk = true } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, body: opts?.body, signal: opts?.signal });
    if (url.endsWith("files.getUploadURLExternal"))
      return ok({ ok: true, upload_url: "https://files.slack/upload/abc", file_id: "F_NEW" });
    if (url.startsWith("https://files.slack/"))
      return uploadOk
        ? { ok: true, status: 200 }
        : { ok: false, status: 413, statusText: "Too Large" };
    if (url.endsWith("files.completeUploadExternal"))
      return failComplete
        ? ok({ ok: false, error: "not_in_channel" })
        : ok({ ok: true, files: [{ id: "F_NEW", permalink: "https://slack/files/F_NEW" }] });
    if (url.endsWith("files.delete"))
      return failDelete ? ok({ ok: false, error: failDelete }) : ok({ ok: true });
    throw new Error(`unexpected call: ${url}`);
  };
  return { fetchImpl, calls };
}

function artifactDir(bytes = "build-bytes") {
  const dir = makeTempDir("slack-deliver-");
  const file = nodePath.join(dir, "app-debug.apk");
  writeFileSync(file, bytes);
  return { dir, file, statePath: nodePath.join(dir, "state.json") };
}

/** Runs `fn` with console captured, so a CLI test asserts on output instead of printing it. */
async function capturing(fn) {
  const real = { log: console.log, error: console.error };
  let out = "";
  let err = "";
  console.log = (...a) => {
    out += `${a.join(" ")}\n`;
  };
  console.error = (...a) => {
    err += `${a.join(" ")}\n`;
  };
  try {
    const value = await fn();
    return { value, out, err };
  } finally {
    console.log = real.log;
    console.error = real.error;
  }
}

/**
 * A fetch that answers only by being aborted — the black-holed connection this bounds against.
 * The interval is not decoration: `AbortSignal.timeout`'s own timer is unref'd, so with nothing
 * else pending the event loop would drain and the test runner would cancel the wait before the
 * abort ever fired.
 */
const hangingFetch = (_url, opts) =>
  new Promise((_resolve, reject) => {
    const keepAlive = setInterval(() => {}, 100);
    opts.signal.addEventListener("abort", () => {
      clearInterval(keepAlive);
      reject(opts.signal.reason);
    });
  });

test("the upload is three steps, in order, and the bytes go to the reserved URL", async () => {
  const { file, statePath } = artifactDir();
  const { fetchImpl, calls } = fakeSlack();
  const res = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", statePath },
    { fetch: fetchImpl },
  );
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      "https://slack.com/api/files.getUploadURLExternal",
      "https://files.slack/upload/abc",
      "https://slack.com/api/files.completeUploadExternal",
    ],
  );
  assert.equal(res.permalink, "https://slack/files/F_NEW");
  // The channel is attached at COMPLETE time, and as an id — a name never reaches the API.
  assert.match(calls[2].body, /"channel_id":"C123ABC"/);
});

test("a failed byte upload fails the delivery and never completes the upload", async () => {
  const { file, statePath } = artifactDir();
  const { fetchImpl, calls } = fakeSlack({ uploadOk: false });
  await assert.rejects(
    deliver({ file, channel: "C123ABC", token: "xoxb-t", statePath }, { fetch: fetchImpl }),
    /byte upload failed: HTTP 413/,
  );
  assert.equal(calls.length, 2);
  assert.equal(existsSync(statePath), false); // nothing was delivered, so nothing is recorded
});

test("not_in_channel surfaces the /invite fix, not just the Slack string", async () => {
  const { file, statePath } = artifactDir();
  const { fetchImpl } = fakeSlack({ failComplete: true });
  await assert.rejects(
    deliver({ file, channel: "C123ABC", token: "xoxb-t", statePath }, { fetch: fetchImpl }),
    /not_in_channel[\s\S]*\/invite @YourBot/,
  );
});

// ── nothing hangs ────────────────────────────────────────────────────────────

test("every call in the flow carries an abort signal — none of them is unbounded", async () => {
  const { file, statePath } = artifactDir();
  const { fetchImpl, calls } = fakeSlack();
  await deliver({ file, channel: "C123ABC", token: "xoxb-t", statePath }, { fetch: fetchImpl });
  assert.equal(calls.length, 3);
  for (const c of calls) assert.ok(c.signal instanceof AbortSignal, `${c.url} went out unbounded`);
});

test("a call that never answers reports a TIMEOUT, not a bare AbortError", async () => {
  await assert.rejects(
    fetchBounded(
      hangingFetch,
      "https://files.slack/upload/abc",
      {},
      {
        timeoutMs: 1000,
        label: "byte upload",
      },
    ),
    /^Error: slack byte upload timed out after 1s$/,
  );
  await assert.rejects(
    slackApi("files.delete", { token: "xoxb-t" }, { fetch: hangingFetch, timeoutMs: 1000 }),
    /slack files\.delete timed out after 1s/,
  );
});

test("the byte upload's bound is derived from the size, with a floor for small artifacts", () => {
  assert.equal(API_TIMEOUT_MS, 30_000);
  assert.equal(uploadTimeoutMs(1024), 120_000, "a tiny file still gets the two-minute floor");
  // 300 MB at the 50 kB/s stall threshold is far more than the floor, so a big build is never
  // aborted merely for being big.
  assert.ok(uploadTimeoutMs(300 * 1024 * 1024) > 120_000);
  assert.equal(uploadTimeoutMs(300 * 1024 * 1024), Math.round((300 * 1024 * 1024) / 50));
});

// ── retention ────────────────────────────────────────────────────────────────

test("retention deletes the previous artifact for THAT channel only", async () => {
  const { file, statePath } = artifactDir();
  writeFileSync(
    statePath,
    JSON.stringify({
      C123ABC: { file_id: "F_OLD", name: "old.apk" },
      C999XYZ: { file_id: "F_OTHER", name: "other.apk" },
    }),
  );
  const { fetchImpl, calls } = fakeSlack();
  const res = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", statePath },
    { fetch: fetchImpl },
  );
  const del = calls.find((c) => c.url.endsWith("files.delete"));
  assert.match(del.body, /"file":"F_OLD"/);
  assert.equal(res.pruned.ok, true);
  const state = readState(statePath);
  assert.equal(state.C123ABC.file_id, "F_NEW");
  assert.equal(state.C999XYZ.file_id, "F_OTHER", "another channel's record must be untouched");
});

test("--keep preserves the previous artifact", async () => {
  const { file, statePath } = artifactDir();
  writeFileSync(statePath, JSON.stringify({ C123ABC: { file_id: "F_OLD", name: "old.apk" } }));
  const { fetchImpl, calls } = fakeSlack();
  const res = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", keep: true, statePath },
    { fetch: fetchImpl },
  );
  assert.equal(res.pruned, null);
  assert.equal(
    calls.some((c) => c.url.endsWith("files.delete")),
    false,
  );
  assert.equal(readState(statePath).C123ABC.file_id, "F_NEW", "the new file is still recorded");
});

test("a failed prune never fails a delivery that already succeeded", async () => {
  const { file, statePath } = artifactDir();
  writeFileSync(statePath, JSON.stringify({ C123ABC: { file_id: "F_OLD", name: "old.apk" } }));
  const { fetchImpl } = fakeSlack({ failDelete: "file_not_found" });
  const res = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", statePath },
    { fetch: fetchImpl },
  );
  assert.equal(res.ok, true);
  assert.equal(res.pruned.ok, false);
  assert.equal(res.pruned.reason, "file_not_found");
});

test("a file whose deletion failed is kept as an orphan and deleted on the next run", async () => {
  const { file, statePath } = artifactDir();
  writeFileSync(statePath, JSON.stringify({ C123ABC: { file_id: "F_OLD", name: "old.apk" } }));

  // Run 1: the prune fails. The old id must NOT be lost when the record is overwritten — those
  // bytes would then sit in the workspace allowance forever with nothing left pointing at them.
  const first = fakeSlack({ failDelete: "ratelimited" });
  const one = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", statePath },
    { fetch: first.fetchImpl },
  );
  assert.equal(one.orphansPending, 1);
  assert.deepEqual(readState(statePath).C123ABC, {
    file_id: "F_NEW",
    name: "app-debug.apk",
    deliveredAt: readState(statePath).C123ABC.deliveredAt,
    orphans: [{ file_id: "F_OLD", name: "old.apk" }],
  });

  // Run 2: the delete succeeds, so the orphan is retried and cleared.
  const second = fakeSlack();
  const two = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", statePath },
    { fetch: second.fetchImpl },
  );
  assert.match(
    second.calls.find((c) => c.url.endsWith("files.delete")).body,
    /"file":"F_OLD"/,
    "the orphan is the file retried, not the one just delivered",
  );
  assert.equal(two.orphansPending, 0);
  assert.equal(readState(statePath).C123ABC.orphans, undefined);
});

test("a corrupt retention record costs a prune, not the delivery", async () => {
  const { file, statePath } = artifactDir();
  writeFileSync(statePath, "{ not json");
  const { fetchImpl } = fakeSlack();
  const res = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", statePath },
    { fetch: fetchImpl },
  );
  assert.equal(res.ok, true);
  assert.equal(readState(statePath).C123ABC.file_id, "F_NEW");
});

test("the artifact is any file, not an APK — and its own name and size are used", async () => {
  const dir = makeTempDir("slack-deliver-any-");
  const statePath = nodePath.join(dir, "state.json");
  for (const name of ["build.aab", "app.ipa", "screens.zip", "board.png", "logcat.txt"]) {
    const file = nodePath.join(dir, name);
    writeFileSync(file, "x".repeat(2048));
    const { fetchImpl, calls } = fakeSlack();
    const res = await deliver(
      { file, channel: "C123ABC", token: "xoxb-t", statePath },
      { fetch: fetchImpl },
    );
    assert.equal(res.name, name);
    assert.match(calls[0].body, new RegExp(`filename=${name.replace(".", "\\.")}`));
    assert.match(calls[0].body, /length=2048/);
  }
});

test("the declared length is the buffer that is actually sent, read once", async () => {
  const { file, statePath } = artifactDir("x".repeat(4096));
  const { fetchImpl, calls } = fakeSlack();
  let reads = 0;
  const res = await deliver(
    { file, channel: "C123ABC", token: "xoxb-t", statePath },
    {
      fetch: fetchImpl,
      readFile: (p) => {
        reads++;
        return readFileSync(p);
      },
    },
  );
  assert.equal(reads, 1, "one read: a second one could disagree with the length already reserved");
  assert.equal(res.size, 4096);
  assert.match(calls[0].body, /length=4096/);
  assert.equal(calls[1].body.length, 4096, "the reserved length is the body's own length");
});

// ── pre-flight refusals ──────────────────────────────────────────────────────

test("checkArtifact rejects what Slack would reject slowly", () => {
  const { dir, file } = artifactDir();
  assert.equal(checkArtifact(file).ok, true);
  assert.match(checkArtifact(nodePath.join(dir, "nope.apk")).reason, /no such file/);
  assert.match(checkArtifact(dir).reason, /is a directory/);
  const empty = nodePath.join(dir, "empty.apk");
  writeFileSync(empty, "");
  assert.match(checkArtifact(empty).reason, /empty/);
  const huge = checkArtifact(file, {
    statSyncImpl: () => ({ size: MAX_FILE_BYTES + 1, isDirectory: () => false }),
  });
  assert.match(huge.reason, /per-file limit/);
});

test("the size cap is re-applied to the bytes actually read, not only to the stat", async () => {
  const { file, statePath } = artifactDir();
  await assert.rejects(
    deliver(
      { file, channel: "C123ABC", token: "xoxb-t", statePath },
      // A length-carrying stand-in, not a real gigabyte: `deliver` only ever reads `.length` before
      // it refuses, and allocating the buffer would cost the test a second and a gigabyte.
      { fetch: fakeSlack().fetchImpl, readFile: () => ({ length: MAX_FILE_BYTES + 1 }) },
    ),
    /per-file limit/,
  );
});

test("a channel NAME is refused before the upload, and says why the scope is missing", () => {
  const named = checkChannel("#builds");
  assert.equal(named.ok, false);
  assert.match(named.reason, /must be an ID/);
  assert.match(named.reason, /channels:read/);
  assert.equal(checkChannel("C0BU403AJNB").ok, true);
  assert.equal(checkChannel("").ok, false);
  assert.match(checkChannel("builds").reason, /does not look like a Slack channel ID/);
});

test("a user token is refused as a bot token", () => {
  assert.match(checkToken("xoxp-1234").reason, /BOT token/);
  assert.match(checkToken("").reason, /SLACK_BOT_TOKEN is not set/);
  assert.equal(checkToken("xoxb-1234").ok, true);
});

test("every translated Slack error names an action, and an unknown one still reports", () => {
  for (const e of ["not_in_channel", "channel_not_found", "invalid_auth", "missing_scope"]) {
    const msg = explainSlackError(e, "files.completeUploadExternal");
    assert.ok(msg.includes(e), "the raw Slack error stays quotable");
    assert.ok(msg.split("\n").length > 1, `${e} must carry a fix line`);
  }
  assert.match(
    explainSlackError("some_new_error", "files.delete"),
    /slack files\.delete failed: some_new_error/,
  );
});

test("slackApi sends the token as a bearer header and never in the body", async () => {
  let seen;
  await slackApi(
    "files.delete",
    { token: "xoxb-secret", body: { file: "F1" } },
    {
      fetch: async (_url, opts) => {
        seen = opts;
        return ok({ ok: true });
      },
    },
  );
  assert.equal(seen.headers.Authorization, "Bearer xoxb-secret");
  assert.equal(seen.body.includes("xoxb-secret"), false);
});

// ── argv ─────────────────────────────────────────────────────────────────────

test("parseArgs takes one file plus the documented flags", () => {
  const a = parseArgs([
    "build.apk",
    "--channel",
    "C1",
    "--title",
    "t",
    "--comment",
    "c",
    "--keep",
    "--json",
  ]);
  assert.deepEqual(a, {
    file: "build.apk",
    channel: "C1",
    title: "t",
    comment: "c",
    keep: true,
    json: true,
    help: false,
  });
  assert.equal(parseArgs(["--help"]).help, true);
  assert.equal(parseArgs(["f", "--nope"]).unknown, "--nope");
});

test("a flag's value is never another flag — `--channel --json` names the real mistake", async () => {
  const a = parseArgs(["f.apk", "--channel", "--json"]);
  assert.equal(a.missingValue, "--channel");
  assert.equal(a.channel, undefined);
  assert.equal(a.json, true, "the flag it tried to swallow is still parsed as a flag");
  const { value, err } = await capturing(() => main(["f.apk", "--channel", "--json"], {}));
  assert.equal(value, 1);
  assert.match(err, /missing value for --channel/);
});

test("a second artifact is a usage error, not a silently ignored path", async () => {
  assert.equal(parseArgs(["a.apk", "b.apk"]).extra, "b.apk");
  const { value, err } = await capturing(() => main(["a.apk", "b.apk"], {}));
  assert.equal(value, 1);
  assert.match(err, /one file per run/);
  assert.match(err, /b\.apk/);
});

test("no file at all is a usage error on stderr, not a success message on stdout", async () => {
  const { value, out, err } = await capturing(() => main([], {}));
  assert.equal(value, 1);
  assert.equal(out, "");
  assert.match(err, /deliver a build artifact to a Slack channel/);
  const help = await capturing(() => main(["--help"], {}));
  assert.equal(help.value, 0, "--help is not an error");
  assert.match(help.out, /deliver a build artifact to a Slack channel/);
});

test("main() delivers end to end and never puts the token on stdout or stderr", async () => {
  const { dir, file, statePath } = artifactDir();
  const { fetchImpl, calls } = fakeSlack();
  const { value, out, err } = await capturing(() =>
    main([file, "--channel", "C123ABC"], {
      root: dir,
      statePath,
      fetch: fetchImpl,
      env: { SLACK_BOT_TOKEN: "xoxb-super-secret-token" },
    }),
  );
  assert.equal(value, 0, `main exited ${value}: ${err}`);
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      "https://slack.com/api/files.getUploadURLExternal",
      "https://files.slack/upload/abc",
      "https://slack.com/api/files.completeUploadExternal",
    ],
  );
  assert.match(out, /delivered: https:\/\/slack\/files\/F_NEW/);
  assert.equal(out.includes("xoxb-super-secret-token"), false);
  assert.equal(err.includes("xoxb-super-secret-token"), false);
  assert.equal(readState(statePath).C123ABC.file_id, "F_NEW");
});

test("the token never reaches disk in the retention record", async () => {
  const { file, statePath } = artifactDir();
  const { fetchImpl } = fakeSlack();
  await deliver(
    { file, channel: "C123ABC", token: "xoxb-secret", statePath },
    { fetch: fetchImpl },
  );
  assert.equal(readFileSync(statePath, "utf8").includes("xoxb-secret"), false);
});
