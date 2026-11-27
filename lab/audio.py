import hashlib
import json
import re
import subprocess
import time
import wave
from datetime import datetime
from pathlib import Path

import numpy as np

from .catalog import CONFIG, DATA, ROOT, db, source_path, unpack

def ffmpeg(*args):
    return subprocess.run(
        ["ffmpeg", "-nostdin", "-hide_banner", *map(str, args)],
        capture_output=True, text=True, timeout=45, check=True,
    ).stderr

def inspect(path):
    with wave.open(str(path), "rb") as wav:
        channels, width, rate, frames, *_ = wav.getparams()
        raw = wav.readframes(frames)
    if width != 2 or len(raw) != frames * channels * width or not frames:
        raise ValueError("Некорректный PCM WAV")
    pcm = np.frombuffer(raw, "<i2").astype(float)
    return dict(rate=rate, channels=channels, bits=16, duration=round(frames / rate, 3),
                peak_db=round(20 * np.log10(max(np.max(np.abs(pcm)), 1) / 32768), 2),
                clipped=int(np.sum(np.abs(pcm) >= 32767)),
                quiet_fraction=round(float(np.mean(np.abs(pcm) < 32)), 3))

def filters(settings):
    if not settings:
        return ""
    if settings.get("tone_only"):
        return (f"highpass=f=55,equalizer=f=155:t=q:w=0.8:g={settings['warmth']},"
                f"treble=f=4300:g={settings['brightness']},")
    pitch = 2 ** (settings["pitch"] / 12)
    return (f"rubberband=pitch={pitch}:tempo={settings['tempo']}:formant={settings['formant']},"
            f"highpass=f=65:width_type=q:width=0.707,bass=g={settings['warmth']}:f=180,"
            f"asoftclip=type=tanh:threshold={settings['drive']},"
            "acompressor=threshold=0.16:ratio=1.6:attack=18:release=140,")

def render(source, destination, settings):
    target = CONFIG["loudness_lufs"]
    rule = f"loudnorm=I={target}:TP=-2:LRA=7"
    chain = filters(settings) + rule
    start = time.perf_counter()
    report = ffmpeg("-i", source, "-af", chain + ":print_format=json", "-f", "null", "-")
    measured = json.loads(report[report.rfind("{"):report.rfind("}") + 1])
    keys = {"I":"i", "TP":"tp", "LRA":"lra", "thresh":"thresh"}
    values = ":".join(f"measured_{key}={measured['input_'+value]}" for key, value in keys.items())
    ffmpeg("-loglevel", "error", "-y", "-i", source, "-af",
           f"{chain}:{values}:offset={measured['target_offset']}:linear=true",
           "-ac", 1, "-ar", 48000, "-c:a", "pcm_s16le", destination)
    quality = inspect(destination)
    if quality["clipped"] or quality["duration"] < 0.8 or quality["quiet_fraction"] > 0.75:
        raise ValueError("Образец не прошёл проверку громкости или длительности")
    return {**quality, "processing_ms": round((time.perf_counter() - start) * 1000, 1),
            "target_lufs": target}

def register(source, metadata, settings=None, parent=None, generation=0, status="draft"):
    fingerprint = hashlib.sha256(json.dumps(
        [metadata.get("origin"), hashlib.sha256(source.read_bytes()).hexdigest(),
         parent, settings, CONFIG["loudness_lufs"]], sort_keys=True
    ).encode()).hexdigest()
    with db() as connection:
        cached = connection.execute("SELECT id FROM sample WHERE fingerprint=?", (fingerprint,)).fetchone()
    if cached and (DATA / "audio" / f"{fingerprint}.wav").is_file():
        return cached["id"]
    folder = DATA / "audio"
    folder.mkdir(exist_ok=True)
    from tempfile import NamedTemporaryFile
    with NamedTemporaryFile(dir=folder, suffix=".wav", delete=False) as handle:
        temp = Path(handle.name)
    try:
        quality = render(source, temp, settings)
        temp.replace(folder / f"{fingerprint}.wav")
    finally:
        temp.unlink(missing_ok=True)
    record = {**metadata, "dsp": settings, "audio": f"audio/{fingerprint}.wav",
              "quality": quality, "registered": datetime.now().astimezone().isoformat(timespec="seconds")}
    with db() as connection:
        connection.execute("""
            INSERT OR IGNORE INTO sample (fingerprint,generation,parent,status,metadata)
            VALUES (?,?,?,?,?)
        """, (fingerprint, generation, parent, status, json.dumps(record, ensure_ascii=False)))
        return connection.execute("SELECT id FROM sample WHERE fingerprint=?", (fingerprint,)).fetchone()["id"]

def variants(ids, status="draft"):
    with db() as connection:
        rows = [unpack(row) for i in ids if (row := connection.execute(
            "SELECT * FROM sample WHERE id=?", (i,)).fetchone())]
    created = []
    for row in rows:
        source = source_path(row)
        meta = json.loads(row["metadata"])
        meta = {key: value for key, value in meta.items()
                if key not in {"dsp", "audio", "quality", "registered"}}
        base = row["dsp"]
        presets = CONFIG["presets"]
        if base and base.get("tone_only"):
            presets = [{**base, "warmth": max(0, base["warmth"] + delta)} for delta in (-1, 0.5, 1)]
        elif base:
            presets = [{**base, "pitch": round(max(-5, min(-0.5, base["pitch"] + delta)), 2),
                        "tempo": round(max(0.88, min(1, base["tempo"] + delta * 0.025)), 3)}
                       for delta in (-0.65, 0.35, 0.75)]
        created.extend(register(source, meta, preset, row["id"], row["generation"] + 1, status)
                       for preset in presets)
    return created

def import_legacy():
    result = []
    seen = set()
    for path in sorted((ROOT / "voice_samples").glob("*.wav")):
        try:
            _, model, voice, role = path.stem.split("_", 3)
            if role.startswith("ru_"):
                voice, role = voice + "_ru", role[3:]
            quality = inspect(path)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            duplicate = digest in seen
            seen.add(digest)
            metadata = dict(provider="Yandex", model=model, voice=voice, role=role,
                origin=path.relative_to(ROOT).as_posix(), text="Ну, здравствуй, дружок, с наступающим Новым годом!",
                synth={"sample_rate": quality["rate"], "legacy": True}, cost_rub=None,
                source_quality=quality, duplicate=duplicate, text_verified=False,
                generated=datetime.fromtimestamp(path.stat().st_mtime).astimezone().isoformat(timespec="seconds"))
            result.append(register(path, metadata))
        except (ValueError, OSError, wave.Error, subprocess.SubprocessError) as exc:
            print(f"{path.name}: {type(exc).__name__}")
    return result
