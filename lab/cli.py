import argparse
import base64
import hashlib
import json
import os
import time
import urllib.error
import urllib.request
import wave
from datetime import datetime

from .audio import import_legacy, inspect, register, variants
from .catalog import CONFIG, DATA

URL = "https://tts.api.cloud.yandex.net/tts/v3/utteranceSynthesis"

def synthesize(model, voice, role):
    hints = [{"voice": voice}]
    if role:
        hints.append({"role": role})
    payload = dict(model=model, text=CONFIG["phrase"], hints=hints)
    if model == "livetts":
        payload["outputAudioSpec"] = {"rawAudio": {"audioEncoding": "LINEAR16_PCM", "sampleRateHertz": "24000"}}
    fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
    folder = DATA / "originals"
    folder.mkdir(parents=True, exist_ok=True)
    source = folder / f"{fingerprint}.wav"
    info = source.with_suffix(".json")
    cached = source.exists()
    metrics = json.loads(info.read_text("utf-8")) if info.exists() else {}
    if not cached:
        key = os.environ.get("YANDEX_API_KEY")
        if not key:
            raise ValueError("YANDEX_API_KEY отсутствует в окружении процесса")
        request = urllib.request.Request(URL, json.dumps(payload).encode(),
            {"Authorization": f"Api-Key {key}", "Content-Type": "application/json"})
        start = time.perf_counter()
        for attempt in range(2):
            chunks = []
            try:
                with urllib.request.urlopen(request, timeout=12) as reply:
                    for line in reply:
                        if time.perf_counter() - start > 25:
                            raise TimeoutError
                        event = json.loads(line)
                        if "error" in event:
                            raise ValueError("SpeechKit вернул ошибку синтеза")
                        chunk = ((event.get("result") or event).get("audioChunk") or {}).get("data")
                        if chunk:
                            if not chunks:
                                metrics["first_audio_ms"] = round((time.perf_counter() - start) * 1000)
                            chunks.append(base64.b64decode(chunk, validate=True))
                break
            except urllib.error.HTTPError:
                raise
            except (urllib.error.URLError, TimeoutError):
                if chunks or attempt:
                    raise
                time.sleep(1)
        if not chunks:
            raise ValueError("SpeechKit не вернул аудио")
        temp = source.with_suffix(".part")
        try:
            raw = b"".join(chunks)
            if model == "livetts":
                with wave.open(str(temp), "wb") as wav:
                    wav.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
                    wav.writeframes(raw)
            else:
                temp.write_bytes(raw)
            inspect(temp)
            temp.replace(source)
        finally:
            temp.unlink(missing_ok=True)
        metrics["request_ms"] = round((time.perf_counter() - start) * 1000)
        info.write_text(json.dumps(metrics), "utf-8")
    metadata = dict(provider="Yandex SpeechKit", model=model, voice=voice, role=role,
        origin=source.relative_to(DATA).as_posix(), origin_in_data=True, text=CONFIG["phrase"],
        synth=payload, text_verified=False, source_quality=inspect(source), metrics=metrics,
        generated=datetime.fromtimestamp(source.stat().st_mtime).astimezone().isoformat(timespec="seconds"),
        cost_rub=0.25 if model == "livetts" else 0.1626)
    return register(source, metadata, status="published"), cached

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["legacy", "synthesize", "variants"])
    parser.add_argument("ids", type=int, nargs="*")
    parser.add_argument("--limit", type=int, default=21)
    parser.add_argument("--family", choices=CONFIG["voices"])
    args = parser.parse_args()
    if args.action == "legacy":
        print(import_legacy())
    elif args.action == "variants":
        print(variants(args.ids, "published"))
    else:
        count = 0
        for model, voices in CONFIG["voices"].items():
            if args.family and args.family != model:
                continue
            for voice, roles in voices.items():
                for role in roles:
                    if count >= args.limit:
                        return
                    count += 1
                    try:
                        sample_id, cached = synthesize(model, voice, role)
                        print(model, voice, role, sample_id, "cached" if cached else "created", flush=True)
                    except urllib.error.HTTPError as error:
                        print(model, voice, role, "HTTP", error.code, flush=True)
                        if error.code in {401, 403, 429}:
                            return
                    except (OSError, ValueError) as error:
                        print(model, voice, role, type(error).__name__, str(error) if type(error) is ValueError else "", flush=True)
if __name__ == "__main__":
    main()


