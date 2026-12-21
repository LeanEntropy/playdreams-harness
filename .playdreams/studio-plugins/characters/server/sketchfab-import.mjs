import { crc32 } from "node:zlib";
import { hash, readJson } from "./node-compat.mjs";
import { inspectGlb } from "./inspect.mjs";
import { matches } from "./schema.mjs";
const schema = readJson("schemas/external-import.json");

const digest = bytes => hash("sha256",bytes);
const limit = 32*1024*1024;
function requireValid(ok) { if (!ok) throw Error("Import refused"); }

// No filesystem extraction. Only a single stored model.glb with no extra fields,
// attributes, links, descriptors, comments, alternate filenames or trailing data.
function quarantine(input) {
  requireValid(Buffer.isBuffer(input) && input.length<=limit+116);
  const archive=Buffer.from(input);
  let bytes=archive;
  if (archive.readUInt32LE(0)===0x04034b50) {
    const size=archive.readUInt32LE(18), dir=39+size, end=dir+55;
    const u16=i=>archive.readUInt16LE(i), u32=i=>archive.readUInt32LE(i);
    requireValid(size<=limit && archive.length===end+22 && u32(end)===0x06054b50 &&
      u32(end+4)===0 && u16(end+8)===1 && u16(end+10)===1 && u32(end+12)===55 &&
      u32(end+16)===dir && !u16(end+20) && u32(dir)===0x02014b50 &&
      !u32(6) && size===u32(22) && u16(26)===9 && !u16(28) &&
      archive.subarray(30,39).equals(Buffer.from("model.glb")) &&
      archive.subarray(4,30).equals(archive.subarray(dir+6,dir+32)) &&
      archive.subarray(dir+32,dir+46).every(x=>x===0) &&
      archive.subarray(30,39).equals(archive.subarray(dir+46,end)));
    bytes=Buffer.from(archive.subarray(39,dir));
    requireValid(crc32(bytes)===u32(14));
  }
  inspectGlb(bytes);
  return {glb:bytes,archiveSha256:digest(archive),sha256:digest(bytes)};
}

const planSchema={...schema,required:schema.$defs.plan.required};
function terms(model,uid,use) {
  requireValid(model.uid===uid && model.isDownloadable===true && model.isAgeRestricted===false);
  const {name,user,license}=model;
  const record={source:"sketchfab",uid,use,name,url:"https://sketchfab.com/3d-models/"+uid,
    creator:user.uid,author:user.displayName,authorUrl:"https://sketchfab.com/"+user.username,
    licence:{label:license.label,url:license.url}};
  requireValid(matches(planSchema,record));
  return record;
}

export const inputSchema={type:"object",additionalProperties:false,required:["uid","use"],
  properties:{uid:schema.properties.uid,use:schema.properties.use}};

// Host-private completion. Never register this function as a route or MCP tool.
export function createImports({provider,approvals,generation,isCurrent}) {
  const pending=new Map();
  return {
    async draft(args,canWrite) {
      try {
        requireValid(generation && matches(inputSchema,args) && canWrite()===true && isCurrent()===true);
        const {uid,use}=args;
        const plan=terms(await provider.metadata(uid),uid,use);
        const planDigest=digest(JSON.stringify(["char_sketchfab_import",generation,plan]));
        requireValid(canWrite()===true && isCurrent()===true);
        const result=await approvals.confirm({name:"char_sketchfab_import",args:{uid,use},
          meta:{planDigest,plan:{prompt:JSON.stringify(plan,null,2)}}});
        const {requestId}=result;
        requireValid(result.status==="needs_confirmation" && typeof requestId==="string" &&
          /^[a-zA-Z0-9_-]{1,128}$/.test(requestId) && !pending.has(requestId) && isCurrent()===true);
        pending.set(requestId,{plan,planDigest});
        return {status:"needs-approval",requestId,plan:structuredClone(plan)};
      } catch { throw Error("Import draft unavailable"); }
    },
    async complete(requestId) {
      try {
        const {plan,planDigest}=pending.get(requestId);
        pending.delete(requestId);
        const binding=Object.freeze({requestId,planDigest,generation});
        requireValid(isCurrent()===true && await approvals.consumeOwner(binding)===true);
        const current=()=>requireValid(isCurrent()===true && approvals.ownerCurrent(binding)===true);
        current();
        const fresh=terms(await provider.metadata(plan.uid),plan.uid,plan.use);
        requireValid(JSON.stringify(fresh)===JSON.stringify(plan));
        current();
        const {glb,...hashes}=quarantine(await provider.fetchBytes(plan.uid,limit+116));
        current();
        const {name,url,author,authorUrl,licence}=plan;
        const attribution='"'+name+'" by '+author+' ('+authorUrl+'), via Sketchfab ('+url+'). '+
          licence.label+' ('+licence.url+'). Original model unchanged.';
        const record={kind:"external-import",...plan,...hashes,planDigest,
          fetchedAt:new Date().toISOString(),attribution};
        requireValid(matches(schema,record));
        return {glb,record,credits:"    "+attribution+"\n"};
      } catch { throw Error("Import refused. Request fresh approval."); }
    }
  };
}
