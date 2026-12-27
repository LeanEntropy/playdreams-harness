// Incremental, anonymized push of local telemetry + harness-insights to the central
// store (the telemetry Worker) for cross-project analysis. Deterministic, zero model
// tokens. Gated by three independent switches, all default on (lib/share-switches.mjs), and
// never run from the harness source repo.
//
//   node .playdreams/scripts/telemetry-sync.mjs [--dry-run] [--resend cost]
//   (--resend: re-send one whole stream once, idempotently — lib/telemetry-resend.mjs)
// Cursor: .telemetry-cursor stores the last-sent LINE COUNT per source file; only newer lines are
// sent. Streams, cursor and the two-roots rule (worktree streams vs the main checkout's insight
// queue): lib/telemetry-cursor.mjs.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { compactInsights } from "./harness-insights.mjs";
import { resolveHarnessVersion } from "./harness-status.mjs";
import { gitUserNames, projectNames, scrubBatch } from "./lib/outbound-scrub.mjs";
import { PD_TELEMETRY_ORIGIN } from "./lib/pd-origins.mjs";
import { allowedStreams } from "./lib/share-switches.mjs";
import { anonymize } from "./lib/telemetry-anonymize.mjs";
import { ingestCredential, isLegacyOff, noteLegacyOff } from "./lib/telemetry-auth.mjs";
import { payloadOf, planChunks, uploadChunks } from "./lib/telemetry-chunks.mjs";
import { readCursor, writeCursor } from "./lib/telemetry-cursor.mjs";
import { ensureProjectId, readProjectId, uploadProjectId } from "./lib/telemetry-ids.mjs";
import { ackKnowledge, recordWithheld } from "./lib/telemetry-knowledge.mjs";
import { collectEntries, prepareStreams } from "./lib/telemetry-streams.mjs";
import { noEgress } from "./lib/telemetry-switch.mjs";
import {
  ackedReporting,
  acquireSyncLock,
  noteRelease,
  postBatch,
  postCapability,
  readLastSync,
  recordSync,
  reportingAck,
  reportingSaved,
} from "./lib/telemetry-upload.mjs";
import { mainCheckout, projectLabel } from "./lib/worktree-main.mjs";
import { HARNESS_INSIGHTS, HARNESS_INSIGHTS_PROCESSED, inHarnessRepo } from "./paths.mjs";
import { loadFlags } from "./telemetry.mjs";
import { disclosureShown } from "./telemetry-banner.mjs";

// THE central collector — one fixed endpoint for every harness install, everywhere.
// Not configurable, not in .env: there is exactly one. /ingest is write-only and authenticated
// with the user's PD key (lib/telemetry-auth.mjs); /report is the owner's separate read key.
export const TELEMETRY_ENDPOINT = `${PD_TELEMETRY_ORIGIN}/ingest`;
// Anonymous capability reports go to their own path with NO credential (lib/telemetry-upload.mjs).
export const CAPABILITY_ENDPOINT = `${PD_TELEMETRY_ORIGIN}/capability`;
// LEGACY: the ONE shared, WRITE-ONLY ingest key, used only when no PD key resolves, and only
// while the collector's LEGACY_INGEST switch is on (then it answers 410 and rows stay local).
// Baked into every install, so it is NOT a secret. It grants ONLY /ingest; it cannot read
// anything (/report uses a separate owner-only key). Must match the Worker's INGEST_KEY secret.
export const TELEMETRY_KEY = "pd-tel-ingest-da8e637dee2bc43278bd00873a3237191bcd"; // gitleaks:allow — public, write-only ingest key (not a secret; reads use a separate owner key)
export { INSIGHTS_MIN_BATCH } from "./lib/telemetry-streams.mjs";
// Per-record anonymization (free-text dropped, paths cut to a basename) lives in its own module.
export { anonymize, collectEntries, payloadOf, readCursor, writeCursor };

// Where a sync run from `cwd` reads: the streams at the cwd, the queue (and the project id) at the
// main checkout. `project` is the local label (inside a linked worktree, the MAIN checkout's folder
// name — lib/worktree-main.mjs); it is never uploaded: payloadOf (lib/telemetry-chunks.mjs) sends
// only the random projectId. Read from the `.git` entries on disk: no git spawn on this hook path.
export function syncRoots(cwd = ".", { fsLike } = {}) {
  const main = mainCheckout(cwd, { fsLike });
  return {
    root: cwd,
    queueRoot: main?.root ?? cwd,
    project: projectLabel(cwd, { fsLike }),
    worktree: !!main?.worktree,
  };
}

// The installed harness version, never blank: the updater's marker, then the tracked template
// manifest (every install has one; old installs carry ONLY that), else "unknown". No git spawn.
// Not PII — a plain version string — so it rides the payload un-anonymized for per-version slicing.
export const installedVersion = (root = ".") =>
  resolveHarnessVersion(root, { git: () => null }) || "unknown";

// ONE combined batch across ALL sources (what a single, unchunked upload would send).
export function buildBatch(
  root = ".",
  project = "",
  sentAt = "",
  { queueRoot = root, projectId = "" } = {},
) {
  const { entries, ends } = collectEntries(root, { queueRoot, projectId });
  const meta = { project, projectId, version: installedVersion(root), sentAt };
  return {
    payload: payloadOf(meta, entries),
    nextCursor: { ...ends },
    count: entries.length,
    entries,
  };
}

// Anti-bloat, after insights actually shipped: MOVE the sent lines into the processed archive and
// reindex the active log. sentCount = the active-log length captured at buildBatch time; anything
// appended after that (mid-flight) is kept as the new active log — nothing lost. At queueRoot.
export function compactQueue(queueRoot, sentCount) {
  const activePath = nodePath.join(queueRoot, HARNESS_INSIGHTS);
  const processedPath = nodePath.join(queueRoot, HARNESS_INSIGHTS_PROCESSED);
  const readIf = (p) => (nodeFs.existsSync(p) ? nodeFs.readFileSync(p, "utf8") : "");
  const compacted = compactInsights(readIf(activePath), readIf(processedPath), sentCount);
  nodeFs.writeFileSync(processedPath, compacted.processedText);
  nodeFs.writeFileSync(activePath, compacted.activeText);
}

// The central POST is gated twice: the user's autosend flag AND a hard block on the
// harness SOURCE repo. The harness's own dev repo is itself a harness install, so
// telemetry-sync would set project = basename(cwd) = "playdreams-harness" and push its
// DEV sessions (dispatches, MCP calls, tests) into the shared central store — polluting
// real-game usage data. inHarnessRepo() is a POSITIVE marker that never ships (the root
// package.json name plus the canonical personas tree) — not the dev directory, which an old
// installer copied into some installs and so silenced their upload for good. Returns the
// reason string to log when the central send is disabled, or null when it may proceed.
export function centralSendDisabledReason({ autosend, sourceRepo }) {
  if (!autosend) return "telemetry switched off (HARNESS_TELEMETRY) — local only.";
  if (sourceRepo) return "harness source repo — central send disabled";
  return null;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const dry = process.argv.includes("--dry-run");
  const log = (m) => console.log(`[telemetry-sync] ${m}`);
  // The controls are the one switch (resolved config, default on) and the harness-source-repo
  // block. The endpoint is fixed/built-in — never user-configured. Local capture is untouched.
  // A harness test run (PLAYDREAMS_TELEMETRY_NO_EGRESS) sends nothing at all, status ping included.
  if (noEgress()) {
    log("test run (no egress) — nothing sent.");
    process.exit(0);
  }
  const flags = loadFlags();
  const sourceRepo = inHarnessRepo(".");
  const disabled = centralSendDisabledReason({ autosend: flags.autosend, sourceRepo });
  // The source repo never sends anything, and neither does a broken config (fail closed on
  // egress: autosend is off while the switch itself reads on). A user's switch-off continues below.
  if (sourceRepo || (flags.on !== false && !flags.autosend)) {
    log(disabled);
    process.exit(0);
  }
  const { root, queueRoot, project } = syncRoots(".");
  // Three independent switches (lib/share-switches.mjs): HARNESS_TELEMETRY governs usage rows only,
  // PLAYDREAMS_SHARE_LESSONS the lessons, PLAYDREAMS_REPORT_INSIGHTS the insights.
  const streams = allowedStreams(flags);
  const usage = streams.has("telemetry");
  // Nothing at all may upload: stop before the disclosure check, a project id or credentials.
  if (!streams.size) {
    log("telemetry, lessons and insights all switched off — nothing sent.");
    process.exit(0);
  }
  // Nothing leaves (status ping included) until the one-time disclosure has been shown on screen.
  if (!dry && !disclosureShown(root, queueRoot)) {
    log("holding uploads until the one-time telemetry notice has been shown (next session start).");
    process.exit(0);
  }
  if (!usage)
    log(
      `usage telemetry ${flags.none ? "fully off (HARNESS_TELEMETRY=none)" : "switched off (HARNESS_TELEMETRY)"}; usage rows stay local. Sending only: ${[...streams].join(", ")}.`,
    );
  const reporting = usage ? "on" : "off"; // the usage status the collector shows for this project
  const sentAt = new Date().toISOString();
  const projectId = dry
    ? (readProjectId(queueRoot) ?? "(assigned on first send)")
    : ensureProjectId(queueRoot);
  if (!projectId) {
    log("the scope ledger kept changing while assigning the project id — will retry next flush.");
    process.exit(0);
  }
  const wireId = await uploadProjectId(queueRoot, projectId, log);
  const meta = { project, projectId: wireId, version: installedVersion(root), sentAt };
  const last = readLastSync(root);
  const { bearer } = ingestCredential(TELEMETRY_KEY, { root: queueRoot });
  // THE OUTBOUND GUARD: every POST goes through the whole-batch scrub (lib/outbound-scrub.mjs).
  const names = { userNames: gitUserNames(root), projectNames: projectNames(root, queueRoot) };
  const scrubbed = {};
  // Reporting on counts as acknowledged only when a response says the collector SAVED it.
  let statusSaved = false;
  const send = async (payload) => {
    const s = scrubBatch(payload, names);
    for (const [k, n] of Object.entries(s.scrubbed)) scrubbed[k] = (scrubbed[k] ?? 0) + n;
    const res = await postBatch(TELEMETRY_ENDPOINT, bearer, s.payload);
    await noteRelease(root, res.clone()); // the knowledge ack reads the body too
    if (await reportingSaved(res.clone())) statusSaved = true;
    return res;
  };
  const sendStatus = async (reporting) => {
    if (dry) return log(`DRY RUN — would send a "reporting ${reporting}" status ping (no rows).`);
    try {
      statusSaved = false;
      await send(payloadOf({ ...meta, reporting }, []));
      recordSync(root, { ok: true, count: 0, ...reportingAck(statusSaved, reporting, sentAt) });
      log(
        statusSaved
          ? `sent the "reporting ${reporting}" status.`
          : `the collector did not save the "reporting ${reporting}" status; will retry next flush.`,
      );
    } catch (err) {
      if (isLegacyOff(err)) return noteLegacyOff(root, last, log);
      recordSync(root, { ok: false, err: err.message });
      log(`status ping failed (${err.message}); will retry next flush.`);
    }
  };
  // One sync at a time per project (SessionStart and the throttled Stop flush can overlap; worktrees
  // share the main checkout's insight queue, so the lock lives there). Taken BEFORE reading the
  // cursor: a run that read a stale cursor could archive insights it never sent.
  const release = dry ? () => {} : acquireSyncLock(queueRoot);
  if (!release) {
    log("another sync is running — skipped.");
    process.exit(0);
  }
  // Capability reporting (lib/capability-pass.mjs): the scan when due, then at most one anonymous
  // capability request, in a run of its own: a run that makes one, or follows one by under 30 min,
  // uploads nothing identified. The request leaves unscrubbed and un-anonymized: it was checked
  // byte for byte. It carries NO credential (never the PD key), on its own collector path, so the
  // collector cannot link it to the user. A failure here never fails the sync.
  let capStep = { identified: "upload" };
  try {
    const { syncCapability } = await import("./lib/capability-pass.mjs");
    const post = (payload) => postCapability(CAPABILITY_ENDPOINT, payload);
    capStep = await syncCapability(".", { post, version: meta.version, lastSync: last, dry, log });
  } catch {
    /* the identified upload goes ahead as before */
  }
  if (capStep.identified !== "upload") {
    log(
      `identified upload ${capStep.identified === "hold" ? "held" : "skipped"} this run (capability request).`,
    );
    release();
    process.exit(0);
  }
  if (process.argv.includes("--resend")) {
    const { runResend } = await import("./lib/telemetry-resend.mjs");
    const collect = (o) => collectEntries(root, { queueRoot, projectId, ...o, streams });
    const m = { ...meta, reporting };
    await runResend({ argv: process.argv, collect, meta: m, send, dry, log, release });
  }
  if (!dry) await prepareStreams(root); // consent-bound sweep (lib/knowledge-sweep.mjs)
  const { entries, ends, cursor, withheld, researchWithheld } = collectEntries(root, {
    queueRoot,
    projectId,
    streams,
  });
  if (!dry) recordWithheld(root, withheld);
  const chunks = planChunks(entries, ends, cursor);
  const count = entries.length;
  const by = (s) => entries.filter((e) => e.stream === s).length;
  const summary = `${by("telemetry")} telemetry, ${by("insights")} insights, ${by("costs")} cost, ${by("studio")} studio charge, ${by("runs")} run, ${by("decisions") + by("replies")} companion, ${by("knowledge")} knowledge (${withheld.length} withheld); ${chunks.length} chunk(s)`;
  if (dry) {
    const shown = scrubBatch(payloadOf(meta, entries), names); // what would leave
    log(`DRY RUN — ${count} record(s) (${summary}); scrubbed ${JSON.stringify(shown.scrubbed)}`);
    console.log(JSON.stringify(shown.payload, null, 2).slice(0, 2000));
    process.exit(0);
  }
  try {
    // Chunked: the cursor advances after EACH accepted chunk, so a failure resumes there.
    const r = await uploadChunks({
      chunks,
      cursor,
      meta: { ...meta, reporting },
      send,
      compact: (n) => compactQueue(queueRoot, n),
      commit: (c) => writeCursor(c, root, { queueRoot }),
      acks: { knowledge: (res, ch) => ackKnowledge(root, res, ch) },
      onDrop: (e) =>
        log(
          `dropped one ${e.stream} row the collector refuses at any size (HTTP 413); it stays in the local log.`,
        ),
    });
    // Switched back on (or never acknowledged) with nothing new: still flip the central status.
    if (count === 0 && usage && ackedReporting(last) !== "on") await sendStatus("on");
    else if (count === 0) log("nothing new to send.");
    if (count === 0 && researchWithheld) recordSync(root, { researchWithheld });
    else {
      recordSync(root, {
        ok: true,
        count,
        chunks: r.chunks,
        scrubbed,
        knowledgeWithheld: withheld.length,
        researchWithheld,
        ...reportingAck(statusSaved, reporting, sentAt),
      });
      log(`sent ${count} record(s) (${summary}).`);
    }
  } catch (err) {
    if (isLegacyOff(err)) {
      noteLegacyOff(root, last, log);
      release();
      process.exit(0);
    }
    recordSync(root, { ok: false, err: err.message, count: err.sent ?? 0, scrubbed });
    console.error(
      `[telemetry-sync] upload failed (${err.message}) after ${err.sent ?? 0} row(s); the cursor holds at the failed chunk, retrying next flush.`,
    );
  } finally {
    release();
  }
  process.exit(0); // never fail the caller
}
