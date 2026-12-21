// After a Keys save: which stdio MCP servers read a changed key (they need a reconnect), and the
// worker's env-changed / env-ack channel to the main thread. Names only, never a value.
import nodeFs from "node:fs";
import nodePath from "node:path";

/** The stdio MCP servers (mcp-env-launch.mjs `--map DEST=SRC`) that read one of `keys`. */
export function serversReading(home, keys, fs = nodeFs) {
  if (!keys.length) return [];
  let servers;
  try {
    servers = JSON.parse(fs.readFileSync(nodePath.join(home, ".mcp.json"), "utf8")).mcpServers;
  } catch {
    return [];
  }
  const want = new Set(keys);
  return Object.entries(servers ?? {})
    .filter(([, s]) => Array.isArray(s?.args) && s.args.some((a) => /mcp-env-launch\.mjs$/.test(a)))
    .filter(([, s]) =>
      s.args.some((a, i) => s.args[i - 1] === "--map" && want.has(String(a).split("=")[1])),
    )
    .map(([name]) => name)
    .sort();
}

/**
 * The worker side of the env pick-up: envChanged(keys) posts { type: "env-changed", id, keys }
 * (names only) and resolves true on the main thread's { type: "env-ack", id }, false after 2 s.
 */
export function envAckChannel(port, emit, timeoutMs = 2000) {
  const waiting = new Map();
  port?.on("message", (m) => {
    if (m?.type === "env-ack") waiting.get(m.id)?.(true);
  });
  let n = 0;
  return (keys) =>
    new Promise((done) => {
      const id = `env_${++n}`;
      const finish = (v) => {
        clearTimeout(t);
        waiting.delete(id);
        done(v);
      };
      const t = setTimeout(() => finish(false), timeoutMs);
      t.unref?.();
      waiting.set(id, finish);
      emit({ type: "env-changed", id, keys });
    });
}
