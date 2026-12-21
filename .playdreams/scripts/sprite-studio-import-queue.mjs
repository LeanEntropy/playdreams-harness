// Imports uploaded clips ONE AT A TIME, each in a child process running sprite-studio-import.mjs, so
// a long clean pass never holds the server's event loop. The clip path handed to the child is the
// server's own staging file; nothing a request said becomes a path. Status lives in a small JSON
// record in the store's tmp/, so a reload keeps showing progress.
import { randomUUID } from "node:crypto";
import { renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn as nodeSpawn } from "./lib/env-child.mjs";
import { CLIP_EXT } from "./sprite-studio-clip-limits.mjs";
import { readJson, writeJsonAtomic } from "./sprite-studio-fs.mjs";
import { assertContained } from "./sprite-studio-ids.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { PROGRESS_PREFIX } from "./sprite-studio-progress.mjs";
import { rmStaged } from "./sprite-studio-upload-receive.mjs";

export const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IMPORT_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "sprite-studio-import.mjs");
let chain = Promise.resolve();

const statusFile = (root, uploadId) =>
  assertContained(root, join(paths(root).tmp, "uploads", `${uploadId}.json`));

function writeStatus(root, uploadId, status) {
  writeJsonAtomic(statusFile(root, uploadId), status, paths(root).tmp);
}

export function readUploadStatus(root, uploadId) {
  return UPLOAD_ID_RE.test(uploadId ?? "") ? readJson(statusFile(root, uploadId), null) : null;
}

function runImport(ctx, job, spawn, onProgress = () => {}) {
  return new Promise((resolve) => {
    const args = [
      IMPORT_SCRIPT,
      "--repo",
      ctx.repoRoot,
      "--character",
      job.characterId,
      "--action",
      job.actionId,
      "--video",
      job.clipPath,
      ...(job.lineage ? ["--lineage", JSON.stringify(job.lineage)] : []),
      ...(job.fps ? ["--fps", String(job.fps)] : []),
      ...(job.target ? ["--target", job.target] : []),
    ];
    let out = "";
    let err = "";
    let buf = ""; // stderr line buffer: progress lines are diverted, the rest kept
    const child = spawn(process.execPath, args, { windowsHide: true });
    child.stdout?.on("data", (c) => {
      out += c;
    });
    child.stderr?.on("data", (c) => {
      buf += c;
      for (let nl = buf.indexOf("\n"); nl >= 0; nl = buf.indexOf("\n")) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line.startsWith(PROGRESS_PREFIX)) {
          try {
            onProgress(JSON.parse(line.slice(PROGRESS_PREFIX.length)));
          } catch {
            /* a malformed progress line is dropped, never fatal */
          }
        } else err += `${line}\n`;
      }
    });
    child.on("error", (e) => resolve({ code: 1, out, err: e.message }));
    child.on("close", (code) => resolve({ code, out, err: err + buf })); // flush the trailing partial
  });
}

// `target` is a linked checkout id (checkoutOf) whose selection the new take joins; absent: main's.
// `sourcePath` (instead of `stagedPath`) is a gallery clip already inside the repo: the importer
// reads it in place (no staging copy) and it is NEVER removed. `lineage` names where it came from.
export function enqueueImport(
  ctx,
  { characterId, actionId, stagedPath, sourcePath, kind, lineage, fps, target },
  { spawn = nodeSpawn } = {},
) {
  const uploadId = randomUUID();
  const base = { characterId, actionId };
  // The importer checks the extension, so the staging file takes the one its bytes proved.
  let clipPath = sourcePath ?? null;
  const staged = Boolean(stagedPath) && !sourcePath;
  if (staged) {
    clipPath = assertContained(ctx.root, join(paths(ctx.root).tmp, `${uploadId}${CLIP_EXT[kind]}`));
    renameSync(stagedPath, clipPath);
  }
  writeStatus(ctx.root, uploadId, { ...base, state: "queued" });
  chain = chain.then(async () => {
    writeStatus(ctx.root, uploadId, { ...base, state: "extracting" });
    const r = await runImport(ctx, { ...base, clipPath, lineage, fps, target }, spawn, (counts) => {
      // The queue is the SOLE writer of the status file; the child reports counts
      // and the queue lands them, so extracting/done/failed never race.
      writeStatus(ctx.root, uploadId, { ...base, state: "extracting", ...counts });
    });
    if (clipPath && staged) rmStaged(clipPath);
    let takeId = null;
    try {
      takeId = JSON.parse(r.out.slice(r.out.indexOf("{"))).takeId ?? null;
    } catch {
      takeId = null;
    }
    if (r.code === 0 && takeId) writeStatus(ctx.root, uploadId, { ...base, state: "done", takeId });
    else {
      const line =
        String(r.err)
          .split(/\r?\n/)
          .find((l) => l.startsWith("[X]")) ?? "the import failed";
      // The importer's message can name the staging file in this store's tmp/; the store root never
      // reaches the wire.
      const error = line
        .replace(/^\[X\] sprite-studio-import: /, "")
        .split(ctx.root)
        .join("<store>")
        .split(ctx.repoRoot || "\0")
        .join("<repo>");
      writeStatus(ctx.root, uploadId, { ...base, state: "failed", error });
    }
  });
  return { uploadId };
}

/** Resolves when every enqueued import has finished. */
export const idle = () => chain;
