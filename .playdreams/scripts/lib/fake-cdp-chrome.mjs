// A fake headless Chrome for tests (never a real browser): `spawnFn` stands in for
// its process, and `connectFn` answers the CDP calls launchPage and a capture
// make, with `png` as the screenshot. `calls` records every method; `profiles` every profile dir.
// A plain module, NOT a *.test.mjs.

export function fakeChrome({ png, evaluate = true } = {}) {
  const calls = [];
  const profiles = [];
  const children = [];
  const spawnFn = (_path, args) => {
    const dir = args
      .find((a) => a.startsWith("--user-data-dir="))
      ?.slice("--user-data-dir=".length);
    profiles.push(dir);
    const child = { killed: false, kill: () => (child.killed = true), on() {} };
    children.push(child);
    return child;
  };
  const result = (method) => {
    if (method === "Target.createTarget") return { targetId: "t1" };
    if (method === "Target.attachToTarget") return { sessionId: "s1" };
    if (method === "Runtime.evaluate") return { result: { value: evaluate } };
    if (method === "Page.captureScreenshot") return { data: Buffer.from(png).toString("base64") };
    return {};
  };
  const connectFn = () => {
    let onText = () => {};
    return {
      onText: (cb) => {
        onText = cb;
      },
      send(text) {
        const msg = JSON.parse(text);
        calls.push({ method: msg.method, params: msg.params });
        setImmediate(() => onText(JSON.stringify({ id: msg.id, result: result(msg.method) })));
      },
      close() {},
    };
  };
  return { spawnFn, connectFn, calls, profiles, children, discoverBrowser: () => FAKE_BROWSER };
}

export const FAKE_BROWSER = { path: "fake-chrome", kind: "chrome" };
