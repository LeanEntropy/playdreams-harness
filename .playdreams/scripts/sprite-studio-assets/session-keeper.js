// The studio's service worker. It answers no page request: it only holds each tab's session keys, in
// memory, so that a reload or a move to another studio page keeps the session (sprite-studio-shell.mjs).
// Anything the browser saves itself (sessionStorage, history, cookies) is on disk, where every program
// of this user can read it, also a game's own code in the protected Godot.
// A tab asks with its own random id. Only a tab that had a session has one, so a bookmark still gets none.
const held = new Map(); // tab id -> { linkToken, pageKey, generation }

/** The browser ends an idle worker, and its memory with it. Another open tab of the same host can lend. */
async function lent(asker, tab, generation) {
  const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const answers = all
    .filter((c) => c.id !== asker)
    .map(
      (c) =>
        new Promise((done, none) => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = (e) => (e.data?.generation === generation && generation ? done(e.data) : none());
          setTimeout(none, 1000);
          c.postMessage({ op: "lend" }, [port2]);
        }),
    );
  const keys = await Promise.any(answers).catch(() => null);
  if (keys) held.set(tab, keys);
  return keys;
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("message", (e) => {
  const { op, tab, keys, generation } = e.data ?? {};
  if (e.source?.type !== "window" || typeof tab !== "string") return;
  if (op === "put") {
    held.set(tab, keys);
    e.ports[0]?.postMessage(true); // the page is ready only now: it can be left without losing them
  }
  if (op === "get")
    e.waitUntil(
      (async () => e.ports[0].postMessage(held.get(tab) ?? (await lent(e.source.id, tab, generation))))(),
    );
});
