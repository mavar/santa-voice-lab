"use client";

import { ChevronLeft, ChevronRight, ListMusic, Pause, Play, ThumbsDown, ThumbsUp } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";

const base = process.env.NEXT_PUBLIC_SANTA_BASE_PATH || "";
const catalog = base + "/voice-catalog";
const models = { "s3-pro": "S3 Pro", "drama-3": "Drama 3", "s2.1-pro": "S2.1 Pro" };
type Model = keyof typeof models;
type Vote = -1 | 0 | 1;
type Rating = { likes: number; dislikes: number; voted: Vote };
type Voice = { number: number; title: string; models: Model[]; samples: Partial<Record<Model, Rating>> };
type Track = { number: number; recording: number; title: string; model: Model; rating: Rating };
const engineOrder = Object.keys(models) as Model[];
const noRating: Rating = { likes: 0, dislikes: 0, voted: 0 };
const button = "inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-snow/20 px-3 py-2 text-sm font-semibold disabled:opacity-45";
const iconButton = button + " min-w-13 shrink-0";
const label = (n: number) => String(n).padStart(2, "0");
const id = (track: Track) => "sample-" + track.number + "-" + track.model;
const caption = (track: Track) => "Запись №" + label(track.recording) + " · " + track.title + " · " + models[track.model];
const score = (track: Track) => track.rating.likes - track.rating.dislikes;

export default function VoiceCatalog() {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [phrase, setPhrase] = useState("");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [engine, setEngine] = useState<Model | "all">("all");
  const [likedOnly, setLikedOnly] = useState(false);
  const [active, setActive] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState("");
  const [voting, setVoting] = useState<Set<string>>(new Set());
  const votesInFlight = useRef(new Set<string>());
  const audio = useRef<HTMLAudioElement>(null);
  const current = useRef<Track | null>(null);
  const queue = useRef<Track[] | null>(null);
  const swipe = useRef<{ pointer: number; track: string; x: number; y: number } | null>(null);
  const lastTouchAt = useRef(-Infinity);
  const lastTap = useRef<{ track: string; at: number; x: number; y: number } | null>(null);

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

  const tracks: Track[] = voices.flatMap(voice => voice.models.map(model => ({
    number: voice.number, title: voice.title, model, rating: voice.samples?.[model] ?? noRating,
  }))).map((track, index) => ({ ...track, recording: index + 1 }));
  const ranked = tracks.filter(track => track.rating.likes > 0)
    .sort((a, b) => score(b) - score(a) || b.rating.likes - a.rating.likes ||
      a.number - b.number || engineOrder.indexOf(a.model) - engineOrder.indexOf(b.model));
  const showingLiked = likedOnly && ranked.length > 0;
  const visible = (showingLiked ? ranked : tracks).filter(track => engine === "all" || track.model === engine);
  const activeIndex = active ? visible.findIndex(track => id(track) === id(active)) : -1;

  function startAudio(track: Track, player: HTMLAudioElement) {
    void player.play().catch(error => {
      if (current.current !== track || error.name === "AbortError") return;
      if (error.name === "NotAllowedError") {
        queue.current = null;
        setProgress("Нажмите ▶ на записи, чтобы продолжить.");
      }
    });
  }

  function playTrack(track: Track, scroll = false) {
    const player = audio.current;
    if (!player) return;
    current.current = track;
    setActive(track);
    setPlaying(false);
    const order = queue.current;
    const index = order?.findIndex(item => id(item) === id(track)) ?? -1;
    setProgress(order && index >= 0 ? (index + 1) + " из " + order.length : "");
    player.src = catalog + "/" + track.number + "/" + track.model + ".mp3";
    startAudio(track, player);
    if (scroll) document.getElementById(id(track))?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }

  function toggle(track: Track) {
    const player = audio.current;
    if (!player) return;
    if (!current.current || id(current.current) !== id(track)) {
      queue.current = null;
      playTrack(track);
    } else if (player.paused || player.ended) {
      if (player.ended) player.currentTime = 0;
      startAudio(current.current, player);
    } else {
      player.pause();
    }
  }

  function advance() {
    const track = current.current;
    const order = queue.current;
    const index = track && order ? order.findIndex(item => id(item) === id(track)) : -1;
    const next = index >= 0 ? order?.[index + 1] : undefined;
    if (next) playTrack(next, true);
    else {
      queue.current = null;
      setPlaying(false);
      if (order) setProgress("Очередь закончилась.");
    }
  }

  function step(track: Track, direction: number) {
    const index = visible.findIndex(item => id(item) === id(track));
    const next = index >= 0 ? visible[index + direction] : undefined;
    if (!next) return;
    if (queue.current) queue.current = visible;
    playTrack(next, true);
  }

  function touchStart(event: PointerEvent<HTMLLIElement>, track: Track) {
    if (event.pointerType !== "touch" || !event.isPrimary || (event.target as Element).closest("button")) return;
    swipe.current = { pointer: event.pointerId, track: id(track), x: event.clientX, y: event.clientY };
  }

  function touchEnd(event: PointerEvent<HTMLLIElement>, track: Track) {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    lastTouchAt.current = performance.now();
    const from = swipe.current;
    swipe.current = null;
    if (!from || from.pointer !== event.pointerId || from.track !== id(track)) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (Math.abs(dx) >= 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      lastTap.current = null;
      step(track, dx < 0 ? 1 : -1);
      return;
    }
    if (Math.abs(dx) > 15 || Math.abs(dy) > 15) return;
    const last = lastTap.current;
    const now = performance.now();
    if (last && last.track === id(track) && now - last.at < 330 &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) < 28) {
      lastTap.current = null;
      toggle(track);
    } else {
      lastTap.current = { track: id(track), at: now, x: event.clientX, y: event.clientY };
    }
  }

  async function vote(track: Track, value: Vote) {
    const key = id(track);
    if (votesInFlight.current.has(key)) return;
    votesInFlight.current.add(key);
    setVoting(new Set(votesInFlight.current));
    try {
      const response = await fetch(catalog + "/" + track.number + "/" + track.model + "/vote", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: track.rating.voted === value ? 0 : value }),
      });
      if (!response.ok) throw new Error();
      const rating = await response.json();
      setVoices(items => items.map(item => item.number === track.number ?
        { ...item, samples: { ...item.samples, [track.model]: rating } } : item));
      setMessage("");
    } catch { setMessage("Оценку не удалось сохранить. Обновите список и попробуйте ещё раз."); }
    finally {
      votesInFlight.current.delete(key);
      setVoting(new Set(votesInFlight.current));
    }
  }

  return (
    <main className="mx-auto max-w-3xl px-4 pb-32 pt-5 sm:px-7">
      <a href={base + "/"} className="inline-flex min-h-11 items-center text-sm text-gold underline underline-offset-4">← К звонку</a>
      <header className="mt-2 rounded-3xl border border-gold/30 bg-forest-900 p-4 sm:p-6">
        <h1 className="text-pretty font-serif text-4xl">Голоса Деда Мороза</h1>
        {phrase && <p className="mt-3 text-sm/6 text-snow/85">«{phrase}»</p>}
        <div className="mt-4 grid gap-2 sm:flex sm:flex-wrap">
          <label className="flex items-center justify-between gap-3 text-sm text-snow/85">
            Модель
            <select className="min-h-12 rounded-xl border border-snow/25 bg-forest-950 px-3" value={engine}
              onChange={event => {
                queue.current = null;
                setEngine(event.target.value as Model | "all");
              }}>
              <option value="all">Все три модели</option>
              {engineOrder.map(model => <option key={model} value={model}>{models[model]}</option>)}
            </select>
          </label>
          <button type="button" className={button + " bg-gold text-forest-950"} disabled={!visible.length}
            onClick={() => {
              queue.current = visible;
              playTrack(visible[0], true);
            }}><ListMusic size={19} aria-hidden /> Прослушать всё по порядку</button>
          <button type="button" className={button} disabled={loading} onClick={() => void load()}>Обновить список</button>
        </div>
        <p className="mt-3 text-sm text-snow/80" role="status">{loading ? "Загрузка…" : visible.length + " записей"}</p>
        {message && <p role="alert" className="mt-2 text-gold">{message}</p>}
      </header>

      {ranked.length > 0 && <section aria-labelledby="leaderboard" className="mt-4 rounded-2xl border border-snow/15 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="leaderboard" className="font-serif text-2xl">Рейтинг записей</h2>
          <a href="#recordings" className="inline-flex min-h-12 items-center text-sm font-semibold text-gold underline underline-offset-4"
            onClick={() => {
              queue.current = null;
              if (!showingLiked) setEngine("all");
              setLikedOnly(!showingLiked);
            }}>{showingLiked ? "Показать все записи" : "Только с лайками · " + ranked.length}</a>
        </div>
        {!showingLiked && <ol className="mt-2 grid gap-2">
          {ranked.slice(0, 5).map(track => <li key={id(track)} className="flex justify-between gap-3 rounded-xl bg-forest-900 px-3 py-2 text-sm">
            <a href={"#" + id(track)} className="min-w-0 break-words underline underline-offset-4" onClick={() => setEngine("all")}>{caption(track)}</a>
            <span className="shrink-0 text-gold">+{track.rating.likes} / −{track.rating.dislikes}</span>
          </li>)}
        </ol>}
      </section>}

      <audio ref={audio} preload="none" onEnded={advance} onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)}
        onError={() => { setMessage("Одну из записей не удалось открыть."); advance(); }} />
      <section id="recordings" aria-label="Записи" className="mt-4 scroll-mt-4">
        <p className="mb-2 text-sm text-snow/75">Свайп влево — следующая, вправо — предыдущая. Двойное касание — пауза или продолжение.</p>
        {showingLiked && visible.length === 0 && <p className="py-2 text-sm">В этой модели пока нет записей с лайками.</p>}
        <ul className="grid gap-2">
          {visible.map(track => {
            const activeRow = active && id(active) === id(track);
            return <li key={id(track)} id={id(track)}
              className={"touch-pan-y scroll-mt-4 rounded-2xl border p-3 " + (activeRow ? "border-gold bg-forest-900" : "border-snow/15 bg-forest-900/60")}
              onPointerDown={event => touchStart(event, track)} onPointerUp={event => touchEnd(event, track)}
              onPointerCancel={() => { swipe.current = null; }}
              onDoubleClick={event => {
                const native = event.nativeEvent as MouseEvent & { sourceCapabilities?: { firesTouchEvents: boolean } };
                if (!native.sourceCapabilities?.firesTouchEvents && performance.now() - lastTouchAt.current > 500 &&
                    !(event.target as Element).closest("button")) toggle(track);
              }}>
              <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
                <button type="button" className={iconButton + (activeRow ? " bg-gold text-forest-950" : "")}
                  aria-label={(activeRow && playing ? "Пауза · " : "Играть · ") + caption(track)} onClick={() => toggle(track)}>
                  {activeRow && playing ? <Pause size={21} aria-hidden /> : <Play size={21} aria-hidden />}
                </button>
                <div data-swipe-zone className="min-h-13 min-w-0 py-1">
                  <p className="m-0 text-xs tabular-nums text-gold" data-recording={track.recording}>
                    №{label(track.recording)} · {models[track.model]}
                  </p>
                  <h2 className="break-words font-serif text-base leading-tight sm:text-lg">{track.title}</h2>
                  <p className="m-0 text-xs tabular-nums text-snow/75">Голос №{label(track.number)}</p>
                </div>
                <div className="flex gap-1">
                  <button type="button" className={iconButton + " flex-col gap-0 px-1 aria-pressed:bg-gold aria-pressed:text-forest-950"}
                    disabled={voting.has(id(track))} aria-pressed={track.rating.voted === 1}
                    aria-label={"Нравится · " + caption(track)} onClick={() => void vote(track, 1)}>
                    <ThumbsUp size={19} aria-hidden /><span className="text-xs tabular-nums">{track.rating.likes}</span>
                  </button>
                  <button type="button" className={iconButton + " flex-col gap-0 px-1 aria-pressed:bg-gold aria-pressed:text-forest-950"}
                    disabled={voting.has(id(track))} aria-pressed={track.rating.voted === -1}
                    aria-label={"Не нравится · " + caption(track)} onClick={() => void vote(track, -1)}>
                    <ThumbsDown size={19} aria-hidden /><span className="text-xs tabular-nums">{track.rating.dislikes}</span>
                  </button>
                </div>
              </div>
            </li>;
          })}
        </ul>
      </section>

      {active && <div className="fixed inset-x-0 bottom-0 z-10 border-t border-gold/30 bg-forest-950 px-4 pt-2 pb-[max(.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto grid max-w-3xl grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
          <p role="status" className="min-w-0 text-sm">
            <span className="block truncate">{caption(active)}</span>
            <span className="text-xs text-snow/75">{progress || (playing ? "Сейчас играет" : "На паузе")}</span>
          </p>
          <div className="flex gap-1">
            <button type="button" className={button + " min-w-11 px-2"} aria-label="Предыдущая запись"
              disabled={activeIndex <= 0} onClick={() => step(active, -1)}><ChevronLeft size={20} aria-hidden /></button>
            <button type="button" className={button + " min-w-11 bg-gold px-2 text-forest-950"} aria-label={playing ? "Пауза" : "Продолжить"}
              onClick={() => toggle(active)}>{playing ? <Pause size={20} aria-hidden /> : <Play size={20} aria-hidden />}</button>
            <button type="button" className={button + " min-w-11 px-2"} aria-label="Следующая запись"
              disabled={activeIndex < 0 || activeIndex >= visible.length - 1} onClick={() => step(active, 1)}><ChevronRight size={20} aria-hidden /></button>
          </div>
        </div>
      </div>}
    </main>
  );
}
