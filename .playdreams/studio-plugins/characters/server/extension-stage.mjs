// The game's own effect file behind `preview.stage`: which path it may name and what it may import.
// The import rule here gives a clear message early. The frame's own policy is what enforces it
// (client/stage-frame.js): it can load nothing but the modules the page hands it.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { codeOnly, importsIn } from "../client/module-imports.js";
import { read } from "./draft-files.mjs";

const LIMIT = 512*1024;
const PRIVATE = /(^|[/\\])\.(playdreams|git)([/\\]|$)/i;
const PATH = /^[A-Za-z0-9_][A-Za-z0-9_. -]*(\/[A-Za-z0-9_][A-Za-z0-9_. -]*)*$/;

// One pass over the code: a pattern that looks for both words again from every export is quadratic.
const exportsMount = code => code.split(";").some(part=>{
  const at = part.search(/\bexport\b/);
  return at>=0 && /\bmount\b/.test(part.slice(at));
});

function effectProblem(source,modules) {
  const code = codeOnly(source);
  if (/(?:^|[^\w$.])import\s*\(/.test(code)) return "The effect file must not use import().";
  for (const {name} of importsIn(source)) {
    if (name==="three" || modules.includes(name)) continue;
    const shown = name.replace(/[^\w:/.@-]/g,"").slice(0,120);
    return name.startsWith("three/") ? `The studio's three.js has no "${shown}".` :
      `The effect file imports "${shown}". It may import only three and three/addons.`;
  }
  return exportsMount(code) ? null : "The effect file must export mount().";
}

/** The three.js version the game installed for this effect file, or null. For the badge only. */
export function gameThree(path,project) {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    try {
      const {version} = JSON.parse(readFileSync(join(project,dir,"node_modules/three/package.json"),"utf8"));
      return /^\d+\.\d+\.\d+/.exec(version)?.[0] ?? null;
    } catch { if (dir===".") return null; }
  }
}

/** Why `preview.stage` may not name this path, or null. `new` asks this before it writes the file. */
export function pathProblem(path) {
  if (PRIVATE.test(path)) return "The preview file may not be in .playdreams or .git.";
  if (!PATH.test(path)) return "The preview file is not a project path like src/coat.js.";
  return path.endsWith(".js") ? null : "The preview file must be a .js file.";
}

/** { source } for a usable effect file, else { problem }. No local path in either. */
export function readStage(path,{project,contain,modules=[]}) {
  const refused = pathProblem(path);
  if (refused) return {problem:refused};
  const file = join(project,path);
  if (!contain(join(file,".."))) return {problem:"The preview file is outside the game, or behind a link."};
  let bytes;
  try { bytes = read(file,LIMIT); }
  catch (err) {
    return {problem:err.code==="ENOENT" ? "The preview file was not found." :
      "The preview file is a link, or larger than 512 KiB."};
  }
  let source;
  try { source = new TextDecoder("utf-8",{fatal:true}).decode(bytes); }
  catch { return {problem:"The preview file is not UTF-8 text."}; }
  const problem = effectProblem(source,modules);
  return problem ? {problem} : {source,bytes};
}
