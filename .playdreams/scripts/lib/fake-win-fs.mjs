// A tiny in-memory Windows filesystem for tests that inject `fs`: paths are case-insensitive and
// `links` maps a path prefix to its canonical (junction) target for realpathSync.
const key = (p) => String(p).replaceAll("/", "\\").toLowerCase();

export function fakeWinFs(files = {}, links = {}) {
  const map = new Map(Object.entries(files).map(([p, c]) => [key(p), c]));
  const realpathSync = (p) => {
    const k = key(p);
    for (const [from, to] of Object.entries(links))
      if (k === key(from) || k.startsWith(`${key(from)}\\`))
        return to + String(p).slice(from.length);
    return String(p);
  };
  return {
    existsSync: (p) => map.has(key(p)),
    readFileSync: (p) => {
      if (!map.has(key(p))) throw Object.assign(new Error(`ENOENT ${p}`), { code: "ENOENT" });
      return map.get(key(p));
    },
    realpathSync,
  };
}
