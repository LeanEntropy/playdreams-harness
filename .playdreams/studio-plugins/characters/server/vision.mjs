import { mkdirSync } from "node:fs";
import { hash } from "./node-compat.mjs";
import { join } from "node:path";
import { install,read,safe } from "./draft-files.mjs";

const cdn="https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.4.0/";
const assets=new Map([
  ["vision",[cdn+"vision_bundle.mjs","17897aaa970254b67480e15e574a07eefff881b837e64e686e0b09ccd1db80e6"]],
  ["loader",[cdn+"wasm/vision_wasm_module_internal.js","046d9379701c7dfe637daa64abfa9a7202b5600ce1ea59a8fed86a57bb7a35e7"]],
  ["wasm",[cdn+"wasm/vision_wasm_module_internal.wasm","14066d89e6339d0a5957754adb33f95e2e8b68a1276183d77dc7125e360cf48f"]],
  ["model",["https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
    "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff"]]
]);
export async function visionAsset(root,name) {
  if (!root || !assets.has(name)) return null;
  const [url,digest]=assets.get(name),dir=join(root,"vision"),limit=16*1024*1024;
  mkdirSync(dir,{recursive:true});
  safe(dir);
  try {
    const bytes=read(join(dir,digest),limit);
    return hash("sha256",bytes)===digest?bytes:null;
  } catch (e) { if (e.code!=="ENOENT") throw e; }
  const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(45000)});
  if (!response.ok) return null;
  const bytes=Buffer.from(await response.arrayBuffer());
  if (bytes.length>limit || hash("sha256",bytes)!==digest) return null;
  install(dir,digest,bytes,true,limit);
  return bytes;
}
