// A stand-in for the protected Godot, for the picture tests: it speaks the protocol of
// godot/character_preview.gd over the interface of lib/godot-protected-start.mjs. Starts nothing.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createGodotPreview } from "./characters-godot-preview.mjs";
import { godotSession } from "./characters-godot-session.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { encodePng } from "./png-codec.mjs";

export const PNG = encodePng({ width: 64, height: 64, data: Buffer.alloc(64 * 64 * 4, 90) });
export const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
export const FOX = { id: "fox", file: "res://characters/fox.tscn" };
const ASK = {
  ...FOX,
  label: "Wet coat",
  extension: "wet",
  values: { wetness: 0.4 },
  clip: "Walk",
  seconds: 0.3,
  width: 64,
  height: 64,
};

/** `act(program, request)` answers one request; by default a good picture and a clean check. */
export function setup({
  ready = {},
  act,
  helper = { pid: 1 },
  header = "4.8.stable",
  closes = true,
  hide = () => true,
  ...options
} = {}) {
  const root = makeTempDir("godot-preview-");
  const put = (rel, text) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put("game/project.godot", 'config/features=PackedStringArray("4.8")\n');
  put("game/characters/fox.tscn", "scene");
  put("game/characters/wolf.tscn", "scene");
  put("godot.exe", "stand-in");
  put("game/coat.gdshader", "shader");
  put("game/.godot/imported/a.scn", "x");
  const programs = [];
  const home = join(root, "home");
  function start({ args, folder, prepare, onLine }) {
    let end;
    const p = { args, folder, sent: [], state: "open", log: ["Godot log line"] };
    p.closed = new Promise((r) => (end = r));
    p.end = (crashed = false) => {
      p.state = "closed";
      end({ crashed, confirmed: true });
    };
    p.line = onLine;
    p.say = (message) => p.line(`[PREVIEW] ${JSON.stringify({ code: p.code, ...message })}`);
    p.draw = (r, more = {}) => {
      writeFileSync(join(folder, "pictures", `${r.id}.png`), more.png ?? PNG);
      p.say({ id: r.id, ok: true, model: "a".repeat(64), path: "res://fox.glb" });
      if (r.check && more.same !== null) p.say({ check: r.id, same: more.same ?? true });
    };
    programs.push(p);
    const said = typeof helper === "function" ? helper(programs.length) : helper;
    return Object.assign(p, {
      ready: prepare().then(() => said),
      tail: () => p.log,
      async close() {
        if (closes) p.end();
        return closes;
      },
      send(message) {
        if (!p.code) {
          p.code = message.code;
          p.hello = message;
          if (header) onLine(`Godot Engine v${header}.official`);
          const say = typeof ready === "function" ? ready(p, programs.length) : ready;
          if (say)
            p.say({
              ready: true,
              version: "4.8.0",
              bad: [],
              files: [],
              loaded: true,
              errors: [],
              start_errors: [],
              ...say,
            });
          return;
        }
        p.sent.push(message);
        if (act) act(p, message, programs.length);
        else p.draw(message);
      },
    });
  }
  const limits = {
    startMs: options.startMs ?? 2000,
    pictureMs: options.pictureMs ?? 2000,
    firstMs: options.pictureMs ?? 2000,
  };
  const preview = createGodotPreview({
    repoRoot: root,
    gameDir: join(root, "game"),
    session: (o) => godotSession({ ...o, start, home, level: async () => {}, hide, ...limits }),
    bin: () => join(root, "godot.exe"),
    imported: () => ({ project: true, godotDir: true, missing: [] }),
    editorOpen: async () => false,
    ...options,
  });
  return {
    root,
    put,
    programs,
    preview,
    game: join(root, "game"),
    draw: (over) => preview.draw({ ...ASK, ...over }),
  };
}

/** One error as Godot reports it. */
export const ROW = { text: "Invalid call", file: "res://characters/coat.gd", line: 12 };
export const bad = (kind, file) => ({ ready: { bad: [{ kind, file }] } });
