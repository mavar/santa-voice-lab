"""Measure a synthetic greeting through the dialog API without a microphone."""
import asyncio
import base64
import json
import os
import time
from urllib.parse import urlencode

import websockets

from .catalog import DATA

async def probe():
    model = "speech-realtime-max-tts-live/latest"
    folder = os.environ["SANTA_FOLDER_ID"]
    url = "wss://ai.api.cloud.yandex.net/v1/realtime/openai?" + urlencode({"model": f"gpt://{folder}/{model}"})
    async with asyncio.timeout(25):
        start = time.perf_counter()
        async with websockets.connect(
            url, additional_headers={"Authorization": "Api-Key " + os.environ["YANDEX_API_KEY"]},
            open_timeout=10,
        ) as client:
            async def receive():
                message = json.loads(await client.recv())
                if message["type"] == "error":
                    raise RuntimeError("Realtime API вернул ошибку")
                return message

            await receive()
            await client.send(json.dumps({"type":"session.update","session":{
                "type":"realtime","output_modalities":["audio"],
                "instructions":"Ты добродушный Дед Мороз. Отвечай коротко и тепло по-русски.",
                "audio":{"output":{"format":{"type":"audio/pcm","rate":44100},
                                  "voice":"denis","role":"casual"}}}}))
            while (await receive())["type"] != "session.updated":
                pass
            ready = time.perf_counter()
            await client.send(json.dumps({"type":"response.create","response":{
                "instructions":"Скажи только: Ну, здравствуй, дружок! С наступающим Новым годом!"}}))
            first = None
            size = 0
            while True:
                event = await receive()
                if event["type"] == "response.output_audio.delta":
                    first = first or time.perf_counter()
                    size += len(base64.b64decode(event["delta"]))
                if event["type"] == "response.done":
                    if event.get("response", {}).get("status") not in (None,"completed"):
                        raise RuntimeError("Realtime не завершил реплику")
                    break
            if not first:
                raise RuntimeError("Realtime не вернул аудио")
            return dict(model=model, voice="denis", role="casual", sample_rate=44100,
                        session_ms=round(1000*(ready-start)), first_audio_ms=round(1000*(first-ready)),
                        response_ms=round(1000*(time.perf_counter()-ready)), audio_seconds=round(size/88200,3))

if __name__ == "__main__":
    metrics = asyncio.run(probe())
    DATA.mkdir(exist_ok=True, parents=True)
    (DATA/"realtime-probe.json").write_text(json.dumps(metrics, indent=2), "utf-8")
    print(metrics)
