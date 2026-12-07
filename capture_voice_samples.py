"""Record the fixed Santa audition through Fish Voice Agents under a bounded trial budget."""
import argparse
import asyncio
import math
import re
from collections import Counter
from datetime import date
import json
from pathlib import Path
import sqlite3
import subprocess
import time
from urllib.parse import urlencode
from urllib.error import HTTPError

from livekit import rtc
from livekit.rtc.data_stream import StreamError
import numpy as np

from app import BROWSER_TEAM_PROFILES, fish_request
from voice_lab import SAMPLE_SCRIPT, VoiceLab

MODELS = ("drama-3", "s2.1-pro")
CAPTURE_SECONDS = {"drama-3": 18.4, "s2.1-pro": 15.0}
SAMPLE_RATE = 24000
# The promotional rate is $0.035/min. Reserve before each attempt and charge conservatively.
BUDGET_SECONDS = 1457


class Audition:
    def __init__(self):
        self.room = rtc.Room()
        self.frames = bytearray()
        self.first_voice = None
        self.last_voice = None
        self.last_voiced_at = 0.0
        self.speaking = False
        self.finished = False
        self.transcript = ""
        self.tasks = set()
        self.room.on("track_subscribed", self.track)
        self.room.on("participant_attributes_changed", self.attributes)
        self.room.register_text_stream_handler("lk.transcription", self.text_stream)

    def track(self, track, publication, participant):
        if track.kind == rtc.TrackKind.KIND_AUDIO:
            self.task(self.collect(track))

    def attributes(self, changed, participant):
        state = changed.get("lk.agent.state")
        if state == "speaking":
            self.speaking = True
        if state == "listening" and self.speaking:
            self.finished = True

    def task(self, coroutine):
        task = asyncio.create_task(coroutine)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def text_stream(self, reader, identity):
        self.task(self.read_text(reader))

    async def read_text(self, reader):
        try:
            self.transcript = await reader.read_all()
        except StreamError:
            pass

    async def collect(self, track):
        stream = rtc.AudioStream(track, sample_rate=SAMPLE_RATE, num_channels=1)
        try:
            async for event in stream:
                raw = event.frame.data.tobytes()
                if np.max(np.abs(np.frombuffer(raw, dtype=np.int16).astype(np.int32)), initial=0) > 390:
                    if self.first_voice is None:
                        self.first_voice = len(self.frames)
                    self.last_voice = len(self.frames) + len(raw)
                    self.last_voiced_at = time.monotonic()
                self.frames.extend(raw)
        finally:
            await stream.aclose()

    def full_text(self):
        return bool(re.search(r"[её]лки", self.transcript.lower()))

    async def record(self, session, seconds):
        try:
            await asyncio.wait_for(self.room.connect(session["livekit_url"], session["token"]), 12)
            deadline = time.monotonic() + seconds
            stamp = int(time.time() * 1000)
            try:
                await asyncio.wait_for(self.room.local_participant.publish_data(
                    json.dumps({"type": "client.audio_ready", "at": stamp}).encode(),
                    reliable=True, topic="client-event",
                ), 2)
            except (TimeoutError, RuntimeError):
                pass
            while time.monotonic() < deadline:
                enough_silence = self.last_voice is not None and time.monotonic() - self.last_voiced_at >= 0.62
                if enough_silence and self.finished and self.full_text():
                    break
                await asyncio.sleep(.075)
        finally:
            try:
                await asyncio.wait_for(self.room.disconnect(), 1)
            except (TimeoutError, RuntimeError):
                pass
            for task in tuple(self.tasks):
                task.cancel()
            await asyncio.gather(*self.tasks, return_exceptions=True)
        if self.first_voice is None or self.last_voice is None:
            return b"", "no_audio"
        if not self.finished or not self.full_text():
            return b"", f"incomplete:{int(self.finished)}:{int(self.full_text())}"
        pcm = self.frames[max(0, self.first_voice - 4800):self.last_voice + 7200]
        if len(pcm) < SAMPLE_RATE * 2 * 4:
            return b"", "too_short"
        return bytes(pcm), "ready"


def reserve(lab, seconds):
    with sqlite3.connect(lab.audio.parent / "trial-auditions.sqlite", timeout=5) as db:
        db.execute("CREATE TABLE IF NOT EXISTS attempts (id INTEGER PRIMARY KEY)")
        db.execute("BEGIN IMMEDIATE")
        columns = {row[1] for row in db.execute("PRAGMA table_info(attempts)")}
        if "seconds" not in columns:
            db.execute("ALTER TABLE attempts ADD COLUMN seconds INTEGER NOT NULL DEFAULT 15")
        if "session" not in columns:
            db.execute("ALTER TABLE attempts ADD COLUMN session TEXT")
        used = db.execute("SELECT COALESCE(SUM(seconds),0) FROM attempts").fetchone()[0]
        if used + seconds > BUDGET_SECONDS:
            return None
        return db.execute("INSERT INTO attempts(seconds) VALUES(?)", (seconds,)).lastrowid


def tag(lab, attempt, session_id):
    with sqlite3.connect(lab.audio.parent / "trial-auditions.sqlite", timeout=5) as db:
        db.execute("UPDATE attempts SET session=? WHERE id=?", (session_id, attempt))


def settle(lab, attempt, seconds):
    with sqlite3.connect(lab.audio.parent / "trial-auditions.sqlite", timeout=5) as db:
        db.execute("UPDATE attempts SET seconds=? WHERE id=?", (seconds, attempt))


def accounted_seconds(result, fallback):
    seconds = (result or {}).get("duration_seconds")
    if type(seconds) is int and seconds >= 0:
        return seconds
    if (result or {}).get("status") in {"failed", "completed"} and not result.get("started_at"):
        return 0
    return fallback


async def generate(key, lab, voice, model):
    path = lab.clip(voice["number"], model)
    if path.is_file():
        return "cached"
    window = CAPTURE_SECONDS[model]
    allowance = math.ceil(window) + 3
    attempt = reserve(lab, allowance)
    if attempt is None:
        return "budget_reached"
    started = time.monotonic()
    try:
        session = await asyncio.to_thread(fish_request, key, "/v1/agent/sessions", {
            "agent_id": BROWSER_TEAM_PROFILES[model],
            "end_user_id": "santa-catalog-christmas-v1",
            "record_audio": False,
            "overrides": {
                "voice_id": voice["voice_id"],
                "first_message": SAMPLE_SCRIPT,
                "first_message_start": "agent_first",
                "system_prompt": "Произнеси только фиксированное приветствие. Жди в тишине.",
            },
        })
    except HTTPError as error:
        status = error.code
        error.close()
        return f"http_{status}"
    except (OSError, ValueError):
        return "session_error"

    session_path = "/v1/agent/sessions/" + session["session_id"]
    tag(lab, attempt, session["session_id"])
    try:
        pcm, status = await Audition().record(session, window)
        if status != "ready":
            return status
    except TimeoutError:
        return "media_timeout"
    except (OSError, RuntimeError):
        return "media_error"
    finally:
        try:
            await asyncio.to_thread(fish_request, key, session_path + "/end", {})
            elapsed = math.ceil(time.monotonic() - started) + 1
        except (OSError, ValueError):
            elapsed = allowance
        try:
            info = await asyncio.to_thread(fish_request, key, session_path)
        except (OSError, ValueError):
            info = None
        settle(lab, attempt, accounted_seconds(info, elapsed))

    temp = path.with_suffix(".tmp.mp3")
    result = await asyncio.to_thread(subprocess.run, [
        "ffmpeg", "-nostdin", "-v", "error", "-f", "s16le", "-ar", str(SAMPLE_RATE), "-ac", "1",
        "-i", "-", "-codec:a", "libmp3lame", "-b:a", "64k", "-y", str(temp),
    ], input=pcm, capture_output=True, timeout=8)
    if result.returncode:
        return "encode_error"
    temp.chmod(0o644)
    temp.replace(path)
    return "ready"


def reconcile(lab, key):
    """Replace temporary holds with final usage from tagged Fish sessions."""
    cursor = None
    with sqlite3.connect(lab.audio.parent / "trial-auditions.sqlite", timeout=5) as db:
        while True:
            query = {"end_user_id": "santa-catalog-christmas-v1", "page_size": 100}
            if cursor:
                query["cursor"] = cursor
            page = fish_request(key, "/v1/agent/sessions?" + urlencode(query))
            updated = []
            for item in page["sessions"]:
                seconds = accounted_seconds(item, None)
                if seconds is not None and item["status"] in {"completed", "failed"}:
                    updated.append((seconds, item["session_id"]))
            db.executemany("UPDATE attempts SET seconds=? WHERE session=?", updated)
            cursor = page.get("next_cursor")
            if not cursor or not page.get("has_more"):
                break


async def run(args):
    lab = VoiceLab(args.state)
    key = args.key_file.read_text(encoding="utf-8").strip()
    if args.reconcile:
        await asyncio.to_thread(reconcile, lab, key)
        return 0
    models = (args.model,) if args.model else MODELS
    voices = [v for v in lab.entries() if v["available"] and (args.number is None or v["number"] == args.number)]
    if not voices:
        raise SystemExit("No usable catalog entries")
    for model in models:
        config = await asyncio.to_thread(fish_request, key, f"/v1/agent/agents/{BROWSER_TEAM_PROFILES[model]}/config")
        if config["voice"]["tts_model"] != model:
            raise SystemExit("Unexpected speech engine for " + model)
    jobs = [(voice, model) for voice in voices for model in models if not lab.clip(voice["number"], model).is_file()]
    counts = Counter()
    failed = 0
    consecutive_failed = 0
    for start in range(0, len(jobs), 2):
        chunk = jobs[start:start+2]
        results = await asyncio.gather(*(generate(key, lab, voice, model) for voice, model in chunk))
        for (voice, model), state in zip(chunk, results):
            counts[model, state] += 1
            if args.number is not None or state not in {"ready", "cached"}:
                print(f"{voice['number']} {model}: {state}", flush=True)
            if state in {"ready", "cached"}:
                consecutive_failed = 0
            else:
                failed += 1
                consecutive_failed += 1
        if (start + 2) % 12 == 0:
            print(f"{start+2}/{len(jobs)} processed", flush=True)
        if consecutive_failed >= 4 or any(state in {"http_402", "budget_reached"} for state in results):
            break
    print(json.dumps({f"{model}: {state}": count for (model, state), count in counts.items()}), flush=True)
    return 0 if not failed else 2


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--key-file", type=Path, required=True)
    parser.add_argument("--number", type=int, help="Record a single voice in both engines for the quality check")
    parser.add_argument("--model", choices=MODELS)
    parser.add_argument("--reconcile", action="store_true")
    args = parser.parse_args()
    if date.today() >= date(2027, 1, 1):
        parser.error("the promotional per-minute rate has expired; recheck the budget before running")
    raise SystemExit(asyncio.run(run(args)))
