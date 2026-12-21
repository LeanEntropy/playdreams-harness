// Node 22.12-safe stand-ins for newer built-ins, so nothing on the MCP / studio load path needs
// JSON import attributes or crypto.hash (Node 21.7+).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
/** Parse a JSON file by its path relative to the plugin root. */
export const readJson = rel => JSON.parse(readFileSync(join(root, rel), "utf8"));
/** Same result as crypto.hash(algorithm, data, encoding = "hex"). */
export function hash(algorithm, data, encoding = "hex") {
  const h = createHash(algorithm).update(data);
  return encoding === "buffer" ? h.digest() : h.digest(encoding);
}
