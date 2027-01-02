#!/usr/bin/env node
// Deliver a build artifact (or any file) to a Slack channel, so a human can install it on a real
// device. Artifact-agnostic: .apk, .aab, .ipa, a zip, a screenshot, a log — anything on disk.
//   node .playdreams/scripts/slack-deliver.mjs <file> [--channel C…] [--title …] [--comment …]
//                                              [--keep] [--json] [--help]
//
// WHY THIS EXISTS — do not delete it as "redundant with the file host".
// Getting a build onto a physical test device is its own problem, separate from producing one. The
// harness's other route is a self-hosted file host, and it serves builds CORRECTLY: verified
// Content-Length, `Content-Type: application/vnd.android.package-archive`, and a
// `Content-Disposition: attachment`. Chrome on Android still would not FINALISE the download —
// it reached 153.60 MB / 153.60 MB, sat on "Downloading…" behind a pause button, and the file never
// appeared in the Downloads app. Ruled out BY TEST, not by argument: size (identical failure at
// 307 MB and at 147 MB), VPN (disabled, same result), and the server (headers and byte count
// verified). Slack's own downloader completes on the same device, same network, same file. So this
// is not a nicer wrapper around the same transport — it is a DIFFERENT client on the device, and
// that is the whole point.
//
// Slack's upload is three steps, not one (`files.upload` is retired): reserve an upload URL, POST
// the bytes to it, then complete the upload and attach it to a channel by ID.
//
// Config comes from the project `.env` (never committed, never echoed): SLACK_BOT_TOKEN and
// SLACK_DELIVERY_CHANNEL. Bot scopes: `files:write` and `chat:write`. The bot must be INVITED to
// the channel (`/invite @YourBot`) — otherwise Slack answers `not_in_channel` and, in the shapes
// where it does not, the file lands somewhere nobody can see. Setup walkthrough + app manifest:
// .playdreams/agent-extensions/_slack-delivery.md
//
// RETENTION: a free Slack workspace has a 5 GB total allowance and a debug build is 100–300 MB, so
// the previous artifact THIS tool posted to the same channel is deleted after a successful upload.
// `--keep` opts out. The record is per-channel state under .playdreams/var/state/, and a file whose
// deletion FAILED is remembered as an orphan and retried on the next delivery — otherwise the id is
// overwritten and those bytes are unreachable forever.
//
// NOT A GATE, though it uses the contract's EXIT codes: this is a delivery tool, not a check over a
// discovered set — no vacuous pass exists here (there is exactly one artifact, named on the command
// line, and it either reached Slack or it did not). `verdict.mjs` supplies the exit codes so the
// numbers mean the same thing they mean everywhere else in the tree.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { buildLabel } from "./lib/build-verify-store.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import {
  checkArtifact,
  checkChannel,
  checkToken,
  fetchBounded,
  MAX_FILE_BYTES,
  mb,
  slackApi,
  TAG,
  uploadTimeoutMs,
} from "./lib/slack-api.mjs";
import { pruneChannel, readState, writeState } from "./lib/slack-retention.mjs";
import { SLACK_DELIVERY } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

/**
 * Deliver `file` to `channel`. Returns { ok, permalink, fileId, size, pruned, orphansPending }.
 * `deps.fetch` is injectable so the whole flow is testable without a workspace.
 */
export async function deliver(
  { file, channel, token, title, comment, keep = false, statePath, labelFor = null },
  deps = {},
) {
  const _fetch = deps.fetch ?? fetch;
  const readBytes = deps.readFile ?? ((p) => readFileSync(p));
  const name = nodePath.basename(file);

  // Read the bytes ONCE and derive the length from the buffer: a separate stat could disagree with
  // what is actually sent (the file can change between the two), and the reserved upload URL is
  // bound to the length declared here — a mismatch is a failed upload after the whole transfer.
  const bytes = readBytes(file);
  const size = bytes.length;
  if (size === 0) throw new Error(`${file} is empty (0 bytes)`);
  if (size > MAX_FILE_BYTES)
    throw new Error(
      `${file} is ${mb(size)} MB — over Slack's ${mb(MAX_FILE_BYTES)} MB per-file limit`,
    );

  // 1. Reserve an upload URL. This endpoint is form-encoded, not JSON.
  const reserved = await slackApi(
    "files.getUploadURLExternal",
    { token, body: { filename: name, length: String(size) }, form: true },
    { fetch: _fetch },
  );

  // 2. POST the bytes to the signed URL. Not a Slack API call — it answers with text, and a non-2xx
  //    here means the bytes never landed. Sent whole: the URL wants a known length, and a streamed
  //    body would go out chunked. Proven at 146.5 MB; the 1 GB ceiling above bounds the worst case,
  //    and the timeout is derived from the size so a big build is not aborted for being big.
  const put = await fetchBounded(
    _fetch,
    reserved.upload_url,
    { method: "POST", body: bytes },
    { timeoutMs: uploadTimeoutMs(size), label: "byte upload" },
  );
  if (!put.ok)
    throw new Error(`byte upload failed: HTTP ${put.status} ${put.statusText ?? ""}`.trim());

  // 3. Complete the upload and attach it to the channel.
  const done = await slackApi(
    "files.completeUploadExternal",
    {
      token,
      body: {
        files: [{ id: reserved.file_id, title: title || name }],
        channel_id: channel,
        // A build whose build-verify record has failures is labelled DIAGNOSTIC first.
        initial_comment: [labelFor?.(bytes), comment || `\`${name}\` — ${mb(size)} MB`]
          .filter(Boolean)
          .join("\n"),
      },
    },
    { fetch: _fetch },
  );
  const posted = (done.files || [])[0] || {};

  // 4. Prune what this tool previously posted to THIS channel, plus anything a previous prune
  //    failed to delete. The superseded id joins the orphan list BEFORE the attempt, so a failure
  //    cannot lose it the way overwriting the record used to.
  const state = readState(statePath);
  const prev = state[channel] ?? {};
  const orphans = (Array.isArray(prev.orphans) ? prev.orphans : []).filter((o) => o?.file_id);
  if (prev.file_id && prev.file_id !== reserved.file_id)
    orphans.push({ file_id: prev.file_id, name: prev.name });

  let pruned = null;
  let remaining = orphans;
  if (!keep && orphans.length) {
    const res = await pruneChannel({
      orphans,
      currentId: prev.file_id,
      deleteFile: (id) =>
        slackApi("files.delete", { token, body: { file: id } }, { fetch: _fetch }),
    });
    pruned = res.pruned;
    remaining = res.remaining;
  }

  state[channel] = {
    file_id: reserved.file_id,
    name,
    deliveredAt: new Date().toISOString(),
    ...(remaining.length ? { orphans: remaining } : {}),
  };
  writeState(statePath, state);

  return {
    ok: true,
    fileId: reserved.file_id,
    permalink: posted.permalink ?? null,
    name,
    size,
    channel,
    pruned,
    orphansPending: remaining.length,
  };
}

// ── CLI ──────────────────────────────────────────────────────────────────────

export function parseArgs(argv) {
  const out = { keep: false, json: false, help: false };
  // A flag's value is never allowed to be another flag: `--channel --json` used to consume `--json`
  // as the channel and then fail with "does not look like a Slack channel ID", naming the wrong
  // mistake.
  const value = (i, flag) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      out.missingValue = flag;
      return undefined;
    }
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--keep") out.keep = true;
    else if (a === "--json") out.json = true;
    else if (a === "--channel" || a === "--title" || a === "--comment") {
      const v = value(i, a);
      if (v === undefined) continue;
      out[a.slice(2)] = v;
      i++;
    } else if (a.startsWith("--")) out.unknown = a;
    else if (out.file === undefined) out.file = a;
    else out.extra = a;
  }
  return out;
}

export const USAGE = `${TAG} deliver a build artifact to a Slack channel

  node .playdreams/scripts/slack-deliver.mjs <file> [options]

  <file>              any artifact on disk — .apk .aab .ipa .zip .png .txt …
  --channel C…        Slack channel ID (default: SLACK_DELIVERY_CHANNEL from .env)
  --title "…"         file title in Slack (default: the filename)
  --comment "…"       message posted with it (default: name + size)
  --keep              do NOT delete the previous artifact posted to this channel
  --json              machine-readable result on stdout
  --help              this text

  Needs SLACK_BOT_TOKEN (xoxb-…) in the project .env, a bot with files:write +
  chat:write, and the bot INVITED to the channel (/invite @YourBot).
  Setup + app manifest: .playdreams/agent-extensions/_slack-delivery.md`;

export async function main(argv, deps = {}) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(`usage:\n${USAGE}`);
    return EXIT.pass;
  }
  // A usage error is an error: the text goes to stderr, where a caller's error stream shows it.
  if (!args.file) {
    console.error(USAGE);
    return EXIT.fail;
  }
  if (args.missingValue) {
    console.error(`${TAG} missing value for ${args.missingValue}\n\n${USAGE}`);
    return EXIT.fail;
  }
  if (args.unknown) {
    console.error(`${TAG} unknown option: ${args.unknown}\n\n${USAGE}`);
    return EXIT.fail;
  }
  // One artifact per run. A silently ignored second path is how the wrong build gets shipped.
  if (args.extra) {
    console.error(`${TAG} one file per run — got a second artifact: ${args.extra}\n\n${USAGE}`);
    return EXIT.fail;
  }

  const root = deps.root ?? process.cwd();
  loadEnvInto(root);

  const file = nodePath.resolve(root, args.file);
  const artifact = checkArtifact(file);
  if (!artifact.ok) {
    console.error(`${TAG} ${artifact.reason}`);
    return EXIT.fail;
  }

  const token = deps.env?.SLACK_BOT_TOKEN ?? process.env.SLACK_BOT_TOKEN;
  const tokenCheck = checkToken(token);
  if (!tokenCheck.ok) {
    console.error(`${TAG} ${tokenCheck.reason}`);
    return EXIT.fail;
  }

  const channel =
    args.channel ?? deps.env?.SLACK_DELIVERY_CHANNEL ?? process.env.SLACK_DELIVERY_CHANNEL;
  const channelCheck = checkChannel(channel);
  if (!channelCheck.ok) {
    console.error(`${TAG} ${channelCheck.reason}`);
    return EXIT.fail;
  }

  console.log(`${TAG} file    ${file}`);
  console.log(`${TAG} size    ${mb(artifact.size)} MB`);
  console.log(`${TAG} channel ${channel}`); // the token is never printed, here or anywhere

  try {
    const res = await deliver(
      {
        file,
        channel,
        token,
        title: args.title,
        comment: args.comment,
        keep: args.keep,
        statePath: deps.statePath ?? nodePath.join(root, SLACK_DELIVERY),
        labelFor: (bytes) => buildLabel(root, bytes),
      },
      deps,
    );
    if (res.pruned)
      console.log(
        res.pruned.ok
          ? `${TAG} retention: removed the previous artifact (${res.pruned.name})`
          : `${TAG} retention: could not remove ${res.pruned.name} (${res.pruned.reason}) — kept for the next run`,
      );
    console.log(`${TAG} delivered: ${res.permalink ?? "(Slack returned no permalink)"}`);
    if (args.json) console.log(JSON.stringify(res));
    return EXIT.pass;
  } catch (e) {
    console.error(`${TAG} ${e?.message ?? String(e)}`);
    return EXIT.fail;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  process.exit(await main(process.argv.slice(2)));
}
