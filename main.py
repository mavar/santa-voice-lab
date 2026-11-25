import asyncio
import json
import base64
import os

import websockets
import sounddevice as sd

FOLDER_ID = "b1g3g5kba21l4rrfoiue"
MODEL = f"gpt://{FOLDER_ID}/speech-realtime-max-tts-live/latest"
URL = f"wss://ai.api.cloud.yandex.net/v1/realtime/openai?model={MODEL}"

RATE = 44100

async def main():
    api_key = os.environ["YANDEX_API_KEY"].strip()

    async with websockets.connect(
        URL,
        additional_headers={
            "Authorization": f"Api-Key {api_key}"
        }
    ) as ws:

        await ws.recv()

        await ws.send(json.dumps({
            "type": "session.update",
            "session": {
                "type": "realtime",
                "instructions": (
                    "Ты настоящий Дед Мороз. "
                    "Говори по-русски, тепло, спокойно и с юмором. "
                    "Не запрашивай персональные данные."
                ),
                "output_modalities": ["audio"],
                "audio": {
                    "output": {
                        "format": {
                            "type": "audio/pcm",
                            "rate": RATE
                        },
                        "voice": "denis",
                        "role": "casual"
                    }
                }
            }
        }))

        while True:
            event = json.loads(await ws.recv())
            if event["type"] == "error":
                raise RuntimeError(event)
            if event["type"] == "session.updated":
                break

        await ws.send(json.dumps({
            "type": "response.create",
            "response": {
                "instructions": (
                    "Поздоровайся как Дед Мороз, "
                    "поздравь с наступающим Новым годом "
                    "и спроси, какое желание загадал собеседник."
                )
            }
        }))

        print("Santa is speaking...")

        with sd.RawOutputStream(
            samplerate=RATE,
            channels=1,
            dtype="int16",
            device=3
        ) as speaker:

            async for message in ws:
                event = json.loads(message)
                kind = event.get("type")

                if kind == "response.output_audio.delta":
                    speaker.write(base64.b64decode(event["delta"]))

                elif kind == "response.done":
                    break

                elif kind == "error":
                    print(event)
                    break

asyncio.run(main())