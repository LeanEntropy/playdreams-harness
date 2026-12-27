// The Sketchfab dialog of layout-smoke.mjs, with the search and the site stubbed. Without a studio
// extension the preview is inline and no other site fits in the page; with one it is a new tab.
import assert from "node:assert/strict";

const UID = "a".repeat(32), PAGE = "https://sketchfab.com/3d-models/"+UID;

export async function sketchfabSteps({page,open,snap},extensions) {
  const context = page.context(), asked = [];
  const stub = route=>{ asked.push(route.request().url()); return route.fulfill({contentType:"text/html",body:"<h1>outside</h1>"}); };
  await context.route(/^https:\/\/(sketchfab\.com|example\.com)\//,stub);
  await page.route("**/plugin/characters/sketchfab?*",route=>route.fulfill({json:{ok:true,models:[{uid:UID,name:"Lamp",author:"Ana",
    licence:"CC0",downloadable:true,thumbnail:null,faces:16,vertices:8,clips:0,hints:[],url:PAGE}]}}));
  await open(1440,900,"?id=fox");
  await page.getByRole("button",{name:"Sketchfab",exact:true}).click();
  const dialog = page.getByRole("dialog",{name:"Sketchfab search"});
  await dialog.getByLabel("Search Sketchfab").fill("lamp");
  await dialog.getByRole("button",{name:"Search"}).click();
  /** Whether this page would load `url` in a frame. */
  const fits = url=>page.evaluate(async address=>{
    const blocked = new Promise(done=>addEventListener("securitypolicyviolation",()=>done(false),{once:true}));
    const frame = Object.assign(document.createElement("iframe"),{src:address});
    const shown = new Promise(done=>{ frame.onload = ()=>setTimeout(()=>done(true),300); });
    document.body.append(frame);
    const answer = await Promise.race([blocked,shown]);
    frame.remove();
    return answer;
  },url);
  if (extensions) {
    await dialog.getByText("opens on Sketchfab in a new tab",{exact:false}).waitFor();
    await snap("sketchfab-new-tab");
    const popup = context.waitForEvent("page");
    await dialog.getByRole("button",{name:"Open on Sketchfab"}).click();
    const tab = await popup;
    await tab.waitForURL(PAGE);
    await tab.close();
    assert.equal(await dialog.locator("iframe").count(),0);
  } else {
    await dialog.getByRole("button",{name:"Preview in 3D"}).click();
    await dialog.frameLocator("iframe").getByText("outside").waitFor();
  }
  assert.equal(await fits("https://sketchfab.com/models/"+UID+"/embed"),!extensions);
  for (const url of ["https://example.com/","https://sketchfab.com/other"]) assert.equal(await fits(url),false,url);
  assert.equal(asked.some(url=>/example|other/.test(url)),false);
  await context.unroute(/^https:\/\/(sketchfab\.com|example\.com)\//,stub);
  await page.unroute("**/plugin/characters/sketchfab?*");
}
