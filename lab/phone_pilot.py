"""Local desktop pilot. The two buttons temporarily stand in for the handset switch."""
import asyncio
import logging
from pathlib import Path
from queue import Empty, SimpleQueue
from threading import Event, Thread
import tkinter as tk
from tkinter import ttk
import wave

import sounddevice as sd

from .catalog import DATA
from .phone_call import RATE, OPENERS, call


def reserve_audio():
    path = DATA / "phone-offline.wav"
    if not path.is_file():
        return b""
    with wave.open(str(path), "rb") as wav:
        if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
            raise ValueError("Invalid fallback format")
        return wav.readframes(wav.getnframes())


class Pilot:
    def __init__(self, window):
        self.window = window
        self.queue = SimpleQueue()
        self.stopped = None
        self.closing = False
        self.opener_number = 0
        self.state = tk.StringVar(value="Готов к звонку")
        self.offline = tk.BooleanVar(value=False)

        window.title("Звонок Деду Морозу")
        window.minsize(410, 260)
        frame = ttk.Frame(window, padding=22)
        frame.pack(fill="both", expand=True)
        ttk.Label(frame, text="Звонок Деду Морозу", font=("Segoe UI", 21, "bold")).pack(anchor="w")
        ttk.Label(frame, text="Надень наушники, чтобы Дед Мороз не слышал свой голос.",
                  wraplength=365).pack(anchor="w", pady=(6, 12))
        ttk.Label(frame, textvariable=self.state, font=("Segoe UI", 14)).pack(anchor="w", pady=(0, 10))
        self.start = ttk.Button(frame, text="Снять трубку", command=self.start_call)
        self.start.pack(fill="x", pady=3)
        self.stop = ttk.Button(frame, text="Положить трубку", command=self.end_call, state="disabled")
        self.stop.pack(fill="x", pady=3)
        self.reserve = ttk.Checkbutton(frame, text="Проверить режим без интернета", variable=self.offline)
        self.reserve.pack(anchor="w", pady=(8, 0))
        window.protocol("WM_DELETE_WINDOW", self.close)
        window.after(50, self.poll)

    def start_call(self):
        if self.stopped is not None:
            return
        self.stopped = Event()
        opener = OPENERS[self.opener_number % len(OPENERS)]
        self.opener_number += 1
        self.state.set("Соединяемся…")
        self.start.configure(state="disabled")
        self.reserve.configure(state="disabled")
        self.stop.configure(state="normal")
        Thread(target=self.worker, args=(self.stopped, opener, self.offline.get()), daemon=True).start()

    def worker(self, stopped, opener, offline):
        try:
            asyncio.run(call(stopped, lambda text: self.queue.put(("status", text)),
                             reserve_audio(), opener=opener, offline=offline))
        except (OSError, ValueError, RuntimeError, sd.PortAudioError) as error:
            logging.warning("Audio pilot failure: %s", type(error).__name__)
            self.queue.put(("done", "Проверь микрофон и наушники в настройках звука Windows."))
        else:
            self.queue.put(("done", "Готов к звонку"))

    def end_call(self):
        if self.stopped:
            self.stopped.set()
            self.stop.configure(state="disabled")
            self.state.set("Завершаем звонок…")

    def close(self):
        if self.stopped is None:
            self.window.destroy()
        else:
            self.closing = True
            self.end_call()

    def poll(self):
        try:
            while True:
                kind, text = self.queue.get_nowait()
                if kind == "done":
                    self.stopped = None
                    if self.closing:
                        self.window.destroy()
                        return
                    self.start.configure(state="normal")
                    self.reserve.configure(state="normal")
                    self.stop.configure(state="disabled")
                    self.state.set(text)
                elif self.stopped and not self.stopped.is_set():
                    self.state.set(text)
        except Empty:
            self.window.after(50, self.poll)


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(message)s")
    window = tk.Tk()
    Pilot(window)
    window.mainloop()
