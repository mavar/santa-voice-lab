const { chromium }=require(process.env.SANTA_PLAYWRIGHT_MODULE || "playwright");
const fs=require("node:fs");
const assert=require("node:assert/strict");
const [site, accessFile] = process.argv.slice(2);
if (!site || !accessFile) throw Error("Usage: node deploy/Smoke-Voice-Catalog.cjs <site/v2> <admin-access-file>");
const cfg=fs.readFileSync(accessFile,"utf8");
const password=cfg.match(/(?:^|\n)SANTA_ADMIN_CODE=([^\r\n]+)/)[1];
const headers={Authorization:"Bearer "+password,Origin:new URL(site).origin};
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true,args:["--autoplay-policy=no-user-gesture-required"]});
 let page;
 let baseline;
 try {
  const context=await browser.newContext({viewport:{width:320,height:820}});
  const api=context.request;
  page=await context.newPage();
  assert.equal((await api.get(site+"/admin/voices")).status(),401);
  assert.equal((await page.goto(site+"/voices")).status(),200);
  const items=page.locator("li[id^=voice-]");
  await items.first().waitFor();
  assert.equal(await items.count(),48);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth===320));
  const baselineData=await (await api.get(site+"/voice-catalog")).json();
  if (process.env.SANTA_CATALOG_FULL === "1") {
   assert.equal(baselineData.voices.flatMap(voice=>voice.models).length,144);
  }
  baseline=baselineData.voices[0].voted;
  assert.equal(baselineData.voices.filter(voice=>voice.models.includes("s3-pro")).length,48);
  const browserSrc=page.locator("audio");
  await items.first().getByRole("button",{name:"S3 Pro · проиграть"}).click();
  await page.waitForFunction(()=>document.querySelector("audio").currentTime>0.15);
  assert.match((await browserSrc.getAttribute("src")),/\/1\/s3-pro.mp3$/);
  await page.getByLabel("Модель в очереди").selectOption("s3-pro");
  await page.getByRole("button",{name:"Прослушать всё по порядку"}).click();
  await page.waitForFunction(()=>document.querySelector("audio").src.endsWith("/2/s3-pro.mp3"),null,{timeout:21000});
  await page.getByRole("button",{name:"Остановить"}).click();
  assert(await browserSrc.evaluate(e=>e.paused));
  const like=items.first().getByRole("button",{name:/^Нравится голос/});
  await like.click();
  await page.locator("#leaderboard + ol").getByRole("link").first().waitFor();
  assert.equal(await like.getAttribute("aria-pressed"),"true");
  await page.reload();
  await page.locator("li[id^=voice-]").first().getByRole("button",{name:/^Нравится голос/}).filter({visible:true}).waitFor();
  assert.equal(await page.locator("li[id^=voice-]").first().getByRole("button",{name:/^Нравится голос/}).getAttribute("aria-pressed"),"true");
  const admin=await context.newPage();
  assert.equal((await admin.goto(site+"/admin")).status(),200);
  await admin.getByLabel("Пароль администратора").fill(password);
  const existing=await (await api.get(site+"/admin/voices",{headers})).json();
  await admin.getByRole("button",{name:"Показать список голосов"}).click();
  const select=admin.getByLabel("Голос из каталога");
  await select.waitFor();
  assert.equal(await select.locator("option").count(),49);
  await select.selectOption("2");
  const voiceId = admin.locator("#catalog-voice-id");
  assert.equal(await voiceId.innerText(), existing.voices[1].voice_id);
  console.log("48 loaded voices, real audio and queue advance, persistent public vote and ranking, and protected admin list verified.");
 } finally {
  if(page && baseline!==undefined){
   await page.request.put(site+"/voice-catalog/1/vote",{headers:{Origin:new URL(site).origin},data:{value:baseline}});
  }
  await browser.close();
 }
})().catch(err=>{console.error(err.message);process.exitCode=1;});
