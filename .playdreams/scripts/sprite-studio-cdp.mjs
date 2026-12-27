// Headless Chrome over the DevTools protocol on Node 20: the binary comes from store-image-baker's
// discoverBrowser. One connection, one flattened page. The connection is a pair of pipes that only this
// process and its Chrome have: a DevTools port would let any program on the computer read the page, and
// with it the studio's session key.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { spawn } from "./lib/env-child.mjs";
import { makeProjectTempDir } from "./lib/project-tmp.mjs";

export function cdpChromeArgs({ browser, userDataDir, width, height }) {
  const args = browser.kind === "chrome-headless-shell" ? [] : ["--headless=new"];
  args.push(
    "--disable-gpu",
    "--no-sandbox",
    "--no-first-run",
    "--no-default-browser-check",
    "--hide-scrollbars",
    "--force-device-scale-factor=1",
    "--remote-debugging-pipe",
    `--user-data-dir=${userDataDir}`,
    `--window-size=${width},${height}`,
    "about:blank",
  );
  return args;
}

/** DevTools messages over the child's own pipes 3 and 4, each ended by a zero byte. */
function pipeConnection(child) {
  const [, , , write, read] = child.stdio;
  write.on("error", () => {}); // it ended: `onEnd` says so
  let rest = [];
  return {
    send: (text) => write.write(`${text}\0`),
    onText(heard) {
      read.on("data", (chunk) => {
        for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0)) {
          const text = Buffer.concat([...rest, chunk.subarray(0, end)]).toString("utf8");
          rest = [];
          chunk = chunk.subarray(end + 1);
          heard(text);
        }
        if (chunk.length) rest.push(chunk);
      });
    },
    onEnd: (ended) => {
      child.on("error", ended);
      child.on("exit", ended);
    },
    close: () => write.end(),
  };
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
  connectFn = pipeConnection,
}) {
  const userDataDir = profileRoot
    ? mkdtempSync(join(profileRoot, "p-"))
    : makeProjectTempDir("ss-cdp-");
  const child = spawnFn(browser.path, cdpChromeArgs({ browser, userDataDir, width, height }), {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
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
  const chrome = connectFn(child);
  let nextId = 1;
  let ended = false;
  const waiting = new Map();
  chrome.onEnd?.(() => {
    ended = true;
    for (const w of waiting.values()) w.reject(new Error(`${browser.kind} ended`));
    waiting.clear();
  });
  chrome.onText((text) => {
    const msg = JSON.parse(text);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(`CDP ${msg.error.message}`));
    else w.resolve(msg.result);
  });
  const send = (method, params = {}, sessionId = null) =>
    new Promise((resolve, reject) => {
      if (ended) return reject(new Error(`${browser.kind} ended`));
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      chrome.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  let targetId;
  let timer;
  try {
    const late = new Promise((_, no) => {
      timer = setTimeout(no, timeoutMs, new Error("no answer"));
    });
    ({ targetId } = await Promise.race([
      send("Target.createTarget", { url: "about:blank" }),
      late,
    ]));
  } catch (e) {
    cleanup();
    return { ok: false, reason: `${browser.kind} did not start: ${e.message}` };
  } finally {
    clearTimeout(timer);
  }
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
      chrome.close();
      cleanup();
    },
  };
  await page.send("Page.enable"); // without it Chrome skips addScriptToEvaluateOnNewDocument, the sign-in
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
