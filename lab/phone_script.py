"""Short Santa lines that can be rendered offline with the live voice."""
import argparse
from pathlib import Path
from threading import Event
import wave
from .phone_story import CUES, GOODBYE, GREETING

RATE = 44100
LINES = {
    "joy": "Как хорошо! А чего бы тебе хотелось в новом году?",
    "effort": "Вот это дело! А что тебе хочется попробовать в новом году?",
    "wish": "Пусть у тебя всё получится! А с чего ты начнёшь?",
    "goodbye": "Пусть новый год тебя порадует! А мне пора к оленям. До встречи!",
    "prompt": "Я слушаю тебя, дружок.",
}
STORY_LINES = {**LINES, "greeting": GREETING, "goodbye": GOODBYE, **CUES}
ROUTING = (
    "В веб-звонке сперва попробуй выбрать готовую реплику. "
    "Если она подходит, твой полный ответ должен состоять из одного кода: "
    "JOY — гость рассказал о том, что его порадовало; "
    "EFFORT — гость рассказал, чему научился или что сделал сам; "
    "WISH — гость поделился планом или желанием; "
    "GOODBYE — пора завершить разговор, подходит тёплое общее пожелание. "
    "Например, на «в этом году я научился печь хлеб» ответь EFFORT. "
    "При знакомстве (имя, прозвище, уточнение имени, рассказ о городе), в игре и на прямой вопрос "
    "пиши обычную реплику. Используй коды JOY, EFFORT, WISH только когда эти темы действительно обсуждаются. "
    "Не выбирай один и тот же код дважды подряд и не смешивай код с текстом. "
    "Что именно услышит гость: "
    + " ".join(f"{key.upper()}: «{text}»" for key, text in LINES.items() if key != "prompt")
)


def reply_key(text):
    marker = text.strip().strip('`"«».!').strip().casefold()
    for key, line in LINES.items():
        if key != "prompt" and marker in (key, line.casefold().rstrip(".!")):
            return key
    return None


def trim_cue(pcm):
    """Keep the first complete spoken reaction when the model repeats it."""
    import numpy as np

    size = RATE // 20
    data = np.frombuffer(pcm, dtype="<i2").astype(np.float32)
    silence = 0
    voiced = False
    for offset in range(0, len(data), size):
        if np.sqrt(np.mean(data[offset:offset + size] ** 2)) >= 60:
            voiced, silence = True, 0
        elif voiced:
            silence += 1
            if silence == 4 and offset >= RATE * .6:
                return pcm[:2 * (offset + size)]
    return pcm


def build(reference, destination, selected=None):
    from .phone_voice import load_santa_voice

    voice = load_santa_voice(reference)
    destination.mkdir(parents=True, exist_ok=True)
    for key, text in STORY_LINES.items():
        if selected is not None and key != selected:
            continue
        pcm = voice.render(text, Event())
        if key in CUES:
            pcm = trim_cue(pcm)
        if not pcm:
            raise RuntimeError(f"No audio for {key}")
        temporary = destination / f"{key}.tmp"
        with wave.open(str(temporary), "wb") as output:
            output.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
            output.writeframes(pcm)
        temporary.replace(destination / f"{key}.wav")
        print(f"{key}: {len(pcm) / (RATE * 2):.2f}s", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--only", choices=STORY_LINES)
    args = parser.parse_args()
    build(args.reference, args.destination, args.only)
