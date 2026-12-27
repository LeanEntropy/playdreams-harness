// mcp-wrap/character-preview.mjs — one still picture of a character prefab, drawn by the OPEN Unity
// editor for the character studio (plan 2026-12-23, 3.5 and Task 9). The C# side is
// PlayDreams.Characters.Editor.CharacterPreview.RenderFile(in, out) in com.playdreams.characters.
//
// ONE RENDER PER REQUEST. The relay delivers a call again when it runs past ~10 s, and client.call()
// repeats a failed call through a CLI process that blocks the host. So this module only ever uses
// callDirect: one call, no fallback, 8 s. Whoever creates `<in>.claim` first owns the request: Unity,
// which then draws it, or this module, which has given it up. A second delivery finds the claim.
//
// ONE PICTURE AT A TIME, THE LATEST WINS. After a timeout the slot stays taken until the late answer
// is there (it is thrown away), the request turns out never to have started, or the editor answers a
// new check (it draws on its main thread, so an answer means that it is done).
//
// ONLY THIS PROJECT. The plugin's connection may lead to another open editor, so the request names the
// project, and the C# side refuses before it loads anything of another one.
//
// The transport follows the plugin's own listing (tool-names.mjs): the reflection tool before 1.0,
// else one fixed line of C# through csharp-exec. Only the two file paths in it vary, and they are
// made here. Nothing from an extension or a request reaches the C# line.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as fullPath } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildReflectionArgs, CHARACTER_PREVIEW_METHOD, METHOD_ALLOW_LIST, methodKey, planBatchTools,
} from "./batch.mjs";
import { callDirect } from "./client.mjs";
import { listedTools } from "./gate.mjs";
import { parsePlayState, parseToolList, REFLECTION_TOOLS, request as toolRequest } from "./tool-names.mjs";

const TMP = join(dirname(fileURLToPath(import.meta.url)), ".tmp", "character-preview");
const PACKAGE = "Packages/com.playdreams.characters";
export const UPDATE_PACKAGE = "node .playdreams/scripts/characters-engine.mjs install";
const OLD_PACKAGE =
  "The PlayDreams character package in your Unity game is missing or too old to draw pictures. Ask Claude to update it.";
const CALL_MS = 8000;
const CHECK_MS = 3000;
const WAIT_MS = 30000;
const POLL_MS = 250;

const refusal = (code, error, more = {}) => ({ ok: false, code, error, ...more });
const CLOSED = () => refusal("EDITOR_CLOSED", "Unity editor is not open.");
const BUSY = () => refusal("BUSY", "Unity is still working on an earlier picture. Try again in a moment.");

// Unity writes Library/EditorInstance.json while it is open. No file proves nothing either way.
function editorGone(project) {
  try {
    process.kill(JSON.parse(readFileSync(join(project, "Library/EditorInstance.json"), "utf8")).process_id, 0);
    return false;
  } catch (e) {
    return e?.code === "ESRCH";
  }
}

const messageOf = (r) => {
  const text = typeof r.data === "string" ? r.data : JSON.stringify(r.data ?? r.message ?? "");
  return text.replace(/\s+/g, " ").slice(0, 300);
};

/**
 * createCharacterPreview({ project }) → { draw(request) }. `request`: { prefab, extension, values,
 * clip, seconds, eye, target, width, height }. A picture is { ok: true, png, model, modelPath, clip,
 * seconds, unity, pipeline, ms }; everything else { ok: false, code, error, changed? }.
 */
export function createCharacterPreview({
  project,
  dir = TMP,
  callTool = callDirect,
  listTools = listedTools,
  gone = editorGone,
  callMs = CALL_MS,
  waitMs = WAIT_MS,
  pollMs = POLL_MS,
}) {
  let busy = false;
  let waiting = null;
  const opts = { unityProjectPath: project };
  const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

  async function tools() {
    const listed = await listTools(opts);
    if (listed?.size) return listed;
    const r = await callTool("unity-tool-list", {}, { ...opts, timeoutMs: CHECK_MS });
    return r?.kind === "success" ? parseToolList(r.data) : null;
  }

  // The editor's own answer, from its main thread; null when it gave none.
  async function playState(listed) {
    let check;
    try {
      check = toolRequest("playStateGet", listed);
    } catch {
      return undefined; // this plugin has no such tool
    }
    const r = await callTool(check.tool, check.args, { ...opts, timeoutMs: CHECK_MS });
    return r?.kind === "success" ? parsePlayState(r.data) : null;
  }

  function claim(files) {
    try {
      writeFileSync(files.claim, "", { flag: "wx" });
      return true;
    } catch {
      return false;
    }
  }
  const clean = (files) => {
    for (const f of Object.values(files)) rmSync(f, { force: true });
  };

  /** After a timeout or a lost connection: hold the slot until this request can no longer draw. */
  async function outlast(files, listed) {
    for (let turn = 1; ; turn++) {
      if (existsSync(files.out) || claim(files) || gone(project)) return clean(files);
      if (turn % 8 === 0 && (await playState(listed).catch(() => null))) return clean(files);
      await sleep(pollMs);
    }
  }

  function call(listed, files) {
    const plan = planBatchTools(listed);
    const paths = [files.in, files.out].map((p) => p.replaceAll("\\", "/"));
    if (paths.some((p) => /["\n\r]/.test(p))) throw Error("unusable scratch path");
    const key = methodKey(CHARACTER_PREVIEW_METHOD);
    if (!METHOD_ALLOW_LIST.has(key)) throw Error("not allow-listed");
    const { tool, args } = plan.reflect
      ? {
          tool: REFLECTION_TOOLS.call,
          args: buildReflectionArgs(CHARACTER_PREVIEW_METHOD, [
            { name: "inPath", value: paths[0] },
            { name: "outPath", value: paths[1] },
          ]),
        }
      : toolRequest("exec", listed, {
          csharpCode: `${key}("${paths[0]}", "${paths[1]}");`,
          isMethodBody: true,
        });
    return callTool(tool, args, { ...opts, timeoutMs: callMs });
  }

  /** → { answer, later? }: `later` settles when the slot is free again. */
  async function render(wanted) {
    if (!existsSync(join(project, PACKAGE, "Editor/CharacterPreview.cs")))
      return { answer: refusal("OLD_PACKAGE", OLD_PACKAGE, { detail: UPDATE_PACKAGE }) };
    if (gone(project)) return { answer: CLOSED() };
    const listed = await tools();
    if (!listed) return { answer: CLOSED() };
    const state = await playState(listed);
    if (state === null) return { answer: refusal("NO_ANSWER", "Unity does not answer. It may be compiling or importing.") };
    if (state?.isCompiling) return { answer: refusal("COMPILING", "Unity is compiling. Try again when it is done.") };

    const id = randomUUID();
    const at = (end) => join(dir, id + end);
    const files = { in: at(".json"), out: at(".out.json"), png: at(".png"), claim: at(".json.claim"), part: at(".out.json.part") };
    mkdirSync(dir, { recursive: true });
    const { values, ...rest } = wanted;
    writeFileSync(files.in, JSON.stringify({ version: 2, id, ...rest, project: fullPath(project), values: JSON.stringify(values), png: files.png }));
    const sent = await call(listed, files);
    if (!existsSync(files.out)) {
      if (sent.kind === "success" || sent.reason === "http-error") {
        if (claim(files)) {
          clean(files);
          return { answer: refusal("REFUSED", `Unity did not run the preview: ${messageOf(sent)}`) };
        }
      }
      return { answer: BUSY(), later: outlast(files, listed) };
    }
    const result = JSON.parse(readFileSync(files.out, "utf8"));
    const png = result.ok && result.id === id ? readFileSync(files.png) : null;
    clean(files);
    if (result.id !== id) return { answer: refusal("RENDER", "Unity answered another request.") };
    if (!png)
      return { answer: refusal(result.code || "RENDER", result.error || "Unity gave no reason.", { changed: result.changed ?? [] }) };
    const { model, modelPath, clip, seconds, unity, pipeline, ms } = result;
    return { answer: { ok: true, png, model, modelPath, clip, seconds, unity, pipeline, ms } };
  }

  async function next() {
    if (busy || !waiting) return;
    const { wanted, settle } = waiting;
    waiting = null;
    busy = true;
    let later;
    try {
      const done = await render(wanted);
      ({ later } = done);
      settle(done.answer);
    } catch (e) {
      settle(refusal("RENDER", `The Unity preview failed: ${String(e?.message ?? e).slice(0, 200)}`));
    }
    await later?.catch(() => {});
    busy = false;
    next();
  }

  // Files of a host that stopped in the middle. Another host's live request is younger than this.
  try {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (Date.now() - statSync(path).mtimeMs > 3600_000) rmSync(path, { force: true });
    }
  } catch {}

  return {
    draw(wanted) {
      return new Promise((resolve) => {
        waiting?.settle(refusal("REPLACED", "A newer picture was asked for."));
        const mine = { wanted };
        // Only a request that still waits gives up here. One that is being drawn has its own limit.
        const timer = setTimeout(() => {
          if (waiting !== mine) return;
          waiting = null;
          resolve(BUSY());
        }, waitMs);
        mine.settle = (answer) => {
          clearTimeout(timer);
          resolve(answer);
        };
        waiting = mine;
        next();
      });
    },
  };
}
