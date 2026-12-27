import assert from "node:assert/strict";
import { randomUUID, hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { draftSmoke } from "./draft-smoke.mjs";

// Inject the patched host modules. Never use a running studio or its credentials.
export async function jobSmoke({createLinkClient,createLinkHub,createLiveRoutes,enableCharacterJobs,
    blender,reviewed,invoke,...deps}) {
  const hub=createLinkHub(), actors=new Map();
  let outputHash;
  const jobs={
    links(studio) {
      const ctx={token:studio.token,generation:studio.projectGeneration,get port(){return studio.port;}};
      const routes=createLiveRoutes({ctx,hub,invoke:(name,args,meta)=>invoke(name,args,meta,{deps:{studio}})});
      return {handle:routes.handle,close:()=>hub.close()};
    },
    async check({studio,headers,Origin,base,params}) {
      const {port,token,projectGeneration:generation,repoRoot:workdir}=studio;
      const post=(name,body,extra={})=>fetch(base+name,{method:"POST",body:JSON.stringify(body),
        headers:{...headers,Origin,"Content-Type":"application/json","x-pd-generation":generation,...extra}});
      const input={action:"bake_tint",id:"hope",params};
      const agent={...input,workdir};
      const link={linkId:"lnk_"+randomUUID()};
      const client=createLinkClient({port,token,generation,link});
      const unknown=createLinkClient({port,token,generation,link:{linkId:"lnk_"+randomUUID()}});
      const start=(pageActor={type:"human",name:"studio-ui",via:"studio-ui"})=>enableCharacterJobs(studio,{blender,reviewed,pageActor,
        actorForLink:id=>hub.has(id) && actors.get(id)});
      assert.equal((await post("job",input)).status,403);
      await client.register();
      await unknown.register();
      actors.set(link.linkId,{type:"agent",name:"astra",via:"mcp"});
      let stop=await start();
      try {
        await assert.rejects(start());
        await assert.rejects(unknown.action("char_job",agent));
        await assert.rejects(createLinkClient({port,token,generation,link}).action("char_job",agent),{status:403});
        await assert.rejects(client.action("char_job",input));
        assert.equal((await post("job",input,{"x-pd-generation":"old"})).status,403);
        assert.equal((await post("job",{...input,params:{...params,mask:"0".repeat(64)}})).status,403);
        const page=await (await post("job",input)).json();
        assert.equal(page.actor.name,"studio-ui");
        await assert.rejects(client.action("char_job_cancel",{id:page.id,workdir}));
        const cancel=await (await post("job-cancel",{id:page.id})).json();
        assert(cancel.cancelRequested);
        await stop();
        assert.equal((await post("job-status",{id:page.id})).status,403);
        stop=await start();
        assert.equal((await (await post("job-status",{id:page.id})).json()).state,"cancelled");
        const linked=await client.action("char_job",agent);
        assert((await client.action("char_job_cancel",{id:linked.id,workdir})).cancelRequested);
        await stop();
        stop=await start();
        assert.equal((await client.action("char_job_status",{id:linked.id})).state,"cancelled");
        const {id,actor}=await client.action("char_job",agent);
        assert.equal(actor.name,"astra");
        assert.equal((await post("job-status",{id})).status,403);
        const status=()=>client.action("char_job_status",{id});
        assert.equal((await status()).actor.name,"astra");
        const drained=stop();
        await assert.rejects(status());
        await drained;
        stop=await start();
        const record=await status();
        assert.equal(record.state,"done",record.reason);
        const glb=readFileSync(join(workdir,"art","characters","hope","revs",".drafts",record.revision,"model.glb"));
        assert.equal(hash("sha256",glb),record.outputHash);
        assert.equal((await post("job-review",{id})).status,403);
        assert.equal((await post("job-model",{id})).status,403);
        const review=await client.action("char_job_review",{id,workdir});
        assert.equal(review.lineage.tints.jumper,"#56c4d5");
        assert.equal(review.lineage.inputs.outfitRev,params.outfitRev);
        await stop();
        stop=await start({type:"agent",name:"astra",via:"mcp"});
        assert.deepEqual(await client.action("char_job_review",{id,workdir}),review);
        const {target,...payload}=review; // Linked writes include a checkout label.
        assert(target);
        assert.deepEqual(await (await post("job-review",{id})).json(),payload);
        const preview=await post("job-model",{id});
        assert.equal(preview.headers.get("content-type"),"model/gltf-binary");
        assert.deepEqual(Buffer.from(await preview.arrayBuffer()),glb);
        const events=readFileSync(join(workdir,".playdreams","var","art","registry","events.jsonl"),"utf8")
          .trim().split("\n").map(line=>JSON.parse(line)).filter(e=>e.artId===review.artId);
        assert.equal(events.length,1);
        assert.equal(events[0].file.sha256,record.outputHash);
        assert.deepEqual(readFileSync(join(workdir,events[0].file.path)),glb);
        if (deps.browser) await checkBrowser(deps.browser,Origin,token,deps.captures);
        actors.clear();
        await assert.rejects(status());
        outputHash=record.outputHash;
      } finally { await stop(); }
    }
  };
  await draftSmoke({...deps,invoke,jobs});
  return outputHash;
}

async function checkBrowser(browser,origin,token,captures) {
  const page=await browser.newPage({viewport:{width:1440,height:960}});
  try {
    page.setDefaultTimeout(30000);
    await page.addInitScript(value=>{ if (window===top) window.SS_PAGE = {linkToken:value}; },token);
    await page.goto(origin+"/art-studio/characters?id=hope");
    const button=name=>page.getByRole("button",{name,exact:true});
    const bake=button("Bake saved tint"), review=button("Review draft");
    const canvas=page.locator(".cs-preview canvas");
    await button("Berry").click();
    assert(await bake.isDisabled());
    await button("Lagoon").click();
    await bake.click();
    await button("Cancel bake").click();
    await page.getByText("Bake cancelled",{exact:true}).waitFor();
    await bake.click();
    await button("Cancel bake").waitFor();
    const job=await page.locator(".cs-outfit small[title^='j-']").getAttribute("title");
    if (captures) await page.screenshot({path:join(captures,"running.png")});
    await page.reload();
    await review.waitFor();
    assert.equal(await page.locator(".cs-outfit small[title^='j-']").getAttribute("title"),job);
    if (captures) await page.screenshot({path:join(captures,"recovered.png")});
    await page.reload();
    await review.waitFor();
    // Match the render target despite the different inspector heights.
    const style=await page.addStyleTag({content:".cs-layout figure {height:520px}"});
    const expected=await canvas.screenshot();
    await button("Berry").click();
    assert(await review.isDisabled());
    await button("Lagoon").click();
    await page.route("**/plugin/characters/job-model",route=>route.fulfill({
      contentType:"model/gltf-binary",body:Buffer.from("wrong model")
    }),{times:1});
    await review.click();
    await button("Retry review").click();
    await button("Back to outfit").waitFor();
    await page.locator("figcaption").filter({hasText:"Rest pose"}).waitFor();
    assert.equal(await page.locator(".cs-outfit").count(),0);
    assert(expected.equals(await canvas.screenshot()),"Baked render differs from saved preview");
    await style.evaluate(el=>el.remove());
    if (captures) await page.screenshot({path:join(captures,"baked.png")});
    await button("Sources").click();
    await page.getByText("Bake tint",{exact:true}).waitFor();
    assert(await page.locator(".cs-chain button").count()>1);
    assert.match(await page.locator(".cs-chain section").innerText(),/#56c4d5/);
    if (captures) await page.screenshot({path:join(captures,"lineage.png")});
    await button("Overview").click();
    await button("Back to outfit").click();
    await review.waitFor();
    assert.equal(await button("Lagoon").getAttribute("aria-pressed"),"true");
  } finally { await page.close(); }
}

export async function renderSmoke({enableCharacterJobs,blender,...deps}) {
  await draftSmoke({...deps,async parts(studio,origin,pins) {
    const stop=await enableCharacterJobs(studio,{blender,reviewed:[pins],pageActor:{type:"human",name:"studio-ui",via:"studio-ui"},actorForLink:()=>null});
    const page=await deps.browser.newPage({viewport:{width:1440,height:960}});
    try {
      await page.addInitScript(value=>{ if (window===top) window.SS_PAGE = {linkToken:value}; },studio.token);
      await page.goto(origin+"/art-studio/characters?id=hope");
      await page.getByRole("button",{name:"Render portrait"}).click();
      const card=page.locator(".cs-outfit section").filter({hasText:"Rest pose"});
      const status=card.getByRole("status");
      await card.getByText("Cancel render").waitFor();
      const job=await status.getAttribute("title");
      assert.match(job,/^j-/);
      await page.reload();
      const image=card.getByRole("img");
      await image.waitFor({timeout:105000});
      assert.equal(await status.getAttribute("title"),job);
      assert.equal(await image.evaluate(img=>img.naturalWidth),384);
      const first=await image.getAttribute("src");
      await page.reload();
      await image.waitFor();
      assert.equal(await image.getAttribute("src"),first);
      await image.scrollIntoViewIfNeeded();
      if (deps.captures) await page.screenshot({path:join(deps.captures,"portrait.png")});
    } finally { await page.close(); await stop(); }
  }});
}
