"use client";

import { ListMusic, Play, Square, ThumbsDown, ThumbsUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const base = process.env.NEXT_PUBLIC_SANTA_BASE_PATH || "";
const catalog = base + "/voice-catalog";
const models = { "s3-pro": "S3 Pro", "drama-3": "Drama 3", "s2.1-pro": "S2.1 Pro" };
type Model = keyof typeof models;
type Vote = -1 | 0 | 1;
type Voice = { number: number; title: string; models: Model[]; likes: number; dislikes: number; voted: Vote };
type Track = { voice: Voice; model: Model };
const engineOrder = Object.keys(models) as Model[];
const button = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-snow/20 px-3 py-2 text-sm font-semibold disabled:opacity-50";
const label = (n: number) => String(n).padStart(2, "0");
const score = (voice: Voice) => voice.likes - voice.dislikes;
const tracksFor = (voice: Voice) => voice.models.map(model => ({ voice, model }));

export default function VoiceCatalog() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [phrase, setPhrase] = useState("");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [engine, setEngine] = useState<Model | "all">("all");
  const [active, setActive] = useState<Track | null>(null);
  const [progress, setProgress] = useState("");
  const [voting, setVoting] = useState<number | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const queue = useRef<{ tracks: Track[]; index: number } | null>(null);

  async function load() {
    setLoading(true);
    try {
      const response = await fetch(catalog, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setVoices(data.voices);
      setPhrase(data.phrase);
      setMessage("");
    } catch { setMessage("Не удалось открыть список. Попробуйте обновить."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, []);

  function stop(message = "") {
    queue.current = null;
    audio.current?.pause();
    setActive(null);
    setProgress(message);
  }

  function playNext() {
    const player = audio.current;
    const current = queue.current;
    if (!player || !current) return;
    const track = current.tracks[++current.index];
    if (!track) { stop("Очередь закончилась."); return; }
    setActive(track);
    setProgress(String(current.index + 1) + " из " + current.tracks.length);
    player.src = catalog + "/" + track.voice.number + "/" + track.model + ".mp3";
    void player.play().catch(error => {
      if (queue.current === current && current.tracks[current.index] === track && error.name === "NotAllowedError") {
        stop("Браузер остановил звук. Нажмите ▶ на нужном образце.");
      }
    });
  }

  function play(tracks: Track[]) {
    if (!tracks.length) return;
    queue.current = { tracks, index: -1 };
    playNext();
  }

  async function vote(voice: Voice, value: Vote) {
    if (voting !== null) return;
    setVoting(voice.number);
    try {
      const response = await fetch(catalog + "/" + voice.number + "/vote", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: voice.voted === value ? 0 : value }),
      });
      if (!response.ok) throw new Error();
      const rating = await response.json();
      setVoices(items => items.map(item => item.number === voice.number ? { ...item, ...rating } : item));
      setMessage("");
    } catch { setMessage("Оценку не удалось сохранить. Обновите список и попробуйте ещё раз."); }
    finally { setVoting(null); }
  }

  const total = voices.flatMap(tracksFor);
  const playable = engine === "all" ? total : total.filter(track => track.model === engine);
  const leaders = voices.filter(voice => voice.likes + voice.dislikes > 0)
    .sort((a, b) => score(b) - score(a) || b.likes - a.likes || a.number - b.number).slice(0, 5);

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-7 sm:py-10">
      <a href={base + "/"} className="inline-flex min-h-11 items-center text-sm text-gold underline underline-offset-4">← К звонку</a>
      <header className="mt-2 rounded-3xl border border-gold/30 bg-forest-900 p-5 sm:p-8">
        <h1 className="text-pretty font-serif text-4xl sm:text-5xl">Голоса Деда Мороза</h1>
        {phrase && <p className="mt-4 max-w-2xl text-sm/6 text-snow/85">«{phrase}»</p>}
        <div className="mt-5 grid gap-2 sm:flex sm:flex-wrap">
          <label className="flex items-center justify-between gap-3 text-sm text-snow/85">
            Модель в очереди
            <select className="min-h-11 rounded-xl border border-snow/25 bg-forest-950 px-3" value={engine}
              onChange={event => setEngine(event.target.value as Model | "all")}>
              <option value="all">Все три модели</option>
              {engineOrder.map(model => <option key={model} value={model}>{models[model]}</option>)}
            </select>
          </label>
          <button type="button" className={button + " bg-gold text-forest-950"} disabled={!playable.length}
            onClick={() => play(playable)}><ListMusic size={19} aria-hidden /> Прослушать всё по порядку</button>
          <button type="button" className={button} disabled={!active} onClick={() => stop("Остановлено.")}>
            <Square size={15} aria-hidden /> Остановить
          </button>
          <button type="button" className={button} disabled={loading} onClick={() => void load()}>Обновить список</button>
        </div>
        <p className="mt-3 text-sm text-snow/80" role="status">{loading ? "Загрузка…" : active ?
          "№" + label(active.voice.number) + " · " + active.voice.title + " · " + models[active.model] + " · " + progress :
          progress || total.length + " из " + voices.length * engineOrder.length + " образцов готовы"}</p>
        {message && <p role="alert" className="mt-2 text-gold">{message}</p>}
      </header>

      <section aria-labelledby="leaderboard" className="mt-4 rounded-2xl border border-snow/15 p-4">
        <h2 id="leaderboard" className="font-serif text-2xl">Рейтинг голосов</h2>
        {leaders.length ? <ol className="mt-2 grid gap-2 sm:grid-cols-2">
          {leaders.map(voice => <li key={voice.number} className="flex justify-between gap-3 rounded-xl bg-forest-900 px-3 py-2 text-sm">
            <a href={"#voice-" + voice.number} className="underline underline-offset-4">№{label(voice.number)} · {voice.title}</a>
            <span className="shrink-0 text-gold">+{voice.likes} / −{voice.dislikes}</span>
          </li>)}
        </ol> : <p className="mt-2 text-sm text-snow/75">Здесь появятся первые оценки.</p>}
        <p className="mt-2 text-xs text-snow/70">Одна оценка на голос в каждом браузере. Рейтинг считает разницу между «нравится» и «не нравится».</p>
      </section>

      <audio ref={audio} preload="none" onEnded={playNext} onError={() => {
        if (queue.current) playNext();
      }} />
      <ul className="mt-4 grid gap-3 sm:grid-cols-2">
        {voices.map(voice => <li key={voice.number} id={"voice-" + voice.number}
          className={"min-w-0 scroll-mt-4 rounded-2xl border p-4 " + (active?.voice.number === voice.number ?
            "border-gold bg-forest-900" : "border-snow/15 bg-forest-900/60")}>
          <div className="flex items-start gap-3">
            <span className="rounded-lg border border-gold/25 px-2 py-1 text-sm tabular-nums text-gold">{label(voice.number)}</span>
            <h2 className="min-w-0 text-pretty break-words font-serif text-xl">{voice.title}</h2>
          </div>
          <div className="mt-3 grid grid-cols-3 gap-1">
            {engineOrder.map(model => {
              const ready = voice.models.includes(model);
              const playing = active?.voice.number === voice.number && active.model === model;
              return <button type="button" className={button + " min-w-0 flex-col gap-1 px-1 " + (playing ? "bg-gold text-forest-950" : "")}
                key={model} disabled={!ready} aria-label={models[model] + (ready ? " · проиграть" : " · образец недоступен")}
                onClick={() => play([{ voice, model }])}>
                <span>{models[model]}</span>
                {ready ? <Play size={14} aria-hidden /> : <small>нет образца</small>}
              </button>;
            })}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!voice.models.length} onClick={() => play(tracksFor(voice))}>
              <Play size={15} aria-hidden /> Все версии
            </button>
            <button type="button" className={button + " aria-pressed:bg-gold aria-pressed:text-forest-950"}
              disabled={voting !== null || !voice.models.length} aria-pressed={voice.voted === 1}
              aria-label={"Нравится голос " + voice.title} onClick={() => void vote(voice, 1)}>
              <ThumbsUp size={17} aria-hidden /> {voice.likes}
            </button>
            <button type="button" className={button + " aria-pressed:bg-gold aria-pressed:text-forest-950"}
              disabled={voting !== null || !voice.models.length} aria-pressed={voice.voted === -1}
              aria-label={"Не нравится голос " + voice.title} onClick={() => void vote(voice, -1)}>
              <ThumbsDown size={17} aria-hidden /> {voice.dislikes}
            </button>
          </div>
        </li>)}
      </ul>
    </main>
  );
}
