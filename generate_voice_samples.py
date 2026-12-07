"""Import requested voice IDs and generate missing MP3 auditions with the Fish server key."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, Request

from app import API, NoRedirect, fish_request
from voice_lab import MODELS, SAMPLE_SCRIPT, VOICE_ID, VoiceLab


def metadata(key, voice_id):
    for attempt in range(3):
        try:
            result = fish_request(key, "/model/" + voice_id)
            title = result.get("title")
            if isinstance(title, str) and title.strip():
                return voice_id, title.strip()[:160], True
            return voice_id, "", False
        except HTTPError as error:
            status = error.code
            error.close()
            if status != 429 and status < 500 or attempt == 2:
                return voice_id, "", False
        except (URLError, TimeoutError, ValueError):
            if attempt == 2:
                return voice_id, "", False
        time.sleep(2 ** attempt)


def synthesize(key, lab, voice, model, s3_free=False):
    path = lab.clip(voice["number"], model)
    if path.is_file():
        return (model, "cached")
    if not voice["available"]:
        return (model, "voice_unavailable")
    body = json.dumps({
        "reference_id": voice["voice_id"], "text": SAMPLE_SCRIPT,
        "format": "mp3", "mp3_bitrate": 64, "language": "ru",
    }).encode()
    request = Request(API + "/v1/tts", data=body, headers={
        "Authorization": "Bearer " + key, "Content-Type": "application/json",
        "model": "s3-pro-free" if s3_free and model == "s3-pro" else model,
    })
    for attempt in range(3):
        try:
            with build_opener(NoRedirect()).open(request, timeout=40) as response:
                if not response.headers.get_content_type().startswith("audio/"):
                    return (model, "not_audio")
                audio = response.read(2_000_001)
            if not 1200 <= len(audio) <= 2_000_000:
                return (model, "invalid_size")
            temp = path.with_suffix(".tmp")
            temp.write_bytes(audio)
            temp.chmod(0o644)
            temp.replace(path)
            return (model, "ready")
        except HTTPError as error:
            status = error.code
            error.close()
            # A 429 failed before synthesis. A 5xx or timeout may have been billed.
            if status != 429 or attempt == 2:
                return (model, str(status))
            time.sleep(3 * (attempt + 1))
        except (URLError, TimeoutError):
            return (model, "transport")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--key-file", type=Path, required=True)
    parser.add_argument("--import", dest="import_ids", action="store_true", help="Read one voice ID per line on stdin")
    parser.add_argument("--generate", action="store_true")
    parser.add_argument("--models", nargs="+", choices=MODELS, default=MODELS)
    parser.add_argument("--s3-free", action="store_true")
    args = parser.parse_args()
    key = args.key_file.read_text(encoding="utf-8").strip()
    lab = VoiceLab(args.state)
    if args.import_ids:
        ids = list(dict.fromkeys(line.strip() for line in sys.stdin if line.strip()))
        if not ids or any(not VOICE_ID.fullmatch(voice_id) for voice_id in ids):
            parser.error("input must contain a list of Fish Audio voice IDs")
        with ThreadPoolExecutor(max_workers=4) as pool:
            result = list(pool.map(lambda voice_id: metadata(key, voice_id), ids))
        imported = [(voice, title or f"Голос {index:02}", available)
                    for index, (voice, title, available) in enumerate(result, start=1)]
        lab.import_voices(imported)
        print(f"Imported {len(imported)}; available {sum(row[2] for row in imported)}", flush=True)
        print("Unavailable positions:", [i for i, row in enumerate(imported, start=1) if not row[2]], flush=True)
    if args.generate:
        voices = lab.entries()
        if not voices:
            parser.error("no candidate voices")
        first = next((voice for voice in voices if voice["available"]), None)
        if not first:
            parser.error("no available voices")
        accepted = []
        for model in args.models:
            state = synthesize(key, lab, first, model, args.s3_free)[1]
            print(f"Probe {model}: {state}", flush=True)
            if state in {"ready", "cached"}:
                accepted.append(model)
        if not accepted:
            return 2
        jobs = [(voice, model) for voice in voices for model in accepted]
        counts = Counter()
        with ThreadPoolExecutor(max_workers=3) as pool:
            for index, result in enumerate(pool.map(lambda pair: synthesize(key, lab, *pair, args.s3_free), jobs), start=1):
                counts[result] += 1
                if index % 12 == 0 or index == len(jobs):
                    print(f"{index}/{len(jobs)} processed", flush=True)
        print(json.dumps({f"{model}: {state}": count for (model, state), count in counts.items()}), flush=True)
        if len(accepted) != len(args.models) or any(state not in {"cached", "ready"} for _, state in counts):
            return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
