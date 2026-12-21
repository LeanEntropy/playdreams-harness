import assert from "node:assert/strict";
import { makeTempDir } from "../../../scripts/lib/test-tmp.mjs";
import { recoverWorkers, windowsRunner } from "../harness-patch/windows-runner.mjs";
import { hash } from "node:crypto";
import { readFileSync, cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { startLocalJobs, register } from "../plugin.mjs";
import { loadSqlite } from "../../../scripts/characters-jobs.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { regions } from "../server/regions.mjs";
import { revisionBytes } from "../server/library.mjs";
import { commit } from "../server/outfit.mjs";
import { tint } from "../client/tint.js";

// Offline check for an operator-selected, trusted local legacy character only.
export async function smoke(browser,blender,characters,id) {
  const root = makeTempDir("tint-");
  try {
    const rev="r0-legacy";
    for (const file of ["character.json","revs/"+rev,"masks"])
      cpSync(join(characters,id,file),join(root,id,file),{recursive:true});
    const {sha:model,bytes} = await revisionBytes(root,id,rev);
    const meta = await regions(root,id,rev,model);
    const pins = {rev,model,uvHash:meta.uvHash,mask:meta.sha256};
    const jumper="#56c4d5";
    const {outfitRev} = commit(root,id,meta,{...pins,previous:"",jumper},[{name:"smoke",hex:jumper}]);
    const work=join(root,"jobs");
    const ctx = {paths:{characters:root,jobs:work},blenderRun:windowsRunner(blender,work),sqlite:await loadSqlite()};
    Object.assign(ctx,{generation:"offline",isCurrent:()=>true,recoverWorkers,
      trustedTint:input=>input.id===id && input.model===model && input.mask===pins.mask,
      jobActor:()=>({type:"agent",name:"astra",via:"mcp"}),canWrite:()=>true});
    const jobs=ctx.localJobs=await startLocalJobs(ctx);
    const handlers={},bind=(name,fn)=>{handlers[name]=fn;};
    register({...ctx,mcp:{bind}});
    register({...ctx,routes:{get(){},post:bind},auth:{checkRequest:()=>({ok:true})},readJson:r=>r.body});
    const post=(name,body)=>handlers[name]({method:"POST",headers:{"x-pd-generation":"offline"},body},new URLSearchParams());
    const start=()=>post("job",{id,action:"bake_tint",params:{...pins,outfitRev}});
    async function wait(id) {
      const deadline=Date.now()+120000;
      while (Date.now()<deadline) {
        const record=await handlers.char_job_status({id});
        if (record.state!=="running") return record;
        await delay(100);
      }
      throw Error("Job timed out");
    }
    try {
      const signal = AbortSignal.timeout(2000);
      const request = {jpeg:Buffer.alloc(1),params:Buffer.alloc(524291),signal};
      const cancelled = ctx.blenderRun("bake_tint",request);
      await assert.rejects(ctx.blenderRun("bake_tint",request),/Worker busy/);
      await assert.rejects(cancelled,{name:"TimeoutError"});
      async function bake() {
        const {id:job}=await start();
        const record=await wait(job);
        assert.deepEqual(await post("job-status",{id:job}),record);
        assert.equal(record.actor.name,"astra");
        assert.equal(record.state,"done");
        const folder=join(root,id,"revs",".drafts",record.revision);
        assert.equal(JSON.parse(readFileSync(join(folder,"rev.json"))).job,job);
        const glb=readFileSync(join(folder,"model.glb"));
        assert.equal(hash("sha256",glb),record.outputHash);
        assert.equal((await revisionBytes(root,id,rev)).sha,model);
        return {glb,sha256:record.outputHash};
      }
      const pending=await start();
      await delay(1500);
      await handlers.char_job_cancel({id:pending.id});
      assert.equal((await wait(pending.id)).state,"cancelled");
      await compare(bake);
    } finally { jobs.close(); }
    async function compare(bake) {
      const first = await bake();
      assert(first.glb.equals((await bake()).glb));
      function unchanged(glb) {
        const end=20+glb.readUInt32LE(12), doc=JSON.parse(glb.subarray(20,end));
        const image=doc.images[0];
        delete image.mimeType;
        delete doc.buffers[0].byteLength;
        doc.bufferViews.forEach((v,i)=>{
          const offset=end+8+(v.byteOffset ?? 0);
          if (i!==image.bufferView) v.digest=hash("sha256",glb.subarray(offset,offset+v.byteLength));
          else delete v.byteLength;
          delete v.byteOffset;
        });
        return doc;
      }
      assert.deepEqual(unchanged(first.glb),unchanged(bytes));
      const page = await browser.newPage();
      try {
        async function decode(glb) {
          const end=20+glb.readUInt32LE(12), g=JSON.parse(glb.subarray(20,end));
          const image=g.images[0], v=g.bufferViews[image.bufferView], start=end+8+v.byteOffset;
          const data=glb.subarray(start,start+v.byteLength).toString("base64");
          const base64=await page.evaluate(async url=>{
            const img=new Image();
            img.src=url;
            await img.decode();
            const canvas=document.createElement("canvas");
            canvas.width=canvas.height=2048;
            const c=canvas.getContext("2d",{willReadFrequently:true});
            c.drawImage(img,0,0);
            const pixels=c.getImageData(0,0,2048,2048).data;
            let raw="";
            for(let i=0;i<pixels.length;i+=16384) raw+=String.fromCharCode(...pixels.subarray(i,i+16384));
            return btoa(raw);
          },"data:"+image.mimeType+";base64,"+data);
          return new Uint8ClampedArray(Buffer.from(base64,"base64"));
        }
        const preview=tint(await decode(bytes),Buffer.from(meta.bits,"base64"),jumper);
        const actual=await decode(first.glb);
        let differences=0, max=0;
        for(let i=0;i<actual.length;i++) if(actual[i]!==preview[i]) {
          differences++;
          max=Math.max(max,Math.abs(actual[i]-preview[i]));
        }
        console.log({...pins,outfitRev,glb:first.sha256,rgba:hash("sha256",actual),differences,max});
        assert.equal(differences,0);
      } finally { await page.close(); }
    }
  } finally { rmSync(root,{recursive:true,force:true}); }
}
