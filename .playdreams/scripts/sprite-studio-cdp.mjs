// Headless Chrome over the DevTools protocol on Node 20: the binary comes from store-image-baker's
// discoverBrowser, the socket from sprite-studio-ws.mjs. One browser socket, one flattened page.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { spawn } from "./lib/env-child.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";
import { connectWebSocket } from "./sprite-studio-ws.mjs";

export function cdpChromeArgs({ browser, userDataDir, width, height }) {
  const args = browser.kind === "chrome-headless-shell" ? [] : ["--headless=new"];
  args.push(
    "--disable-gpu",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    "about:blank",
  );
  return args;
}

export function parseDevToolsActivePort(text) {
  const [portLine, path] = String(text).split(/\r?\n/);
  const port = Number(portLine);
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !path?.startsWith("/devtools/browser/")
  )
    return null;
  return { port, path };
}

async function waitForActivePort(file, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const parsed = existsSync(file) ? parseDevToolsActivePort(readFileSync(file, "utf8")) : null;
    if (parsed) return parsed;
    await sleep(50);
  }
  return null;
}

// `profileRoot` keeps the Chrome profile inside the project (the studio passes
// .playdreams/var/tmp/studio-chrome/); `spawnFn` / `connectFn` are test seams for a fake Chrome.
export async function launchPage({
  browser,
  width = 1440,
  height = 900,
  timeoutMs = 20000,
  profileRoot,
  spawnFn = spawn,
  connectFn = connectWebSocket,
}) {
  const userDataDir = profileRoot
    ? mkdtempSync(join(profileRoot, "p-"))
    : makeProjectTempDir("ss-cdp-");
  const child = spawnFn(browser.path, cdpChromeArgs({ browser, userDataDir, width, height }), {
    stdio: "ignore",
    windowsHide: true,
  });
  const cleanup = () => {
    child.kill();
    try {
      rmSync(userDataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // Windows can hold the profile briefly after the kill; a leftover temp dir is harmless.
    }
  };
  const endpoint = await waitForActivePort(join(userDataDir, "DevToolsActivePort"), timeoutMs);
  if (!endpoint) {
    cleanup();
    return { ok: false, reason: `${browser.kind} did not open a DevTools port` };
  }
  let ws;
  try {
    ws = await connectFn(`ws://127.0.0.1:${endpoint.port}${endpoint.path}`);
  } catch (e) {
    cleanup();
    return { ok: false, reason: `the DevTools socket did not open: ${e.message}` };
  }
  let nextId = 1;
  const waiting = new Map();
  ws.onText((text) => {
    const msg = JSON.parse(text);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(`CDP ${msg.error.message}`));
    else w.resolve(msg.result);
  });
  const send = (method, params = {}, sessionId = null) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = {
    send: (method, params) => send(method, params, sessionId),
    async evaluate(expression) {
      const r = await send(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        sessionId,
      );
      if (r.exceptionDetails)
        throw new Error(
          `the page threw: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
        );
      return r.result.value;
    },
    close() {
      ws.close();
      cleanup();
    },
  };
  await page.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  return { ok: true, page };
}

export async function waitForSelector(page, selector, timeoutMs = 15000) {
  const expression = `Boolean(document.querySelector(${JSON.stringify(selector)}))`;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await page.evaluate(expression)) return true;
    await sleep(100);
  }
  return false;
}

export async function screenshot(page) {
  const { data } = await page.send("Page.captureScreenshot", { format: "png" });
  return Buffer.from(data, "base64");
}

/** Put absolute file paths into an <input type=file> — a DevTools call, never an HTTP request. */
export async function setFileInput(page, selector, files) {
  const { root } = await page.send("DOM.getDocument", { depth: 1 });
  const { nodeId } = await page.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error(`no element matches ${selector}`);
  await page.send("DOM.setFileInputFiles", { nodeId, files });
}
