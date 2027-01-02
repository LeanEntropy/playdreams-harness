// The session banner's persona lines (agent base/role-layer plan D11, U6; Task 3.7): a persona still
// in the legacy format (a customized agent.md the role-layer update could not replace) is named —
// base updates do not reach it — and an unreadable capabilities.json is named while role-layer
// personas depend on it (their agents stay at the last projection). Cheap: per persona one
// existence check and a 200-byte read; one capabilities read only when a role layer exists. No
// spawn. Never throws; null when there is nothing to say.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { personaIds } from "./roles.mjs";

export const CAPS_LINE =
  "[personas] capabilities.json unreadable — agents kept at their last projection";
export const legacyLine = (id) =>
  `[personas] ${id}: customized legacy persona — base updates do not reach it; take the role layer and move your lines to .playdreams/var/${id}/persona.md`;
// A legacy persona while the projector waits as a sidecar: the update held it with the projector
// (template-manifest group "personas"), whether or not it was customized.
export const heldLine = (id) =>
  `[personas] ${id}: held at its old version with your customized projection-build.mjs — adopt projection-build.mjs.harness-new, then rerun the update`;
const LEAD_SIDECAR = [".playdreams", "scripts", "projection-build.mjs.harness-new"];

const HEAD_BYTES = 200;

function head(fsLike, abs) {
  let fd;
  try {
    fd = fsLike.openSync(abs, "r");
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fsLike.readSync(fd, buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fsLike.closeSync(fd);
  }
}

/** The [personas] lines for `root`, joined, or null. */
export function personaBannerLines(root = ".", { fsLike = nodeFs, ids } = {}) {
  try {
    const lines = [];
    let roleLayer = false;
    let held = null; // one existence check, only once a legacy persona is found
    for (const id of ids ?? personaIds()) {
      const abs = nodePath.join(root, ".playdreams", "personas", id, "agent.md");
      if (!fsLike.existsSync(abs)) continue;
      const h = head(fsLike, abs);
      if (h == null || !h.startsWith("---")) continue;
      if (/^layer:[ \t]*role[ \t]*\r?$/m.test(h)) roleLayer = true;
      else {
        held ??= fsLike.existsSync(nodePath.join(root, ...LEAD_SIDECAR));
        lines.push(held ? heldLine(id) : legacyLine(id));
      }
    }
    if (roleLayer) {
      try {
        const caps = nodePath.join(root, ".playdreams", "personas", "capabilities.json");
        const doc = JSON.parse(fsLike.readFileSync(caps, "utf8"));
        if (!doc || typeof doc.roles !== "object") lines.push(CAPS_LINE);
      } catch {
        lines.push(CAPS_LINE);
      }
    }
    return lines.length ? lines.join("\n") : null;
  } catch {
    return null;
  }
}
