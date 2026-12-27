// studio — open Art Studio without a Claude Code or Codex session.
//   node .playdreams/scripts/studio.mjs open [--route gallery|sprites|images|models|settings|keys] [--section keys|<group>]
// (default gallery; --route keys lands on the Keys page, the owner's key editor; a --section implies keys)
// Reuses the studio host a playdreams server already runs for this project (that host opens the
// browser with a fresh one-time code). With none running, this process takes the host lock the way
// the playdreams server does (studio-host-lock.mjs), serves the studio in-process, opens the browser
// with a one-time code and keeps serving until Ctrl+C. It never registers a chat link of its own:
// chat waits for a real session, and the first one that connects receives it. No code, token or
// URL is ever printed: only the opened message and the port, for diagnostics. The opened tab's edit
// target is the cwd's checkout (studio_open's workdir): its manual edits save where you ran this.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { projectRoot } from "./playdreams-mcp/config.mjs";
import { createLinkClient } from "./playdreams-mcp/link-client.mjs";
import { createStudioApp } from "./playdreams-mcp/studio-app.mjs";
import {
  acquireHostLock,
  attachToHost,
  homePaths,
  hostUrl,
  newLinkId,
  nodeFs,
  readHostFile,
  removeHostFile,
  removeLegacyHostFiles,
  writeHostFile,
} from "./playdreams-mcp/studio-host.mjs";
import { readBranch } from "./playdreams-mcp/studio-runtime.mjs";
import { openStudioTab } from "./playdreams-mcp/studio-tab-open.mjs";
import { KEYS_SECTIONS } from "./playdreams-mcp/studio-tools.mjs";
import { TABS } from "./sprite-studio-assets/studio-reducer.js";
import { studioRunRoot } from "./sprite-studio-paths.mjs";
import { report, verdict } from "./verdict.mjs";

const TOOL = "studio";
export const USAGE =
  "usage: studio.mjs open [--route gallery|sprites|images|models|settings|keys] [--section keys|<group>]";

/** argv → { cmd: "open", route, section? } | { error }. A section implies the keys route. */
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (cmd !== "open") return { error: USAGE };
  let route;
  let section;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--route") route = rest[++i];
    else if (a.startsWith("--route=")) route = a.slice(8);
    else if (a === "--section") section = rest[++i];
    else if (a.startsWith("--section=")) section = a.slice(10);
    else return { error: `${USAGE} (unknown argument: ${a})` };
  }
  route ??= section === undefined ? "gallery" : "keys";
  if (!TABS.includes(route)) return { error: `unknown route "${route}": ${TABS.join(", ")}` };
  if (section === undefined) return { cmd, route };
  if (!KEYS_SECTIONS.includes(section))
    return { error: `unknown section "${section}": ${KEYS_SECTIONS.join(", ")}` };
  // Keys moved off Settings: an old --route settings --section keys still lands on the Keys page.
  if (route === "settings") route = "keys";
  if (route !== "keys") return { error: `--section ${section} is a Keys page section` };
  return { cmd, route, section };
}

// studio_open's args; a section only when one was asked for (older hosts refuse the field).
const openArgs = (route, section, workdir) => ({
  route,
  ...(section ? { section } : {}),
  ...(workdir === undefined ? {} : { workdir }),
});

function harnessVersion(root) {
  try {
    const v = JSON.parse(readFileSync(join(root, ".playdreams", "harness-version.json"), "utf8"));
    return typeof v?.version === "string" ? v.version : null;
  } catch {
    return null;
  }
}

async function serveHost(root, home, lock, o) {
  const { fs, linkId, opener, route, section, cwd, log, storeDeps } = o;
  const dir = homePaths(home).dir;
  let app;
  try {
    app = await createStudioApp({
      root,
      generation: lock.nonce,
      hostLinkId: linkId,
      preferredPort: (await readHostFile(dir, fs))?.port ?? 0,
      opener,
      ...(storeDeps ? { storeDeps } : {}),
    });
  } catch (e) {
    await lock.release();
    throw e;
  }
  await removeLegacyHostFiles(dir, fs);
  await writeHostFile(
    dir,
    {
      nonce: lock.nonce,
      url: hostUrl(app.port),
      port: app.port,
      pid: process.pid,
      startedAt: new Date().toISOString(),
      hostLinkId: linkId,
      harnessVersion: harnessVersion(root),
    },
    fs,
  );
  const close = async () => {
    await app.close();
    await removeHostFile(dir, lock.nonce, fs);
    await lock.release();
  };
  try {
    await app.invoke("studio_open", openArgs(route, section, cwd), { via: "mcp" });
  } catch (e) {
    await close(); // else it would keep serving a studio that nobody can see
    throw e;
  }
  log(`The studio is open in your browser (port ${app.port}). Ctrl+C to stop.`);
  log("A Claude Code or Codex session started in this project joins it and answers its chat.");
  return { role: "host", port: app.port, generation: lock.nonce, app, close };
}

async function reuseHost(root, host, { linkId, route, section, cwd, log, fetchImpl }) {
  const client = createLinkClient({
    port: host.port,
    token: host.token,
    generation: host.nonce,
    link: {
      linkId,
      pid: process.pid,
      client: "studio-cli",
      branch: readBranch(root),
      startedAt: new Date().toISOString(),
      session: null,
      channel: false,
    },
    fetchImpl,
  });
  try {
    await client.register();
    // The running host mints the code and opens the browser itself.
    // A host started before studio_open took workdir (or section) refuses it (BAD_ARGS): retry
    // with less, down to the route alone.
    const tries = [openArgs(route, section, cwd), openArgs(route, undefined, cwd), { route }];
    for (let i = 0; ; i++) {
      try {
        await client.action("studio_open", tries[i]);
        break;
      } catch (e) {
        if (e?.code !== "BAD_ARGS" || i === tries.length - 1) throw e;
      }
    }
    log(`The studio is open in your browser (port ${host.port}).`);
    log(`It is served by the studio host already running for this project (pid ${host.host.pid}).`);
    return { role: "reused", port: host.port, generation: host.nonce, close: async () => {} };
  } finally {
    client.stop();
  }
}

/**
 * openStudio({ root, route, section, cwd, opener, log, fs, net, storeDeps, fetchImpl, attachWaitMs })
 * → { role: "host" | "reused", port, generation, app?, close() }. The host lock comes first: only
 * its holder serves (and mints the token); any other launch attaches and writes nothing. `opener`
 * is used only when this process becomes the host; a reused host opens with its own.
 */
export async function openStudio(o = {}) {
  const { root = projectRoot(), section, opener = openStudioTab } = o;
  const route = o.route ?? (section ? "keys" : "gallery");
  const { log = (s) => console.log(s), fs = nodeFs, fetchImpl = fetch, net } = o;
  const cwd = o.cwd ?? process.cwd();
  const home = studioRunRoot(root);
  const linkId = newLinkId();
  const stores = { storeDeps: o.storeDeps };
  const serve = (lock) =>
    serveHost(root, home, lock, { fs, linkId, opener, route, section, cwd, log, ...stores });
  const r = await acquireHostLock(home, { net });
  if (r.held) return serve(r);
  const a = await attachToHost(home, r.holder, { net, waitMs: o.attachWaitMs });
  if (a.lock) return serve(a.lock);
  return reuseHost(root, a, { linkId, route, section, cwd, log, fetchImpl });
}

async function main(argv = process.argv.slice(2)) {
  const log = (s) => console.log(s);
  const fail = (reason) => report(TOOL, verdict({ status: "fail", reason }), { log, error: log });
  const args = parseArgs(argv);
  if (args.error) return fail(args.error);
  let s;
  try {
    s = await openStudio({ route: args.route, section: args.section });
  } catch (e) {
    return fail(e?.message ?? String(e));
  }
  if (s.role !== "host") return 0;
  const stop = async () => {
    await s.close();
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return new Promise(() => {}); // serve until Ctrl+C
}

if (isEntrypoint(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  });
}
