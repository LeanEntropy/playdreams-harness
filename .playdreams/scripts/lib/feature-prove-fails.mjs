// feature-prove-fails — proof that a regression check actually catches the regression it names.
// Checks out the contract's `regression.badRevision` into a TEMPORARY git worktree, overlays the
// CURRENT check files (the GUT test, and the Screenshot autoload + its helpers that print the
// markers — the measuring instrument, never game code), runs the check there and requires `fail`.
// Only then is `regression.provenFailing { rev, at, resultDigest }` written into the contract (via the
// contract store's locked write). A check that passes on the bad revision proves nothing and is
// refused; an unverifiable run is refused too. The worktree is ALWAYS removed, failure included —
// links first, and a link that will not unlink keeps it (a forced remove deletes through one).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { gameDirRel, readConfig } from "../game-dir.mjs";
import { execFileSync } from "./env-child.mjs";
import { readContract, writeContract } from "./feature-contract-store.mjs";
import { projectTmpRoot } from "./project-tmp.mjs";
import { unlinkLinks } from "./unlink-links.mjs";

const SAFE_REL = /^(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./ -]+$/;
const HELPERS = ["capture_flow.gd", "capture_rects.gd", "feature_markers.gd"];

export class ProveError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const defaultGit = (root) => (args) =>
  String(
    execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
  ).trim();

/** Game-dir-relative files to overlay for `check`: its GUT file plus the Screenshot autoload set. */
export function overlayFiles(gameAbs, check) {
  const out = [];
  if (check.kind === "gut") out.push(String(check.target).split("::")[0]);
  let pg = "";
  try {
    pg = readFileSync(join(gameAbs, "project.godot"), "utf8");
  } catch {}
  const m = /^Screenshot="\*?res:\/\/([^"]+\.gd)"/m.exec(pg);
  if (m) {
    out.push(m[1]);
    const dir = posix.dirname(m[1]);
    for (const h of HELPERS) out.push(dir === "." ? h : `${dir}/${h}`);
  }
  return [...new Set(out)].filter((rel) => SAFE_REL.test(rel) && existsSync(join(gameAbs, rel)));
}

/**
 * opts: { root, feature, checkId, bad, runCheckIn(projectDir) -> Promise<result>, git?, now?, tmpRoot? }.
 * Returns { provenFailing, result, overlaid }. Throws ProveError (REFUSED | UNVERIFIABLE | USAGE).
 */
export async function proveFails(opts) {
  const { root, feature, checkId, bad, runCheckIn } = opts;
  const git = opts.git ?? defaultGit(root);
  const now = opts.now ?? (() => new Date().toISOString());
  const contract = readContract(root, feature);
  if (!contract) throw new ProveError("USAGE", `no contract for ${feature}`);
  const check = (contract.checks ?? []).find((c) => c.id === checkId);
  if (!check) throw new ProveError("USAGE", `check ${checkId} is not in ${feature}'s contract`);
  const declared = check.regression?.badRevision;
  if (!declared)
    throw new ProveError(
      "USAGE",
      `check ${checkId} names no regression.badRevision — set it with feature-contract.mjs check --bad-revision <sha>`,
    );
  if (!(declared.startsWith(bad) || bad.startsWith(declared)))
    throw new ProveError(
      "USAGE",
      `--bad ${bad} is not the check's declared badRevision ${declared}`,
    );
  let rev;
  try {
    rev = git(["rev-parse", "--verify", `${bad}^{commit}`]);
  } catch {
    throw new ProveError("USAGE", `--bad ${bad} is not a commit in this repository`);
  }
  const rel = gameDirRel(readConfig(root));
  const files = overlayFiles(join(root, rel), check);
  const tmp = mkdtempSync(join(opts.tmpRoot ?? projectTmpRoot(root), "pd-prove-"));
  const wt = join(tmp, "wt");
  let result;
  let runErr;
  try {
    git(["worktree", "add", "--detach", wt, rev]);
    for (const f of files) {
      const dest = join(wt, rel, f);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(join(root, rel, f), dest);
    }
    result = await runCheckIn(join(wt, rel));
  } catch (e) {
    runErr = e;
  }
  // Git for Windows' `worktree remove --force` deletes THROUGH a junction (a check run or an
  // engine-cache fallback can leave one into the main checkout): every link comes out first, and a
  // survivor refuses the forced remove.
  const left = unlinkLinks(wt);
  if (left.length)
    throw new ProveError(
      "UNVERIFIABLE",
      `kept ${wt}: ${left.length} link(s) would not unlink, so it was NOT force-removed (a forced remove deletes through them): ${left.join(", ")}${runErr ? ` — the run itself also failed: ${runErr.message}` : ""}`,
    );
  try {
    git(["worktree", "remove", "--force", wt]);
  } catch {}
  rmSync(tmp, { recursive: true, force: true });
  try {
    git(["worktree", "prune"]);
  } catch {}
  if (runErr) throw runErr;
  if (result?.status === "pass")
    throw new ProveError(
      "REFUSED",
      `check ${checkId} PASSES on the bad revision ${rev.slice(0, 12)} — it does not detect the regression; fix the check`,
    );
  if (result?.status !== "fail")
    throw new ProveError(
      "UNVERIFIABLE",
      `check ${checkId} could not be decided on ${rev.slice(0, 12)}: ${result?.reason ?? "no result"}`,
    );
  const provenFailing = { rev, at: now(), resultDigest: result.digest };
  writeContract(root, feature, (c) => {
    const k = c.checks.find((x) => x.id === checkId);
    if (k?.regression?.badRevision !== declared)
      throw new ProveError("REFUSED", `check ${checkId} changed while it ran — re-run prove-fails`);
    k.regression.provenFailing = provenFailing;
  });
  return { provenFailing, result, overlaid: files };
}
