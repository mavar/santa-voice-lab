"use client";

import { AgentSession } from "@fishaudio/agent-client";
import { Phone, PhoneOff, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";

const base = process.env.NEXT_PUBLIC_SANTA_BASE_PATH || "";
const finishSignal = "[ВРЕМЯ ЗАВЕРШАТЬ]";
const firstVoice = { id: "a8b41c9402d1411d832af0e080c8804f", title: "Мудрый Рассказчик", number: 1 };
const startPrompt = "Дед Мороз, веди тёплый новогодний разговор. Узнай, как обращаться к гостю, скажи добрые слова или достоверный факт об имени, спроси о зимнем занятии или мечте. Один вопрос за раз, подарков не обещай. По сигналу [ВРЕМЯ ЗАВЕРШАТЬ] коротко попрощайся по имени, с доброй шуткой и поздравлением.";
const modelLabels = { "s3-pro": "S3 Pro", "drama-3": "Drama 3", "s2.1-pro": "S2.1 Pro" };
const modeLabels = { listening: "Дед Мороз слушает", thinking: "Дед Мороз думает", speaking: "Дед Мороз говорит" };
const inputClass = "mt-2 min-h-12 w-full rounded-xl border border-snow/25 bg-forest-950 px-3 py-2 text-snow";
type Voice = typeof firstVoice;
type Model = keyof typeof modelLabels;
type Call = { abort: AbortController; session?: AgentSession; timer?: number; finalId?: string; agentId?: string; pending?: { time: number; previous?: string }; ticket?: string; logged?: Map<string, { role: string; text: string }>; closing?: boolean; farewell?: boolean };
type Line = { speaker: string; text: string };
type Preferences = { voices: Voice[]; voice: string; model: Model; prompt: string; nextVoice: number; fast: boolean };
const defaults: Preferences = { voices: [firstVoice], voice: firstVoice.id, model: "s3-pro", prompt: startPrompt, nextVoice: 2, fast: false };

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem("santa-preferences-v1") ?? "null");
    if (saved && Array.isArray(saved.voices)) return { ...defaults, ...saved };
  } catch { /* Start with the published baseline. */ }
  return defaults;
}

function readVoiceId(value: string) {
  const clean = value.trim();
  if (/^[a-f0-9]{32}$/i.test(clean)) return clean.toLowerCase();
  try {
    const url = new URL(clean);
    const id = url.pathname.split("/").filter(Boolean).at(-1);
    return url.hostname === "fish.audio" && id && /^[a-f0-9]{32}$/i.test(id) ? id.toLowerCase() : "";
  } catch { return ""; }
}

export default function Santa() {
  const [prefs, setPrefs] = useState(defaults);
  const [settings, setSettings] = useState(false);
  const [hosted, setHosted] = useState(Boolean(base));
  const [canJournal, setCanJournal] = useState(false);
  const [invite, setInvite] = useState("");
  const [adult, setAdult] = useState(false);
  const [saveCall, setSaveCall] = useState(false);
  const [remember, setRemember] = useState(false);
  const [keyTab, setKeyTab] = useState(false);
  const [keyStatus, setKeyStatus] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [textTurn, setTextTurn] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);
  const [keyReady, setKeyReady] = useState<boolean | null>(null);
  const [models, setModels] = useState<Model[]>(["s3-pro"]);
  const [phase, setPhase] = useState<"idle" | "confirm" | "joining" | "live">("idle");
  const [status, setStatus] = useState("Дед Мороз ждёт звонка");
  const [lines, setLines] = useState<Record<string, Line>>({});
  const [seconds, setSeconds] = useState(0);
  const [latency, setLatency] = useState<number | null>(null);
  const [volume, setVolume] = useState(0);
  const [voiceInput, setVoiceInput] = useState("");
  const [voiceStatus, setVoiceStatus] = useState("");
  const [adding, setAdding] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [mic, setMic] = useState("");
  const [speaker, setSpeaker] = useState("");
  const active = useRef<Call | undefined>(undefined);
  const selectedVoice = prefs.voices.find(voice => voice.id === prefs.voice) ?? firstVoice;

  useEffect(() => {
    setPrefs(readPreferences());
    fetch(base + "/status").then(r => r.json()).then(data => {
      setKeyReady(data.key_ready);
      setModels(data.models);
      setHosted(Boolean(data.hosted));
      setCanJournal(Boolean(data.journal));
    }).catch(() => setStatus("Локальный сервер недоступен. Перезапустите Santa."));
    function leave() {
      const current = active.current;
      if (!current) return;
      active.current = undefined;
      current.abort.abort();
      saveJournal(current);
      window.clearInterval(current.timer);
      void current.session?.end().catch(() => {});
    }
    window.addEventListener("pagehide", leave);
    return () => { window.removeEventListener("pagehide", leave); leave(); };
  }, []);

  function save(update: (previous: Preferences) => Preferences) {
    setPrefs(previous => {
      const next = update(previous);
      try { localStorage.setItem("santa-preferences-v1", JSON.stringify(next)); } catch {}
      return next;
    });
  }

  async function updateKey(remove = false) {
    const value = remove ? "" : keyInput.current?.value.trim();
    if (!remove && !value) { setKeyStatus("Введите API-ключ Fish Audio."); return; }
    setKeyBusy(true);
    setKeyStatus(remove ? "Отключаю ключ…" : "Проверяю ключ и доступ к приватным профилям…");
    try {
      const response = await fetch(base + "/credential", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: value }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setKeyReady(result.key_ready);
      setKeyStatus(result.key_ready ? "Ключ подключён. Все три приватных профиля доступны." : "Ключ отключён.");
      setStatus(result.key_ready ? "Готов к разговору" : "Для звонка нужен API-ключ Fish Audio.");
    } catch (error) {
      setKeyStatus(error instanceof Error ? error.message : "Не удалось проверить ключ.");
    } finally {
      if (keyInput.current) keyInput.current.value = "";
      setKeyBusy(false);
    }
  }

  async function sendText() {
    const current = active.current?.session;
    const value = textTurn.trim();
    if (!current || !value) return;
    try {
      await current.sendUserMessage(value, { audio: true });
      setTextTurn("");
    } catch { setStatus("Не удалось отправить сообщение."); }
  }

  async function addVoice() {
    const id = readVoiceId(voiceInput);
    if (!id) { setVoiceStatus("Введите ID из 32 символов или ссылку на голос Fish Audio."); return; }
    if (prefs.voices.some(voice => voice.id === id)) { setVoiceStatus("Этот голос уже в списке."); return; }
    setAdding(true);
    setVoiceStatus("Ищу название в Fish Audio…");
    try {
      const response = await fetch(base + "/voice/" + id);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      save(previous => ({ ...previous, nextVoice: previous.nextVoice + 1,
        voices: [...previous.voices, { id, title: data.title, number: previous.nextVoice }], voice: id }));
      setVoiceInput("");
      setVoiceStatus("Добавлен голос «" + data.title + "».");
    } catch (error) {
      setVoiceStatus(error instanceof Error ? error.message : "Не удалось получить название.");
    } finally { setAdding(false); }
  }

  async function loadDevices() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
      setDevices(await navigator.mediaDevices.enumerateDevices());
    } catch { setStatus("Разрешите браузеру доступ к микрофону."); }
  }

  function saveJournal(call: Call) {
    if (!call.ticket || !call.logged?.size) return;
    const messages = Array.from(call.logged.values()).slice(-40);
    let body = JSON.stringify({ ticket: call.ticket, messages });
    while (new TextEncoder().encode(body).length > 26000 && messages.length > 1) {
      messages.shift();
      body = JSON.stringify({ ticket: call.ticket, messages });
    }
    void fetch(base + "/journal", { method: "POST", headers: { "Content-Type": "application/json" },
      body, keepalive: true }).then(response => {
        if (!response.ok) setStatus("Разговор окончен. Журнал не сохранился.");
      }).catch(() => setStatus("Разговор окончен. Журнал не сохранился."));
  }

  function finish(call: Call, message: string) {
    if (active.current !== call) return;
    active.current = undefined;
    saveJournal(call);
    call.abort.abort();
    window.clearInterval(call.timer);
    setVolume(0);
    setPhase("idle");
    setStatus(message);
  }

  function end() {
    const call = active.current;
    if (!call) return;
    finish(call, "Разговор завершён");
    void call.session?.end().catch(() => setStatus("Соединение прервано"));
  }

  function requestCall() {
    if (keyReady !== true) { setKeyTab(true); setSettings(true); setStatus(keyReady === false ? "Для звонка нужен новый API-ключ Fish Audio." : "Перезапустите локальный сервер Santa."); return; }
    if (!models.includes(prefs.model)) { setSettings(true); setStatus("Выберите опубликованный профиль модели."); return; }
    setStatus("Подтвердите запуск короткого звонка");
    setPhase("confirm");
  }

  async function start() {
    if (active.current || phase !== "confirm" || (hosted && (!adult || !invite.trim()))) return;
    const call: Call = { abort: new AbortController(), logged: new Map() };
    let visitor = "";
    if (saveCall && remember) {
      try {
        visitor = localStorage.getItem("santa-return-v1") || crypto.randomUUID();
        localStorage.setItem("santa-return-v1", visitor);
      } catch {}
    }
    active.current = call;
    setPhase("joining");
    setStatus("Соединяю с Дедом Морозом…");
    setLines({});
    setSeconds(0);
    setLatency(null);
    function line(speaker: string, segmentId: string, text: string) {
      if (text.trim() === finishSignal) return;
      if (active.current === call) setLines(previous => ({ ...previous, [speaker + segmentId]: { speaker, text } }));
    }
    try {
      const response = await fetch(base + "/session", { method: "POST", signal: call.abort.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: prefs.model, voice: selectedVoice.id === firstVoice.id ? "" : selectedVoice.id,
          prompt: prefs.prompt.trim() === startPrompt ? "" : prefs.prompt, confirmed: true,
          access_code: invite.trim(), adult_confirmed: adult, journal: saveCall, visitor, fast: prefs.fast }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      call.ticket = result.journal_ticket;
      const token = result.session;
      if (active.current !== call) return;
      const session = await AgentSession.start({ sessionToken: token,
        audio: { inputDeviceId: mic || undefined, outputDeviceId: speaker || undefined },
        callbacks: {
          onModeChange: mode => {
            if (active.current !== call) return;
            if (call.farewell && mode === "listening") { end(); return; }
            setStatus(modeLabels[mode]);
          },
          onDisconnect: () => finish(call, "Связь завершена"),
          onError: ({ code }) => { if (active.current === call) setStatus("Ошибка связи: " + code); },
          onUserTranscript: ({ segmentId, text, final }) => {
            line("Вы", segmentId, text);
            if (active.current === call && final && call.finalId !== segmentId) {
              call.finalId = segmentId;
              if (text.trim() && text.trim() !== finishSignal) {
                call.logged?.set("u:"+segmentId,{role:"caller",text:text.slice(0,500)});
              }
              call.pending = { time: performance.now(), previous: call.agentId };
            }
          },
          onAgentResponseDelta: ({ segmentId, text }) => {
            line("Дед Мороз", segmentId, text);
            if (active.current !== call) return;
            call.agentId = segmentId;
            if (call.pending && text.trim() && segmentId !== call.pending.previous) {
              setLatency(Math.round(performance.now() - call.pending.time));
              call.pending = undefined;
            }
          },
          onAgentResponse: ({ segmentId, text }) => {
            line("Дед Мороз", segmentId, text);
            if (text.trim()) call.logged?.set("a:"+segmentId,{role:"santa",text:text.slice(0,500)});
            if (call.closing && /с наступающим|с новым годом|до свидания|до встречи/i.test(text)) call.farewell = true;
          },
        },
      });
      if (active.current !== call) { await session.end(); return; }
      call.session = session;
      setPhase("live");
      setStatus(modeLabels[session.mode] || "На связи");
      const time = performance.now();
      call.timer = window.setInterval(() => {
        const elapsed = Math.floor((performance.now() - time) / 1000);
        setSeconds(elapsed);
        setVolume(Math.min(1, Math.max(session.getOutputVolume(), session.getInputVolume()) * 4));
        if (elapsed >= 112 && !call.closing && (session.mode === "listening" || elapsed >= 120)) {
          call.closing = true;
          void Promise.resolve().then(() => session.sendUserMessage(finishSignal, { audio: true })).catch(() => {});
        }
        if (elapsed >= 130) end();
      }, 100);
    } catch (error) {
      finish(call, error instanceof Error ? error.message : "Не удалось начать звонок.");
    }
  }

  const busy = phase === "joining" || phase === "live";
  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col px-4 pb-8 pt-5 sm:px-7">
      <header className="flex items-center justify-between gap-2 pb-4">
        <p className="text-sm font-semibold tracking-wide text-gold">Новогодний звонок</p>
        <Button aria-label="Настройки" aria-expanded={settings} aria-controls="settings" onClick={() => setSettings(!settings)} className="border border-snow/20">
          <SlidersHorizontal size={19} aria-hidden />
        </Button>
      </header>

      <section className="relative overflow-hidden rounded-[2rem] border border-gold/30 bg-forest-900 text-center shadow-2xl">
        <div className="relative aspect-[1.3] overflow-hidden bg-forest-950">
          {/* Static WebP with no image optimizer dependency. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={base + "/ded-moroz.webp"} alt="Дед Мороз в зимней шапке" className="h-full w-full object-cover object-[50%_39%]" />
          <div className="absolute inset-0 bg-linear-to-t from-forest-900 via-transparent to-transparent" aria-hidden />
        </div>
        <div className="relative -mt-2 px-4 pb-6 sm:px-8">
          <h1 className="font-serif text-[clamp(2rem,7vw,3rem)] leading-[1.06] text-snow">Позвони Деду Морозу</h1>
          <p className="mt-2 text-sm text-snow/85" role="status">{status}</p>
          {phase === "live" && <>
            <div className="mx-auto my-3 flex h-11 max-w-[13rem] items-center justify-center gap-1" aria-hidden>
              {[.3,.52,.78,1,.65,.9,.42,.8,1,.62,.75,.49,.28].map((weight, i) => <i key={i} className="w-1.5 rounded-full bg-gold transition-[height] duration-100 motion-reduce:transition-none" style={{height: 5 + volume * weight * 36 + "px"}} />)}
            </div>
            <p className="text-sm tabular-nums text-gold" aria-label="Время разговора">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>
          </>}
          {phase === "idle" && <Button onClick={requestCall} className="mx-auto mt-5 flex min-h-14 w-full items-center justify-center gap-3 bg-gold text-lg text-forest-950">
            <Phone size={20} aria-hidden /> Позвонить Деду Морозу
          </Button>}
          {phase === "confirm" && <div className="mt-4 text-left">
            {hosted && <label className="block text-sm">Код приглашения<input type="password" autoComplete="off" className={inputClass} value={invite} onChange={event => setInvite(event.target.value)} /></label>}
            <p className="mt-3 text-sm text-snow/80">Примерно 2 минуты. Вы говорите с виртуальным Дедом Морозом. Fish Audio обрабатывает речь и хранит текст звонка. Местной аудиозаписи нет.</p>
            {hosted && <label className="mt-3 flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={adult} onChange={e => setAdult(e.target.checked)} />Я взрослый участник или законный представитель ребёнка и разрешаю этот звонок.</label>}
            {canJournal && <label className="mt-3 flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={saveCall} onChange={e => setSaveCall(e.target.checked)} />Сохранить текст в закрытом журнале на 30 дней. Доступ есть у администратора.</label>}
            {canJournal && saveCall && <label className="mt-2 flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} />Помнить, когда с этого браузера звонили в последний раз.</label>}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button onClick={start} disabled={hosted && (!invite.trim() || !adult)} className="flex-1 bg-gold text-forest-950">Позвонить</Button>
              <Button className="border border-snow/30" onClick={() => { setPhase("idle"); setStatus("Дед Мороз ждёт звонка"); }}>Отмена</Button>
            </div>
          </div>}
          {busy && <Button onClick={end} className="mx-auto mt-4 flex min-h-14 w-full items-center justify-center gap-2 bg-snow text-forest-950"><PhoneOff size={20} aria-hidden /> Положить трубку</Button>}
        </div>
      </section>

      {settings && <section id="settings" className="mt-4 rounded-3xl border border-snow/20 bg-forest-900 p-4 sm:p-6">
        <h2 className="font-serif text-2xl">Настройки</h2>
        <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-4">
          <label>Модель голоса<select className={inputClass} value={prefs.model} onChange={event => save(p => ({ ...p, model: event.target.value as Model }))}>
            {(Object.keys(modelLabels) as Model[]).map(model => <option key={model} value={model} disabled={!models.includes(model)}>{modelLabels[model]}</option>)}
          </select></label>
          <label>Голос<select className={inputClass} value={prefs.voice} onChange={event => save(p => ({ ...p, voice: event.target.value }))}>
            {prefs.voices.map(voice => <option key={voice.id} value={voice.id}>{String(voice.number).padStart(2, "0")} · {voice.title}</option>)}
          </select></label>
          <form onSubmit={event => { event.preventDefault(); void addVoice(); }}>
            <label htmlFor="voice-id">Добавить голос по ID или ссылке Fish Audio</label>
            <input id="voice-id" className={inputClass} value={voiceInput} onChange={event => setVoiceInput(event.target.value)} />
            <Button type="submit" disabled={adding} className="mt-2 border border-snow/30">Добавить</Button>
            {selectedVoice.id !== firstVoice.id && <Button type="button" className="ml-2 border border-snow/30" onClick={() => save(p => ({ ...p, voice: firstVoice.id, voices: p.voices.filter(voice => voice.id !== p.voice) }))}>Убрать выбранный</Button>}
            <p role="status" className="mt-1 text-sm text-snow/80">{voiceStatus}</p>
          </form>
          <label>Сценарий разговора<textarea rows={4} maxLength={16000} className={inputClass} value={prefs.prompt} onChange={event => save(p => ({ ...p, prompt: event.target.value }))} /></label>
          <div><h3 className="font-semibold text-gold">Скорость ответа</h3>
            <label className="mt-2 flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={prefs.fast} onChange={e => save(p => ({ ...p, fast: e.target.checked }))} />Короткие ответы. Начинать с сути и говорить не больше двух фраз.</label>
          </div>
          <details><summary className="cursor-pointer">Микрофон и звук</summary>
            <Button className="my-2 border border-snow/30" onClick={loadDevices}>Найти аудиоустройства</Button>
            <label className="block">Микрофон<select className={inputClass} value={mic} onChange={event => setMic(event.target.value)}><option value="">По умолчанию</option>{devices.filter(d => d.kind === "audioinput" && d.deviceId !== "default").map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || "Микрофон"}</option>)}</select></label>
            <label className="mt-3 block">Звуковой выход<select className={inputClass} value={speaker} onChange={event => setSpeaker(event.target.value)}><option value="">По умолчанию</option>{devices.filter(d => d.kind === "audiooutput" && d.deviceId !== "default").map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || "Наушники"}</option>)}</select></label>
          </details>
        </fieldset>
        {hosted ? <a href={base + "/admin"} className="mt-4 inline-block min-h-12 py-2 text-gold underline">API-ключ и журнал администратора</a> : <details className="mt-4" open={keyTab}>
          <summary className="cursor-pointer font-semibold">API-ключ Fish Audio</summary>
          <form className="mt-3" autoComplete="off" onSubmit={event => { event.preventDefault(); void updateKey(); }}>
            <label htmlFor="fish-key">API-ключ Fish Audio</label>
            <input id="fish-key" ref={keyInput} type="password" autoComplete="off" spellCheck={false} className={inputClass} disabled={keyBusy || busy} />
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="submit" disabled={keyBusy || busy} className="bg-gold text-forest-950">Подключить ключ</Button>
              {keyReady && <Button type="button" disabled={keyBusy || busy} onClick={() => { void updateKey(true); }} className="border border-snow/30">Отключить ключ</Button>}
            </div>
            <p className="mt-2 text-sm text-snow/80" role="status">{keyStatus || (keyReady ? "Ключ подключён." : "")}</p>
          </form>
        </details>}
        {canJournal && <Button className="mt-2 border border-snow/30" onClick={() => { localStorage.removeItem("santa-return-v1"); setRemember(false); setStatus("Память этого браузера очищена"); }}>Забыть этот браузер</Button>}
        {phase === "live" && <div className="mt-3"><Button className="border border-snow/30" onClick={() => { void Promise.resolve().then(() => active.current?.session?.interrupt()).catch(() => setStatus("Не удалось перебить")); }}>Перебить</Button>
          <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void sendText(); }}>
            <label className="min-w-0 flex-1">Текстовое сообщение<input className={inputClass} maxLength={500} value={textTurn} onChange={event => setTextTurn(event.target.value)} /></label>
            <Button type="submit" disabled={!textTurn.trim()} className="border border-snow/30">Отправить</Button>
          </form>
        </div>}
        {latency !== null && <p className="mt-3 text-sm text-snow/80">От расшифровки до появления ответа · {latency} мс</p>}
        {Object.keys(lines).length > 0 && <details className="mt-4"><summary className="cursor-pointer">Текст разговора</summary><section aria-label="Расшифровка" className="mt-2 max-h-80 space-y-3 overflow-auto">
          {Object.entries(lines).map(([id, line]) => <p key={id}><strong className="text-gold">{line.speaker}</strong> · {line.text}</p>)}
        </section></details>}
      </section>}
    </main>
  );
}
