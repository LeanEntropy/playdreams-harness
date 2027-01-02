// art-gen's job inputs: the --batch / --layers JSON files read into the job's items, and the
// Images-page subject. Split out of art-gen.mjs at the 300-line cap.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRel } from "./art-gen-job-plan.mjs";

const slug = (s) =>
  String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

/** The Images-page subject: --subject, else the character or label as a slug, else "image". */
function withSubject(args) {
  if (args.subject || args.characterId) return args;
  const s = slug(args.character || args.label);
  return { ...args, subject: /^[a-z]/.test(s) ? s : "image" };
}

const refOf = (r) =>
  typeof r === "string"
    ? { role: r.slice(0, r.indexOf(":")), path: r.slice(r.indexOf(":") + 1) }
    : r;

/** --batch / --layers JSON (repo-relative), read in as the job's items. */
export function loadFiles(p, root) {
  const read = (rel, what) =>
    JSON.parse(readFileSync(join(root, repoRel(root, rel, what)), "utf8"));
  const args = { ...p.args };
  if (p.batchPath) {
    const raw = read(p.batchPath, "--batch");
    args.batch = (Array.isArray(raw) ? raw : (raw.items ?? [])).map(
      ({ outPath, out, refs, ...it }) => ({
        ...it,
        ...((out ?? outPath) ? { out: out ?? outPath } : {}),
        ...(refs ? { refs: refs.map(refOf) } : {}),
      }),
    );
  }
  if (p.layersPath) args.layers = [...(args.layers ?? []), ...read(p.layersPath, "--layers")];
  return withSubject(args);
}
