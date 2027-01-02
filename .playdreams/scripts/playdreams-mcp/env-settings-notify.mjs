// After a Keys save: the worker's env-changed / env-ack channel to the main thread. Names only, never a value.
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
