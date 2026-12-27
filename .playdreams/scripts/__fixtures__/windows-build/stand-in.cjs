// Stands in for Godot and for the game it exports (lib/windows-build-testkit.mjs starts it).
// `<program> … --export-* <preset> <out>` writes the files plan.json describes; anything else runs the
// "game", whose .exe is "MZ" followed by JSON that says how it behaves.
const fs = require("node:fs");
const path = require("node:path");

const [program, ...args] = process.argv.slice(2);
const at = args.findIndex((a) => a.startsWith("--export-"));
if (at >= 0) {
  const project = args[args.indexOf("--path") + 1];
  const plan = JSON.parse(fs.readFileSync(path.join(project, "plan.json"), "utf8"));
  const out = args[at + 2];
  console.log("mode", args[at], "preset", args[at + 1]);
  for (const [name, b64] of Object.entries(plan.write)) {
    const file = name.replace("NAME", () => path.basename(out, ".exe"));
    fs.writeFileSync(path.join(path.dirname(out), file), Buffer.from(b64, "base64"));
  }
  if (plan.exportError) console.error(plan.exportError);
  process.exit(plan.exportExit ?? 0);
}
const game = JSON.parse(fs.readFileSync(program, "utf8").slice(2));
console.log("args", args.join(" "), "saves", process.env.APPDATA, "cwd", process.cwd());
if (game.error) console.error(game.error);
// As Godot does: some script errors are reported by a debug build only.
if (game.debugError && path.basename(program) === "dbg.exe") console.error(game.debugError);
if (game.hang) setInterval(() => {}, 1000);
else process.exit(game.exit ?? 0);
