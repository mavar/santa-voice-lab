"""Benchmark a paced PCM stream. The clock starts at the first input frame."""
import argparse
import json
import subprocess
import threading
import time
import wave

from .audio import filters
from .catalog import CONFIG, DATA, db, unpack

def measure(path, chain):
    with wave.open(str(path), "rb") as source:
        rate = source.getframerate()
        packets = []
        while packet := source.readframes(rate // 50):
            packets.append(packet)
    process = subprocess.Popen(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "s16le", "-ar", str(rate),
         "-ac", "1", "-i", "pipe:0", "-af", chain, "-flush_packets", "1",
         "-f", "s16le", "pipe:1"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, bufsize=0)
    first = []
    size = 0
    start = time.perf_counter()
    def read():
        nonlocal size
        while packet := process.stdout.read(4096):
            if not first:
                first.append(time.perf_counter())
            size += len(packet)
    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    try:
        for index, packet in enumerate(packets):
            time.sleep(max(0, start + index * 0.02 - time.perf_counter()))
            process.stdin.write(packet)
        process.stdin.close()
        process.wait(timeout=8)
        reader.join(timeout=2)
        if process.returncode or not first:
            raise RuntimeError("Потоковый фильтр не вернул PCM")
        return {"first_output_ms": round((first[0] - start) * 1000),
                "input_ms": round(sum(map(len, packets)) * 500 / rate),
                "output_ms": round(size * 500 / rate),
                "wall_ms": round((time.perf_counter()-start)*1000)}
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("sample", type=int)
    args = parser.parse_args()
    with db() as connection:
        sample = unpack(connection.execute("SELECT * FROM sample WHERE id=?", (args.sample,)).fetchone())
    path = DATA / sample["audio"]
    result = {"sample": args.sample, "baseline": measure(path, "anull"),
              "presets": [measure(path, filters(preset).rstrip(",")) for preset in CONFIG["presets"]]}
    (DATA / "stream-benchmark.json").write_text(json.dumps(result, indent=2), "utf-8")
    print(result)

if __name__ == "__main__":
    main()
