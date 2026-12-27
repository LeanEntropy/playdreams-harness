#!/usr/bin/env node
// studio-extension — make and check a game's own settings for the Art Studio's Characters tab (Game look).
//   node .playdreams/scripts/studio-extension.mjs new <name> [--engine web|unity] [--label "<text>"] [--effect <path>]
//   node .playdreams/scripts/studio-extension.mjs check [<id>] [--live] [--character <id>] [--json]
//   node .playdreams/scripts/studio-extension.mjs list [--json]
// new: writes .playdreams/studio-extensions/local-<name>/extension.json and a first version of the
// effect in the game. It never replaces a file. check: the file, its API number, the effect's path
// and imports, and that no stock studio file is edited. --live also draws it: web in a browser on the
// bundled fox, unity in the open editor on a published character. No browser or editor is
// `unverifiable`, never a pass. Exit 0 pass, 1 fail, 2 unverifiable, 3 not there. --root <dir>: another project.
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { listExtensions, stageModule } from "../studio-plugins/characters/server/extensions.mjs";
import { characterGameRoot } from "./characters-export-roots.mjs";
import { extensionRoots } from "./characters-extension-roots.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { resolveProjectEngine } from "./game-dir.mjs";
import { checkExtensions, studioLines, VERSIONS_REL } from "./lib/extension-compat.mjs";
import { editedStudioFiles } from "./lib/studio-downgrade-guard.mjs";
import { extensionFolders } from "./lib/studio-extension-folders.mjs";
import { createExtension } from "./lib/studio-extension-new.mjs";
import { absent, EXIT, line, merge, unverifiable, verdict } from "./verdict.mjs";

const TOOL = "studio-extension";
const UNIT = "extension(s)";

function otherEngine(root, id) {
  try {
    const file = join(extensionFolders(root, "web").game, id, "extension.json");
    return JSON.parse(readFileSync(file, "utf8")).engine;
  } catch {
    return null;
  }
}

async function drawIt({ root, engine, row, character, deps }) {
  const { liveUnity, liveWeb } = await import("./lib/studio-extension-live.mjs");
  const roots = extensionRoots(root, engine);
  const card = listExtensions(roots, engine).find((c) => c.id === row.id && c.layer === row.layer);
  if (engine === "godot")
    return {
      status: "unverifiable",
      reason: "--live covers web and Unity. In Godot, use Refresh in the Game look tab",
    };
  if (!card.preview)
    return {
      status: "unverifiable",
      reason: 'extension.json has no "preview", so nothing is drawn',
    };
  if (engine === "unity") return (deps.liveUnity ?? liveUnity)({ root, card, character });
  const { source } = stageModule(roots, engine, row.id);
  return (deps.liveWeb ?? liveWeb)({ root, card, source, game: characterGameRoot(root) });
}

/** → { verdict, rows: [{ id, label, api, status, reason?, notes }], edited: [rel] } */
export async function check({ root, id, live = false, character, deps = {} }) {
  const engine = resolveProjectEngine(root);
  const all = checkExtensions({ root, engine });
  const found = id ? all.filter((e) => e.id === id) : all;
  const none = (v) => ({ verdict: v, rows: [], edited: [] });
  if (!found.length && id) {
    const its = otherEngine(root, id);
    const why = its
      ? `${id} is for ${its}, and this project's engine is ${engine ?? "not set"}`
      : `there is no extension ${id}`;
    return none(absent(why, { unit: UNIT }));
  }
  if (!found.length)
    return none(
      unverifiable(`this project has no studio extension for ${engine ?? "its engine"}`, {
        of: 0,
        unit: UNIT,
      }),
    );
  const rows = [];
  for (const e of found) {
    const row = { id: e.id, label: e.label, api: e.api, status: "pass", notes: [] };
    if (e.newest) row.notes.push(e.newest === true ? "a newer API exists" : e.newest);
    if (e.problem) Object.assign(row, { status: "fail", reason: e.problem });
    else if (live) {
      const {
        status,
        reason,
        notes = [],
      } = await drawIt({ root, engine, row: e, character, deps });
      Object.assign(row, { status, reason, notes: [...row.notes, ...notes] });
    }
    rows.push(row);
  }
  const parts = rows.map((r) =>
    verdict({
      status: r.status,
      checked: r.status === "unverifiable" ? 0 : 1,
      of: 1,
      unit: UNIT,
      ...(r.reason && { reason: `${r.id}: ${r.reason}` }),
    }),
  );
  const edited = editedStudioFiles({ root });
  if (edited.length)
    parts.push(verdict({ status: "fail", checked: 0, of: 0, unit: UNIT, reason: "edited" }));
  return { verdict: merge(parts, { unit: UNIT }), rows, edited };
}

function printCheck({ verdict: v, rows, edited }) {
  const MARKS = { pass: "[V]", fail: "[X]", unverifiable: "[?]" };
  for (const r of rows) {
    console.log(`${MARKS[r.status]} ${r.label} (${r.id})${r.reason ? `: ${r.reason}` : ""}`);
    for (const n of r.notes) console.log(`    note: ${n}`);
  }
  if (edited.length)
    console.log(
      `[X] Stock studio files are edited: ${edited.join(", ")}\n    An extension must work without that. Put the change in the extension, and restore these files.`,
    );
  console.log(line(TOOL, v));
}

async function main(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  const names = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--live" || rest[i] === "--json") flags[rest[i].slice(2)] = true;
    else if (/^--(engine|label|effect|character|root)$/.test(rest[i]) && rest[i + 1] !== undefined)
      flags[rest[i].slice(2)] = rest[++i];
    else if (rest[i].startsWith("--")) return usage(`unknown or incomplete option ${rest[i]}`);
    else names.push(rest[i]);
  }
  if (names.length > 1) return usage("give one name");
  const root = resolve(flags.root ?? ".");
  if (!existsSync(join(root, ".playdreams"))) return usage(`${root} has no .playdreams folder`);
  if (["new", "check", "list"].includes(command) && !existsSync(join(root, VERSIONS_REL))) {
    console.error(`[${TOOL}] this project has no Characters studio.`);
    return EXIT.absent;
  }
  if (command === "new") {
    const engine = flags.engine ?? resolveProjectEngine(root);
    const made = createExtension({
      root,
      engine,
      name: names[0],
      label: flags.label,
      effect: flags.effect,
    });
    if (!made.ok) {
      console.error(`[${TOOL}] ${made.error}`);
      return EXIT.fail;
    }
    console.log(`[${TOOL}] made ${made.id}:`);
    for (const f of made.written) console.log(`  ${f}`);
    console.log("Next:");
    for (const n of made.next) console.log(`  - ${n}`);
    return EXIT.pass;
  }
  if (command === "list") {
    const extensions = checkExtensions({ root, engine: resolveProjectEngine(root) });
    if (flags.json) console.log(JSON.stringify(extensions, null, 2));
    else for (const l of studioLines({ extensions })) console.log(l);
    if (!extensions.length && !flags.json)
      console.log("This project has no studio extension for its engine.");
    return EXIT.pass;
  }
  if (command === "check") {
    const result = await check({
      root,
      id: names[0],
      live: flags.live,
      character: flags.character,
    });
    if (flags.json) console.log(JSON.stringify(result, null, 2));
    else printCheck(result);
    return EXIT[result.verdict.status];
  }
  return usage(command ? `unknown command ${command}` : "no command");
}

function usage(why) {
  console.error(
    `[${TOOL}] ${why}. Use: new <name> | check [<id>] [--live] | list. More with --help.`,
  );
  return EXIT.fail;
}

if (isEntrypoint(import.meta.url)) process.exit(await main(process.argv.slice(2)));
