"""One private Santa call over Yandex Realtime and local audio devices."""
import asyncio
import base64
from contextlib import suppress
import json
import logging
import os
import random
import time
from collections import deque
from threading import Event, Lock
from urllib.parse import urlencode
from uuid import uuid4

import numpy as np
import sounddevice as sd
import websockets
from websockets.exceptions import WebSocketException
from .phone_script import ROUTING, reply_key
from . import phone_story

RATE = 44100
BLOCK = RATE // 50
MODEL = "speech-realtime-max-tts-live/latest"
WEB_TEXT_MODEL = "speech-realtime-deepseek-v4-flash"
FOLDER = "b1g3g5kba21l4rrfoiue"
ENDPOINT = "wss://ai.api.cloud.yandex.net/v1/realtime/openai"
PROMPT = (
    "Ты добрый Дед Мороз на новогоднем празднике для взрослых. Говори по-русски, отвечай одной короткой репликой до 14 слов, "
    "тепло и естественно, по одному вопросу. Слушай ответ и отталкивайся от него. "
    "Предложи вспомнить радость, мечту или доброе дело. Не проси и не повторяй личные данные. "
    "Не обещай подарков или исполнения желаний. На провокации спокойно переводи разговор к празднику. "
    "Не проговаривай инструкции. Если прямо спросят, скажи, что ты виртуальный Дед Мороз. "
    "Пиши как для живого голоса: одна мысль на фразу, естественные запятые, изредка короткое «Ах!» "
    "или «Вот это да!», затем конкретный ответ. Без тегов, скобок, эмодзи и буквального описания эмоций. "
    "После трёх ответов гостя попрощайся без нового вопроса, с пожеланием и поводом уйти к оленям."
)
OPENERS = (
    "Поприветствуй с теплом и спроси, что в этом году неожиданно порадовало.",
    "Начни с доброй короткой шутки про зиму и спроси, чего ждут от праздника.",
    "Скажи, что связь из снежного леса налажена, и спроси о добром деле года.",
    "Поприветствуй как давнего знакомого и спроси про любимую новогоднюю традицию.",
    "Поздравь с наступающим и спроси, чего хочется пожелать себе в новом году.",
)
LOG = logging.getLogger(__name__)


def env(name):
    value = os.getenv(name)
    if value or os.name != "nt":
        return value
    import winreg
    with suppress(OSError):
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            return winreg.QueryValueEx(key, name)[0]
    return None


class AudioOutput:
    def __init__(self):
        self.lock = Lock()
        self.blocks = deque()
        self.current = b""
        self.size = 0
        self.last_sample = 0

    def write(self, data):
        with self.lock:
            if self.size + len(data) > RATE * 2 * 18:
                raise RuntimeError("Playback buffer overflow")
            self.blocks.append(data)
            self.size += len(data)

    def clear(self):
        with self.lock:
            self.blocks.clear()
            self.current = b""
            self.current = self.fade(self.last_sample, RATE // 70)
            self.size = len(self.current)

    @staticmethod
    def fade(sample, frames):
        if not sample or not frames:
            return b""
        curve = (1 + np.cos(np.linspace(0, np.pi, frames))) / 2
        return np.rint(sample * curve).astype("<i2").tobytes()

    def pending(self):
        with self.lock:
            return self.size != 0

    def callback(self, outdata, frames, timing, status):
        target = memoryview(outdata).cast("B")
        target[:] = bytes(len(target))
        with self.lock:
            used = 0
            while used < len(target) and (self.current or self.blocks):
                if not self.current:
                    self.current = self.blocks.popleft()
                count = min(len(self.current), len(target) - used)
                target[used:used + count] = self.current[:count]
                self.current = self.current[count:]
                self.size -= count
                used += count
            if 0 < used < len(target):
                tail = self.fade(int.from_bytes(target[used-2:used], "little", signed=True),
                                 min((len(target)-used)//2, RATE//70))
                target[used:used+len(tail)] = tail
            self.last_sample = int.from_bytes(target[-2:], "little", signed=True)


def connection_tone():
    time_axis = np.arange(int(RATE * .15)) / RATE
    envelope = np.sin(np.pi * np.arange(len(time_axis)) / len(time_axis)) ** 2
    return (np.sin(2 * np.pi * 440 * time_axis) * envelope * 3600).astype("<i2").tobytes()


async def setup(ws, text_only=False, scripted=False, silence_ms=950, story=False):
    await send(ws, {"type": "session.update", "session": {
        "type": "realtime", "output_modalities": ["text" if text_only else "audio"],
        "instructions": phone_story.instructions() if story else PROMPT + (" " + ROUTING if scripted else ""),
        "audio": {
            "input": {"format": {"type": "audio/pcm", "rate": RATE}, "languages": ["ru-RU"],
                      "turn_detection": {"type": "server_vad", "threshold": .45, "silence_duration_ms": silence_ms}},
            **({} if text_only else {"output": {"format": {"type": "audio/pcm", "rate": RATE}, "voice": "denis", "role": "casual"}}),
        },
    }})
    async with asyncio.timeout(8):
        while True:
            event = json.loads(await ws.recv())
            if event["type"] == "session.updated":
                return
            if event["type"] == "error":
                raise RuntimeError("Session configuration refused")


async def send(ws, message):
    await ws.send(json.dumps(message, ensure_ascii=False))


async def speak(ws, instruction):
    await send(ws, {"type": "response.create", "response": {"instructions": instruction}})


async def conversation(output, stopped, status, opener, input_device, interrupt=None, open_mic=False,
                       santa_voice=None, input_source=None, metrics=None, recordings=None,
                       silence_ms=950, trace=None, story_seconds=None, reactions=None):
    key = env("YANDEX_API_KEY")
    if not key:
        raise RuntimeError("API key unavailable")
    model = WEB_TEXT_MODEL if story_seconds is not None else MODEL
    url = ENDPOINT + "?" + urlencode({"model": f"gpt://{env('SANTA_FOLDER_ID') or FOLDER}/{model}"})
    loop = asyncio.get_running_loop()
    mic_queue = input_source if input_source is not None else asyncio.Queue(maxsize=12)

    def enqueue(data):
        if not stopped.is_set() and not mic_queue.full():
            mic_queue.put_nowait(data)

    def microphone(data, frames, timing, flags):
        loop.call_soon_threadsafe(enqueue, bytes(data))

    async with websockets.connect(url, additional_headers={"Authorization": f"Api-Key {key}"},
                                  open_timeout=6, close_timeout=.3) as ws:
        story = story_seconds is not None
        await setup(ws, text_only=santa_voice is not None, scripted=bool(recordings),
                    silence_ms=silence_ms, story=story)
        mic = None
        if input_source is None:
            mic = sd.RawInputStream(samplerate=RATE, blocksize=BLOCK, device=input_device, channels=1,
                                    dtype="int16", callback=microphone)
            try:
                mic.start()
            except sd.PortAudioError:
                mic.close()
                raise
        speaking = False
        playing_response = False
        accepted_id = None
        last_activity = time.monotonic()
        started = last_activity
        prompted = False
        awaiting_response = started
        listen_after = started
        cancel_event = None
        suppress_next_response = False
        guest_turns = 0
        farewell_played = False
        turn_started = None
        text_ready = None
        reply_text = []
        first_text = None
        last_recording = None
        empty_retry = False
        closing_turn = None
        last_cue_turn = None
        cue_index = 0
        cue_listen_until = 0
        audible_turn = None
        cues = list(reactions) if reactions is not None else [recordings[key] for key in reversed(phone_story.CUES)
                if recordings and len(recordings[key]) <= RATE * 2 * 2.6]
        if reactions is not None:
            random.shuffle(cues)
        cue_delay = .85 if reactions is not None else 1.3
        synthesis = None
        synth_cancel = None
        greeting_text = ("Ну, здравствуй, дружок! Вот это встреча. С наступающим Новым годом! "
                         "Скажи, что тебя в этом году порадовало?")

        def stop_local_voice():
            nonlocal cue_listen_until
            cue_listen_until = 0
            if synth_cancel is not None:
                synth_cancel.set()
            if synthesis is not None and not synthesis.done():
                synthesis.cancel()
            output.clear()

        def synthesizing():
            return synthesis is not None and not synthesis.done()

        async def render_reply(text, cancelled, turn, began_turn):
            status("Озвучивает…")
            first = None
            began = time.monotonic()

            def ready(audio):
                nonlocal first, awaiting_response, audible_turn
                if cancelled.is_set() or stopped.is_set():
                    return
                if first is None:
                    first = time.monotonic()
                    audible_turn = turn
                    awaiting_response = None
                    if metrics:
                        metrics({"stage": "audio", "turn": turn, "voice": first - began,
                                 "total": first - began_turn, "source": "live"})
                    if trace:
                        trace(turn, "server_first_pcm", first - began_turn)
                    status("Говорит…")
                output.write(audio)

            def emit(audio):
                loop.call_soon_threadsafe(ready, audio)

            measure = (lambda name, seconds: trace(turn, name, seconds)) if trace else None
            await asyncio.to_thread(santa_voice.render, text, cancelled, emit, measure)
            if first is None and not cancelled.is_set():
                raise RuntimeError("No audio from Santa voice")

        async def uplink():
            while True:
                data = await mic_queue.get()
                if not open_mic and time.monotonic() >= cue_listen_until and not speaking and (
                                     playing_response or awaiting_response is not None
                                     or synthesizing() or output.pending() or time.monotonic() < listen_after):
                    continue
                await send(ws, {"type": "input_audio_buffer.append",
                                "audio": base64.b64encode(data).decode("ascii")})

        async def downlink():
            nonlocal speaking, playing_response, accepted_id, last_activity, prompted, awaiting_response, suppress_next_response, synthesis, synth_cancel, guest_turns, farewell_played, turn_started, text_ready, first_text, last_recording, empty_retry
            async for raw in ws:
                event = json.loads(raw)
                kind = event["type"]
                if kind == "input_audio_buffer.speech_started":
                    stop_local_voice()
                    playing_response = False
                    speaking = True
                    prompted = False
                    if story:
                        suppress_next_response = False
                        farewell_played = False
                    status("Слышу твой голос…")
                elif kind == "input_audio_buffer.speech_stopped":
                    speaking = False
                    last_activity = time.monotonic()
                    awaiting_response = last_activity
                    guest_turns += 1
                    empty_retry = False
                    turn_started = last_activity
                    text_ready = None
                    if metrics:
                        metrics({"stage": "text", "turn": guest_turns})
                    status("Готовит текст…")
                elif kind == "response.created":
                    reply_text.clear()
                    first_text = None
                    accepted_id = (event.get("response") or {}).get("id")
                    playing_response = not speaking and not suppress_next_response
                    suppress_next_response = False
                elif kind == "response.output_text.delta" and santa_voice and playing_response:
                    if event.get("response_id", accepted_id) == accepted_id:
                        if first_text is None:
                            first_text = time.monotonic()
                            if trace and turn_started is not None:
                                trace(guest_turns, "first_text", first_text - turn_started)
                        reply_text.append(event["delta"])
                elif kind == "response.output_audio.delta" and playing_response:
                    if not accepted_id or event.get("response_id", accepted_id) == accepted_id:
                        output.write(base64.b64decode(event["delta"], validate=True))
                        awaiting_response = None
                        last_activity = time.monotonic()
                        status("Говорит…")
                elif kind == "response.done":
                    response = event.get("response") or {}
                    if response.get("id", accepted_id) == accepted_id:
                        if santa_voice and playing_response and (text := "".join(reply_text).strip()):
                            text_ready = time.monotonic()
                            began_turn = turn_started or text_ready
                            text_elapsed = text_ready - began_turn
                            if metrics:
                                metrics({"stage": "voice", "turn": guest_turns, "text": text_elapsed})
                            if trace:
                                trace(guest_turns, "full_text", text_elapsed)
                            if story:
                                text, ending = phone_story.split_ending(text)
                                farewell_played = ending or (closing_turn is not None and guest_turns >= closing_turn + 3)
                                if farewell_played and not ending:
                                    text = phone_story.GOODBYE
                            else:
                                farewell_played = guest_turns >= 3
                            marker = reply_key(text) if recordings and not story else None
                            if recordings and story and text == phone_story.GOODBYE:
                                marker = "goodbye"
                            if marker:
                                if farewell_played:
                                    marker = "goodbye"
                                elif marker == last_recording:
                                    marker = "effort" if marker == "joy" else "joy"
                                farewell_played |= marker == "goodbye"
                                last_recording = marker
                                if metrics:
                                    metrics({"stage": "audio", "turn": guest_turns, "voice": 0,
                                             "total": text_elapsed, "source": "recording"})
                                if trace:
                                    trace(guest_turns, "server_recording_pcm", text_elapsed)
                                status("Говорит…")
                                output.write(recordings[marker])
                            else:
                                synth_cancel = Event()
                                synthesis = asyncio.create_task(render_reply(text, synth_cancel, guest_turns, began_turn))
                            awaiting_response = None
                        elif santa_voice and playing_response and response.get("status") == "completed":
                            if not empty_retry:
                                empty_retry = True
                                await speak(ws, "Ответь на последнюю реплику гостя. Если не расслышал, попроси повторить.")
                            else:
                                awaiting_response = None
                                if recordings:
                                    output.write(recordings["prompt"])
                                    status("Говорит…")
                                else:
                                    status("Твоя очередь. Говори.")
                        playing_response = False
                    if response.get("status") == "failed":
                        raise RuntimeError("Voice response failed")
                elif kind == "error":
                    if cancel_event is None or (event.get("error") or {}).get("event_id") != cancel_event:
                        raise RuntimeError("Realtime returned an error")
            raise RuntimeError("Realtime connection closed")

        async def timing():
            nonlocal prompted, last_activity, awaiting_response, playing_response, listen_after, cancel_event, suppress_next_response, closing_turn
            nonlocal last_cue_turn, cue_index, cue_listen_until
            goodbye_due = None
            was_busy = False
            while True:
                await asyncio.sleep(.05)
                now = time.monotonic()
                if interrupt is not None and interrupt.is_set():
                    interrupt.clear()
                    stop_local_voice()
                    if playing_response and accepted_id:
                        cancel_event = uuid4().hex
                        await send(ws, {"type": "response.cancel", "response_id": accepted_id, "event_id": cancel_event})
                    elif awaiting_response is not None:
                        suppress_next_response = True
                    playing_response = False
                    awaiting_response = None
                    last_activity = now
                    listen_after = now
                    status("Твоя очередь. Говори.")
                if synthesis is not None and synthesis.done() and not synthesis.cancelled():
                    synthesis.result()
                if (story and cues and turn_started is not None and now - turn_started >= cue_delay
                        and not speaking and not farewell_played and not output.pending()
                        and last_cue_turn != guest_turns and audible_turn != guest_turns
                        and (awaiting_response is not None or synthesizing())):
                    cue = cues[cue_index % len(cues)]
                    cue_index += 1
                    last_cue_turn = guest_turns
                    if metrics:
                        metrics({"stage": "cue", "turn": guest_turns})
                    if trace:
                        trace(guest_turns, "bridge_pcm", now - turn_started)
                    cue_listen_until = now + len(cue) / (RATE * 2) + .25
                    output.write(cue)
                busy = playing_response or synthesizing() or output.pending()
                if busy:
                    listen_after = now + .25
                busy = busy or (not open_mic and now < listen_after)
                if farewell_played and not speaking and not busy and awaiting_response is None:
                    return
                if was_busy and not busy and not speaking and awaiting_response is None:
                    status("Твоя очередь. Говори.")
                was_busy = busy
                if goodbye_due is not None:
                    if now >= goodbye_due or (not playing_response and not synthesizing() and not output.pending() and awaiting_response is None):
                        return
                    continue
                if story and closing_turn is None and now - started >= story_seconds - 40:
                    closing_turn = guest_turns
                    await send(ws, {"type": "session.update", "session": {"type": "realtime",
                                  "instructions": phone_story.instructions(closing=True)}})
                if now - started >= (story_seconds or 145) or (prompted and not speaking and now - last_activity >= 18):
                    if recordings:
                        stop_local_voice()
                        output.write(recordings["goodbye"])
                        status("Говорит…")
                        return
                    awaiting_response = now
                    goodbye_due = now + (20 if santa_voice else 5)
                    await speak(ws, "Попрощайся одним коротким тёплым пожеланием, без вопроса.")
                elif awaiting_response is not None and not speaking and not synthesizing() and now - awaiting_response >= 12:
                    raise TimeoutError("Voice response timeout")
                elif speaking or playing_response or synthesizing() or output.pending():
                    last_activity = now
                elif not prompted and now - last_activity >= 12:
                    if recordings:
                        output.write(recordings["prompt"])
                        status("Говорит…")
                    else:
                        await speak(ws, "Мягко пригласи гостя продолжить словами: «Я слушаю тебя, дружок».")
                        awaiting_response = now
                    prompted = True
                    last_activity = now

        tasks = [asyncio.create_task(fn()) for fn in (uplink, downlink, timing)]
        try:
            if santa_voice:
                await send(ws, {"type": "conversation.item.create", "item": {
                    "type": "message", "role": "assistant",
                    "content": [{"type": "output_text", "text": greeting_text}],
                }})
                output.write(santa_voice.greeting)
                awaiting_response = None
                status("Говорит…")
            else:
                status("На связи…")
                await speak(ws, opener)
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            if synth_cancel is not None:
                synth_cancel.set()
            if synthesis is not None:
                synthesis.cancel()
                await asyncio.gather(synthesis, return_exceptions=True)
            if mic is not None:
                mic.abort()
                mic.close()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


async def call(stopped, status, fallback, input_device=None, output_device=None, opener=None,
               offline=False, interrupt=None, open_mic=False, santa_voice=None, recordings=None,
               story_seconds=None, metrics=None, reactions=None):
    output = AudioOutput()
    stream = sd.RawOutputStream(samplerate=RATE, blocksize=BLOCK, device=output_device, channels=1,
                                dtype="int16", callback=output.callback, latency="low")
    try:
        stream.start()
    except sd.PortAudioError:
        stream.close()
        raise

    async def hangup():
        while not stopped.is_set():
            await asyncio.sleep(.02)

    def fallback_play():
        output.clear()
        if fallback:
            output.write(fallback)
            status("Нет связи. Локальное поздравление…")
        else:
            status("Нет связи. Резервное аудио отсутствует.")

    async def run():
        if not offline:
            try:
                await conversation(output, stopped, status, opener or random.choice(OPENERS),
                                   input_device, interrupt, open_mic, santa_voice,
                                   recordings=recordings, story_seconds=story_seconds,
                                   silence_ms=1150 if story_seconds else 950, metrics=metrics, reactions=reactions)
                while output.pending():
                    await asyncio.sleep(.04)
                return
            except (OSError, ValueError, RuntimeError, WebSocketException, sd.PortAudioError) as error:
                LOG.warning("Voice session failure: %s", type(error).__name__)
        fallback_play()
        while output.pending():
            await asyncio.sleep(.04)
        await asyncio.sleep(.08)

    caller = watcher = None
    try:
        if stopped.is_set():
            return
        output.write(connection_tone())
        caller = asyncio.create_task(run())
        watcher = asyncio.create_task(hangup())
        done, _ = await asyncio.wait((caller, watcher), return_when=asyncio.FIRST_COMPLETED)
        if caller in done:
            caller.result()
    finally:
        for task in (caller, watcher):
            if task is not None:
                task.cancel()
        output.clear()
        await asyncio.sleep(.035)
        stream.abort()
        stream.close()
        await asyncio.gather(*(task for task in (caller, watcher) if task is not None), return_exceptions=True)
