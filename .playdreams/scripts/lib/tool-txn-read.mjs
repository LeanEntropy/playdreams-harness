// tool-txn-read — the READ side of the tool-update journals (lib/tool-txn.mjs): list them and the
// SessionStart lines for an interrupted update or a Unity update waiting for the editor. File reads
// only — the banner path imports this, never the writer (which pulls in telemetry).
import nodeFs from "node:fs";
import nodePath from "node:path";
import { TOOL_CURRENCY_DIR } from "./update-lock.mjs";

export const TXN_DIR = `${TOOL_CURRENCY_DIR}/txn`;
const readJson = (fs, p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

/** Every journal, oldest first. */
export function listTxns(root, { fs = nodeFs } = {}) {
  const dir = nodePath.join(root, TXN_DIR);
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }
  return names
    .map((n) => readJson(fs, nodePath.join(dir, n)))
    .filter((j) => j?.id)
    .sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));
}

/** Journals a crash left mid-step: no outcome yet (the waiting outcomes are not interrupted). */
export const interruptedTxns = (root, opts) =>
  listTxns(root, opts).filter((j) => !j.outcome && !j.superseded);

/** The banner's interrupted-update lines. File reads only. */
export function interruptedLines(root, opts) {
  const out = [];
  for (const j of interruptedTxns(root, opts))
    out.push(
      `[tools] ! an update of ${j.tool} was interrupted. Run: node .playdreams/scripts/tool-currency.mjs recover`,
    );
  for (const j of listTxns(root, opts).filter((t) => t.outcome === "pending-verify"))
    out.push(
      `[tools] a ${j.tool} update waits for the Unity editor: open the project, then run: node .playdreams/scripts/tool-currency.mjs recover`,
    );
  return out;
}
