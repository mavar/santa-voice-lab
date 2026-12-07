const { chromium } = require(process.env.SANTA_PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");

const [site, silentFixture, mode] = process.argv.slice(2);
const quietScenario = mode === "--quiet";
if (!site || !silentFixture) throw Error("Usage: node deploy/Smoke-Story-Ru.cjs <site/v2> <silent.wav> [--quiet]");

async function verifyCall(browser, introduction, interest, choice, choicePattern, question, answerPattern) {
  const page = await browser.newPage({ permissions: ["microphone"], viewport: { width: 375, height: 812 } });
  try {
    await page.route(site + "/session", async route => {
      const response = await route.fetch();
      const session = await response.json();
      assert.equal(response.status(), 200, session.error);
      // Shorten the timer only for this test browser, without editing the shared settings.
      await route.fulfill({ response, json: { ...session, call_seconds: quietScenario ? 90 : 36, farewell_grace_seconds: 5 } });
    });
    await page.addInitScript(() => {
      window.santaAudio = { pickups: [], tones: [], audible: 0 };
      const tracks = new Set();
      const analysers = new Set();
      const Peer = window.RTCPeerConnection;
      window.RTCPeerConnection = class extends Peer {
        constructor(...args) {
          super(...args);
          this.addEventListener("track", event => tracks.add(event.track));
        }
      };
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (destination, ...args) {
        if (destination instanceof AnalyserNode &&
            this.mediaStream?.getAudioTracks().some(track => tracks.has(track))) {
          analysers.add(destination);
        }
        return connect.call(this, destination, ...args);
      };
      const waveform = AnalyserNode.prototype.getByteTimeDomainData;
      AnalyserNode.prototype.getByteTimeDomainData = function (values) {
        waveform.call(this, values);
        if (analysers.has(this)) {
          let energy = 0;
          for (const value of values) energy += ((value - 128) / 128) ** 2;
          if (energy / values.length > .006 ** 2) window.santaAudio.audible = performance.now();
        }
      };
      const play = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer?.duration > .1 && this.buffer.duration < .11) {
          window.santaAudio.pickups.push(performance.now());
        }
        return play.apply(this, args);
      };
      const tone = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (...args) {
        if (this.frequency.value === 425) window.santaAudio.tones.push(args[0]);
        return tone.apply(this, args);
      };
    });

    await page.goto(site + "/");
    const dial = page.getByRole("button", { name: "Позвонить Деду Морозу", exact: true });
    await dial.click();
    await page.getByLabel("Время разговора").waitFor();
    await page.waitForFunction(() => window.santaAudio.audible > 0 && window.santaAudio.pickups.length === 1);
    await page.getByRole("button", { name: "Настройки", exact: true }).click();
    await page.getByText("Текст разговора", { exact: true }).click();

    const lines = page.getByRole("region", { name: "Расшифровка" }).locator("p");
    const input = page.getByLabel("Текстовое сообщение");
    async function send(text) {
      await input.fill(text);
      await page.getByRole("button", { name: "Отправить", exact: true }).click();
    }
    async function quietAfter(start) {
      await page.waitForFunction(time => {
        const last = window.santaAudio.audible;
        return last > time && performance.now() - last > 1000;
      }, start, { timeout: 25000 });
    }

    await quietAfter(0);
    const greeting = (await lines.allTextContents())[0];
    assert.match(greeting, /Алло.*добрый день.*Это Дед Мороз.*С кем разговариваю/i);
    if (quietScenario) {
      async function exchange(message) {
        const sentAt = await page.evaluate(() => performance.now());
        if (message) await send(message);
        await quietAfter(sentAt);
        return (await lines.allTextContents()).at(-1);
      }
      const age = await exchange("Меня зовут Андрей.");
      assert.match(age, /сколько[^?.]{0,20}лет|какого[^?.]{0,15}возраста/i);

      const firstNudge = await exchange();
      assert.match(firstNudge, /алло|слыш|со мной|на связи/i);
      const secondNudge = await exchange();
      assert.match(secondNudge, /слово|скажи|ответь|на связи|слыш|я тут/i);
      assert.notEqual(firstNudge, secondNudge);

      const praise = await exchange("Мне восемь лет. Я сам вырезал двадцать бумажных звёздочек для ёлки.");
      assert.match(praise, /зв[её]зд|вырезал|двадцать|20/i);
      assert.match(praise, /сам|стара|терпени|молодец|золотые руки|ловко|мастер|здорово/i);
      assert.match(praise, /[?]|давай|выбери|расскажи/i);
      const topics = [praise];
      for (const turn of [
        "Мы с сестрой повесим звёздочки на ёлку, а остальные поделки подарим бабушке.",
        "Будем встречать Новый год семьёй. Я придумал смешную загадку для сестры.",
      ]) {
        if (topics.some(line => /(?:подар|мечт|желани)[^?]*\?/i.test(line))) break;
        topics.push(await exchange(turn));
      }
      assert(topics.some(line => /(?:подар|мечт|желани)[^?]*\?/i.test(line)), JSON.stringify(topics));
      const support = await exchange("Хочу набор фокусника. Но переживаю, вдруг не получится показать фокус.");
      assert.match(support, /фокус|трюк/i);
      assert.match(support, /\?[»”"]?$/, "After encouragement, ask a question the child can answer now: " + support);
      assert.match(support, /попроб|перв|начни|не страшно|волнов|пережив|практи|потихоньку|потренир/i);
      assert(!(await lines.allTextContents()).some(line => /\[ГОСТЬ/.test(line)), "Hide internal cues from the transcript");
      await page.getByRole("button", { name: "Положить трубку", exact: true }).click();
      await dial.waitFor();
      console.log(JSON.stringify({ age, firstNudge, secondNudge, praise, topics, support }));
      return;
    }
    const introAt = await page.evaluate(() => performance.now());
    await send(introduction);
    await quietAfter(introAt);
    const story = (await lines.allTextContents()).at(-1);
    assert(story.startsWith("Дед Мороз") && interest.test(story), story);
    assert(/[?]|(?:давай|выбирай|помоги|угадай|скажи|попробуй)/i.test(story),
      "Invite the caller to take part in the story: " + story);

    const choiceAt = await page.evaluate(() => performance.now());
    await send(choice);
    await quietAfter(choiceAt);
    const continuation = (await lines.allTextContents()).at(-1);
    assert(continuation.startsWith("Дед Мороз") && choicePattern.test(continuation), continuation);

    const questionAt = await page.evaluate(() => performance.now());
    await send(question);
    await quietAfter(questionAt);
    const reply = (await lines.allTextContents()).at(-1);
    assert(reply.startsWith("Дед Мороз") && answerPattern.test(reply), reply);

    await page.waitForFunction(previous => {
      const turns = [...document.querySelectorAll('section[aria-label="Расшифровка"] p')];
      const last = turns.at(-1)?.textContent;
      return last !== previous && last?.startsWith("Дед Мороз")
        && /пора|на прощани|прощаться|махн|прощай/i.test(last);
    }, reply, { timeout: 50000 });
    const beforeBye = await page.evaluate(() => window.santaAudio.audible);
    await quietAfter(beforeBye - 1);
    const invite = (await lines.allTextContents()).at(-1);
    assert(!invite.includes("?"), "Say farewell with a statement: " + invite);
    assert(await page.getByRole("button", { name: "Положить трубку", exact: true }).isVisible());
    const goodbyeAt = await page.evaluate(() => performance.now());
    await send("До свидания, дедушка!");
    await dial.waitFor({ timeout: 46000 });
    const feedback = await page.evaluate(() => window.santaAudio);
    const closing = (await lines.allTextContents()).at(-1);
    const status = await page.getByRole("status").first().textContent();
    assert.equal(status, "Разговор завершён", "The site should end the call after playback");
    assert(closing.startsWith("Дед Мороз") && !closing.includes("?"), closing);
    assert(feedback.audible > goodbyeAt, "The final reply must arrive as audio");
    assert.equal(feedback.pickups.length, 2, "Play a handset sound at pickup and hangup");
    assert(feedback.pickups[1] - feedback.audible >= 3150, JSON.stringify({ story, reply, invite, closing, feedback, goodbyeAt, status }));
    const endTones = feedback.tones.slice(-4);
    assert.equal(endTones.length, 4);
    for (let index = 1; index < endTones.length; index++) {
      assert(Math.abs(endTones[index] - endTones[index - 1] - .27) < .02);
    }
    console.log(JSON.stringify({ greeting, story, continuation, reply, invite, closing,
      quietBeforeHangup: Math.round(feedback.pickups[1] - feedback.audible) }));
    return { invite, closing };
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await chromium.launch({ channel: "msedge", headless: true, args: [
    "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
    "--use-file-for-fake-audio-capture=" + silentFixture, "--autoplay-policy=no-user-gesture-required",
  ] });
  try {
    const first = await verifyCall(browser, "Я Саша, мне девять лет, я в третьем классе и очень люблю играть на гитаре.",
      /гитар|струн|мелоди|музык/i, "Я выбираю бубенцы. Пусть у зверят будет свой оркестр!", /бубенц|оркестр|звен|зазвон/i, "А сколько струн у обычной гитары?", /шесть|шести|\b6\b/i);
    if (quietScenario) return;
    const second = await verifyCall(browser, "Меня зовут Маша, мне восемь лет и я люблю рисовать лошадей.",
      /рисова|рисунк|карандаш|кисточ|лошад|кон[ьи]/i, "Давай добавим нарисованной лошадке синюю гриву!", /син[еюя]|грив/i, "А где ты живёшь, дедушка?", /устюг|север|лес|резиденц/i);
    assert.notEqual(first.invite, second.invite);
    assert.notEqual(first.closing, second.closing);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
