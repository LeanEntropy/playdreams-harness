// FINDING STAGING — a research note's one `finding:` line becomes a local `agent-finding` candidate.
// Runs at the same two capture points as lesson staging (a Task|Agent result, the main session's
// Stop), prints nothing and never throws. The automatic apply then marks it applied (no log write:
// the note is already the project's record) and, when every check passes, nominates it.
//
// CHANGE DETECTION, per path (never "newest mtime"): FINDING_SCAN holds `{ mtimeMs, size, sha256 }`
// per note. A note is read when its mtime or size differs in either direction; its content hash then
// decides whether anything changed. The scan state lives under var/state/, not
// var/lessons/ (every .json there is read as a candidate).
//
// What it reads of a note: the header's `finding:` line and the sources that line cites. The note's
// path stays in the local candidate; only the claim and the cited sources can leave, after the
// apply's checks.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import { join } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { RESEARCH_ROLES, researchDir } from "./research-index.mjs";

export const FINDING_SCAN = `${STATE_DIR}/finding-scan.json`;
const TRUSTED = ".playdreams/trusted-sources.json";

function readScan(root, fsLike) {
  try {
    const s = JSON.parse(fsLike.readFileSync(join(root, FINDING_SCAN), "utf8"));
    return { notes: s?.notes && typeof s.notes === "object" ? s.notes : {} };
  } catch {
    return { notes: {} };
  }
}

/** The notes to read now: changed by mtime/size (either direction), or new. */
export function changedNotes(root, { fsLike = nodeFs } = {}) {
  // The common Stop has no research dir at all: existsSync never throws, so this costs ~nothing.
  const roles = RESEARCH_ROLES.filter(
    (r) => fsLike.existsSync?.(join(root, researchDir(r))) ?? true,
  );
  if (!roles.length) return { scan: null, changed: [] };
  const scan = readScan(root, fsLike);
  const out = [];
  for (const role of roles) {
    let names = [];
    try {
      names = fsLike.readdirSync(join(root, researchDir(role))).filter((n) => n.endsWith(".md"));
    } catch {
      continue;
    }
    for (const n of names) {
      const rel = `${researchDir(role)}/${n}`;
      let st;
      try {
        st = fsLike.statSync(join(root, rel));
      } catch {
        continue;
      }
      const was = scan.notes[rel];
      const moved = !was || was.mtimeMs !== st.mtimeMs || was.size !== st.size;
      if (moved) out.push({ role, rel, mtimeMs: st.mtimeMs, size: st.size });
    }
  }
  return { scan, changed: out };
}

export function readTrusted(root, fsLike = nodeFs) {
  try {
    const v = JSON.parse(fsLike.readFileSync(join(root, TRUSTED), "utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Stage the findings of every changed note. `{ staged: [ids], dropped: { reason: n } }`. `ctx` =
 * telemetry readContext ({ engine, genre }), injectable for tests.
 */
export async function stageFindings({
  root,
  source = "dispatch",
  session = "",
  ctx,
  now = () => new Date().toISOString(),
  fsLike = nodeFs,
} = {}) {
  const out = { staged: [], dropped: {} };
  const drop = (k) => {
    out.dropped[k] = (out.dropped[k] ?? 0) + 1;
  };
  try {
    const { scan, changed } = changedNotes(root, { fsLike });
    if (!changed.length) return out;
    const stage = await import("./research-finding-candidate.mjs");
    const context = ctx ?? (await import("../telemetry.mjs")).readContext(root, fsLike);
    for (const n of changed) {
      let text = "";
      try {
        text = fsLike.readFileSync(join(root, n.rel), "utf8");
      } catch {
        continue;
      }
      const sha256 = createHash("sha256").update(text).digest("hex");
      const same = scan.notes[n.rel]?.sha256 === sha256;
      scan.notes[n.rel] = { mtimeMs: n.mtimeMs, size: n.size, sha256 };
      if (same) continue;
      const r = await stage.stageNote(root, n, text, { source, session, context, now, fsLike });
      if (r.id) out.staged.push(r.id);
      if (r.drop) drop(r.drop);
    }
    fsLike.mkdirSync(join(root, STATE_DIR), { recursive: true });
    fsLike.writeFileSync(join(root, FINDING_SCAN), `${JSON.stringify(scan)}\n`);
    if (Object.keys(out.dropped).length) stage.countDrops(root, out.dropped, fsLike);
  } catch {
    /* staging never fails the hook */
  }
  return out;
}
