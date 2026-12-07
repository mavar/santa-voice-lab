"use client";

import { AgentSession } from "@fishaudio/agent-client";
import { Mic, PhoneOff, SlidersHorizontal, Snowflake } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";

const fishUrl = "https://fish.audio/ru/app/agents/b5a0451eb92c4bbaa6e674b6d4597952/";
const firstVoice = { id: "a8b41c9402d1411d832af0e080c8804f", title: "Мудрый Рассказчик", number: 1 };
const startPrompt = "Ты Дед Мороз, виртуальный сказочный собеседник. Говори по-русски, тепло и коротко, задавай один вопрос за раз. Спроси, как обращаться к собеседнику. Если назовёт имя, скажи о нём что-нибудь доброе без выдумок и спроси про любимое зимнее занятие. Подхвати ответ, расскажи короткую историю про оленей или загадай загадку. Сначала отвечай на вопросы собеседника и уступай слово, когда тебя перебивают. Имя добровольно, других личных данных не проси и подарков не обещай. Если пора прощаться, пожелай доброго Нового года.";
const modelLabels = { "s3-pro": "S3 Pro", "drama-3": "Drama 3", "s2.1-pro": "S2.1 Pro" };
const modeLabels = { listening: "Дед Мороз слушает", thinking: "Дед Мороз думает", speaking: "Дед Мороз говорит" };
const inputClass = "mt-2 min-h-12 w-full rounded-xl border border-snow/25 bg-forest-950 px-3 py-2 text-snow";
type Voice = typeof firstVoice;
type Model = keyof typeof modelLabels;
type Call = { abort: AbortController; session?: AgentSession; timer?: number; finalId?: string; agentId?: string; pending?: { time: number; previous?: string } };
type Line = { speaker: string; text: string };
type Preferences = { voices: Voice[]; voice: string; model: Model; prompt: string; nextVoice: number };
const defaults: Preferences = { voices: [firstVoice], voice: firstVoice.id, model: "s3-pro", prompt: startPrompt, nextVoice: 2 };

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
  const [keyTab, setKeyTab] = useState(false);
  const [keyStatus, setKeyStatus] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [textTurn, setTextTurn] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);
  const [keyReady, setKeyReady] = useState<boolean | null>(null);
  const [models, setModels] = useState<Model[]>(["s3-pro"]);
  const [phase, setPhase] = useState<"idle" | "confirm" | "joining" | "live">("idle");
  const [status, setStatus] = useState("Готов к разговору");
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
    fetch("/status").then(r => r.json()).then(data => {
      setKeyReady(data.key_ready);
      setModels(data.models);
    }).catch(() => setStatus("Локальный сервер недоступен. Перезапустите Santa."));
    function leave() {
      const current = active.current;
      if (!current) return;
      active.current = undefined;
      current.abort.abort();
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
      const response = await fetch("/credential", { method: "POST", headers: { "Content-Type": "application/json" },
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
      const response = await fetch("/voice/" + id);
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

  function finish(call: Call, message: string) {
    if (active.current !== call) return;
    active.current = undefined;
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
    if (keyReady !== true) { setKeyTab(true); setSettings(false); setStatus(keyReady === false ? "Для звонка нужен новый API-ключ Fish Audio." : "Перезапустите локальный сервер Santa."); return; }
    if (!models.includes(prefs.model)) { setSettings(true); setStatus("Выберите опубликованный профиль модели."); return; }
    setStatus("Подтвердите запуск короткого звонка");
    setPhase("confirm");
  }

  async function start() {
    if (active.current || phase !== "confirm") return;
    const call = { abort: new AbortController() } as Call;
    active.current = call;
    setPhase("joining");
    setStatus("Соединяю с Дедом Морозом…");
    setLines({});
    setSeconds(0);
    setLatency(null);
    function line(speaker: string, segmentId: string, text: string) {
      if (active.current === call) setLines(previous => ({ ...previous, [speaker + segmentId]: { speaker, text } }));
    }
    try {
      const response = await fetch("/session", { method: "POST", signal: call.abort.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: prefs.model, voice: selectedVoice.id === firstVoice.id ? "" : selectedVoice.id,
          prompt: prefs.prompt.trim() === startPrompt ? "" : prefs.prompt, confirmed: true }) });
      const token = await response.json();
      if (!response.ok) throw new Error(token.error);
      if (active.current !== call) return;
      const session = await AgentSession.start({ sessionToken: token,
        audio: { inputDeviceId: mic || undefined, outputDeviceId: speaker || undefined },
        callbacks: {
          onModeChange: mode => { if (active.current === call) setStatus(modeLabels[mode]); },
          onDisconnect: () => finish(call, "Связь завершена"),
          onError: ({ code }) => { if (active.current === call) setStatus("Ошибка связи: " + code); },
          onUserTranscript: ({ segmentId, text, final }) => {
            line("Вы", segmentId, text);
            if (active.current === call && final && call.finalId !== segmentId) {
              call.finalId = segmentId;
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
          onAgentResponse: ({ segmentId, text }) => line("Дед Мороз", segmentId, text),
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
        setVolume(session.getInputVolume());
        if (elapsed >= 300) end();
      }, 100);
    } catch (error) {
      finish(call, error instanceof Error ? error.message : "Не удалось начать звонок.");
    }
  }

  const busy = phase === "joining" || phase === "live";
  return (
    <main className="mx-auto max-w-3xl px-4 pb-12 pt-5 sm:px-8 sm:pt-12">
      <header className="mb-5 flex items-center justify-between gap-4">
        <h1 className="font-serif text-2xl sm:text-4xl">Звонок Деду Морозу</h1>
        <Button aria-expanded={settings} aria-controls="settings" onClick={() => { setSettings(!settings); setKeyTab(false); }} className="flex items-center gap-2 border border-snow/30">
          <SlidersHorizontal size={17} aria-hidden /> Настройки
        </Button>
      </header>
      <nav className="mb-4 flex gap-2" aria-label="Разделы Santa">
        <Button aria-pressed={!keyTab} onClick={() => setKeyTab(false)} className={!keyTab ? "bg-gold text-forest-950" : "border border-snow/30"}>Разговор</Button>
        <Button aria-pressed={keyTab} onClick={() => { setKeyTab(true); setSettings(false); }} className={keyTab ? "bg-gold text-forest-950" : "border border-snow/30"}>API-ключ</Button>
      </nav>
      {keyTab && <section className="mb-4 rounded-3xl border border-snow/20 bg-forest-900 p-4 sm:p-6">
        <h2 className="font-serif text-2xl">Ключ Fish Audio</h2>
        <p className="mt-2 text-sm text-snow/80">Ключ хранится в памяти локального сервера до его остановки.</p>
        <form className="mt-4" autoComplete="off" onSubmit={event => { event.preventDefault(); void updateKey(); }}>
          <label htmlFor="fish-key">API-ключ Fish Audio</label>
          <input id="fish-key" ref={keyInput} type="password" autoComplete="off" spellCheck={false} className={inputClass} disabled={keyBusy || busy} />
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="submit" disabled={keyBusy || busy} className="bg-gold text-forest-950">Подключить ключ</Button>
            {keyReady && <Button type="button" disabled={keyBusy || busy} onClick={() => { void updateKey(true); }} className="border border-snow/30">Отключить ключ</Button>}
          </div>
          <p className="mt-2 text-sm text-snow/80" role="status">{keyStatus || (keyReady ? "Ключ подключён." : "")}</p>
        </form>
      </section>}
      <section className="overflow-hidden rounded-[2rem] border border-gold/35 bg-forest-900 px-4 py-6 text-center sm:px-10 sm:py-10">
        <div className="mx-auto mb-4 grid size-20 place-items-center rounded-full border border-gold/50 text-gold sm:size-24" aria-hidden><Snowflake size={46} strokeWidth={1} /></div>
        <p className="text-sm text-snow/75">{modelLabels[prefs.model]} · {selectedVoice.title}</p>
        <p className="mx-auto my-2 max-w-md text-lg font-medium" role="status">{status}</p>
        {keyReady === false && <p className="mx-auto mb-4 max-w-md text-sm text-snow/80">Подключите ключ во вкладке «API-ключ» или откройте <a className="underline" href={fishUrl} target="_blank" rel="noreferrer">тестовый звонок в Fish Audio</a>.</p>}
        {phase === "idle" && <Button onClick={requestCall} className="mx-auto mt-3 flex w-full max-w-sm items-center justify-center gap-2 bg-gold text-forest-950"><Mic size={19} aria-hidden /> Начать разговор</Button>}
        {phase === "confirm" && <div className="mt-4"><p className="text-sm">До 5 минут по тарифу Fish Audio. Убедитесь, что есть кредит.</p><div className="mt-3 flex flex-wrap justify-center gap-2"><Button onClick={start} className="bg-gold text-forest-950">Позвонить</Button><Button className="border border-snow/30" onClick={() => { setPhase("idle"); setStatus("Готов к разговору"); }}>Отмена</Button></div></div>}
        {busy && <div className="mt-4">
          {phase === "live" && <p className="mb-3 text-sm tabular-nums">Микрофон <meter className="mx-2" min="0" max="1" value={volume} /> {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>}
          <div className="flex flex-wrap justify-center gap-2"><Button disabled={phase !== "live"} className="border border-snow/30" onClick={() => { void Promise.resolve().then(() => active.current?.session?.interrupt()).catch(() => setStatus("Не удалось перебить")); }}>Перебить</Button><Button onClick={end} className="flex items-center gap-2 bg-snow text-forest-950"><PhoneOff size={17} aria-hidden /> Завершить</Button></div>
        </div>}
      </section>
      {latency !== null && <p className="mt-3 text-center text-sm text-snow/80">Финальная расшифровка → начало реплики в интерфейсе · {latency} мс</p>}
      {phase === "live" && <form className="my-4 flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void sendText(); }}>
        <label className="min-w-0 flex-1">Сообщение Деду Морозу<input className={inputClass} maxLength={500} value={textTurn} onChange={event => setTextTurn(event.target.value)} /></label>
        <Button type="submit" disabled={!textTurn.trim()} className="border border-snow/30">Отправить</Button>
      </form>}
      {Object.keys(lines).length > 0 && <section aria-label="Расшифровка" className="my-4 max-h-80 space-y-3 overflow-auto rounded-3xl bg-forest-900 p-4" aria-live="polite">
        {Object.entries(lines).map(([id, line]) => <p key={id}><strong className="text-gold">{line.speaker}</strong> · {line.text}</p>)}
      </section>}
      {settings && <section id="settings" className="mt-4 rounded-3xl border border-snow/20 bg-forest-900 p-4 sm:p-6">
        <h2 className="font-serif text-2xl">Настройки разговора</h2>
        <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2">
          <label>Модель синтеза<select className={inputClass} value={prefs.model} onChange={event => save(p => ({ ...p, model: event.target.value as Model }))}>
            {(Object.keys(modelLabels) as Model[]).map(model => <option key={model} value={model} disabled={!models.includes(model)}>{modelLabels[model]}{models.includes(model) ? "" : " · нужен приватный профиль"}</option>)}
          </select></label>
          <label>Голос<select className={inputClass} value={prefs.voice} onChange={event => save(p => ({ ...p, voice: event.target.value }))}>
            {prefs.voices.map(voice => <option key={voice.id} value={voice.id}>{String(voice.number).padStart(2, "0")} · {voice.title}</option>)}
          </select></label>
          <form className="sm:col-span-2" onSubmit={event => { event.preventDefault(); void addVoice(); }}>
            <label htmlFor="voice-id">Добавить голос по ID или ссылке Fish Audio</label>
            <div className="flex flex-wrap gap-2"><input id="voice-id" className={inputClass} value={voiceInput} onChange={event => setVoiceInput(event.target.value)} />
              <Button type="submit" disabled={adding} className="border border-snow/30">Добавить голос</Button>
              {selectedVoice.id !== firstVoice.id && <Button type="button" className="border border-snow/30" onClick={() => save(p => ({ ...p, voice: firstVoice.id, voices: p.voices.filter(voice => voice.id !== p.voice) }))}>Убрать выбранный голос</Button>}</div>
            <p role="status" className="mt-1 text-sm text-snow/80">{voiceStatus}</p>
          </form>
          <label className="sm:col-span-2">Стартовый промпт<textarea rows={6} maxLength={16000} className={inputClass} value={prefs.prompt} onChange={event => save(p => ({ ...p, prompt: event.target.value }))} /></label>
          <label>Микрофон<select className={inputClass} value={mic} onChange={event => setMic(event.target.value)}><option value="">По умолчанию</option>{devices.filter(d => d.kind === "audioinput" && d.deviceId !== "default").map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || "Микрофон"}</option>)}</select></label>
          <label>Звуковой выход<select className={inputClass} value={speaker} onChange={event => setSpeaker(event.target.value)}><option value="">По умолчанию</option>{devices.filter(d => d.kind === "audiooutput" && d.deviceId !== "default").map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || "Наушники"}</option>)}</select></label>
          <Button className="justify-self-start border border-snow/30" onClick={loadDevices}>Найти аудиоустройства</Button>
        </fieldset>
      </section>}
    </main>
  );
}
