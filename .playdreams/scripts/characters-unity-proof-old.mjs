// characters-unity-proof-old — the last step of characters-unity-proof.mjs with --old-runtime: the
// package of an earlier release imports the manifest the studio publishes now. The proof's own tests
// use the current catalog, so they go first, and the catalog is made anew.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { replaceRuntime } from "./characters-proof-runtime.mjs";
import { IMPORTED } from "./characters-unity-proof-checks.mjs";

const CATALOG = "Assets/Characters/PlayDreamsCharacters.asset";

/** `run()` starts Unity's ImportBatch once → { status, reason, log }. */
export function oldPackageCheck({ project, tag, files, run, expected }) {
  for (const path of ["Assets/PlayDreamsProof", "Assets/PlayDreamsProof.meta", CATALOG])
    rmSync(join(project, path), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  replaceRuntime(join(project, "Packages/com.playdreams.characters"), files);
  const r = run();
  const count = Number(IMPORTED.exec(r.log ?? "")?.[1] ?? 0);
  const wrote = existsSync(join(project, CATALOG));
  // The earlier catalog has no such field, so a value in it would mean the current package ran.
  const current = wrote && readFileSync(join(project, CATALOG), "utf8").includes("valuesJson");
  const ok = r.status === "ok" && count === expected && wrote && !current;
  return {
    id: "old-runtime",
    status: ok ? "pass" : "fail",
    detail: ok
      ? `the ${tag} package imports the manifest with extension values: ${count} character(s)`
      : `${tag}: ${r.status} ${r.reason}; ${count} of ${expected} imported${current ? "; the current package ran" : ""}`,
  };
}
