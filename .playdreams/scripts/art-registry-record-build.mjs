// Art registry record building: turns a recordArt input into a `created` event. Pure apart from
// probing the files and writing content-addressed blobs. Records are built from an explicit field
// whitelist — a request object is never spread into one, so an API key, auth header or env value
// has no path into a committed record.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { projectPointer, refCapBytes, writeRef } from "./art-refs.mjs";
import { COST_BASES, registryPaths } from "./art-registry.mjs";
import { probeMedia, toRepoRel } from "./art-registry-media.mjs";

const ACTOR_TYPES = ["agent", "persona", "orchestrator", "human"];
export const PARAM_KEYS = ["size", "quality", "background", "seed", "assetType", "durationSec"];
PARAM_KEYS.push("resolution", "aspectRatio", "workflowSha256", "view", "elevation", "orthoScale");
PARAM_KEYS.push("input", "engine", "format", "tris"); // an export (blender-prop) or a derive: its source
const SOURCE_KEYS = ["url", "license", "attribution", "author", "title", "pack", "note", "kind"];
SOURCE_KEYS.push("id", "sha256", "fromCheckout"); // an import (art-import-version.mjs)
const mimeExt = (m) =>
  m === "image/jpeg" ? "jpg" : /^image\/(png|webp|gif|heic|heif)$/.exec(m ?? "")?.[1];

const sha256 = (b) => createHash("sha256").update(b).digest("hex");
export const str = (v) => (typeof v === "string" && v !== "" ? v : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const prim = (v) => (["string", "number", "boolean"].includes(typeof v) ? v : null);

// Who made the art. PD_ART_ACTOR is `<type>[:<name>]` (agent:jen, persona:civi, orchestrator,
// human:studio-ui, human:cli). Unset: CLAUDECODE=1 -> agent:unknown, else human:cli. `via` is
// "studio-ui" only for human:studio-ui; everything else arrives through a CLI or library call.
export function actorFromEnv(env = process.env) {
  const raw = String(env?.PD_ART_ACTOR ?? "").trim();
  let type = "human";
  let name = "cli";
  if (raw) {
    const i = raw.indexOf(":");
    type = (i < 0 ? raw : raw.slice(0, i)).toLowerCase();
    name = i < 0 ? null : raw.slice(i + 1) || null;
    if (!ACTOR_TYPES.includes(type)) [type, name] = ["unknown", raw];
  } else if (env?.CLAUDECODE === "1") [type, name] = ["agent", "unknown"];
  // PD_ART_VIA / PD_ART_BY: set only by the playdreams server for a tool call (chat | mcp) and the
  // artist's login it ran for; any other value is ignored.
  const v = String(env?.PD_ART_VIA ?? "");
  const via = VIAS.includes(v) ? v : type === "human" && name === "studio-ui" ? "studio-ui" : "cli";
  const by = LOGIN_RE.test(String(env?.PD_ART_BY ?? "")) && VIAS.includes(v) ? env.PD_ART_BY : null;
  return { type, name, via, sessionId: str(env?.CLAUDE_CODE_SESSION_ID), ...(by ? { by } : {}) };
}
const VIAS = ["chat", "mcp"];
const LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

export function relOrNull(repoRoot, p) {
  if (!str(p) || /^https?:\/\//i.test(p)) return null;
  try {
    return toRepoRel(repoRoot, p);
  } catch {
    return null; // outside the repo: the blob still holds the exact bytes; no foreign path stored
  }
}

function writeBlob(repoRoot, buf, ext, fsLike) {
  const digest = sha256(buf);
  const rel = `blobs/${digest}.${ext}`;
  const abs = join(registryPaths(repoRoot).dir, rel);
  if (!fsLike.existsSync(abs)) {
    fsLike.mkdirSync(dirname(abs), { recursive: true });
    try {
      fsLike.writeFileSync(abs, buf, { flag: "wx" });
    } catch (e) {
      if (e?.code !== "EEXIST") throw e; // a concurrent writer landed the same content first
    }
  }
  return { sha256: digest, blob: rel };
}

/**
 * Store the exact bytes each ref handed the backend; URL-only refs are recorded, never fetched.
 * `repoRoot` is the record's own (resolved write target) checkout: the bytes go to its committed
 * refs/ (art-refs.mjs) and its blobs/ cache; above the cap, blobs/ only and `committed: false`.
 * A ref that IS a file committed at HEAD there (outside .playdreams/var) is no copy: the event
 * records a pointer — `project: true`, its `path` and the blob id `gitId` (art-ref-pointer.mjs).
 * An uncommitted project file is copied, so the bytes survive until it is committed.
 */
export function storeRefBlobs(repoRoot, refs, { fsLike = nodeFs, capBytes } = {}) {
  const out = [];
  let cap = capBytes;
  for (const r of Array.isArray(refs) ? refs : []) {
    if (!r || typeof r !== "object") continue;
    const role = str(r.role);
    const buf = r.bytes ? Buffer.from(r.bytes) : str(r.base64) && Buffer.from(r.base64, "base64");
    if (!buf) {
      const url = str(r.url) ?? (/^https?:\/\//i.test(r.path ?? "") ? r.path : null);
      out.push({ role, path: null, sha256: null, blob: null, url, exact: false });
      continue;
    }
    const ext = mimeExt(r.mimeType) ?? (String(r.path ?? "").match(/\.(\w+)$/)?.[1] || "bin");
    const stored = writeBlob(repoRoot, buf, ext.toLowerCase(), fsLike);
    const path = relOrNull(repoRoot, r.path);
    const ptr = path && projectPointer(repoRoot, path, buf, { fsLike });
    if (ptr) {
      out.push({ role, path, ...stored, url: null, exact: true, project: true, gitId: ptr.gitId });
      continue;
    }
    cap ??= refCapBytes(repoRoot, { fsLike });
    const { committed } = writeRef(repoRoot, buf, stored.sha256, ext.toLowerCase(), {
      fsLike,
      capBytes: cap,
    });
    const flag = committed ? {} : { committed: false };
    out.push({
      role,
      path,
      ...stored,
      url: null,
      exact: true,
      ...flag,
    });
  }
  return out;
}

const workflowText = (wf) => (typeof wf === "string" ? wf : JSON.stringify(wf));

/** The workflow's identity (sha of the exact JSON sent) and the checkpoints it loads. Pure. */
export function comfyWorkflowFacts(workflow) {
  const obj = workflow && typeof workflow === "object" ? workflow : {};
  const nodes = [...Object.values(obj), ...(Array.isArray(obj.nodes) ? obj.nodes : [])];
  const models = new Set();
  for (const n of nodes)
    for (const k of ["ckpt_name", "unet_name"]) if (str(n?.inputs?.[k])) models.add(n.inputs[k]);
  return {
    sha256: sha256(Buffer.from(workflowText(workflow ?? null))),
    models: [...models].sort(),
  };
}

function pickCost(c) {
  if (!c || typeof c !== "object") return null;
  const estUsd = num(c.estUsd);
  const actualUsd = num(c.actualUsd);
  const known = COST_BASES.includes(c.basis) ? c.basis : "unknown";
  const basis = estUsd == null && actualUsd == null ? "unknown" : known;
  return { estUsd, actualUsd, basis, currency: "USD", costEventId: str(c.costEventId) };
}

function pickSource(s) {
  if (!s || typeof s !== "object") return null;
  return Object.fromEntries(SOURCE_KEYS.filter((k) => prim(s[k]) != null).map((k) => [k, s[k]]));
}

function pickActor(a) {
  if (!a || typeof a !== "object") return actorFromEnv();
  return {
    type: str(a.type) ?? "unknown",
    name: str(a.name),
    via: str(a.via) ?? "cli",
    sessionId: str(a.sessionId),
    // `by`: the artist's login a chat/mcp tool call ran for (playdreams-mcp/art-actor.mjs).
    ...(str(a.by) ? { by: str(a.by).slice(0, 39) } : {}),
  };
}

export function probeFile(repoRoot, f, fsLike) {
  const rel = toRepoRel(repoRoot, f);
  const p = probeMedia(isAbsolute(f) ? f : resolve(repoRoot, f), { fsLike });
  return { path: rel, ...p };
}

function buildFile(repoRoot, files, input, fsLike) {
  const probes = files.map((f) => probeFile(repoRoot, f, fsLike));
  if (probes.length === 1 && input.kind !== "set") {
    const [p] = probes;
    return { ...p, durationSec: num(input.durationSec), members: null };
  }
  // A set: one record for many files. Its path is the members' common directory.
  const dirs = probes.map((p) => p.path.split("/").slice(0, -1));
  const common = [];
  for (let i = 0; dirs.every((d) => i < d.length && d[i] === dirs[0][i]); i++)
    common.push(dirs[0][i]);
  return {
    path: common.length ? common.join("/") : probes[0].path,
    sha256: sha256(Buffer.from(probes.map((p) => p.sha256).join("\n"))),
    bytes: probes.reduce((a, p) => a + p.bytes, 0),
    mediaType: null,
    kind: "set",
    w: null,
    h: null,
    durationSec: num(input.durationSec),
    members: probes.map(({ path, sha256: s, bytes, w, h }) => ({ path, sha256: s, bytes, w, h })),
  };
}

// An inexact ref always makes a record partial. A missing model or sent prompt only does for a
// generation: rendered/derived/imported/hand-authored art has neither, and that is complete.
function confidenceOf(origin, refs, generator, prompt) {
  if (refs.some((r) => !r.exact)) return "partial";
  if (origin !== "generated") return "exact";
  return (generator && generator.model == null) || (prompt && prompt.sent == null)
    ? "partial"
    : "exact";
}

export function buildCreated(repoRoot, input, fsLike) {
  const files = Array.isArray(input.files) ? input.files.filter(str) : [];
  if (!files.length) throw Object.assign(new Error("no files to record"), { code: "NO_FILES" });
  const file = buildFile(repoRoot, files, input, fsLike);
  const g = input.generator && typeof input.generator === "object" ? input.generator : null;
  const params = Object.fromEntries(PARAM_KEYS.map((k) => [k, prim(g?.params?.[k])]));
  let facts = null;
  if (input.workflow != null) {
    facts = comfyWorkflowFacts(input.workflow);
    writeBlob(repoRoot, Buffer.from(workflowText(input.workflow)), "json", fsLike);
    params.workflowSha256 = facts.sha256;
  }
  const generator = g && {
    tool: str(g.tool),
    provider: str(g.provider),
    model: str(g.model) ?? (facts?.models.length ? facts.models.join("+") : null),
    op: str(g.op),
    params,
    requestId: str(g.requestId == null ? null : String(g.requestId)),
    // RunComfy: the token slot NAME that ran it ("primary" | "spare1" | "spare2"), never the value.
    ...(str(g.tokenSlot) ? { tokenSlot: str(g.tokenSlot) } : {}),
  };
  const p = input.prompt && typeof input.prompt === "object" ? input.prompt : null;
  const sent = typeof p?.sent === "string" ? p.sent : null;
  const prompt = p && {
    user: typeof p.user === "string" ? p.user : null,
    sent,
    sha256: sent != null ? sha256(Buffer.from(sent)) : (facts?.sha256 ?? null),
  };
  const refs = storeRefBlobs(repoRoot, input.refs, { fsLike });
  return {
    type: "created",
    file,
    origin: input.origin,
    provenance: "recorded",
    confidence: confidenceOf(input.origin, refs, generator, prompt),
    actor: pickActor(input.actor),
    generator,
    prompt,
    refs,
    cost: pickCost(input.cost),
    parents: Array.isArray(input.parents) ? input.parents.filter(str) : [],
    label: str(input.label),
    assetKey: str(input.assetKey),
    character: str(input.character),
    artDirectionFingerprint: str(input.artDirectionFingerprint),
    source: pickSource(input.source),
  };
}
