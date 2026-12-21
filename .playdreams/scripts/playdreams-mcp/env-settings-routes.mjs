// The Keys page: the owner edits the project `.env` and the publisher file from the Studio page.
//   GET  /api/settings/env  (token)     -> { files, keys, version, restart }
//   POST /api/settings/env  (page key)  { file, version, changes: [{ key, op, value? }] }
//                                       | { setupPublisher: { path }, versions: { project } }
//                                       | { display: true } -> { display: { [file]: { [key]: text } } }
//                                       | { detect: { keys? } } -> { candidates: { [key]: [...] } }
//                                       | { rename: { file, from, to }, version }
//                                       | { move: { key, from, to }, versions }
// NEVER an MCP tool: env writes are owner-only (no agent writes a key, secret or not). Values travel
// browser -> server only: no response, error, audit row or log line carries a value, a part of
// one, its length or a hash of it; the version token is an HMAC under a key held in memory. This
// module writes nothing to the console (the worker's output is the studio log).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { loadJenConfig } from "../jen-config.mjs";
import { isRegistered } from "../lib/env-catalogue.mjs";
import { displayOf } from "../lib/env-display.mjs";
import {
  assertIgnored,
  createNoClobber,
  createVersioner,
  fail,
  readBytes,
  replaceFile,
  tempPathFor,
  withFileLock,
} from "../lib/env-file-commit.mjs";
import { applyEdits, disabledVars } from "../lib/env-file-edit.mjs";
import { STRIP_ONLY } from "../lib/env-groups.mjs";
import { parseEnvText } from "../lib/env-layers.mjs";
import { defaultPathCtx } from "../lib/env-path-policy.mjs";
import { createEnvRefresher } from "../lib/env-refresh.mjs";
import { humanActorId } from "../lib/human-identity.mjs";
import { checkRequest, secretsMatch } from "../sprite-studio-auth.mjs";
import { ENV_ROUTE, PAGE_KEY_HEADER } from "./approvals.mjs";
import { serversGatedBy } from "./env-mcp-gated.mjs";
import { detectBody } from "./env-settings-detect.mjs";
import { moveBody, renameBody } from "./env-settings-move.mjs";
import { serversReading } from "./env-settings-notify.mjs";
import { checkCase, checkChanges, checkCollisions, setupPublisher } from "./env-settings-setup.mjs";
import { describeEnv, envMissing } from "./env-settings-view.mjs";
import { readJson } from "./live-json.mjs";
import { sendJson } from "./live-stream.mjs";

export { envAckChannel, serversReading } from "./env-settings-notify.mjs";
export { ENV_ROUTE };

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const AUDIT = [".playdreams", "var", "state", "env-audit.jsonl"];

/**
 * The studio host's Keys routes: a save refreshes this worker's env against the snapshot, waits for
 * the main thread to apply the same diff (envChanged), then rebuilds the studio's cfg.
 */
export function createStudioEnvRoutes({ ctx, ss, now, osEnvSnapshot, envChanged }) {
  const refresher = createEnvRefresher({ root: ss.repoRoot, snapshot: osEnvSnapshot });
  return createEnvSettingsRoutes({
    ctx,
    home: ss.repoRoot,
    osEnv: osEnvSnapshot,
    login: ctx.login,
    now,
    onSaved: async () => {
      const keys = refresher.refresh();
      if (keys.length && envChanged) await envChanged(keys);
      ss.cfg = loadJenConfig(ss.repoRoot, process.env);
      return keys;
    },
  });
}

/**
 * createEnvSettingsRoutes({ ctx, home, osEnv, fs, pathCtx, login, now, onSaved, spawn, remote })
 * -> { handle(req, res) }. `osEnv` is the OS env snapshot from before the first load; `onSaved()`
 * refreshes the live env and resolves to the changed key names; `spawn` is git's seam.
 */
export function createEnvSettingsRoutes(o) {
  const { ctx, home, fs = nodeFs, now = Date.now, login = null } = o;
  const pathCtx = o.pathCtx ?? defaultPathCtx();
  const osEnv = () => (typeof o.osEnv === "function" ? o.osEnv() : (o.osEnv ?? process.env));
  const remote = o.remote ?? ((req) => req.socket?.remoteAddress);
  const onSaved = o.onSaved ?? (async () => []);
  const write = { fs, platform: o.platform ?? process.platform, ...(o.acl ? { acl: o.acl } : {}) };
  const versioner = createVersioner();
  // The token binds the file's id and resolved path to its bytes: a relinked file is FILE_CHANGED.
  const version = (id, path) => versioner(readBytes(path, fs), `${id}\0${nodePath.resolve(path)}`);
  const describe = () => describeEnv(home, { osEnv: osEnv(), fs, pathCtx });
  const versions = (paths) => ({
    project: version("project", paths.project),
    publisher: paths.publisher ? version("publisher", paths.publisher) : null,
  });
  // `missing`: unset keys a composed server requires, by group (names only; the needs-a-key dot).
  const missing = () => envMissing(home, { osEnv: osEnv(), fs, pathCtx });
  const body = (d, extra = {}) => ({
    ok: true,
    ...d.view,
    missing: missing(),
    version: versions(d.paths),
    ...extra,
  });
  const audit = (file, rows) => {
    const at = new Date(now()).toISOString();
    const actor = humanActorId(login, "human:studio-ui");
    const p = nodePath.join(home, ...AUDIT);
    try {
      fs.mkdirSync(nodePath.dirname(p), { recursive: true });
      const lines = rows.map((r) =>
        JSON.stringify({
          at,
          actor,
          file,
          key: r.key,
          action: r.op,
          ...(r.from ? { from: r.from, to: r.to } : {}),
          ...(r.source ? { source: r.source, label: r.label } : {}),
        }),
      );
      if (lines.length) fs.appendFileSync(p, `${lines.join("\n")}\n`);
    } catch {}
  };

  // One file's edit under its lock: version check, then the atomic write.
  function commit(id, target, expect, changes, git = true) {
    const tmp = tempPathFor(target);
    if (git) assertIgnored(nodePath.dirname(target), [target, tmp, `${target}.pd-lock`], o);
    return withFileLock(
      target,
      () => {
        if (expect !== version(id, target))
          throw fail(409, "FILE_CHANGED", "the file changed: reload");
        const bytes = readBytes(target, fs);
        const isCustom = (k) => !isRegistered(k);
        const text = bytes === null ? "" : bytes.toString("utf8");
        const vars = parseEnvText(text);
        checkCollisions(changes, vars);
        checkCase(changes, vars);
        const r = applyEdits(text, changes, { isCustom });
        if (r.conflicts?.length)
          throw fail(
            409,
            "KEY_ACTIVE",
            `${r.conflicts.join(", ")} has an active line: delete or disable it first`,
          );
        if (bytes === null) createNoClobber(target, r.text, { ...write, tmp });
        else replaceFile(target, r.text, { ...write, tmp });
        return r;
      },
      { fs },
    );
  }

  async function saved(file, rows, extra) {
    audit(file, rows);
    const changed = await onSaved();
    // recompose: requiresEnv servers a saved key gates (mcp-build.mjs, then restart Claude Code).
    const recompose = serversGatedBy(
      home,
      rows.map((r) => r.key),
      { fs },
    );
    return body(describe(), { ...extra, restart: serversReading(home, changed, fs), recompose });
  }

  // The path of an editable file; the publisher file only while it is linked and healthy.
  const targetOf = (file) => {
    const d = describe();
    const pub = d.view.files.find((f) => f.id === "publisher");
    if (file === "publisher" && !(pub.ok && d.paths.publisher))
      throw fail(409, pub.code ?? "NO_PUBLISHER", "set up the publisher file first");
    return file === "project" ? d.paths.project : d.paths.publisher;
  };

  async function edit(b) {
    const file = b.file;
    if (file !== "project" && file !== "publisher")
      throw fail(400, "BAD_JSON", "file is project or publisher");
    const changes = checkChanges(file, b.changes);
    const r = commit(file, targetOf(file), b.version, changes);
    const rows = changes.filter((c) => r.applied.includes(c.key));
    return saved(file, rows, { applied: r.applied, duplicates: r.duplicates });
  }

  // The owner's view of every assignment (Keys plan 3.5): masked secrets, shown paths in full,
  // computed here. Its own body, page key only; never merged into GET or a write response.
  function display() {
    const d = describe();
    const pub = d.view.files.find((f) => f.id === "publisher");
    const files = { project: d.paths.project, publisher: pub.ok ? d.paths.publisher : null };
    const out = { project: {}, publisher: {}, disabled: { project: {}, publisher: {} } };
    for (const [id, path] of Object.entries(files)) {
      const bytes = path ? readBytes(path, fs) : null;
      if (bytes === null) continue;
      for (const [k, v] of Object.entries(parseEnvText(bytes.toString("utf8"))))
        if (!STRIP_ONLY.includes(k)) out[id][k] = displayOf(k, v);
      // A disabled line's value, masked the same way (the row shows it muted).
      for (const [k, v] of Object.entries(disabledVars(bytes.toString("utf8"))))
        if (!STRIP_ONLY.includes(k)) out.disabled[id][k] = displayOf(k, v);
    }
    return { ok: true, display: out };
  }

  const gate = (req, keyed) => {
    if (!LOOPBACK.has(remote(req)))
      return { ok: false, status: 403, code: "NOT_LOOPBACK", error: "local only" };
    const a = checkRequest(req, { port: ctx.port, token: ctx.token });
    if (!a.ok) return a;
    if (keyed && !secretsMatch(req.headers[PAGE_KEY_HEADER], ctx.pageKey))
      return {
        ok: false,
        status: 403,
        code: "BAD_PAGE_KEY",
        error: "this route needs the page key",
      };
    return { ok: true };
  };

  return {
    async handle(req, res) {
      if ((req.url ?? "").split("?")[0] !== ENV_ROUTE) return false;
      const m = req.method;
      if (m !== "GET" && m !== "POST") {
        sendJson(res, 405, { ok: false, code: "BAD_METHOD", error: "GET or POST" });
        return true;
      }
      const a = gate(req, m === "POST");
      if (!a.ok) {
        sendJson(res, a.status, { ok: false, code: a.code, error: a.error });
        return true;
      }
      try {
        if (m === "GET") sendJson(res, 200, body(describe(), { restart: [] }));
        else {
          const b = await readJson(req, 64 * 1024);
          if (!b) throw fail(400, "BAD_JSON", "send a JSON object under 64 KB");
          const answer =
            b.display === true
              ? display()
              : b.detect
                ? await detectBody(b, { home, fs, osEnv: osEnv(), pathCtx, detect: o.detect })
                : b.setupPublisher
                  ? await setupPublisher(b, { fs, pathCtx, write, git: o, describe, commit, saved })
                  : b.rename
                    ? await renameBody(b, { targetOf, commit, saved })
                    : b.move
                      ? await moveBody(b, { targetOf, version, fs, write, git: o, saved })
                      : await edit(b);
          sendJson(res, 200, answer);
        }
      } catch (e) {
        // Our own errors carry a fixed message naming keys only; anything else is a bare "failed".
        const own = typeof e?.status === "number" && typeof e?.code === "string";
        sendJson(res, own ? e.status : 500, {
          ok: false,
          code: own ? e.code : "ERROR",
          error: own ? e.message : "failed",
        });
      }
      return true;
    },
  };
}
