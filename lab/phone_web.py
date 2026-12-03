"""Loopback-only bridge from the Santa website to the local voice engine."""
import asyncio
from contextlib import asynccontextmanager
import json
import logging
import math
import os
from threading import Event
import time
from uuid import uuid4
import wave

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from .catalog import DATA
from .phone_call import conversation, RATE, BLOCK, OPENERS
from .phone_voice import load_santa_voice
from .phone_script import STORY_LINES

lock = asyncio.Lock()
LOG = logging.getLogger("uvicorn.error")
CLIENT_TIMINGS = {"estimated_end_to_schedule", "pcm_to_schedule", "playback_gap", "manual_cut"}


@asynccontextmanager
async def lifespan(app):
    app.state.voice = await asyncio.to_thread(load_santa_voice, DATA / "phone-082.wav")
    app.state.recordings = await asyncio.to_thread(load_recordings)
    LOG.info("Santa voice ready: %s (%d recordings)",
             app.state.voice.runtime.execution_provider, len(app.state.recordings))
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


def load_recordings():
    recordings = {}
    try:
        for key in STORY_LINES:
            previous = DATA / "phone-script-v1" / f"{key}.wav"
            path = previous if key in {"joy", "effort", "wish", "prompt"} and previous.is_file() else (
                DATA / "phone-script-v2" / f"{key}.wav"
            )
            with wave.open(str(path), "rb") as source:
                if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (RATE, 1, 2):
                    raise ValueError("Unexpected audio format")
                if not 0 < source.getnframes() <= RATE * 12:
                    raise ValueError("Unexpected audio duration")
                recordings[key] = source.readframes(source.getnframes())
    except (OSError, EOFError, ValueError, wave.Error) as error:
        LOG.warning("Santa recordings unavailable: %s", type(error).__name__)
        return {}
    return recordings


class Output:
    def __init__(self, packets):
        self.packets = packets
        self.until = 0

    def write(self, data):
        self.until = max(time.monotonic() + .12, self.until) + len(data) / (RATE * 2)
        self.packets.put_nowait(data)

    def clear(self):
        self.until = 0
        self.packets.put_nowait({"state": "cut"})

    def pending(self):
        return time.monotonic() < self.until


@app.get("/health")
async def health():
    return {"ready": True, "busy": lock.locked()}


@app.websocket("/live")
async def live(ws: WebSocket):
    await ws.accept()
    if lock.locked():
        await ws.send_json({"state": "Сейчас Дед Мороз разговаривает. Попробуйте чуть позже."})
        await ws.close()
        return
    story_seconds = 600 if ws.query_params.get("minutes") == "10" else 300
    async with lock:
        packets = asyncio.Queue(maxsize=64)
        microphone = asyncio.Queue(maxsize=12)
        stop, interrupt = Event(), Event()
        output = Output(packets)
        tasks = []
        call_id = uuid4().hex[:12]
        latest_turn = 0
        client_reports = 0

        def trace(turn, name, seconds):
            LOG.info("santa_timing call=%s turn=%d stage=%s ms=%.0f", call_id, turn, name, seconds * 1000)

        def metrics(data):
            nonlocal latest_turn
            latest_turn = data["turn"]
            packets.put_nowait({"timings": data})

        def client_timing(message):
            nonlocal client_reports
            try:
                data = json.loads(message)
            except json.JSONDecodeError:
                return
            if not isinstance(data, dict):
                return
            turn, name, elapsed = data.get("turn"), data.get("stage"), data.get("ms")
            if (type(turn) is int and turn == latest_turn and isinstance(name, str)
                    and name in CLIENT_TIMINGS and type(elapsed) in (int, float)
                    and 0 <= elapsed <= 120000 and math.isfinite(elapsed)):
                client_reports += 1
                trace(turn, name, elapsed / 1000)

        def state(value):
            packets.put_nowait({"state": value})

        async def receive():
            while True:
                message = await ws.receive()
                if message["type"] == "websocket.disconnect":
                    return
                audio = message.get("bytes")
                if audio and len(audio) == BLOCK * 2 and not microphone.full():
                    microphone.put_nowait(audio)
                command = message.get("text")
                if command == "interrupt":
                    interrupt.set()
                elif command == "hangup":
                    return
                elif command and len(command) <= 160 and client_reports < 40:
                    client_timing(command)

        async def write():
            while True:
                packet = await packets.get()
                if isinstance(packet, bytes):
                    await ws.send_bytes(packet)
                else:
                    await ws.send_json(packet)

        async def run():
            await ws.send_json({"state": "Дозваниваемся…"})
            await asyncio.sleep(2.4)
            await conversation(output, stop, state, OPENERS[0], None, interrupt=interrupt, open_mic=True,
                               santa_voice=app.state.voice, input_source=microphone, metrics=metrics,
                               recordings=app.state.recordings, silence_ms=int(os.environ.get("SANTA_VAD_MS", "1150")),
                               trace=trace, story_seconds=story_seconds)
            while output.pending():
                await asyncio.sleep(.05)

        try:
            tasks = [asyncio.create_task(fn()) for fn in (receive, write, run)]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        except WebSocketDisconnect:
            pass
        except Exception as error:
            logging.warning("Web phone failure: %s", type(error).__name__)
            try:
                await ws.send_json({"state": "Связь прервалась. Попробуйте позвонить снова."})
            except (RuntimeError, WebSocketDisconnect):
                pass
        finally:
            stop.set()
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            try:
                await ws.close()
            except (RuntimeError, WebSocketDisconnect):
                pass
