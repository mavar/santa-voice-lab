"""Short, neutral waiting lines for the Windows phone."""
from pathlib import Path
from itertools import groupby
from threading import Event
import wave

import numpy as np

from .phone_call import RATE

LINES = (
    "Дай-ка подумать.",
    "Сейчас соображу.",
    "Дай-ка вспомнить.",
    "Сейчас отвечу.",
    "Секундочку, я думаю.",
    "Дай мне секундочку.",
    "Сейчас, погоди чуточку.",
    "Погоди, я соберусь с мыслями.",
    "Погоди одну секунду.",
    "Дай мне немного подумать.",
    "Сейчас, подбираю слова.",
    "Я на связи, сейчас отвечу.",
    "Я услышал, дай подумать.",
    "Сейчас, вспоминаю.",
    "Дай-ка я прикину.",
    "Сейчас подумаю, как сказать.",
    "Одну секундочку.",
    "Постой, дай мне подумать.",
    "Дай вспомнить как следует.",
    "Сейчас, я тут.",
)


def load_reactions(directory):
    reactions = []
    for index, _ in enumerate(LINES, 1):
        path = directory / f"{index:02}.wav"
        if not path.is_file():
            continue
        with wave.open(str(path), "rb") as source:
            if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (RATE, 1, 2):
                raise ValueError(f"Unexpected audio format: {path.name}")
            reactions.append(source.readframes(source.getnframes()))
    return reactions


def tighten_pauses(pcm):
    """Shorten unusually long internal silences, keeping the spoken samples."""
    data = np.frombuffer(pcm, dtype="<i2")
    block = RATE // 20
    quiet = [np.sqrt(np.mean(data[i:i + block].astype(np.float32) ** 2)) < 115
             for i in range(0, len(data), block)]
    parts = []
    cursor = 0
    position = 0
    for silent, run in groupby(quiet):
        length = sum(1 for _ in run)
        end = position + length
        if silent and length >= 7 and position and end < len(quiet):
            left = (position + 2) * block
            right = (end - 1) * block
            fade = RATE // 200
            mix = np.linspace(0, 1, fade)
            seam = data[left - fade:left] * (1 - mix) + data[right:right + fade] * mix
            parts.extend((data[cursor:left - fade], np.rint(seam).astype("<i2")))
            cursor = right + fade
        position = end
    parts.append(data[cursor:])
    return np.concatenate(parts).tobytes()


def build(reference, directory):
    from .phone_voice import load_santa_voice

    voice = load_santa_voice(reference)
    directory.mkdir(parents=True, exist_ok=True)
    for index, line in enumerate(LINES, 1):
        target = directory / f"{index:02}.wav"
        if target.is_file():
            continue
        pcm = tighten_pauses(voice.render(line, Event(), shape_ending=False))
        if not RATE * 2 * .45 <= len(pcm) <= RATE * 2 * 4:
            print(f"{index:02}: rejected duration {len(pcm) / (RATE * 2):.2f}s", flush=True)
            continue
        temporary = target.with_suffix(".tmp")
        with wave.open(str(temporary), "wb") as file:
            file.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            file.writeframes(pcm)
        temporary.replace(target)
        print(f"{index:02}: {len(pcm) / (RATE * 2):.2f}s", flush=True)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    build(args.reference, args.directory)
