const {chromium}=require(process.env.SANTA_PLAYWRIGHT_MODULE || "playwright");
const fs=require("node:fs");
const assert=require("node:assert/strict");
const [site, accessFile, fixture, mode] = process.argv.slice(2);
if (!site || !accessFile || !fixture) {
  console.error("Usage: node deploy/Smoke-Ru.cjs https://host/v2 admin-access-file microphone-fixture.wav [--quick]");
  process.exit(2);
}
const cfg=Object.fromEntries(fs.readFileSync(accessFile,"utf8").replace(/^\uFEFF/,"").trim().split(/\r?\n/).map(x=>x.split("=")));
(async()=>{
 const browser=await chromium.launch({channel:"msedge",headless:true,args:["--use-fake-device-for-media-stream","--use-file-for-fake-audio-capture="+fixture+"%noloop","--use-fake-ui-for-media-stream","--autoplay-policy=no-user-gesture-required"]});
 try {
 const context=await browser.newContext({permissions:["microphone"],viewport:{width:375,height:812}});
 const page=await context.newPage();
 await page.addInitScript(()=>{window.peers=[];const Peer=window.RTCPeerConnection;window.RTCPeerConnection=class extends Peer{constructor(...a){super(...a);window.peers.push(this);}};});
 const status = page.waitForResponse(r => r.url().endsWith("/status") && r.ok(), {timeout: 25000});
 assert.equal((await page.goto(site+"/")).status(), 200);
 assert.equal((await (await status).json()).key_ready, true);
 await page.getByText("Дед Мороз ждёт звонка",{exact:true}).waitFor();
 assert(await page.locator("img").evaluate(i=>i.naturalWidth>0 && document.documentElement.scrollWidth<=375));
 assert.equal(await page.getByText("API-ключ и журнал администратора").count(),0);
 const call = page.getByRole("button", {name: "Позвонить Деду Морозу", exact: true});
 assert.equal(await call.count(), 1);
 assert.equal(await page.getByRole("checkbox").count(), 0);
 const admin = await context.newPage();
 await admin.setViewportSize({width:320,height:780});
 assert.equal((await admin.goto(site+"/admin")).status(), 200);
 assert(await admin.evaluate(() => document.documentElement.scrollWidth <= 320));
 await admin.getByLabel("Пароль администратора").fill(cfg.SANTA_ADMIN_CODE);
 await admin.getByRole("button", {name:"Показать разговоры"}).click();
 await admin.getByRole("status").filter({hasText:/Показано последних|Журнал пока пуст/}).waitFor();
 const download = admin.waitForEvent("download");
 await admin.getByRole("button", {name:"Скачать JSONL"}).click();
 assert.equal((await download).suggestedFilename(), "santa-calls.jsonl");
 await admin.close();
 await page.getByRole("button", {name:"Настройки", exact:true}).click();
 await page.getByText("Журнал и память", {exact:true}).click();
 await page.getByRole("button", {name:/Сохранить текст звонка/}).click();
 await page.getByRole("button", {name:/Помнить этот браузер/}).click();
 await page.getByRole("button", {name:"Настройки", exact:true}).click();
 const response = page.waitForResponse(r => r.url().endsWith("/session") && r.request().method()==="POST", {timeout:30000});
 const started = Date.now();
 await call.click();
 await page.getByText("Идёт дозвон…", {exact:true}).waitFor();
 assert.equal(await page.getByRole("button", {name:"Отмена", exact:true}).count(), 0);
 const res=await response;
 const body=await res.json();
 assert.equal(res.status(),200,body.error);
 assert.equal(body.session.transport,"livekit");
 const clock=page.getByLabel("Время разговора");
 await clock.waitFor();
 const hangup = page.getByRole("button", {name:"Положить трубку", exact:true});
 await hangup.getByText("Дед Мороз на связи").waitFor();
 await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-testid="call-wave"] i')).some(bar => bar.getBoundingClientRect().height>7), null, {timeout:16000});
 await page.waitForFunction(async()=>{for(const peer of window.peers){for(const x of (await peer.getStats()).values()){if(x.type==="inbound-rtp"&&x.kind==="audio"&&(x.packetsReceived||0)>10)return true;}}return false;},null,{timeout:17000});
 console.log("RU MOBILE OK; first audio RTP after",Date.now()-started,"ms");
 await page.getByRole("button",{name:"Настройки",exact:true}).click();
 const transcript=page.getByText("Текст разговора",{exact:true});
 await transcript.click();
 await page.getByRole("region",{name:"Расшифровка"}).getByText(/жив[ёе]шь/i).first().waitFor({timeout:30000});
 console.log("Voice recognized");
 const input=page.getByLabel("Текстовое сообщение");
 await input.fill("Меня зовут Саша. Я люблю кататься на коньках.");
 await page.getByRole("button",{name:"Отправить",exact:true}).click();
 await page.waitForFunction(()=>Array.from(document.querySelectorAll('section[aria-label="Расшифровка"] p')).some(p=>/^Дед Мороз/.test(p.textContent)&&/Саша|Александр/i.test(p.textContent)),null,{timeout:35000});
 console.log("Santa addressed Sasha");
 if (mode === "--quick") {
   await hangup.click();
   await page.getByText("Разговор завершён", {exact:true}).waitFor();
   await call.waitFor();
 } else {
   for (const [seconds, turn] of [["0:45", "Да, под музыку веселее. Научился не падать на поворотах. А твои олени любят музыку?"], ["1:15", "Хочу научиться кататься задом наперёд. А однажды я помог другу сделать кормушку."], ["1:48", "И последний вопрос. Как называется город, в котором ты живёшь?"]]) {
     await clock.filter({hasText: seconds}).waitFor({timeout: 45000});
     await input.fill(turn);
     await page.getByRole("button", {name: "Отправить", exact: true}).click();
   }
   await clock.waitFor({state:"hidden",timeout:45000});
   const lines=await page.getByRole("region",{name:"Расшифровка"}).locator("p").allTextContents();
   const farewell=lines.filter(line=>line.startsWith("Дед Мороз")).at(-1) || "";
   const duration=(Date.now()-started)/1000;
   console.log("Call ended after",Math.round((Date.now()-started)/1000),"seconds");
   assert(duration>=112 && duration<=190, "logged length "+duration);
   assert(/до новой встречи|до скорой встречи|до свидания/i.test(farewell), farewell);
   const lastQuestion = lines.findLastIndex(line => /^Вы/.test(line) && /как называется город/i.test(line));
   assert(lastQuestion >= 0);
   assert(lines.slice(lastQuestion + 1).some(line => /^Дед Мороз/.test(line) && /велик(?:ом|ий) устюг/i.test(line)),
     "Last question should receive a complete answer before hangup");
   const nameMentions = lines.filter(line => /^Дед Мороз/.test(line) && /(?:Саш[аиеу]|Александр)/i.test(line));
   assert(nameMentions.length <= 2, "Too many replies with the caller's name");
   console.log("Last question answered, name used sparingly, audible farewell completed");
 }
 assert(!(await page.evaluate(()=>JSON.stringify(localStorage))).includes("sk-fish-"));
 const anonymous=await context.request.get(site+"/admin/calls"); assert.equal(anonymous.status(),401);
 let saved=false;
 for(let retry=0;retry<5&&!saved;retry++){
   const exported=await context.request.get(site+"/admin/export",{headers:{Authorization:"Bearer "+cfg.SANTA_ADMIN_CODE}});
   assert.equal(exported.status(),200);
   const exportedCalls=(await exported.text()).trim().split("\n").filter(Boolean).map(line=>JSON.parse(line));
   saved=exportedCalls.some(x=>x.created>=Math.floor(started/1000)-2 && x.transcript.some(row=>/коньках|жив[ёе]шь/.test(row.text)));
   if(!saved) await new Promise(resolve=>setTimeout(resolve,500));
 }
 assert(saved,"test transcripts in admin JSONL");
 console.log("Admin JSONL and protected access OK");
 await page.reload();
 const recalled = page.waitForResponse(r => r.url().endsWith("/session") && r.request().method()==="POST");
 await page.getByRole("button", {name:"Позвонить Деду Морозу", exact:true}).click();
 assert.equal((await recalled).status(), 200);
 await page.getByRole("button", {name:"Настройки", exact:true}).click();
 await page.getByText("Текст разговора", {exact:true}).click();
 await page.getByRole("region", {name:"Расшифровка"}).getByText(/отсюда уже звонили/i).waitFor();
 await page.getByRole("button", {name:"Положить трубку", exact:true}).click();
 console.log("Returning browser recognized after reload without enabling journal again");
 } finally {await browser.close();}
})().catch(err=>{console.error(String(err).replace(/sk-fish-[A-Za-z0-9_-]+/g,"[redacted]"));process.exitCode=1;});
