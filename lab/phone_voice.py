"""Local speech synthesis using the approved Santa recording as a reference."""
from functools import lru_cache
import os
from pathlib import Path
import sys
import wave
from threading import Lock

import numpy as np


class SantaVoice:
    def __init__(self, path):
        import sentencepiece as spm

        root = Path(os.environ["LOCALAPPDATA"]) / "SantaVoiceLab"
        sys.path.insert(0, str(root / "moss-runtime"))
        from ort_cpu_runtime import OrtCpuRuntime

        self.runtime = OrtCpuRuntime(root / "models", thread_count=3, max_new_frames=170)
        self.tokenizer = spm.SentencePieceProcessor(
            model_file=str(root / "models" / "MOSS-TTS-Nano-100M-ONNX" / "tokenizer.model")
        )
        self.lock = Lock()
        with wave.open(str(path), "rb") as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (44100, 1, 2)
            self.greeting = wav.readframes(wav.getnframes())
        mono = np.frombuffer(self.greeting, dtype="<i2").astype(np.float32) / 32768
        resampled = self.resample(mono, 44100, 48000).astype(np.float32)
        waveform = np.ascontiguousarray(np.stack((resampled, resampled))[None])
        encoder = self.runtime.sessions["codec_encode"]
        results = encoder.run(None, {
            "waveform": waveform, "input_lengths": np.array([waveform.shape[-1]], dtype=np.int32)
        })
        outputs = dict(zip((item.name for item in encoder.get_outputs()), results, strict=True))
        frames = int(outputs["audio_code_lengths"].reshape(-1)[0])
        self.reference = outputs["audio_codes"][0, :frames].tolist()

    @staticmethod
    def resample(data, source_rate, target_rate):
        positions = np.arange(round(len(data) * target_rate / source_rate)) * source_rate / target_rate
        return np.interp(positions, np.arange(len(data)), data)

    def render(self, text, cancelled):
        class VoiceCancelled(Exception):
            pass

        def check_cancelled(*args):
            if cancelled.is_set():
                raise VoiceCancelled

        try:
            with self.lock:
                check_cancelled()
                request = self.runtime.build_voice_clone_request_rows(self.reference, self.tokenizer.encode(text))
                frames = self.runtime.generate_audio_frames(request, on_frame=check_cancelled)
                check_cancelled()
                if not frames:
                    raise RuntimeError("Empty Santa audio")
                channels, count = self.runtime.decode_full_audio(frames)
                audio = np.mean(np.stack(channels), axis=0)[:count]
            check_cancelled()
        except VoiceCancelled:
            return b""
        if not len(audio) or not np.isfinite(audio).all():
            raise RuntimeError("Invalid Santa audio")
        clip = self.resample(audio, 48000, 44100)
        # Slow and lower the last syllables gradually while keeping questions rising.
        if not text.rstrip().endswith("?"):
            tail_size = min(44100 * 3 // 5, len(clip) // 4)
            if tail_size:
                tail = clip[-tail_size:]
                progress = np.linspace(0, 1, round(tail_size * 1.09))
                positions = (tail_size - 1) * (progress + .09 * progress * (1 - progress))
                ending = np.interp(positions, np.arange(tail_size), tail)
                ending *= 1 - .13 * progress
                clip = np.concatenate((clip[:-tail_size], ending))
        clip *= .88 / max(.88, np.max(np.abs(clip)))
        return np.rint(clip * 32767).astype("<i2").tobytes()


@lru_cache(maxsize=1)
def load_santa_voice(reference):
    return SantaVoice(reference)
