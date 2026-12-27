import { lstatSync, readFileSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { hash } from "./node-compat.mjs";

// Godot reimports a GLB when the GLB or its .import sidecar changed. It does not know that the
// addon's import script also reads manifest.json, so a manifest-only publish would leave the old
// sockets, loadouts, springs and so on in the imported scene. Each published GLB's sidecar therefore
// carries a mark of its manifest entry. The mark sits in the _subresources option because Godot
// drops unknown options but keeps unknown keys of that dictionary; it travels with the committed
// sidecar, so another checkout reimports too.
const KEY="playdreams_manifest";
const MARK=new RegExp('^(_subresources=\\{\\s*(?:[\\s\\S]*?\\n)??"'+KEY+'": ")([a-f0-9-]*)(")',"m");
const sha=text=>hash("sha256",Buffer.from(text));

// Not in the mark, so they alone cause no reimport: the approval id, new on every publish, and the
// Game look values, which character_extensions.gd reads from manifest.json while the game runs.
function entryDigest(schemaVersion,{approval:_approval,extensions:_extensions,...entry}) {
  return sha(JSON.stringify([schemaVersion,entry]));
}

/** The sidecar text with the mark, or null when it needs no change (current, or no import script). */
export function markSidecar(text,digest,salt="") {
  if (!/^import_script\/path="[^"]+"/m.test(text)) return null;
  const mark=salt ? digest+"-"+salt : digest;
  const at=MARK.exec(text);
  if (at) {
    if (!salt && at[2].split("-")[0]===digest) return null;
    return text.replace(MARK,(_all,before,_old,after)=>before+mark+after);
  }
  const line='"'+KEY+'": "'+mark+'"';
  if (/^_subresources=\{\s*\}/m.test(text)) return text.replace(/^_subresources=\{\s*\}/m,()=>"_subresources={\n"+line+"\n}");
  if (/^_subresources=\{/m.test(text)) return text.replace(/^_subresources=\{/m,()=>"_subresources={\n"+line+",");
  return text.replace(/^import_script\/path="[^"]+"/m,all=>all+"\n_subresources={\n"+line+"\n}");
}

/**
 * After the manifest switch: mark the sidecar of every bound model whose entry changed. A model that
 * was not bound before may have been imported without metadata, so it always gets a new mark (salted).
 * The publish is already done, so nothing here throws: the sidecars it could not mark are returned.
 */
export function markImports(root,manifest,previous,{contain,replace}) {
  const failed=[], salt=sha(JSON.stringify(manifest)).slice(0,16);
  for (const [id,entry] of Object.entries(manifest.characters)) {
    const rel=entry.files.default.path, path=join(root,rel+".import");
    try {
      const stat=lstatSync(path,{throwIfNoEntry:false});
      if (!stat) continue; // not imported yet: the first import reads the current manifest
      if (!stat.isFile() || stat.size>1024*1024 || contain(path)!==true) throw Error();
      const rebound=previous?.characters[id]?.files.default.path!==rel;
      const text=markSidecar(readFileSync(path,"utf8"),entryDigest(manifest.schemaVersion,entry),rebound ? salt : "");
      if (text===null) continue;
      replace(path,Buffer.from(text));
      // Godot compares modification times in whole seconds: a mark in the second it last saw is missed.
      const seen=Math.floor(stat.mtimeMs/1000);
      if (Math.floor(lstatSync(path).mtimeMs/1000)<=seen) utimesSync(path,seen+1,seen+1);
    } catch { failed.push(rel+".import"); }
  }
  return failed;
}
