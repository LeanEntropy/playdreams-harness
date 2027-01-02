// CLOSING A SKILL GAP — the authoring actually happened, and it is THIS gap's authoring.
//
// Accepted is not authored, and "a canonical file exists" is not "this gap was authored": any
// pre-existing skill would have closed any gap. So `close` binds the file to the proposal, and
// every half is CHECKED, never taken on the word of whoever ran the verb:
//   1. the path is under one of the ROLE's canonical target dirs (lesson-routes.mjs), or is the
//      proposal's own destination;
//   2. it exists;
//   3. it shares at least one non-stopword token with the gap's query key / proposed name — read
//      from its basename, its title (first `#` heading) and its frontmatter name/description;
//   4. it is NEW or CHANGED since the gap was proposed (file mtime, else the last git commit);
//   5. `projection-build.mjs --check` passes (a canonical file with no rebuilt projection is not live).
// Each refusal names the condition that failed.
import nodeFs from "node:fs";
import { basename, join } from "node:path";
import { lessonTelemetry } from "./lesson-apply.mjs";
import { appendAudit, readCandidate, writeCandidate } from "./lesson-events.mjs";
import { GAP_AUTHOR_DIRS_BY_ROLE, isAuthorableForRole } from "./lesson-routes.mjs";
import { execFileSync } from "./lib/env-child.mjs";
import { spawnEnvForTests } from "./lib/test-tmp.mjs";
import { localDocTerms } from "./skill-gap-catalogue.mjs";
import { normalizeTokens } from "./skill-gap-keys.mjs";

export const GAP_KIND = "skill-gap";

/** Default runner for the projection check: a child process at the project root, output captured. */
export function projectionRunner(root) {
  // NODE_TEST_CONTEXT stripped — see lib/test-tmp.mjs's header for what inheriting it costs.
  const env = spawnEnvForTests();
  return (argv) => {
    try {
      return {
        ok: true,
        output: execFileSync(process.execPath, argv, {
          cwd: root,
          stdio: "pipe",
          encoding: "utf8",
          env,
        }),
      };
    } catch (e) {
      return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}` || e.message };
    }
  };
}

/** The last commit touching `rel`, ISO, or "" when git cannot say (no repo, untracked, no git). */
export function gitLastCommitIso(root, rel, exec = execFileSync) {
  try {
    return String(
      exec("git", ["-C", root, "log", "-1", "--format=%cI", "--", rel], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    ).trim();
  } catch {
    return "";
  }
}

/**
 * Was `rel` created or changed after `sinceIso`? mtime first (cheap, covers uncommitted work),
 * then the last git commit. Unparseable inputs read as "not proven changed".
 */
export function changedSince(root, rel, sinceIso, { fsLike = nodeFs, exec = execFileSync } = {}) {
  const since = Date.parse(sinceIso ?? "");
  if (!Number.isFinite(since)) return false;
  try {
    if (fsLike.statSync(join(root, rel)).mtimeMs > since) return true;
  } catch {
    /* fall through to git */
  }
  const commit = Date.parse(gitLastCommitIso(root, rel, exec));
  return Number.isFinite(commit) && commit > since;
}

/** Tokens the gap is about, and tokens the file says it is about; the overlap must be non-empty. */
export function sharedTokens(candidate, rel, text) {
  const gap = new Set(
    normalizeTokens(`${candidate.queryKey ?? ""} ${candidate.proposedName ?? ""}`),
  );
  const file = normalizeTokens(
    `${rel.split("/").slice(-2).join(" ")} ${basename(rel)} ${localDocTerms(text)}`,
  );
  return file.filter((t) => gap.has(t));
}

function loadGap(root, id, fsLike) {
  const c = readCandidate(root, id, { fsLike });
  if (!c)
    throw new Error(`no candidate "${id}" — node .playdreams/scripts/lesson-propose.mjs list`);
  if (c.kind !== GAP_KIND) throw new Error(`candidate ${id} is a lesson, not a skill gap`);
  if (c.status !== "accepted-open")
    throw new Error(`skill gap ${id} is ${c.status} — expected accepted-open`);
  return c;
}

export function closeGap(
  root,
  id,
  {
    authored,
    now = () => new Date().toISOString(),
    fsLike = nodeFs,
    run = projectionRunner(root),
    exec = execFileSync,
  } = {},
) {
  const c = loadGap(root, id, fsLike);
  const rel = String(authored ?? "")
    .replace(/\\/g, "/")
    .trim();
  const ownDest = c.destination && rel.startsWith(`${String(c.destination).replace(/\\/g, "/")}/`);
  if (!ownDest && !isAuthorableForRole(rel, c.role))
    throw new Error(
      `--authored must be under ${c.destination}/ or a ${c.role} canonical dir (${(GAP_AUTHOR_DIRS_BY_ROLE[c.role] ?? []).join(", ")}) — got "${rel}"`,
    );
  const abs = join(root, rel);
  if (!fsLike.existsSync(abs))
    throw new Error(`--authored ${rel} does not exist — a gap is closed by a file, not by a claim`);
  let text = "";
  try {
    text = fsLike.readFileSync(abs, "utf8");
  } catch {
    text = "";
  }
  const shared = sharedTokens(c, rel, text);
  if (!shared.length)
    throw new Error(
      `--authored ${rel} shares no token with the gap (key "${c.queryKey}", name "${c.proposedName}") in its path, title or frontmatter — it does not author THIS gap`,
    );
  if (!changedSince(root, rel, c.proposedAt, { fsLike, exec }))
    throw new Error(
      `--authored ${rel} is not new or changed since the gap was proposed (${c.proposedAt}) — a pre-existing file does not close it`,
    );
  const check = run([".playdreams/scripts/projection-build.mjs", "--check"]);
  if (!check.ok)
    throw new Error(
      `projection-build.mjs --check failed — reproject before closing ${id}:\n${check.output}`,
    );
  const ts = now();
  writeCandidate(
    root,
    { ...c, status: "closed", closedAt: ts, authoredPath: rel, authoredTokens: shared },
    { fsLike },
  );
  appendAudit(root, { id, action: "closed", authored: rel, tokens: shared }, { now, fsLike });
  lessonTelemetry(
    root,
    { subkind: GAP_KIND, action: "closed", role: c.role, id, key: c.queryKey },
    { fsLike, now },
  );
  return { ok: true, id, status: "closed", authored: rel, tokens: shared };
}
