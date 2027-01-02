// One open Godot that draws pictures: its start, its requests and answers, and what the user reads when
// something fails (design 2026-12-23, 4.1 and 4.5). The script that Godot runs is
// godot/character_preview.gd. When to open, restart and close is characters-godot-preview.mjs.
import { createHash, randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { privateFolder } from "./lib/godot-private-folder.mjs";
import { previewHome, protectedStart } from "./lib/godot-protected-start.mjs";
import { hideFromLow } from "./lib/windows-private-file.mjs";

const SCRIPT = fileURLToPath(new URL("./godot/character_preview.gd", import.meta.url));
const START_MS = 30000;
const PICTURE_MS = 5000;
// The first one also builds the shaders: 4.6 s on a computer that had none of them cached.
const FIRST_MS = 15000;
const OLDEST = 6; // Godot 4.6
const MARK = "[PREVIEW] ";
const TOO_LONG = "Godot took too long and was stopped.";

const refusal = (code, error, more = {}) => ({ ok: false, code, error, ...more });

const notProtected = (why) =>
  refusal("NOT_PROTECTED", `Godot could not be started safely on this computer: ${why}.`);

/** The first error with its place: "player.gd:12: Invalid call". */
export function firstError(rows) {
  const { text: said, file, line } = rows[0] ?? { text: "unknown error", file: "", line: 0 };
  const at = String(file).replace(/^res:\/\//, "");
  return `${at}${line > 0 ? `:${line}` : ""}: ${said}`.replace(/\s+/g, " ").slice(0, 400);
}

const list = (rows) => (Array.isArray(rows) ? rows.slice(0, 20) : []);
const text = (value) => (typeof value === "string" ? value.slice(0, 500) : "");
/**
 * An answer in the shape that the rest expects. The code in it only keeps the game's prints apart: the
 * game runs in the same program and could send anything, so nothing in here is taken on trust.
 */
export function plainAnswer(m) {
  const rows = (all) =>
    list(all).map((r) => ({
      text: text(r?.text),
      file: text(r?.file),
      line: Number(r?.line) || 0,
    }));
  return {
    ok: m.ok === true,
    same: m.same,
    loaded: m.loaded === true,
    error: text(m.error),
    version: /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(m.version) ? m.version : "",
    model: /^[0-9a-f]{64}$/.test(m.model) ? m.model : "",
    path: text(m.path),
    errors: rows(m.errors),
    start_errors: rows(m.start_errors),
    bad: list(m.bad).map((r) => ({ kind: text(r?.kind), file: text(r?.file) })),
  };
}

const command = (gameDir) => [
  ..."--resolution 64x64 --audio-driver Dummy --disable-crash-handler --accessibility disabled --xr-mode off".split(
    " ",
  ),
  "--path",
  resolve(gameDir),
  "--script",
  SCRIPT,
];

export function godotSession({
  bin,
  tokenFile,
  hide = hideFromLow,
  gameDir,
  scene,
  start = protectedStart,
  home = previewHome(),
  platform = process.platform,
  level,
  startMs = START_MS,
  pictureMs = PICTURE_MS,
  firstMs = FIRST_MS,
}) {
  if (start === protectedStart && (platform !== "win32" || !home)) {
    const why = home
      ? "the protected start is for Windows only"
      : "Windows does not say whose folder to use";
    const ready = Promise.resolve(notProtected(why));
    return { ready, draw: () => ready, closed: ready, close: async () => true }; // it makes nothing
  }
  const code = randomBytes(16).toString("hex");
  const id = createHash("sha256").update(resolve(gameDir).toLowerCase()).digest("hex").slice(0, 12);
  const room = privateFolder({ home, key: id, ...(level ? { level } : {}) });
  const waits = new Map();
  let header = null; // the version line that Godot prints first, also when it cannot run the script
  let over = false;
  let drawn = false;
  let asked = false; // the studio closed it

  const program = start({
    bin,
    args: command(gameDir),
    folder: room.folder,
    async prepare() {
      // Windows stops this program's writes, not its reads. With the studio's session key it could
      // ask the studio to write for it.
      if (!hide(tokenFile)) throw Error("the studio's session key could not be protected");
      await room.prepare();
    },
    home,
    onLine: heard,
  });
  const closed = program.closed.then(async (end) => {
    over = true;
    for (const done of waits.values()) done({ end });
    waits.clear();
    // Else the program's own code could still be at work in there. A later start sweeps it.
    if (end.confirmed) await room.finish({ drew: drawn, died: !asked });
  });

  /** The answer in a line: the game may have printed text before it without a line break. */
  function messageIn(line) {
    for (let at = line.indexOf(MARK); at >= 0; at = line.indexOf(MARK, at + 1))
      try {
        const message = JSON.parse(line.slice(at + MARK.length));
        if (message?.code === code) return message;
      } catch {
        /* the game's own text */
      }
    return null;
  }

  function heard(line) {
    header ??= /^Godot Engine v(\d+\.\d+(?:\.\d+)?)/.exec(line)?.[1] ?? null;
    const message = messageIn(line);
    if (!message) return;
    const key = message.ready ? "ready" : message.check ? `check ${message.check}` : message.id;
    waits.get(key)?.(plainAnswer(message));
    waits.delete(key);
  }

  /** The message `key`, { end } when Godot closed first, or null after `ms`. */
  function wait(key, ms) {
    if (over) return Promise.resolve({ end: { crashed: false } });
    let timer;
    return new Promise((done) => {
      timer = setTimeout(() => {
        waits.delete(key);
        done(null);
      }, ms);
      waits.set(key, done);
    }).finally(() => clearTimeout(timer));
  }

  const log = () => {
    const lines = program.tail().filter((l) => l.trim() && !l.includes(MARK));
    return lines.length ? ` Last lines: ${lines.slice(-3).join(" / ").slice(0, 400)}` : "";
  };
  const tooOld = (version) => {
    const [major, minor] = (version ?? "").split(".").map(Number);
    return version && (major < 4 || (major === 4 && minor < OLDEST));
  };
  const needsNewer = (version) =>
    refusal(
      "OLD_GODOT",
      `This needs Godot 4.6 or newer. Found ${version.split(".").slice(0, 2).join(".")}.`,
    );

  async function open() {
    const answer = wait("ready", startMs);
    const helper = await Promise.race([
      program.ready,
      answer.then((a) => (a ? {} : { late: true })),
    ]);
    if (helper.error) return notProtected(helper.error);
    program.send({
      code,
      scene: scene.file,
      character: scene.id,
      folder: room.pictures.replaceAll("\\", "/"),
    });
    const ready = await answer;
    if (tooOld(ready?.version || header)) return needsNewer(ready?.version || header);
    if (!ready) return refusal("TOO_LONG", TOO_LONG);
    if (ready.end)
      return ready.end.crashed
        ? refusal("CRASHED", `The game crashed while starting.${log()}`)
        : refusal("QUIT", "The game closed before the picture was drawn.");
    if (!ready.bad.length && (ready.errors.length || !ready.loaded))
      return refusal(
        "SCRIPT",
        ready.errors.length
          ? firstError(ready.errors)
          : `${scene.file.slice(6)} could not be loaded.`,
      );
    return {
      ok: true,
      version: ready.version,
      bad: ready.bad,
      startError: ready.start_errors.length ? firstError(ready.start_errors) : null,
    };
  }

  const failed = (answer, { extension, label, clip }) =>
    ({
      __proto__: null,
      no_clip: () => refusal("NO_CLIP", `The model in this scene has no clip ${clip}.`),
      no_component: () =>
        refusal("NO_COMPONENT", `This scene has no node for ${label ?? extension}.`),
      script: () => refusal("SCRIPT", firstError(answer.errors), { restart: true }),
      blank: () => refusal("BLANK", `Godot drew nothing.${log()}`, { restart: true }),
    })[answer.error]?.() ??
    refusal("NOT_SAVED", "Godot could not save the picture.", { restart: true });

  /** → { ok, png, model, modelPath, clip, seconds, check } or a refusal; `restart` when it must close. */
  async function draw({ label, ...request }) {
    const began = Date.now();
    const limit = drawn ? pictureMs : firstMs;
    const answer = wait(request.id, limit);
    const check = request.check
      ? wait(`check ${request.id}`, limit + pictureMs)
      : Promise.resolve({ same: true });
    program.send(request);
    const got = await answer;
    if (!got) return refusal("TOO_LONG", TOO_LONG, { restart: true });
    if (got.end)
      return got.end.crashed
        ? refusal("CRASHED", `The game crashed while drawing.${log()}`, { restart: true })
        : refusal("QUIT", "The game closed before the picture was drawn.", { restart: true });
    if (!got.ok) return failed(got, { ...request, label });
    const png = await room.read(`${request.id}.png`);
    if (!png) return failed({}, request);
    drawn = true;
    return {
      ok: true,
      png,
      model: got.model,
      modelPath: got.path,
      clip: request.clip,
      seconds: request.seconds,
      ms: Date.now() - began,
      // true: nothing was kept. false: something was. null: no answer, so it is closed all the same.
      check: check.then((c) => (typeof c?.same === "boolean" ? c.same : null)),
    };
  }

  /** True when nothing of it is left, and its folder is cleared. */
  async function close() {
    asked ||= !over;
    const gone = await program.close();
    if (gone) await closed;
    return gone;
  }

  return { ready: open(), draw, closed, close };
}
