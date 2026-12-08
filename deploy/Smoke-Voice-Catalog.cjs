const { chromium } = require(process.env.SANTA_PLAYWRIGHT_MODULE || "playwright");
const fs = require("node:fs");
const assert = require("node:assert/strict");

const [site, accessFile] = process.argv.slice(2);
if (!site || !accessFile) throw Error("Usage: node deploy/Smoke-Voice-Catalog.cjs <site/v2> <admin-access-file>");
const cfg = fs.readFileSync(accessFile, "utf8");
const password = cfg.match(/(?:^|\n)SANTA_ADMIN_CODE=([^\r\n]+)/)[1];
const origin = new URL(site).origin;

async function value(context, number, model, vote) {
  const response = await context.request.put(site + "/voice-catalog/" + number + "/" + model + "/vote", {
    headers: { Origin: origin }, data: { value: vote },
  });
  assert.equal(response.status(), 200);
  return response.json();
}

async function touch(cdp, points) {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [points[0]] });
  for (const point of points.slice(1)) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [point] });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true,
    args: ["--autoplay-policy=no-user-gesture-required"] });
  const first = await browser.newContext({ viewport: { width: 320, height: 820 }, hasTouch: true, isMobile: true });
  const other = await browser.newContext();
  let firstReady = false;
  let otherReady = false;
  try {
    assert.equal((await first.request.get(site + "/admin/voices")).status(), 401);
    const page = await first.newPage();
    assert.equal((await page.goto(site + "/voices")).status(), 200);
    const rows = page.locator("li[id^=sample-]");
    const firstTrack = page.locator("#sample-1-s3-pro");
    const drama = page.locator("#sample-1-drama-3");
    const s2 = page.locator("#sample-1-s2\\.1-pro");
    await firstTrack.waitFor();
    const before = await (await first.request.get(site + "/voice-catalog")).json();
    firstReady = true;
    const records = before.voices.flatMap(voice => Object.values(voice.samples));
    assert.equal(records.length, 144);
    assert.equal(await rows.count(), 144);
    assert.deepEqual(await rows.locator("[data-recording]").evaluateAll(
      items => items.map(item => Number(item.dataset.recording))),
    Array.from({ length: 144 }, (_, index) => index + 1));
    const narrator = before.voices.find(voice => voice.title === "Мудрый Рассказчик");
    assert.equal(narrator.number, 27);
    const labels = before.voices.flatMap(voice => voice.models.map(
      () => "№" + String(voice.number).padStart(2, "0") + " · " + voice.title));
    assert.deepEqual(await rows.getByRole("heading").allTextContents(), labels);
    const narratorRow = page.locator("#sample-27-s3-pro");
    assert.match(await narratorRow.locator("[data-recording]").textContent(), /S3 Pro · Запись 079/);
    await page.getByRole("combobox").selectOption("drama-3");
    await firstTrack.waitFor({ state: "hidden" });
    assert.equal(await rows.first().locator("[data-recording]").getAttribute("data-recording"), "2");
    await page.getByRole("combobox").selectOption("all");
    assert(await page.evaluate(() => document.documentElement.scrollWidth === 320));
    assert((await firstTrack.getByRole("button", { name: /^Нравится/ }).boundingBox()).height >= 48);
    assert((await drama.boundingBox()).y > (await firstTrack.boundingBox()).y);
    if (!records.some(rating => rating.likes > 0)) assert.equal(await page.locator("#leaderboard").count(), 0);

    const player = page.locator("audio");
    const playing = model => page.waitForFunction(
      source => { const player = document.querySelector("audio"); return player.src.endsWith(source) && !player.paused; },
      "/1/" + model + ".mp3",
    );
    await firstTrack.getByRole("button", { name: /^Играть/ }).tap();
    await playing("s3-pro");

    const target = firstTrack.locator("[data-swipe-zone]");
    await target.scrollIntoViewIfNeeded();
    const area = await target.boundingBox();
    const point = { x: Math.round(area.x + area.width / 2), y: Math.round(area.y + area.height / 2) };
    const cdp = await first.newCDPSession(page);
    await touch(cdp, [point]);
    await touch(cdp, [point]);
    await page.waitForFunction(() => document.querySelector("audio").paused);
    await touch(cdp, [point]);
    await touch(cdp, [point]);
    await playing("s3-pro");

    await touch(cdp, [point, { ...point, x: point.x - 25 }, { ...point, x: point.x - 65 }]);
    await playing("drama-3");
    await drama.locator("[data-swipe-zone]").scrollIntoViewIfNeeded();
    const secondArea = await drama.locator("[data-swipe-zone]").boundingBox();
    const nextPoint = { x: Math.round(secondArea.x + secondArea.width / 2), y: Math.round(secondArea.y + secondArea.height / 2) };
    await touch(cdp, [nextPoint, { ...nextPoint, x: nextPoint.x + 25 }, { ...nextPoint, x: nextPoint.x + 65 }]);
    await playing("s3-pro");

    await page.getByRole("combobox").selectOption("s3-pro");
    await page.getByRole("button", { name: "Прослушать всё по порядку" }).click();
    await page.waitForFunction(() => document.querySelector("audio").src.endsWith("/2/s3-pro.mp3"), null, { timeout: 21000 });
    await page.getByRole("button", { name: "Пауза", exact: true }).click();
    assert(await player.evaluate(node => node.paused));
    await page.getByRole("combobox").selectOption("all");

    await firstTrack.getByRole("button", { name: /^Нравится/ }).click();
    await page.locator("#leaderboard").waitFor();
    await drama.getByRole("button", { name: /^Нравится/ }).click();
    await s2.getByRole("button", { name: /^Не нравится/ }).click();
    await page.waitForFunction(() => document.querySelector("#sample-1-s2\\.1-pro button[aria-label^='Не нравится']").getAttribute("aria-pressed") === "true");

    await other.request.get(site + "/voice-catalog");
    otherReady = true;
    const ranked = await value(other, 1, "drama-3", 1);
    assert.equal(ranked.likes, before.voices[0].samples["drama-3"].likes + 2);
    await page.reload();
    await page.getByRole("link", { name: /Только с лайками/ }).click();
    assert.equal(await firstTrack.getByRole("button", { name: /^Нравится/ }).getAttribute("aria-pressed"), "true");
    if (before.voices[0].samples["s2.1-pro"].likes === 0) assert.equal(await s2.count(), 0);
    if (before.voices[0].samples["drama-3"].likes - before.voices[0].samples["drama-3"].dislikes >=
        before.voices[0].samples["s3-pro"].likes - before.voices[0].samples["s3-pro"].dislikes) {
      assert((await drama.boundingBox()).y < (await firstTrack.boundingBox()).y);
    }

    const admin = await first.newPage();
    await admin.goto(site + "/admin");
    await admin.getByLabel("Пароль администратора").fill(password);
    await admin.getByRole("button", { name: "Показать список голосов" }).click();
    const voices = admin.getByLabel("Голос из каталога");
    await voices.waitFor();
    assert.equal(await voices.locator("option").count(), 49);
    assert.match(await voices.locator('option[value=""]').textContent(), /^№27 .*Мудрый Рассказчик/);
    const adminAdd = admin.getByText("Добавить другой голос", { exact: true });
    assert(!(await admin.locator("#catalog-id").isVisible()));
    await adminAdd.click();
    assert(await admin.locator("#catalog-id").isVisible());

    const callPage = await first.newPage();
    await callPage.goto(site + "/");
    await callPage.getByRole("button", { name: "Настройки", exact: true }).click();
    const currentVoice = await (await callPage.request.get(site + "/status")).json();
    const choice = callPage.locator("#call-voice");
    const catalogVoices = currentVoice.call_voices;
    await choice.locator("option").last().waitFor({ state: "attached" });
    await callPage.waitForFunction(count => document.querySelector("#call-voice").options.length === count + 1,
      catalogVoices.length);
    assert.equal(catalogVoices.length, 48);
    assert.deepEqual(await choice.locator("option").evaluateAll(options => options.map(option => option.value)),
      ["", ...catalogVoices.map(voice => voice.id)]);
    assert.equal(new Set(catalogVoices.map(voice => voice.id)).size, 48);
    const adminLabels = await voices.locator('option:not([value=""])').allTextContents();
    assert.deepEqual(await choice.locator('option:not([value=""])').allTextContents(), adminLabels);
    assert.deepEqual(adminLabels, [...new Set(labels)]);
    const narratorId = catalogVoices.find(voice => voice.number === 27).id;
    await choice.selectOption(narratorId);
    await callPage.reload();
    await callPage.getByRole("button", { name: "Настройки", exact: true }).click();
    await callPage.waitForFunction(id => document.querySelector("#call-voice").value === id, narratorId);
    await choice.selectOption("");
    assert(!(await callPage.locator("#voice-id").isVisible()));
    await callPage.getByText("Добавить голос", { exact: true }).click();
    assert(await callPage.locator("#voice-id").isVisible());
    await callPage.getByRole("link", { name: "Админка Деда Мороза", exact: true }).click();
    await callPage.waitForURL(site + "/admin");
    await callPage.getByLabel("Пароль администратора").waitFor();
    console.log("48 matching voice labels across the catalog, call settings and admin, settings link to admin, 144 consecutive recordings, collapsed add fields, thumb-sized controls, double tap, both swipe directions, audio queue, isolated votes and ranking verified.");
  } finally {
    if (firstReady) await Promise.all(["s3-pro", "drama-3", "s2.1-pro"].map(model => value(first, 1, model, 0)));
    if (otherReady) await value(other, 1, "drama-3", 0);
    await browser.close();
  }
})().catch(err => { console.error(err.stack); process.exitCode = 1; });
