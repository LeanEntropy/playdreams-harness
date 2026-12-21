#!/usr/bin/env node
// SKILL INSTALL — a drafted SKILL.md becomes a live skill, or nothing changes.
//
//   node .playdreams/scripts/skill-install.mjs install <id> [--root <dir>]
//
// The draft a subagent wrote at .playdreams/var/skill-drafts/<id>/SKILL.md is validated
// (skill-check.mjs), written to the gap's canonical destination (a `local-` project skill, or a
// shipped skill in the dev repo) and projected. A failed projection restores both trees. Then a
// durable checkpoint (`installed`) is written, a project nominates the skill to the harness once
// (an insight; the fingerprint dedupe makes a re-append a no-op), the gap closes, and the staging
// dir is removed last. A run that dies anywhere after the checkpoint resumes from it.
import "./lib/script-run.mjs";
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { appendInsight } from "./harness-insights.mjs";
import { readCandidate, writeCandidate } from "./lesson-events.mjs";
import { findLeak, leakInventory } from "./lesson-leak.mjs";
import { lessonTelemetry } from "./lesson-rollback.mjs";
import { inHarnessDevRepo } from "./lib/dev-repo.mjs";
import { LOCAL_PREFIX } from "./lib/project-skills.mjs";
import { checkDraftText } from "./lib/skill-check.mjs";
import { DRAFTS_DIR, draftPath } from "./lib/skill-offers.mjs";
import { listCanonicalSkills, parseSkill } from "./lib/skills.mjs";
import { build, checkDrift } from "./projection-build.mjs";
import { closeGap, sharedTokens } from "./skill-gap-close.mjs";
import { report, verdict } from "./verdict.mjs";

const TOOL = "skill-install";
const GAP_KIND = "skill-gap";
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const posix = (p) => String(p ?? "").replaceAll("\\", "/");

/** The default projection: build, then the drift check, in this process. A throw is a failure. */
export function projectInProcess(root) {
  try {
    build({ root });
    const diffs = checkDrift(root);
    return { ok: diffs.length === 0, output: diffs.join("\n") };
  } catch (e) {
    return { ok: false, output: e.message };
  }
}

function walkFiles(abs, rel, fsLike, out) {
  for (const e of fsLike.readdirSync(abs, { withFileTypes: true })) {
    const childAbs = join(abs, e.name);
    const childRel = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) walkFiles(childAbs, childRel, fsLike, out);
    else out[childRel] = fsLike.readFileSync(childAbs);
  }
  return out;
}

/** Every file's bytes under `rel` (relative to it), or `existed: false`. */
export function snapshotDir(root, rel, fsLike = nodeFs) {
  const abs = join(root, rel);
  if (!fsLike.existsSync(abs)) return { rel, existed: false, files: {} };
  return { rel, existed: true, files: walkFiles(abs, "", fsLike, {}) };
}

/** Put `rel` back as the snapshot held it: added files go, held bytes return, a new dir is removed. */
export function restoreDir(root, snap, fsLike = nodeFs) {
  const abs = join(root, snap.rel);
  if (!snap.existed) {
    fsLike.rmSync(abs, { recursive: true, force: true });
    return;
  }
  const now = fsLike.existsSync(abs) ? walkFiles(abs, "", fsLike, {}) : {};
  for (const f of Object.keys(now))
    if (!(f in snap.files)) fsLike.rmSync(join(abs, f), { force: true });
  for (const [f, bytes] of Object.entries(snap.files)) {
    fsLike.mkdirSync(join(abs, f, ".."), { recursive: true });
    fsLike.writeFileSync(join(abs, f), bytes);
  }
}

/**
 * The insight a project skill nominates itself with. Every field that names project content is
 * withheld; when name and key both are, the key's sha1 keeps two gaps apart. A truncated leak
 * inventory cannot prove anything clean, so it withholds every field.
 */
export function nominationFor(root, c, { description = "", fsLike = nodeFs } = {}) {
  let inv;
  try {
    inv = leakInventory(root, { fsLike });
  } catch {
    inv = { tokens: [], truncated: true };
  }
  const clean = (s) => !!s && !inv.truncated && !findLeak(s, inv.tokens);
  const name = String(c.proposedName ?? "");
  const key = String(c.queryKey ?? "");
  const slug = basename(posix(c.destination)).replace(new RegExp(`^${LOCAL_PREFIX}`), "");
  const showName = clean(name);
  const showKey = clean(key);
  const keyHash = createHash("sha1").update(key).digest("hex").slice(0, 12);
  const observation = `project skill authored for gap ${c.id}: ${showName ? name : "withheld"} for "${showKey ? key : "withheld"}"${!showName && !showKey ? ` key sha1:${keyHash}` : ""}`;
  const d = String(description).replace(/\s+/g, " ").trim();
  const suggestion = `ship .playdreams/skills/${clean(slug) ? slug : "withheld"}${clean(d) ? `; description: ${d}` : ""}`;
  return { category: "tool-gap", observation, suggestion, severity: "minor", scope: "any-project" };
}

function removeStaging(root, id, fsLike) {
  fsLike.rmSync(join(root, DRAFTS_DIR, id), { recursive: true, force: true });
}

function freshInstall(root, c, { now, fsLike, project, write }) {
  const dir = posix(c.destination);
  if (!dir) throw new Error(`skill gap ${c.id} has no destination`);
  const name = basename(dir);
  const draftAbs = join(root, draftPath(c.id));
  if (!fsLike.existsSync(draftAbs))
    throw new Error(
      `no draft at ${draftPath(c.id)} — the skill-authoring subagent writes it first`,
    );
  const text = fsLike.readFileSync(draftAbs, "utf8").replace(/\r\n?/g, "\n");
  const errors = checkDraftText(text, { name });
  if (errors.length) throw new Error(`draft refused:\n  ${errors.join("\n  ")}`);
  const rel = `${dir}/SKILL.md`;
  if (!sharedTokens(c, rel, text).length)
    throw new Error(
      `draft refused: it shares no token with the gap (key "${c.queryKey}", name "${c.proposedName}")`,
    );
  if (fsLike.existsSync(join(root, dir)))
    throw new Error(`draft refused: ${dir} already exists — an install never overwrites a skill`);
  const twin = listCanonicalSkills(root).find((s) => s.name === name);
  if (twin) throw new Error(`draft refused: a skill named ${name} already exists at ${twin.dir}`);
  const snaps = [
    snapshotDir(root, dir, fsLike),
    snapshotDir(root, `.claude/skills/${name}`, fsLike),
  ];
  fsLike.mkdirSync(join(root, dir), { recursive: true });
  fsLike.writeFileSync(join(root, rel), text);
  let r;
  try {
    r = project(root);
  } catch (e) {
    r = { ok: false, output: e.message };
  }
  if (!r?.ok) {
    for (const s of snaps) restoreDir(root, s, fsLike);
    throw new Error(`projection failed; both trees restored:\n${r?.output ?? ""}`);
  }
  const installed = { path: rel, sha256: sha256(Buffer.from(text, "utf8")), at: now() };
  const next = { ...c, installed };
  write(root, next, { fsLike });
  lessonTelemetry(
    root,
    { subkind: GAP_KIND, action: "installed", role: c.role, id: c.id, key: c.queryKey },
    { fsLike, now },
  );
  return next;
}

/** The Install state machine (one gap). A refusal throws; see the header for what each state does. */
export function installDraft(
  root,
  id,
  {
    now = () => new Date().toISOString(),
    fsLike = nodeFs,
    project = projectInProcess,
    append = appendInsight,
    write = writeCandidate,
  } = {},
) {
  let c = readCandidate(root, id, { fsLike });
  if (!c)
    throw new Error(`no skill gap "${id}" — node .playdreams/scripts/skill-author.mjs offers`);
  if (c.kind !== GAP_KIND) throw new Error(`candidate ${id} is a lesson, not a skill gap`);
  if (c.status === "closed") {
    removeStaging(root, id, fsLike);
    const installed = c.installed?.path ?? c.authoredPath ?? "";
    return { ok: true, id, installed, insight: c.nominated ?? null, resumed: false, noop: true };
  }
  if (c.status !== "accepted-open")
    throw new Error(`skill gap ${id} is ${c.status} — expected accepted-open`);
  const resumed = !!c.installed;
  if (!resumed) c = freshInstall(root, c, { now, fsLike, project, write });
  else {
    const abs = join(root, c.installed.path);
    if (!fsLike.existsSync(abs) || sha256(fsLike.readFileSync(abs)) !== c.installed.sha256)
      throw new Error(
        `${c.installed.path} changed since install (or is missing) — restore it, or decline ${id}`,
      );
  }
  if (!c.nominated) {
    let nominated = "dev-repo";
    if (!inHarnessDevRepo(root, fsLike)) {
      const text = fsLike.readFileSync(join(root, c.installed.path), "utf8");
      const description = parseSkill(text)?.fields.description ?? "";
      nominated = append(nominationFor(root, c, { description, fsLike }), {
        root,
        fsLike,
      }).fingerprint;
    }
    c = { ...c, nominated };
    write(root, c, { fsLike });
  }
  closeGap(root, id, {
    authored: c.installed.path,
    now,
    fsLike,
    run: () => ({ ok: true, output: "" }),
  });
  removeStaging(root, id, fsLike);
  const insight = c.nominated === "dev-repo" ? null : c.nominated;
  return { ok: true, id, installed: c.installed.path, insight, resumed };
}

const USAGE = "usage: skill-install.mjs install <id> [--root <dir>]";

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--root");
  const root = at >= 0 && argv[at + 1] ? argv[at + 1] : process.cwd();
  const pos = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--root");
  const [cmd, id] = pos;
  if (cmd !== "install" || !id)
    process.exit(report(TOOL, verdict({ status: "fail", reason: USAGE })));
  let r;
  try {
    r = installDraft(root, id);
  } catch (e) {
    process.exit(report(TOOL, verdict({ status: "fail", subject: id, reason: e.message })));
  }
  const detail = r.noop
    ? "already closed"
    : `installed ${r.installed}${r.resumed ? " (resumed)" : ""}; gap closed${r.insight ? `; nominated ${r.insight}` : ""}`;
  process.exit(
    report(
      TOOL,
      verdict({ status: "pass", checked: 1, of: 1, unit: "skill gap(s)", subject: id, detail }),
    ),
  );
}
