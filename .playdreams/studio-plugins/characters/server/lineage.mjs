import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { hash, readJson } from "./node-compat.mjs";
import { join, relative } from "node:path";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/lineage.json");

export const digest = bytes => hash("sha256",bytes);

export function validateStep(step) {
  if (!matches(schema,step) || !step.id.startsWith("s-" + step.char + "-") ||
      step.id.length !== step.char.length + 5) throw new Error("Invalid lineage record");
  const tasks = new Set();
  for (const {provider} of step.tasks) {
    if (tasks.has(provider.task)) throw new Error("Duplicate task");
    tasks.add(provider.task);
  }
  for (const file of [...step.inputs,...step.outputs]) {
    if (file.store && !file.store.startsWith("sources/" + file.sha256.slice(0,8) + "-"))
      throw new Error("Invalid source address");
    if (!!file.candidateArtId !== !!file.candidateConfidence)
      throw new Error("Missing candidate confidence");
  }
  for (const file of step.outputs) {
    if (file.producer && !tasks.delete(file.producer)) throw new Error("Unknown or repeated producer");
  }
  if (tasks.size && step.kind !== "rig-check") throw new Error("Missing task output");
}

// Offline only. Caller supplies trusted local bytes, never paths from an HTTP request.
// Repeating an import may reuse identical files but cannot replace them.
export function backfill({paths},step,blobs) {
  validateStep(step);
  const dir = join(paths.characters,step.char);
  const entries = [];
  for (const file of step.outputs) {
    if (!file.store) continue;
    const bytes = blobs.get(file.sha256);
    if (!Buffer.isBuffer(bytes) || digest(bytes) !== file.sha256 ||
        bytes.toString("ascii",0,42).startsWith("version https://git-lfs.github.com/spec/"))
      throw new Error("Missing or changed source");
    entries.push([file.store,bytes]);
  }
  entries.push(["lineage/" + step.id + ".json",Buffer.from(JSON.stringify(step,null,2)+"\n")]);
  for (const folder of [dir,join(dir,"sources"),join(dir,"lineage")]) {
    if (folder !== dir) {
      try { mkdirSync(folder); } catch (e) { if (e.code !== "EEXIST") throw e; }
    }
    if (!lstatSync(folder).isDirectory() || relative(folder,realpathSync.native(folder)))
      throw new Error("Invalid backfill directory");
  }
  for (const [name,data] of entries) {
    const path = join(dir,name);
    try { writeFileSync(path,data,{flag:"wx"}); }
    catch (e) {
      if (e.code !== "EEXIST" || !lstatSync(path).isFile() || !readFileSync(path).equals(data))
        throw new Error("Immutable backfill conflict");
    }
  }
}
