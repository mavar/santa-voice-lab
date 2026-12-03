"""Local speech synthesis using the approved Santa recording as a reference."""
from functools import lru_cache
import os
from pathlib import Path
import sys
import time
import wave
from threading import Lock

import numpy as np


class SantaVoice:
    def __init__(self, path):
        import sentencepiece as spm

        root = Path(os.environ["LOCALAPPDATA"]) / "SantaVoiceLab"
        sys.path.insert(0, str(root / "moss-runtime"))
        from ort_cpu_runtime import OrtCpuRuntime

        provider = os.environ.get("SANTA_TTS_PROVIDER", "cpu")
        self.runtime = OrtCpuRuntime(root / "models", thread_count=3, max_new_frames=170,
                                     execution_provider=provider)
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

    def render(self, text, cancelled, emit=None, measure=None):
        class VoiceCancelled(Exception):
            pass

        def check_cancelled(*args):
            if cancelled.is_set():
                raise VoiceCancelled

        def mark(stage, start):
            if measure:
                measure(stage, time.monotonic() - start)

        def convert(audio, ending=False):
            if not len(audio) or not np.isfinite(audio).all():
                raise RuntimeError("Invalid Santa audio")
            clip = self.resample(audio, 48000, 44100)
            if ending and not text.rstrip().endswith("?"):
                count = min(44100 * 3 // 5, len(clip) // 2)
                if count:
                    progress = np.linspace(0, 1, round(count * 1.09))
                    positions = (count - 1) * (progress + .09 * progress * (1 - progress))
                    clip = np.concatenate((clip[:-count], np.interp(positions, np.arange(count), clip[-count:])
                                          * (1 - .13 * progress)))
            return np.rint(np.clip(clip, -.88, .88) * 32767).astype("<i2").tobytes()

        try:
            requested = time.monotonic()
            with self.lock:
                mark("tts_lock", requested)
                check_cancelled()
                began = time.monotonic()
                request = self.runtime.build_voice_clone_request_rows(self.reference, self.tokenizer.encode(text))
                first_frame = True

                def track_frame(*args):
                    nonlocal first_frame
                    check_cancelled()
                    if first_frame:
                        first_frame = False
                        mark("tts_first_frame", began)

                if emit is None:
                    frames = self.runtime.generate_audio_frames(request, on_frame=track_frame)
                    if not frames:
                        raise RuntimeError("Empty Santa audio")
                    channels, count = self.runtime.decode_full_audio(frames)
                    check_cancelled()
                    return convert(np.mean(np.stack(channels), axis=0)[:count], ending=True)

                decoder = self.runtime.codec_streaming_session
                decoder.reset()
                pending = []
                retained = np.empty(0, dtype=np.float32)
                holding = True

                def decode_batch():
                    nonlocal retained, holding
                    check_cancelled()
                    if not pending:
                        return
                    decoded = decoder.run_frames(pending)
                    pending.clear()
                    if decoded is None:
                        return
                    channels, count = decoded
                    if count:
                        retained = np.concatenate((retained, channels[0, :, :count].mean(axis=0)))
                    # Keep a lead to avoid audio gaps and retain the closing syllables for the final contour.
                    minimum = 48000 * (2 if holding else .64)
                    if len(retained) >= minimum:
                        hold = 48000 * 3 // 5
                        emit(convert(retained[:-hold]))
                        retained = retained[-hold:]
                        holding = False

                def on_frame(_frames, _step, frame):
                    track_frame()
                    pending.append(list(frame))
                    if len(pending) >= 8:
                        decode_batch()

                try:
                    frames = self.runtime.generate_audio_frames(request, on_frame=on_frame)
                    if not frames:
                        raise RuntimeError("Empty Santa audio")
                    decode_batch()
                    check_cancelled()
                    if len(retained):
                        emit(convert(retained, ending=True))
                finally:
                    decoder.reset()
        except VoiceCancelled:
            pass
        return b""


@lru_cache(maxsize=1)
def load_santa_voice(reference):
    return SantaVoice(reference)
