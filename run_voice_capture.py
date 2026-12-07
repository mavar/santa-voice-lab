"""Resume trial samples with one LiveKit process per clip."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import subprocess
import sys
import time

from voice_lab import VoiceLab

MODELS = ("drama-3", "s2.1-pro")


def jobs(lab):
    return [(v["number"], model) for v in lab.entries() if v["available"]
            for model in MODELS if not lab.clip(v["number"], model).is_file()]


def run_worker(arguments, *extra):
    try:
        result = subprocess.run(arguments + list(extra), text=True, capture_output=True,
                                timeout=45, start_new_session=True)
    except subprocess.TimeoutExpired:
        return "worker_timeout"
    if result.stdout:
        print(result.stdout.strip().splitlines()[0], flush=True)
    return result.returncode


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, required=True)
    parser.add_argument("--key-file", type=Path, required=True)
    args = parser.parse_args()
    lab = VoiceLab(args.state)
    worker = [sys.executable, "-u", str(Path(__file__).with_name("capture_voice_samples.py")),
              "--state", str(args.state), "--key-file", str(args.key_file)]
    pending = jobs(lab)
    print(f"Missing at start: {len(pending)}", flush=True)
    if not pending:
        return 0
    with ThreadPoolExecutor(max_workers=2) as pool:
        for round_number in range(2):
            pending = jobs(lab)
            if not pending:
                return 0
            failures = 0
            for offset in range(0, len(pending), 2):
                pair = pending[offset:offset+2]
                for result in pool.map(lambda job: run_worker(worker, "--number", str(job[0]), "--model", job[1]), pair):
                    failures += bool(result)
                if (offset+2) % 12 == 0:
                    run_worker(worker, "--reconcile")
                if failures >= 8 and failures * 2 > offset + 2:
                    print("Provider failures exceeded retry threshold.", flush=True)
                    break
            run_worker(worker, "--reconcile")
            print(f"Pass {round_number+1}: {len(jobs(lab))} missing", flush=True)
            if jobs(lab):
                time.sleep(3)
    return 2 if jobs(lab) else 0


if __name__ == "__main__":
    raise SystemExit(main())
