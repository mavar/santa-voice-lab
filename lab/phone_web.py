"""Loopback-only bridge from the Santa website to the local voice engine."""
import asyncio
import logging
from threading import Event
import time

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from .catalog import DATA
from .phone_call import conversation, RATE, BLOCK, OPENERS
from .phone_voice import load_santa_voice

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
lock = asyncio.Lock()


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
    async with lock:
        packets = asyncio.Queue(maxsize=64)
        microphone = asyncio.Queue(maxsize=12)
        stop, interrupt = Event(), Event()
        output = Output(packets)
        tasks = []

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
                if message.get("text") == "interrupt":
                    interrupt.set()
                if message.get("text") == "hangup":
                    return

        async def write():
            while True:
                packet = await packets.get()
                if isinstance(packet, bytes):
                    await ws.send_bytes(packet)
                else:
                    await ws.send_json(packet)

        async def run():
            await ws.send_json({"state": "Дозваниваемся…"})
            start = time.monotonic()
            voice = await asyncio.to_thread(load_santa_voice, DATA / "phone-082.wav")
            await asyncio.sleep(max(0, 2.4 - (time.monotonic() - start)))
            await conversation(output, stop, state, OPENERS[0], None, interrupt=interrupt,
                               santa_voice=voice, input_source=microphone,
                               metrics=lambda data: packets.put_nowait({"timings": data}))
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
