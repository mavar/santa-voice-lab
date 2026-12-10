"use client";

import { AgentSession } from "@fishaudio/agent-client";
import { Phone, PhoneOff, SlidersHorizontal, Snowflake } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button";
import { CallSounds } from "./call-sounds";

const base = process.env.NEXT_PUBLIC_SANTA_BASE_PATH || "";
const inviteSignal = "[ВРЕМЯ ЗАВЕРШАТЬ]";
const finalWishSignal = "[СКАЖИ ПОСЛЕДНЕЕ ПОЖЕЛАНИЕ]";
const silenceSignal = "[ГОСТЬ МОЛЧИТ]";
const secondSilenceSignal = "[ГОСТЬ ВСЁ ЕЩЁ МОЛЧИТ]";
const controlSignals = new Set([inviteSignal, finalWishSignal, silenceSignal, secondSilenceSignal]);
const silencePrompts = [
  { waitMs: 8000, signal: silenceSignal },
  { waitMs: 16000, signal: secondSilenceSignal },
];
const firstVoice = { id: "a8b41c9402d1411d832af0e080c8804f", title: "Мудрый Рассказчик", number: 1 };
const previousStartPrompt = "Дед Мороз, веди тёплый новогодний разговор. Узнай, как обращаться к гостю, скажи добрые слова или достоверный факт об имени, спроси о зимнем занятии или мечте. Один вопрос за раз, подарков не обещай. По сигналу [ВРЕМЯ ЗАВЕРШАТЬ] коротко попрощайся по имени, с доброй шуткой и поздравлением.";
const calmStartPrompt = "Говори спокойно и тепло. Назови гостя по имени при знакомстве, дальше обращайся по имени редко. Перед прощанием полностью ответь на последний вопрос и мягко пригласи созвониться ещё.";
const previousStoryPrompt = "Говори по-дружески, как дедушка с внуком. Подхватывай деталь из ответа, спроси о мечте и дождись, пока собеседник договорит. В финале сначала ответь, затем тепло попрощайся.";
const previousImprovPrompt = "Говори тепло, как дедушка. Подхвати одну деталь о госте и расскажи короткий забавный случай из своей сказочной жизни. Оставляй место для ответа и иногда говори без вопроса.";
const previousGuidedPrompt = "Говори тепло, как дедушка. Подхвати идею собеседника и придумай короткий смешной случай. Дай гостю простой выбор или роль в истории, затем обыграй его ответ.";
const startPrompt = "Говори тепло, как дедушка. Узнай имя и возраст по очереди. Веди беседу сам: расскажи короткую историю, пригласи помочь герою и спроси о новогоднем желании.";
const goodbyeWaitMs = 8000;
const cueRetryMs = 11500;
const quietLevel = .016;
const playbackLevel = .006;
const naturalPauseMs = 1500;
const farewellTailMs = 3200;
const playbackReserveSeconds = 25;
const stalledCallLimitSeconds = 25;

function spokenText(text: string) {
  return text.replace(/\[(?:calm|soft tone|break|gentle breath)\]|<\/?(?:emphasis|soft)>/gi, "").trim();
}

const modelLabels = { "s3-pro": "S3 Pro", "drama-3": "Drama 3", "s2.1-pro": "S2.1 Pro" };
const modeLabels = { listening: "Дед Мороз слушает", thinking: "Дед Мороз думает", speaking: "Дед Мороз говорит" };
const inputClass = "mt-2 min-h-12 w-full rounded-xl border border-snow/25 bg-forest-950 px-3 py-2 text-snow";
type Voice = typeof firstVoice;
type Model = keyof typeof modelLabels;
type Call = {
  abort: AbortController;
  session?: AgentSession;
  timer?: number;
  finalId?: string;
  agentId?: string;
  completedAgentId?: string;
  agentTurn?: number;
  repliedTo: number;
  userTurn: number;
  callerSpeaking: boolean;
  pending?: { time: number; previous?: string };
  ticket?: string;
  logged: Map<string, { role: string; text: string }>;
  lastActivity: number;
  lastPlaybackAt?: number;
  silencePromptsSent: number;
  closing?: {
    stage: "invite" | "waiting" | "final";
    turn: number;
    sentAt: number;
    attempts: number;
    previous?: string;
    lastAudioAt?: number;
    completedAt?: number;
  };
};
type Line = { speaker: string; text: string };
type Preferences = { voices: Voice[]; voice: string; model: Model; useDefaultModel: boolean; prompt: string; nextVoice: number; fast: boolean };
const preferencesKey = "santa-preferences-v2";
const defaults: Preferences = { voices: [], voice: "", model: "s3-pro", useDefaultModel: true, prompt: startPrompt, nextVoice: 2, fast: false };

function readPreferences(): Preferences {
  try {
    const current = localStorage.getItem(preferencesKey);
    const saved = JSON.parse(current ?? localStorage.getItem("santa-preferences-v1") ?? "null");
    if (saved && Array.isArray(saved.voices)) {
      const voices = current ? saved.voices : saved.voices.filter((voice: Voice) => voice.id !== firstVoice.id);
      const voice = !current && saved.voice === firstVoice.id ? "" : (saved.voice ?? "");
      const builtInPrompt = [previousStartPrompt, calmStartPrompt, previousStoryPrompt, previousImprovPrompt, previousGuidedPrompt].includes(saved.prompt);
      return { ...defaults, ...saved, voices, voice, useDefaultModel: saved.useDefaultModel ?? saved.model === defaults.model,
        prompt: builtInPrompt ? startPrompt : (saved.prompt ?? startPrompt) };
    }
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
  const [hasVoiceCatalog, setHasVoiceCatalog] = useState(Boolean(base));
  const [catalogVoices, setCatalogVoices] = useState<Voice[]>([]);
  const [defaultVoice, setDefaultVoice] = useState<{number: number; title: string; model: Model} | null>(null);
  const [saveCall, setSaveCall] = useState(false);
  const [remember, setRemember] = useState(false);
  const [keyTab, setKeyTab] = useState(false);
  const [keyStatus, setKeyStatus] = useState("");
  const [keyBusy, setKeyBusy] = useState(false);
  const [textTurn, setTextTurn] = useState("");
  const keyInput = useRef<HTMLInputElement>(null);
  const [keyReady, setKeyReady] = useState<boolean | null>(null);
  const [models, setModels] = useState<Model[]>(["s3-pro"]);
  const [phase, setPhase] = useState<"idle" | "joining" | "live" | "ending">("idle");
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
  const sounds = useRef<CallSounds | null>(null);
  const endingTimer = useRef<number | undefined>(undefined);
  const catalogIds = new Set(catalogVoices.map(voice => voice.id));
  const personalVoices = prefs.voices.filter(voice => !catalogIds.has(voice.id));
  const selectedPersonal = personalVoices.some(voice => voice.id === prefs.voice);
  const selectedVoiceId = catalogIds.has(prefs.voice) || selectedPersonal ? prefs.voice : "";

  useEffect(() => {
    setPrefs(readPreferences());
    try { setRemember(Boolean(localStorage.getItem("santa-return-v1"))); } catch {}
    fetch(base + "/status").then(r => r.json()).then(data => {
      setKeyReady(data.key_ready);
      setModels(data.models);
      setHosted(Boolean(data.hosted));
      setCanJournal(Boolean(data.journal));
      setHasVoiceCatalog(Boolean(data.voice_catalog));
      setDefaultVoice(data.default_voice ?? null);
      setCatalogVoices(data.call_voices ?? []);
    }).catch(() => setStatus("Локальный сервер недоступен. Перезапустите Santa."));
    function leave() {
      sounds.current?.dispose();
      window.clearTimeout(endingTimer.current);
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
      try { localStorage.setItem(preferencesKey, JSON.stringify(next)); } catch {}
      return next;
    });
  }

  async function updateKey(remove = false) {
    const value = remove ? "" : keyInput.current?.value.trim();
    if (!remove && !value) { setKeyStatus("Введите API-ключ."); return; }
    setKeyBusy(true);
    setKeyStatus(remove ? "Отключаю ключ…" : "Проверяю ключ и доступ к приватным профилям…");
    try {
      const response = await fetch(base + "/credential", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: value }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setKeyReady(result.key_ready);
      setKeyStatus(result.key_ready ? "Ключ подключён. Все три приватных профиля доступны." : "Ключ отключён.");
      setStatus(result.key_ready ? "Готов к разговору" : "Сервис звонков пока не подключён.");
    } catch (error) {
      setKeyStatus(error instanceof Error ? error.message : "Не удалось проверить ключ.");
    } finally {
      if (keyInput.current) keyInput.current.value = "";
      setKeyBusy(false);
    }
  }

  function sendText() {
    const call = active.current;
    const value = textTurn.trim();
    if (!call?.session || !value) return;
    call.lastActivity = performance.now();
    try {
      call.session.sendUserMessage(value, { audio: true });
      setTextTurn("");
    } catch { setStatus("Не удалось отправить сообщение."); }
  }

  async function addVoice() {
    const id = readVoiceId(voiceInput);
    if (!id) { setVoiceStatus("Введите ID из 32 символов или ссылку на голос."); return; }
    const existing = catalogVoices.find(voice => voice.id === id) ?? prefs.voices.find(voice => voice.id === id);
    if (existing) {
      save(previous => ({ ...previous, voice: id }));
      setVoiceInput("");
      setVoiceStatus("Выбран голос «" + existing.title + "».");
      return;
    }
    setAdding(true);
    setVoiceStatus("Ищу название голоса…");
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
    sounds.current?.stopDial();
    setVolume(0);

    if (call.session) {
      setPhase("ending");
      setStatus("Звонок завершается…");
      sounds.current?.hangup();
      endingTimer.current = window.setTimeout(() => {
        setPhase("idle");
        setStatus(message);
      }, 1300);
    } else {
      setPhase("idle");
      setStatus(message);
    }
  }

  function end() {
    const call = active.current;
    if (!call) return;
    void call.session?.end().catch(() => undefined);
    finish(call, "Разговор завершён");
  }

  async function start() {
    if (active.current || phase !== "idle" || keyReady === null) return;
    if (!keyReady) {
      setKeyTab(true);
      setSettings(true);
      setStatus("Сервис звонков пока не подключён.");
      return;
    }
    if (!models.includes(prefs.model)) {
      setSettings(true);
      setStatus("Выберите опубликованный профиль модели.");
      return;
    }
    const call: Call = {
      abort: new AbortController(), logged: new Map(),
      lastActivity: performance.now(), userTurn: 0, repliedTo: 0, callerSpeaking: false, silencePromptsSent: 0,
    };
    let visitor = "";
    if (canJournal && saveCall && remember) {
      try {
        visitor = localStorage.getItem("santa-return-v1") || crypto.randomUUID();
        localStorage.setItem("santa-return-v1", visitor);
      } catch {}
    }
    active.current = call;
    sounds.current ??= new CallSounds();
    sounds.current.dial();
    setPhase("joining");
    setStatus("Звоним Деду Морозу…");
    setLines({});
    setSeconds(0);
    setLatency(null);
    function line(speaker: string, segmentId: string, text: string) {
      if (!text || controlSignals.has(text.trim()) || active.current !== call) return;
      setLines(previous => ({ ...previous, [speaker + segmentId]: { speaker, text } }));
    }
    try {
      const response = await fetch(base + "/session", { method: "POST", signal: call.abort.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: prefs.model, use_default_model: prefs.useDefaultModel, voice: selectedVoiceId,
          prompt: prefs.prompt.trim() === startPrompt ? "" : prefs.prompt,
          journal: canJournal && saveCall, visitor, fast: prefs.fast }) });
      const result = await response.json();
      if (!response.ok) {
        finish(call, typeof result.error === "string" ? result.error : "Не удалось начать звонок.");
        return;
      }
      call.ticket = result.journal_ticket;
      const token = result.session;
      const duration = Number.isInteger(result.call_seconds) ? result.call_seconds : 120;
      const grace = Number.isInteger(result.farewell_grace_seconds) ? result.farewell_grace_seconds : 45;
      if (active.current !== call) return;
      const session = await AgentSession.start({ sessionToken: token,
        audio: { inputDeviceId: mic || undefined, outputDeviceId: speaker || undefined },
        callbacks: {
          onModeChange: mode => {
            if (active.current !== call) return;
            call.lastActivity = performance.now();
            setStatus(modeLabels[mode]);
          },
          onDisconnect: () => finish(call, "Связь завершена"),
          onError: () => { if (active.current === call) setStatus("Возникла ошибка связи."); },
          onUserTranscript: ({ segmentId, text, final }) => {
            if (active.current !== call || !text.trim() || controlSignals.has(text.trim())) return;
            line("Вы", segmentId, text);
            call.lastActivity = performance.now();
            call.callerSpeaking = !final;
            if (final && call.finalId !== segmentId) {
              call.finalId = segmentId;
              call.userTurn++;
              call.silencePromptsSent = 0;
              if (call.closing?.stage === "waiting" || call.closing?.stage === "final") {
                call.closing = { stage: "final", turn: call.userTurn, sentAt: call.lastActivity, attempts: 0, previous: call.agentId };
              }
              call.logged.set("u:"+segmentId,{role:"caller",text:text.slice(0,500)});
              call.pending = { time: call.lastActivity, previous: call.agentId };
            }
          },
          onAgentResponseDelta: ({ segmentId, text }) => {
            if (active.current !== call) return;
            line("Дед Мороз", segmentId, spokenText(text));
            call.lastActivity = performance.now();
            if (call.agentId !== segmentId) call.agentTurn = call.userTurn;
            call.agentId = segmentId;
            if (call.pending && text.trim() && segmentId !== call.pending.previous) {
              setLatency(Math.round(call.lastActivity - call.pending.time));
              call.pending = undefined;
            }
          },
          onAgentResponse: ({ segmentId, text }) => {
            if (active.current !== call) return;
            const spoken = spokenText(text);
            line("Дед Мороз", segmentId, spoken);
            call.lastActivity = performance.now();
            if (spoken) call.logged.set("a:"+segmentId,{role:"santa",text:spoken.slice(0,500)});
            const turn = call.agentId === segmentId ? (call.agentTurn ?? call.userTurn) : call.userTurn;
            call.agentId = segmentId;
            call.completedAgentId = segmentId;
            call.repliedTo = turn;
            const closing = call.closing;
            if (!closing || turn !== closing.turn || segmentId === closing.previous || !spoken) return;
            if (closing.stage === "invite") {
              if (call.userTurn > turn) {
                call.closing = { stage: "final", turn: call.userTurn, sentAt: call.lastActivity,
                  attempts: 0, previous: segmentId };
              } else {
                closing.stage = "waiting";
              }
            } else if (closing.stage === "final" && !/\?[»”"]?$/.test(spoken)) {
              closing.completedAt = call.lastActivity;
            }
          },
        },
      });
      if (active.current !== call) { await session.end(); return; }
      sounds.current?.pickup();
      call.session = session;
      setPhase("live");
      setStatus(modeLabels[session.mode] || "На связи");
      const time = performance.now();
      function requestClosing(stage: "invite" | "final", now: number) {
        const previous = call.closing;
        call.closing = { stage, turn: call.userTurn, sentAt: now,
          attempts: previous?.stage === stage ? previous.attempts + 1 : 1, previous: call.agentId };
        call.lastActivity = now;
        session.sendUserMessage(stage === "invite" ? inviteSignal : finalWishSignal, { audio: true });
      }
      call.timer = window.setInterval(() => {
        const now = performance.now();
        const elapsed = Math.floor((now - time) / 1000);
        const input = session.getInputVolume();
        const output = session.getOutputVolume();
        setSeconds(elapsed);
        setVolume(Math.min(1, Math.max(input, output) * 4));

        const outputActive = output > playbackLevel;
        if (outputActive) call.lastPlaybackAt = now;
        if (input > quietLevel || outputActive || session.mode !== "listening") call.lastActivity = now;
        const closing = call.closing;
        if (closing?.stage === "final" && outputActive) closing.lastAudioAt = now;
        const idleFor = now - call.lastActivity;

        // At the deadline let ongoing speech drain before releasing the call.
        const playbackPending = session.mode === "speaking" || now - (call.lastPlaybackAt ?? 0) < farewellTailMs;
        const deadline = duration + grace + playbackReserveSeconds;
        if (elapsed >= deadline && (!playbackPending || elapsed >= deadline + stalledCallLimitSeconds)) {
          end();
          return;
        }
        const replyReady = call.repliedTo === call.userTurn && call.agentId === call.completedAgentId;
        if (elapsed < duration) {
          const prompt = silencePrompts[call.silencePromptsSent];
          if (prompt && call.lastPlaybackAt !== undefined && replyReady &&
              idleFor >= prompt.waitMs + (call.callerSpeaking ? 4500 : 0)) {
            call.silencePromptsSent++;
            call.lastActivity = now;
            session.sendUserMessage(prompt.signal, { audio: true });
          }
          return;
        }
        if (idleFor < naturalPauseMs) return;
        if ((!replyReady || call.callerSpeaking) && idleFor < 6500) return;

        // Fish can finalize the transcript before its audio has finished playing.
        if (closing?.stage === "final" && closing.completedAt !== undefined &&
            closing.lastAudioAt !== undefined && !call.callerSpeaking &&
            idleFor >= farewellTailMs &&
            now - Math.max(closing.completedAt, closing.lastAudioAt) >= farewellTailMs) {
          end();
          return;
        }

        try {
          if (!closing) {
            requestClosing("invite", now);
          } else if (closing.stage === "waiting" && idleFor >= goodbyeWaitMs) {
            requestClosing("final", now);
          } else if (closing.stage !== "waiting" &&
                     (closing.completedAt === undefined || closing.lastAudioAt === undefined) &&
                     closing.attempts < 2 && now - closing.sentAt >= cueRetryMs && idleFor >= 3500) {
            requestClosing(elapsed >= duration + grace ? "final" : closing.stage, now);
          }
        } catch { /* The next quiet window can retry, within the hard limit. */ }
      }, 100);
    } catch (error) {
      const micDenied = (error instanceof DOMException && error.name === "NotAllowedError") ||
        (error instanceof Error && "code" in error && error.code === "mic_permission_denied");
      const message = micDenied ? "Разрешите микрофон в браузере и позвоните снова." : "Не удалось начать звонок.";
      finish(call, message);
    }
  }

  const busy = phase !== "idle";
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
          <p className={phase === "joining" ? "sr-only" : "mt-2 min-h-5 text-sm text-snow/85"} role="status">{status}</p>
          <div className="mt-5">
            <button type="button" className="call-button" data-phase={phase}
              aria-label={phase === "idle" ? "Позвонить Деду Морозу" : phase === "ending" ? "Завершение звонка" : "Положить трубку"}
              disabled={keyReady === null || phase === "ending"} onClick={busy ? end : start}>
              <span className="call-dial" aria-hidden="true">
                {phase === "joining" && <span className="call-ring"><Snowflake size={13} /></span>}
                {(phase === "live" || phase === "ending") ? <PhoneOff size={27} /> : <Phone size={27} />}
              </span>
              <span className="call-caption">
                <strong>{phase === "idle" ? "Позвонить Деду Морозу" : phase === "joining" ? "Идёт дозвон…" : phase === "ending" ? "Связь завершена" : "Дед Мороз на связи"}</strong>
                {(phase === "joining" || phase === "live") && <small>Нажми, чтобы положить трубку</small>}
              </span>
              {phase === "live" && <span data-testid="call-wave" className="call-wave" aria-hidden="true">
                {[.38, .68, 1, .55, .82].map((weight, i) => <i key={i} style={{height: 5 + volume * weight * 26 + "px"}} />)}
              </span>}
            </button>
            {phase === "live" && <p className="mt-3 text-xs tabular-nums text-gold" aria-label="Время разговора">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>}
          </div>
        </div>
      </section>

      {settings && <section id="settings" className="mt-4 rounded-3xl border border-snow/20 bg-forest-900 p-4 sm:p-6">
        <h2 className="font-serif text-2xl">Настройки</h2>
        <nav aria-label="Разделы Santa" className="mt-3 flex flex-wrap gap-x-5">
          {hasVoiceCatalog && <a className="inline-flex min-h-11 items-center text-gold underline" href={base + "/voices"}>Послушать голоса Деда Мороза</a>}
          <a className="inline-flex min-h-11 items-center text-gold underline" href={base + "/admin"}>Админка Деда Мороза</a>
        </nav>
        <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-4">
          <label>Модель голоса<select className={inputClass} value={hasVoiceCatalog && prefs.useDefaultModel ? "default" : prefs.model} onChange={event => {
            const value = event.target.value;
            save(p => value === "default" ? { ...p, useDefaultModel: true } :
              { ...p, model: value as Model, useDefaultModel: false });
          }}>
            {hasVoiceCatalog && <option value="default">Как в админке · {modelLabels[defaultVoice?.model ?? "s3-pro"]}</option>}
            {(Object.keys(modelLabels) as Model[]).map(model => <option key={model} value={model} disabled={!models.includes(model)}>{modelLabels[model]}</option>)}
          </select></label>
          <div>
            <label htmlFor="call-voice">Голос</label>
            <select id="call-voice" className={inputClass} value={selectedVoiceId} onChange={event => save(p => ({ ...p, voice: event.target.value }))}>
              <option value="">{hasVoiceCatalog ? "Как в админке" : "Штатный голос"}</option>
              {catalogVoices.map(voice => <option key={voice.id} value={voice.id}>
                {"№" + String(voice.number).padStart(2, "0") + " · " + voice.title}
              </option>)}
              {personalVoices.map(voice => <option key={voice.id} value={voice.id}>{voice.title}</option>)}
            </select>
            {!selectedVoiceId && <p className="mt-1 text-sm text-snow/80">
              {defaultVoice ? "№" + String(defaultVoice.number).padStart(2, "0") + " · " + defaultVoice.title : firstVoice.title}
            </p>}
          </div>
          <details>
            <summary className="cursor-pointer">Добавить голос</summary>
            <form onSubmit={event => { event.preventDefault(); void addVoice(); }}>
              <label htmlFor="voice-id">ID или ссылка на голос</label>
              <input id="voice-id" className={inputClass} value={voiceInput} onChange={event => setVoiceInput(event.target.value)} />
              <Button type="submit" disabled={adding} className="mt-2 border border-snow/30">Добавить</Button>
              {selectedPersonal && <Button type="button" className="ml-2 border border-snow/30" onClick={() => save(p => ({ ...p, voice: "", voices: p.voices.filter(voice => voice.id !== p.voice) }))}>Убрать выбранный</Button>}
              <p role="status" className="mt-1 text-sm text-snow/80">{voiceStatus}</p>
            </form>
          </details>
          <label>Сценарий разговора<textarea rows={4} maxLength={16000} className={inputClass} value={prefs.prompt} onChange={event => save(p => ({ ...p, prompt: event.target.value }))} /></label>
          <div><h3 className="font-semibold text-gold">Длина реплик</h3>
            <p className="mt-1 text-sm text-snow/85">Короткий ответ занимает меньше времени в разговоре. Пауза перед ответом зависит от сервиса звонков.</p>
            <Button type="button" aria-pressed={prefs.fast} className="mt-2 border border-snow/30 aria-pressed:bg-gold aria-pressed:text-forest-950"
              onClick={() => save(p => ({ ...p, fast: !p.fast }))}>Короткие ответы · {prefs.fast ? "вкл." : "выкл."}</Button>
          </div>
          {canJournal && <details>
            <summary className="cursor-pointer">Журнал и память</summary>
            <p className="mt-2 text-sm text-snow/85">Внешний сервис обрабатывает речь и хранит расшифровку. У нас можно отдельно сохранить текст в закрытом журнале на 30 дней. Метка помогает сгруппировать звонки с одного браузера.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="button" aria-pressed={saveCall} className="border border-snow/30 aria-pressed:bg-gold aria-pressed:text-forest-950"
                onClick={() => setSaveCall(!saveCall)}>Сохранить текст звонка · {saveCall ? "вкл." : "выкл."}</Button>
              {(saveCall || remember) && <Button type="button" aria-pressed={remember} className="border border-snow/30 aria-pressed:bg-gold aria-pressed:text-forest-950"
                onClick={() => {
                  if (remember) {
                    try { localStorage.removeItem("santa-return-v1"); } catch {}
                  }
                  setRemember(!remember);
                }}>Добавлять метку браузера в журнал · {remember ? "вкл." : "выкл."}</Button>}
              <Button type="button" className="border border-snow/30" onClick={() => {
                try { localStorage.removeItem("santa-return-v1"); } catch {}
                setRemember(false);
                setStatus("Метка браузера сброшена");
              }}>Сбросить метку браузера</Button>
            </div>
          </details>}
          <details><summary className="cursor-pointer">Микрофон и звук</summary>
            <Button className="my-2 border border-snow/30" onClick={loadDevices}>Найти аудиоустройства</Button>
            <label className="block">Микрофон<select className={inputClass} value={mic} onChange={event => setMic(event.target.value)}><option value="">По умолчанию</option>{devices.filter(d => d.kind === "audioinput" && d.deviceId !== "default").map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || "Микрофон"}</option>)}</select></label>
            <label className="mt-3 block">Звуковой выход<select className={inputClass} value={speaker} onChange={event => setSpeaker(event.target.value)}><option value="">По умолчанию</option>{devices.filter(d => d.kind === "audiooutput" && d.deviceId !== "default").map(d => <option key={d.deviceId} value={d.deviceId}>{d.label || "Наушники"}</option>)}</select></label>
          </details>
        </fieldset>
        {hosted ? <a href={base + "/admin"} className="mt-4 inline-block min-h-12 py-2 text-gold underline">API-ключ и журнал администратора</a> : <details className="mt-4" open={keyTab}>
          <summary className="cursor-pointer font-semibold">API-ключ сервиса</summary>
          <form className="mt-3" autoComplete="off" onSubmit={event => { event.preventDefault(); void updateKey(); }}>
            <label htmlFor="voice-api-key">API-ключ сервиса</label>
            <input id="voice-api-key" ref={keyInput} type="password" autoComplete="off" spellCheck={false} className={inputClass} disabled={keyBusy || busy} />
            <div className="mt-3 flex flex-wrap gap-2">
              <Button type="submit" disabled={keyBusy || busy} className="bg-gold text-forest-950">Подключить ключ</Button>
              {keyReady && <Button type="button" disabled={keyBusy || busy} onClick={() => { void updateKey(true); }} className="border border-snow/30">Отключить ключ</Button>}
            </div>
            <p className="mt-2 text-sm text-snow/80" role="status">{keyStatus || (keyReady ? "Ключ подключён." : "")}</p>
          </form>
        </details>}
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
