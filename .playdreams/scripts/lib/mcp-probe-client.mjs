// mcp-probe-client — the bounded stdio MCP client behind mcp-probe.mjs: launch, initialize with
// protocol-version negotiation, notifications/initialized, tools/list over nextCursor pages, per-step
// timeouts inside one overall deadline, capped stderr, a tree kill that always runs, and the pure
// verdict (probe:init | probe:tools | probe:schemas).
import { spawn, spawnSyncCmd } from "./env-child.mjs";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const CHECKS = ["probe:init", "probe:tools", "probe:schemas"];
export const DEFAULTS = { stepMs: 15_000, deadlineMs: 45_000, stderrCap: 16_384, maxPages: 50 };

/** Tree kill: Windows taskkill /T, POSIX the child's own process group. Never throws. */
export function killTree(child) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32")
      spawnSyncCmd("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 5000,
        windowsHide: true,
      });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    /* already gone */
  }
  try {
    child.kill("SIGKILL");
  } catch {
    /* already gone */
  }
  for (const s of [child.stdin, child.stdout, child.stderr]) s?.destroy?.();
}

const typeOk = (schemaType, want) => {
  if (!schemaType) return true;
  const ts = [schemaType].flat();
  return ts.includes(want) || (want === "integer" && ts.includes("number"));
};

/** probe:schemas for one tool: problems (empty = accepts) for the args the harness sends. */
export function schemaProblems(tool, sent = {}) {
  const s = tool?.inputSchema;
  if (!s || typeof s !== "object") return ["no inputSchema"];
  const props = s.properties && typeof s.properties === "object" ? s.properties : {};
  const out = [];
  for (const r of Array.isArray(s.required) ? s.required : [])
    if (!(r in sent)) out.push(`requires "${r}", which the harness does not send`);
  for (const [k, want] of Object.entries(sent)) {
    if (!(k in props)) {
      if (s.additionalProperties === false || Object.keys(props).length)
        out.push(`no property "${k}"`);
      continue;
    }
    if (!typeOk(props[k]?.type, want))
      out.push(`"${k}" is ${props[k].type}, harness sends ${want}`);
  }
  return out;
}

/** The pure verdict over what the server answered. */
export function judge({ init, tools, expectTools = [], toolArgs = {}, error = null }) {
  const checks = {};
  const pv = init?.protocolVersion;
  checks["probe:init"] = init
    ? PROTOCOL_VERSIONS.includes(pv)
      ? { ok: true, detail: `protocol ${pv}` }
      : {
          ok: false,
          detail: `server speaks protocol ${pv ?? "?"} (client: ${PROTOCOL_VERSIONS.join(", ")})`,
        }
    : { ok: false, detail: error ?? "no initialize result" };
  if (checks["probe:init"].ok) {
    const names = new Set((tools ?? []).map((t) => t?.name));
    const missing = tools ? expectTools.filter((n) => !names.has(n)) : expectTools;
    checks["probe:tools"] = tools
      ? missing.length
        ? { ok: false, detail: `missing: ${missing.join(", ")}` }
        : { ok: true, detail: `${names.size} tools` }
      : { ok: false, detail: error ?? "no tools/list result" };
  }
  if (checks["probe:tools"]?.ok) {
    const bad = [];
    for (const [name, sent] of Object.entries(toolArgs)) {
      const p = schemaProblems(
        (tools ?? []).find((t) => t?.name === name),
        sent,
      );
      if (p.length) bad.push(`${name}: ${p.join("; ")}`);
    }
    checks["probe:schemas"] = bad.length ? { ok: false, detail: bad.join(" | ") } : { ok: true };
  }
  const failed = CHECKS.find((c) => !checks[c]?.ok) ?? null;
  return { status: failed ? "fail" : "pass", ok: !failed, checks, failedCheck: failed };
}

/**
 * Probe one stdio server. Resolves (never rejects) to judge()'s verdict plus { tools (names),
 * protocolVersion, serverInfo, stderr, stderrDropped, pages, reason }.
 */
export function probeServer({
  command = process.execPath,
  args = [],
  env = process.env,
  keepEnv = [],
  cwd,
  expectTools = [],
  toolArgs = {},
  stepMs = DEFAULTS.stepMs,
  deadlineMs = DEFAULTS.deadlineMs,
  stderrCap = DEFAULTS.stderrCap,
  maxPages = DEFAULTS.maxPages,
  spawnFn = spawn,
} = {}) {
  return new Promise((done) => {
    let child;
    let err = "";
    let dropped = 0;
    let buf = "";
    let nextId = 1;
    let finished = false;
    let stepTimer = null;
    const pending = new Map();
    const st = { init: null, tools: null, pages: 0, step: "spawn" };
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(stepTimer);
      clearTimeout(deadline);
      killTree(child);
      const v = judge({ init: st.init, tools: st.tools, expectTools, toolArgs, error });
      done({
        ...v,
        reason: v.ok ? null : `${v.failedCheck}: ${v.checks[v.failedCheck]?.detail}`,
        tools: (st.tools ?? []).map((t) => t?.name),
        schemas: Object.fromEntries(
          (st.tools ?? [])
            .filter((t) => expectTools.includes(t?.name))
            .map((t) => [t.name, t.inputSchema ?? null]),
        ),
        protocolVersion: st.init?.protocolVersion ?? null,
        serverInfo: st.init?.serverInfo ?? null,
        pages: st.pages,
        stderr: err,
        stderrDropped: dropped,
      });
    };
    const deadline = setTimeout(
      () => finish(`overall deadline ${deadlineMs} ms passed during ${st.step}`),
      deadlineMs,
    );
    const send = (msg) => {
      try {
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
      } catch (e) {
        finish(`write failed during ${st.step}: ${e.message}`);
      }
    };
    const request = (method, params, step) =>
      new Promise((res) => {
        st.step = step;
        const id = nextId++;
        pending.set(id, res);
        clearTimeout(stepTimer);
        stepTimer = setTimeout(() => finish(`${step} timed out after ${stepMs} ms`), stepMs);
        send({ id, method, params });
      });
    const onMessage = (m) => {
      if (m?.id !== undefined && m.method) {
        // A server-to-client request (ping, roots/list): answer so the server never stalls.
        send(
          m.method === "ping"
            ? { id: m.id, result: {} }
            : { id: m.id, error: { code: -32601, message: "not supported" } },
        );
        return;
      }
      const res = pending.get(m?.id);
      if (!res) return;
      pending.delete(m.id);
      clearTimeout(stepTimer);
      res(m);
    };
    try {
      child = spawnFn(command, args, {
        cwd,
        env,
        keepEnv,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
        shell: false,
      });
    } catch (e) {
      return finish(`launch failed: ${e.message}`);
    }
    child.on("error", (e) => finish(`launch failed: ${e.message}`));
    child.on("exit", (code, sig) => finish(`server exited (${sig ?? code}) during ${st.step}`));
    child.stderr.on("data", (d) => {
      const room = stderrCap - err.length;
      const s = String(d);
      if (room > 0) err += s.slice(0, room);
      dropped += Math.max(0, s.length - Math.max(room, 0));
    });
    child.stdout.on("data", (d) => {
      buf += String(d);
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line)
          try {
            onMessage(JSON.parse(line));
          } catch {
            /* a non-JSON stdout line is the server's bug, not a protocol message */
          }
        nl = buf.indexOf("\n");
      }
    });
    (async () => {
      const i = await request(
        "initialize",
        {
          protocolVersion: PROTOCOL_VERSIONS[0],
          capabilities: {},
          clientInfo: { name: "playdreams-mcp-probe", version: "1" },
        },
        "initialize",
      );
      if (i.error) return finish(`initialize error: ${i.error.message ?? i.error.code}`);
      st.init = i.result ?? {};
      if (!PROTOCOL_VERSIONS.includes(st.init.protocolVersion)) return finish();
      st.step = "initialized";
      send({ method: "notifications/initialized" });
      const tools = [];
      let cursor;
      do {
        const r = await request("tools/list", cursor ? { cursor } : {}, "tools/list");
        if (r.error) return finish(`tools/list error: ${r.error.message ?? r.error.code}`);
        tools.push(...(Array.isArray(r.result?.tools) ? r.result.tools : []));
        st.pages++;
        cursor = r.result?.nextCursor;
        if (st.pages >= maxPages && cursor) return finish(`tools/list exceeded ${maxPages} pages`);
      } while (cursor);
      st.tools = tools;
      finish();
    })();
  });
}
