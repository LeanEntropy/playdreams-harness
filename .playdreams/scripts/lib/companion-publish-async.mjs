// The Companion's R2 publish, ASYNC and BOUNDED (split from companion-publish.mjs for the line cap).
//
// WHY (field report, 2026-11-18): companion-serve published BEFORE it bound its port, through
// publishSite's spawnSync — one `wrangler r2 object put` per file, serially, silently. On Windows
// wrangler is wrangler.cmd, so the child spawnSync times out is cmd.exe; killing it leaves
// wrangler's node.exe alive holding the inherited stdout/stderr pipes, and spawnSync waits for
// those pipes to close — so the 30 s per-file timeout never fired and one stuck wrangler froze the
// server before it ever said "serving". Here every upload is an async child with a wall clock that
// kills the WHOLE tree (lib/smoke-child.mjs killTree), the run settles on `exit` (never `close`), the whole publish has a deadline, and progress
// is reported as it goes. Never throws.

import { join } from "node:path";
import { collectPublishFiles, r2KeyFor } from "../companion-publish.mjs";
import { COMPANION_DIR } from "../paths.mjs";
import { spawnCmd } from "./env-child.mjs";
import { killTree } from "./smoke-child.mjs";

export const FILE_TIMEOUT_MS = 60_000;
export const TOTAL_TIMEOUT_MS = 10 * 60_000;
export const CONCURRENCY = 4;
const PIPE_GRACE_MS = 2000;

// Values refused before wrangler runs: a leading "-" would be read by wrangler as an option flag
// rather than a positional value (argument injection into its own flag parser). The `"` and
// 2-or-more-"%" refusals date from the shell:true era and stay as defence in depth. A real Windows
// path/R2 key never legitimately needs any of these, so this never rejects normal input.
function unsafeArgReason(value) {
  if (typeof value !== "string" || value.length === 0) return "missing or not a string";
  if (value.startsWith("-")) return 'begins with "-" (would be read as a wrangler flag)';
  if (value.includes('"')) return "contains a literal double-quote (would break out of quoting)";
  if ((value.match(/%/g) || []).length >= 2)
    return 'contains 2 or more "%" characters (possible %VAR% expansion)';
  return null;
}

// The guarded wrangler argv for one upload: {args} or {refused: <why>} — shared with the async
// publisher (lib/companion-publish-async.mjs), so both paths refuse exactly the same values.
export function wranglerPutArgs({ absPath, key, bucket = "companion-sites" }) {
  for (const [name, value] of [
    ["bucket", bucket],
    ["key", key],
    ["absPath", absPath],
  ]) {
    const reason = unsafeArgReason(value);
    if (reason)
      return {
        refused: `refusing to upload -- unsafe ${name} (${reason}): ${JSON.stringify(value)}`,
      };
  }
  return { args: ["r2", "object", "put", `${bucket}/${key}`, "--file", absPath, "--remote"] };
}

// A spawnSync-shaped wrangler result -> {ok, message}. Never throws.
export function uploadResult(r) {
  if (r?.error) {
    const msg =
      r.error.code === "ENOENT"
        ? "wrangler not found -- install it (npm i -g wrangler) and run `wrangler login`"
        : r.error.message;
    return { ok: false, message: msg };
  }
  if (r?.status !== 0) {
    const out = `${r?.stderr ?? ""}${r?.stdout ?? ""}`.trim();
    return { ok: false, message: out.split("\n").pop() || `wrangler exited ${r?.status}` };
  }
  return { ok: true, message: "uploaded" };
}

const defaultSpawn = (cmd, args, opts) => spawnCmd(cmd, args, opts);

// Run one command with a wall clock. Resolves {status, stdout, stderr, timedOut, error?}, shaped
// like spawnSync's result so uploadResult reads either. Past `timeoutMs` the child's tree is killed.
export function runBounded(
  cmd,
  args,
  { timeoutMs = FILE_TIMEOUT_MS, spawnImpl = defaultSpawn } = {},
) {
  return new Promise((done) => {
    let child;
    try {
      child = spawnImpl(cmd, args, {
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32", // a group leader, so killTree reaches the tree
        windowsHide: true,
      });
    } catch (error) {
      done({ status: null, stdout: "", stderr: "", timedOut: false, error });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let killing = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      child.stdout?.destroy();
      child.stderr?.destroy();
      done({ stdout, stderr, timedOut: false, ...r });
    };
    let grace;
    const timer = setTimeout(() => {
      killing = true;
      killTree(child).then(() =>
        finish({
          status: null,
          timedOut: true,
          error: Object.assign(
            new Error(`timed out after ${timeoutMs / 1000} s — process tree killed`),
            {
              code: "ETIMEDOUT",
            },
          ),
        }),
      );
    }, timeoutMs);
    child.stdout?.on("data", (d) => {
      stdout += d;
    });
    child.stderr?.on("data", (d) => {
      stderr += d;
    });
    child.on("error", (error) => finish({ status: null, error }));
    child.on("exit", (code) => {
      if (killing) return;
      // A grandchild may still hold the pipes: give them a moment to drain, never wait on them.
      grace = setTimeout(() => finish({ status: code ?? 1 }), PIPE_GRACE_MS);
      let open = [child.stdout, child.stderr].filter((s) => s && !s.readableEnded).length;
      if (open === 0) finish({ status: code ?? 1 });
      for (const s of [child.stdout, child.stderr])
        s?.once("end", () => {
          if (--open === 0) finish({ status: code ?? 1 });
        });
    });
  });
}

// publishSite, async: bounded per file, bounded overall, `log` called with progress lines.
// Resolves {ok, uploaded, total, failed, ms, deadlineHit}.
export async function publishSiteAsync({
  root = process.cwd(),
  subdomain,
  companionDir,
  env = process.env,
  run = runBounded,
  fileTimeoutMs = FILE_TIMEOUT_MS,
  totalTimeoutMs = TOTAL_TIMEOUT_MS,
  concurrency = CONCURRENCY,
  log = () => {},
  now = Date.now,
} = {}) {
  const t0 = now();
  const summary = (results, extra = {}) => {
    const failed = results.filter((r) => !r.ok);
    return {
      ok: failed.length === 0,
      uploaded: results.length - failed.length,
      total: results.length,
      failed,
      ms: now() - t0,
      deadlineHit: false,
      ...extra,
    };
  };
  if (!subdomain)
    return summary([
      { ok: false, message: "no subdomain (COMPANION_CLOUDFLARE_SUBDOMAIN not set)" },
    ]);
  const bucket = env.COMPANION_CLOUDFLARE_R2_BUCKET ?? "companion-sites";
  let files;
  try {
    files = collectPublishFiles(root, companionDir ?? join(root, COMPANION_DIR), log);
  } catch (e) {
    return summary([{ ok: false, message: `collect failed: ${e.message}` }]);
  }
  log(`[companion] publish: ${files.length} file(s) -> R2 bucket ${bucket} (${subdomain}/…)`);
  const results = new Array(files.length);
  const step = Math.max(1, Math.ceil(files.length / 10));
  let next = 0;
  let finished = 0;
  let deadlineHit = false;
  const worker = async () => {
    while (next < files.length) {
      const i = next++;
      const abs = files[i];
      const key = r2KeyFor(root, abs, subdomain);
      if (now() - t0 >= totalTimeoutMs) {
        deadlineHit = true;
        results[i] = {
          key,
          ok: false,
          message: `skipped: publish deadline (${totalTimeoutMs / 1000} s) reached`,
        };
        continue;
      }
      const built = wranglerPutArgs({ absPath: abs, key, bucket });
      const r = built.refused
        ? { ok: false, message: built.refused }
        : uploadResult(await run("wrangler", built.args, { timeoutMs: fileTimeoutMs }));
      results[i] = { key, ...r };
      finished++;
      if (finished % step === 0 || finished === files.length)
        log(
          `[companion] publish: ${finished}/${files.length} done (${((now() - t0) / 1000).toFixed(1)} s)`,
        );
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker));
  return summary(results, { deadlineHit });
}

// One human line for a finished publish — the success line, or a failure line naming the first cause.
export function publishLine(pub, subdomain) {
  const secs = `${((pub.ms ?? 0) / 1000).toFixed(1)} s`;
  if (pub.ok)
    return `[companion] published ${pub.uploaded}/${pub.total} file(s) -> R2 (${subdomain}/…) in ${secs}`;
  const why = pub.deadlineHit ? "publish deadline reached; " : "";
  return `[companion] publish FAILED (${pub.uploaded}/${pub.total} uploaded in ${secs}): ${why}${pub.failed[0]?.message ?? "see wrangler output"} — local serving is unaffected`;
}

// Fire-and-forget from the running server: never throws, never rejects, always ends with one line.
export function startBackgroundPublish({
  root,
  subdomain,
  env = process.env,
  out = console,
  ...opts
}) {
  out.log("[companion] publishing to R2 in the background — the server is already serving");
  return publishSiteAsync({ root, subdomain, env, log: (l) => out.log(l), ...opts })
    .then((pub) => {
      (pub.ok ? out.log : out.error)(publishLine(pub, subdomain));
      return pub;
    })
    .catch((e) => {
      out.error(`[companion] publish FAILED: ${e?.message ?? e} — local serving is unaffected`);
      return { ok: false, uploaded: 0, total: 0, failed: [{ message: String(e?.message ?? e) }] };
    });
}
