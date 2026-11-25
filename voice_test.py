import asyncio
import os
import json
import base64
import wave
import socket
from pathlib import Path

import websockets
import sounddevice as sd

# ==========================================
# НАСТРОЙКИ
# ==========================================

FOLDER_ID = "b1g3g5kba21l4rrfoiue"
SPEAKER = 3
PAUSE = 1.5
RETRIES = 3

PHRASE = "Ну, здравствуй, дружок, с наступающим Новым годом!"

OUTPUT_DIR = Path("voice_samples")

GENERAL = {
    "filipp": [None],
    "ermil": ["neutral"],
    "alexander": ["neutral", "good"],
    "kirill": ["neutral", "strict", "good"],
    "anton": ["neutral", "good"],
    "madi_ru": [None],
}

LIVE = {
    "vasily": ["support", "sales"],
    "sergey": ["support", "sales"],
    "denis": ["casual", "formal", "neutral", "sales"],
}

MODELS = [
    ("speech-realtime-deepseek-v4-flash", 24000, GENERAL),
    ("speech-realtime-max-tts-live", 44100, LIVE),
    ("speech-realtime-tts-live", 44100, LIVE),
]

# ==========================================
# ДВИЖОК
# ==========================================

API_KEY = os.environ["YANDEX_API_KEY"].strip()

OUTPUT_DIR.mkdir(exist_ok=True)


async def generate(model, rate, voice, role):

    url = (
        "wss://ai.api.cloud.yandex.net/v1/realtime/openai"
        f"?model=gpt://{FOLDER_ID}/{model}/latest"
    )

    async with websockets.connect(
        url,
        additional_headers={
            "Authorization": f"Api-Key {API_KEY}"
        },
        open_timeout=20
    ) as ws:

        async def send(data):
            await ws.send(json.dumps(data))

        async def receive():
            event = json.loads(
                await asyncio.wait_for(ws.recv(), 40)
            )

            if event.get("type") == "error":
                raise RuntimeError(event)

            return event

        await receive()

        output = {
            "format": {
                "type": "audio/pcm",
                "rate": rate
            },
            "voice": voice
        }

        if role:
            output["role"] = role

        session = {
            "type": "realtime",
            "output_modalities": ["audio"],
            "audio": {"output": output}
        }

        direct_tts = model == "speech-realtime-tts-live"

        if not direct_tts:
            session["instructions"] = (
                "Ты пожилой добродушный Дед Мороз. "
                "Говори тепло, выразительно и естественно. "
                "Произноси только заданную фразу. "
                "Ничего не добавляй."
            )

        await send({
            "type": "session.update",
            "session": session
        })

        while True:
            event = await receive()

            if event["type"] == "session.updated":
                break

        if direct_tts:

            await send({
                "type": "conversation.item.create",
                "item": {
                    "type": "message",
                    "role": "user",
                    "content": [
                        {
                            "type": "input_text",
                            "text": PHRASE
                        }
                    ]
                }
            })

            await send({
                "type": "response.create"
            })

        else:

            await send({
                "type": "response.create",
                "response": {
                    "instructions": (
                        "Произнеси дословно только эту "
                        "фразу и сразу закончи: " + PHRASE
                    )
                }
            })

        audio = bytearray()

        while True:

            event = await receive()
            kind = event.get("type")

            if kind == "response.output_audio.delta":
                audio.extend(
                    base64.b64decode(event["delta"])
                )

            elif kind == "response.done":
                break

        if not audio:
            raise RuntimeError("No audio received")

        return bytes(audio)


def save_audio(path, audio, rate):

    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(audio)


def play_audio(path):

    with wave.open(str(path), "rb") as wav:

        rate = wav.getframerate()
        audio = wav.readframes(wav.getnframes())

    with sd.RawOutputStream(
        samplerate=rate,
        channels=1,
        dtype="int16",
        device=SPEAKER
    ) as stream:

        stream.write(audio)


async def main():

    tests = [
        (model, rate, voice, role)
        for model, rate, voices in MODELS
        for voice, roles in voices.items()
        for role in roles
    ]

    successful = 0
    failed = []

    for i, (model, rate, voice, role) in enumerate(tests, 1):

        print(
            f"\n[{i}/{len(tests)}] "
            f"{voice} / {role or 'default'}\n"
            f"Model: {model}",
            flush=True
        )

        filename = (
            f"{i:02d}_{model}_{voice}_"
            f"{role or 'default'}.wav"
        )

        path = OUTPUT_DIR / filename

        try:

            if not path.exists():

                for attempt in range(RETRIES):

                    try:
                        audio = await generate(
                            model, rate, voice, role
                        )

                        save_audio(path, audio, rate)
                        break

                    except (OSError, TimeoutError) as e:

                        if attempt == RETRIES - 1:
                            raise

                        print(
                            f"Network error: {e}. "
                            "Retrying..."
                        )

                        await asyncio.sleep(3)

            else:
                print("Playing cached sample")

            play_audio(path)
            successful += 1

        except Exception as e:

            print(f"ERROR: {e}")
            failed.append(i)

        await asyncio.sleep(PAUSE)

    print("\n==============================")
    print(f"Successful: {successful}/{len(tests)}")
    print(f"Failed: {failed}")
    print(f"Samples: {OUTPUT_DIR.resolve()}")
    print("==============================")


if __name__ == "__main__":

    try:
        asyncio.run(main())

    except KeyboardInterrupt:
        print("\nStopped.")