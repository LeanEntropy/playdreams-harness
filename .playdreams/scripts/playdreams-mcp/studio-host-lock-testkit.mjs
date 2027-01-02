// Launch helpers for the single-instance host lock tests: one launch in the holder's order, and a
// settled multi-launch that never leaks a holder.
import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createServer as httpServer } from "node:http";
import { dirname } from "node:path";
import { studioRunRoot } from "../sprite-studio-paths.mjs";
import { hostUrl, writeHostFile } from "./studio-host.mjs";
import { acquireHostLock, attachToHost } from "./studio-host-lock.mjs";
import { answerHello } from "./studio-host-proof.mjs";
import { homePaths } from "./studio-paths.mjs";

export const homeOf = (root) => studioRunRoot(root, { shared: true });

function mintToken(home) {
  const p = homePaths(home).linkToken;
  mkdirSync(dirname(p), { recursive: true });
  const token = randomBytes(32).toString("hex");
  writeFileSync(`${p}.tmp`, token);
  renameSync(`${p}.tmp`, p);
  return token;
}

// One launch, in the holder's order: lock → token → HTTP bind → host.json. Else attach.
export async function launch(root) {
  const home = homeOf(root);
  const r = await acquireHostLock(home);
  if (!r.held) {
    const a = await attachToHost(home, r.holder);
    return { role: "attached", url: a.url, token: a.token };
  }
  return { role: "host", ...(await serveHolder(home, r)) };
}

// The holder's side after the lock: token, HTTP (with the hello proof route), host.json.
export async function serveHolder(home, lock) {
  const token = mintToken(home);
  const proof = { token, nonce: lock.nonce, hostLinkId: "lnk_host" };
  const server = httpServer((req, res) => {
    if (answerHello(req, res, proof)) return;
    res.writeHead(req.headers["x-sprite-studio-token"] === token ? 200 : 401);
    res.end();
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const port = server.address().port;
  const rec = {
    nonce: lock.nonce,
    url: hostUrl(port),
    port,
    pid: process.pid,
    hostLinkId: "lnk_host",
  };
  await writeHostFile(homePaths(home).dir, rec);
  const stopHttp = () => new Promise((ok) => server.close(ok));
  const close = async () => {
    await stopHttp();
    await lock.release();
  };
  return { url: hostUrl(port), port, token, rec, stopHttp, close };
}

// Every launch settles before any assertion, and every host that came up is closed, also when a
// sibling launch threw: a leaked holder HTTP server keeps this file's process alive forever.
export async function launchAll(roots, hosts) {
  const settled = await Promise.allSettled(roots.map(launch));
  for (const s of settled)
    if (s.status === "fulfilled" && s.value.role === "host") hosts.push(s.value);
  const failed = settled.find((s) => s.status === "rejected");
  if (failed) throw failed.reason;
  return settled.map((s) => s.value);
}
