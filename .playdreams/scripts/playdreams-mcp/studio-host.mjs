// The Studio host's record (`host.json`), written only by the host-lock holder
// (studio-host-lock.mjs): `{ protocol, nonce, url, port, pid, hostLinkId, startedAt,
// harnessVersion }`, atomic (temp file + rename in the same dir), removed on exit. The nonce is the
// host instance's identity: links send it as the x-pd-generation header, so a request that reaches
// another host instance on the same port is refused. Every fs call goes through an adapter.
import { randomBytes } from "node:crypto";
import * as fsp from "node:fs/promises";
import { join } from "node:path";
import { HOST_NAME_RE } from "../lib/studio-host-live.mjs";

export { pidAlive } from "../lib/studio-host-live.mjs";
export {
  acquireHostLock,
  attachToHost,
  HostLockError,
  PROTOCOL,
  probeHostLock,
} from "./studio-host-lock.mjs";
export { homePaths, studioPaths } from "./studio-paths.mjs";

import { PROTOCOL } from "./studio-host-lock.mjs";

export const nodeFs = {
  readdir: (d) => fsp.readdir(d),
  readFile: (p) => fsp.readFile(p, "utf8"),
  writeFile: (p, data) => fsp.writeFile(p, data),
  rename: (a, b) => fsp.rename(a, b),
  rm: (p) => fsp.rm(p, { force: true }),
  mkdir: (d) => fsp.mkdir(d, { recursive: true }),
};

export const newLinkId = () => `lnk_${randomBytes(6).toString("hex")}`;

/** The host record in `dir`, or null when absent, unreadable or of another protocol. */
export async function readHostFile(dir, fs = nodeFs) {
  try {
    const v = JSON.parse(await fs.readFile(join(dir, "host.json")));
    return v?.protocol === PROTOCOL && typeof v.nonce === "string" ? v : null;
  } catch {
    return null;
  }
}

/** Write `host.json` atomically. Only the lock holder calls it. On Windows a rename onto a file
 * another process has open (an attacher reading it) fails EPERM/EACCES/EBUSY: retry briefly. */
export async function writeHostFile(dir, record, fs = nodeFs) {
  await fs.mkdir(dir);
  const tmp = join(dir, `.host.${randomBytes(4).toString("hex")}.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify({ ...record, protocol: PROTOCOL })}\n`);
  for (let i = 0; ; i++) {
    try {
      await fs.rename(tmp, join(dir, "host.json"));
      return;
    } catch (err) {
      if (i >= 20 || !["EPERM", "EACCES", "EBUSY"].includes(err?.code)) throw err;
      await new Promise((r) => setTimeout(r, 25 * (i + 1)));
    }
  }
}

/** Remove `host.json` when it is this holder's (same nonce). */
export async function removeHostFile(dir, nonce, fs = nodeFs) {
  const cur = await readHostFile(dir, fs);
  if (cur?.nonce === nonce) await fs.rm(join(dir, "host.json"));
}

/** Remove the `host.gen-*` files of the generation election before protocol 2. Holder only. */
export async function removeLegacyHostFiles(dir, fs = nodeFs) {
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return;
  }
  for (const name of names) if (HOST_NAME_RE.test(String(name))) await fs.rm(join(dir, name));
}

/** `http://127.0.0.1:<port>/` — the one Studio URL a launch prints or returns. */
export const hostUrl = (port) => `http://127.0.0.1:${port}/`;
