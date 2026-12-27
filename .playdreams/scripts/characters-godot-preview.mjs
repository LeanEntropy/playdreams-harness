// Pictures of a game's own character from one protected Godot that stays open (design 2026-12-23).
//   createGodotPreview({ repoRoot, gameDir }) -> { open, draw, leave, close, importNow }
// open(scene) may start Godot and draws nothing. draw() answers as the Unity preview does. One Godot
// serves one scene, and one picture is drawn at a time; of the waiting ones only the newest is.
// Every picture is checked against the project's files as they were when Godot started: after a
// change Godot is restarted, since it goes on drawing the old shader, script or model.
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { importGame, MAYBE_OPEN, usableGodot } from "./characters-godot-import.mjs";
import { godotSession } from "./characters-godot-session.mjs";
import { resolveGodotBin } from "./lib/godot-bin.mjs";
import { importCacheStatus } from "./lib/godot-import.mjs";
import { godotEditorOpen, projectStamp, stampChanges } from "./lib/godot-project-files.mjs";
import { STORE_REL, studioRunRoot } from "./sprite-studio-paths.mjs";

const IDLE_MS = 5 * 60 * 1000;
const TRIES = 2;
export const KEEPS =
  "This game keeps something between pictures, so Godot is restarted for each one. That takes a few seconds.";
export const START_ERROR = "The game reported an error while starting:";

const refusal = (code, error, more = {}) => ({ ok: false, code, error, ...more });
const nameOf = (path) => path.split("/").at(-1);
const majorMinor = (version) => /^\d+\.\d+/.exec(version ?? "")?.[0];

export function createGodotPreview({
  repoRoot,
  gameDir,
  contain = () => true,
  session = godotSession,
  bin = () => resolveGodotBin({ root: repoRoot }),
  imported = importCacheStatus,
  stamp = projectStamp,
  editorOpen = godotEditorOpen,
  importer = importGame,
  idleMs = IDLE_MS,
}) {
  // The studio's own work folders change with every edit and are no part of the game.
  const skip = ["art/characters", "art/items", "node_modules"].map((dir) => join(repoRoot, dir));
  let godot = null; // the open one: { scene, stamp, ... } from godotSession
  let opening = null; // { scene, done }
  let closing = null; // the last close, which the next start waits for
  let stuck = null; // one that Windows did not confirm as closed
  let active = null;
  let waiting = null;
  let importing = false;
  let epoch = 0; // a close ends every start that began before it
  let failures = 0;
  let seen = null; // major.minor of the last Godot that answered
  let keeps = false;
  let leaving = false;
  let idle;

  const projectVersion = () => {
    try {
      const text = readFileSync(join(gameDir, "project.godot"), "utf8");
      return /^config\/features=[^\n]*?"(\d+\.\d+)/m.exec(text)?.[1] ?? null;
    } catch {
      return null;
    }
  };
  const settle = () => {
    clearTimeout(idle);
    // A picture that is still being made is finished first, and then the time starts again.
    idle = setTimeout(() => (active || opening ? settle() : close()), idleMs);
    idle.unref?.();
  };

  async function shut(which) {
    if (!which) return true;
    if (godot === which) godot = null;
    closing = which.close();
    if (await closing) return true;
    stuck = which;
    which.closed.then(() => {
      if (stuck === which) stuck = null;
    });
    return false;
  }

  /** Closes Godot now, also one that is starting. True when nothing of it is left. */
  async function close() {
    epoch++;
    clearTimeout(idle);
    const begun = opening;
    const shutOpen = godot ? await shut(godot) : (await closing) !== false;
    begun?.session?.close();
    await begun?.done;
    return shutOpen && !stuck;
  }

  /** An import would help, unless an open editor does it, or this Godot is another version. */
  async function needsImport(error) {
    const project = projectVersion();
    const editor = await editorOpen(gameDir);
    if (editor)
      return refusal(
        "NOT_IMPORTED",
        `${error} ${editor === "maybe" ? MAYBE_OPEN : "Switch to the open Godot editor, which imports by itself."}`,
      );
    if (project && seen && project !== seen)
      return refusal("NOT_IMPORTED", `${error} Open the game in Godot ${project} to import it.`);
    return refusal("CAN_IMPORT", error); // the page offers "Import in Godot" for this code
  }

  async function begin(scene, mine) {
    const file = scene.file.replace(/^res:\/\//, "");
    const program = bin();
    if (!usableGodot(program))
      return refusal("NO_GODOT", "Godot was not found. Set its path in the project settings.");
    const at = join(gameDir, file);
    if (!contain(at) || !existsSync(at)) return refusal("NO_SCENE", `${file} was not found.`);
    const state = imported(gameDir);
    if (!state.project) return refusal("NO_PROJECT", "The game folder has no project.godot.");
    if (!state.godotDir) return needsImport("Godot has not imported this game yet.");
    if (state.missing.length)
      return needsImport(`Godot does not know the script class ${state.missing[0]} yet.`);
    const before = await stamp(gameDir, { skip });
    if (mine !== epoch) return refusal("CLOSED", "Godot was closed.");
    const next = session({
      bin: program,
      gameDir,
      scene,
      tokenFile: join(studioRunRoot(repoRoot), STORE_REL, "session-token"),
    });
    opening.session = next;
    const ready = await next.ready.catch((e) => refusal("NOT_STARTED", e.message));
    if (ready.version) seen = majorMinor(ready.version);
    const bad = ready.ok ? ready.bad[0] : null;
    if (ready.ok && !bad && mine === epoch) {
      failures = 0;
      godot = Object.assign(next, {
        scene,
        stamp: before,
        version: ready.version,
        startError: ready.startError,
      });
      next.closed.then(() => {
        if (godot === next) godot = null;
      });
      settle();
      return { ok: true };
    }
    const closed = await shut(next);
    if (mine !== epoch) return refusal("CLOSED", "Godot was closed.");
    if (!closed) return refusal("STUCK", "Godot could not be closed.");
    if (!ready.ok) {
      failures++;
      return ready;
    }
    if (bad.kind === "missing")
      return refusal("NO_FILE", `The scene needs ${bad.file.slice(6)}, which was not found.`);
    return needsImport(
      bad.kind === "changed"
        ? `${nameOf(bad.file)} changed since Godot imported it.`
        : `Godot has not imported ${nameOf(bad.file)} yet.`,
    );
  }

  async function ensure(scene) {
    const same = (other) => other?.scene.file === scene.file && other.scene.id === scene.id;
    if (opening) {
      const begun = opening;
      const result = await begun.done;
      if (same(begun)) return result;
      return ensure(scene);
    }
    if (same(godot)) return { ok: true };
    if (godot) await shut(godot);
    if (closing) {
      await closing;
      closing = null;
      return ensure(scene); // another request may have come first
    }
    if (stuck) return refusal("STUCK", "Godot could not be closed.");
    opening = { scene };
    opening.done = begin(scene, epoch)
      .catch((e) => refusal("NOT_STARTED", `Godot could not be started: ${e.message}`))
      .finally(() => (opening = null));
    return opening.done;
  }

  /** The tab was opened. After two failed starts in a row only a click on Refresh tries again. */
  async function open(scene) {
    leaving = false;
    if (active || importing || failures >= TRIES) return { ok: false };
    return { ok: (await ensure(scene)).ok };
  }

  async function picture({ id, file, ...request }) {
    for (let turn = 0; turn < TRIES; turn++) {
      const ready = await ensure({ id, file });
      if (!ready.ok) return ready;
      const at = godot;
      if (!at) return refusal("QUIT", "The game closed before the picture was drawn.");
      const [answer, now] = await Promise.all([
        at.draw({ ...request, id: randomUUID(), check: !keeps }),
        stamp(gameDir, { skip }),
      ]);
      if (stampChanges(at.stamp, now).length) {
        keeps = false;
        await shut(at); // it may be a picture of the old files
        continue;
      }
      if (!answer.ok) {
        if (answer.restart) await shut(at);
        const { restart: _restart, ...said } = answer;
        return said;
      }
      settle();
      const { check, ...drawn } = answer;
      const known = keeps;
      if (keeps) shut(at);
      else
        at.checked = check.then((clean) => {
          if (clean) return;
          keeps = clean === false;
          return shut(at);
        });
      const project = projectVersion();
      const notes = [
        ...(at.startError ? [`${START_ERROR} ${at.startError}`] : []),
        ...(known ? [KEEPS] : []),
      ];
      return {
        ...drawn,
        version: at.version,
        ...(project && project !== majorMinor(at.version) ? { project } : {}),
        ...(notes.length ? { note: notes.join(" ") } : {}),
      };
    }
    return refusal("CHANGING", "The game's files keep changing. Try again in a moment.");
  }

  /** The same request while it is drawn or waits gets the one answer, never a second picture. */
  function draw(request) {
    leaving = false;
    if (importing) return Promise.resolve(refusal("IMPORTING", "Godot is importing the game."));
    const key = JSON.stringify(request);
    if (active?.key === key) return active.answer;
    if (waiting?.key === key) return waiting.answer;
    waiting?.drop(refusal("SUPERSEDED", "A newer picture was asked for."));
    const mine = { key };
    mine.answer = new Promise((done) => {
      mine.drop = done;
      mine.run = async () => {
        await godot?.checked;
        done(await picture(request).catch((e) => refusal("RENDER", e.message)));
      };
    });
    waiting = mine;
    if (!active) next();
    return mine.answer;
  }
  async function next() {
    while (waiting) {
      active = waiting;
      waiting = null;
      active.run();
      await active.answer;
    }
    active = null;
    if (leaving) close();
  }

  return {
    open,
    draw,
    close,
    /** The tab was left: a picture that is being drawn is still finished. */
    leave() {
      if (active) leaving = true;
      else close();
    },
    async importNow({ still }) {
      if (importing) return refusal("IMPORTING", "Godot is importing the game.");
      if (active) return refusal("BUSY", "Godot is drawing a picture. Try again in a moment.");
      importing = true;
      try {
        return await importer({
          gameDir,
          bin: bin(),
          project: projectVersion(),
          closePreview: close,
          editorOpen,
          still,
        });
      } finally {
        importing = false;
        failures = 0;
      }
    },
  };
}
