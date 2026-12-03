"""Short Santa lines that can be rendered offline with the live voice."""
import argparse
from pathlib import Path
from threading import Event
import wave

RATE = 44100
LINES = {
    "joy": "Как хорошо! А чего бы тебе хотелось в новом году?",
    "effort": "Вот это дело! А что тебе хочется попробовать в новом году?",
    "wish": "Пусть у тебя всё получится! А с чего ты начнёшь?",
    "goodbye": "Пусть новый год тебя порадует! А мне пора к оленям. До встречи!",
    "prompt": "Я слушаю тебя, дружок.",
}
ROUTING = (
    "В веб-звонке сперва попробуй выбрать готовую реплику. "
    "Если она подходит, твой полный ответ должен состоять из одного кода: "
    "JOY — гость рассказал о том, что его порадовало; "
    "EFFORT — гость рассказал, чему научился или что сделал сам; "
    "WISH — гость поделился планом или желанием; "
    "GOODBYE — пора завершить разговор, подходит тёплое общее пожелание. "
    "Например, на «в этом году я научился печь хлеб» ответь EFFORT. "
    "На прямой вопрос или когда нужен конкретный ответ, пиши обычную реплику. "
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


def build(reference, destination):
    from .phone_voice import load_santa_voice

    voice = load_santa_voice(reference)
    destination.mkdir(parents=True, exist_ok=True)
    for key, text in LINES.items():
        pcm = voice.render(text, Event())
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
    args = parser.parse_args()
    build(args.reference, args.destination)
