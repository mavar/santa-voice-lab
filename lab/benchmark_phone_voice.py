"""Compare Santa's first PCM and playback continuity with the same voice and seed."""
import argparse
import json
from pathlib import Path
from threading import Event
from time import perf_counter

import numpy as np

from .phone_voice import load_santa_voice

PHRASES = ("Вот это здорово!", "А о чём ты мечтаешь в новом году?")


def benchmark(reference, repeats):
    start = perf_counter()
    voice = load_santa_voice(reference)
    print(json.dumps({"provider": voice.runtime.execution_provider, "load_s": perf_counter() - start}))
    for run in range(repeats):
        for phrase in PHRASES:
            voice.runtime.rng = np.random.default_rng(42)
            chunks = []
            start = perf_counter()
            voice.render(phrase, Event(), lambda pcm: chunks.append((perf_counter() - start, len(pcm) / 88200)))
            full = perf_counter() - start
            if not chunks:
                raise RuntimeError("No audio from Santa voice")
            cursor = gap = 0
            for arrival, duration in chunks:
                if cursor:
                    gap += max(0, arrival - cursor)
                cursor = max(cursor, arrival) + duration
            print(json.dumps({
                "run": run + 1, "words": len(phrase.split()), "first_pcm_s": chunks[0][0],
                "full_s": full, "audio_s": sum(duration for _, duration in chunks), "estimated_gap_s": gap,
            }), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("--repeats", type=int, choices=range(1, 11), default=3)
    args = parser.parse_args()
    benchmark(args.reference, args.repeats)
