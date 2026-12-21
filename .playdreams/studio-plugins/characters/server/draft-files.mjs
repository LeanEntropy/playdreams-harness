import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
export function safe(path,limit=0) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || relative(path,realpathSync.native(path)) ||
      (limit ? !stat.isFile() || stat.size>limit : !stat.isDirectory())) throw Error("Unsafe draft path");
}
export function read(path,limit=2048) {
  safe(path,limit);
  return readFileSync(path);
}
export function install(dir,name,bytes,immutable,limit) {
  const path = join(dir,name), temp = join(dir,randomUUID()+".tmp");
  writeFileSync(temp,bytes,{flag:"wx",flush:true});
  try {
    if (!immutable) return renameSync(temp,path);
    try { linkSync(temp,path); }
    catch (err) {
      if (err.code!=="EEXIST" || !read(path,limit).equals(bytes)) throw err;
    }
  } finally {
    try { unlinkSync(temp); } catch (err) { if (err.code!=="ENOENT") throw err; }
  }
}

