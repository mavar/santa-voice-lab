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
from .phone_voice import load_santa_voice
from .phone_web import load_recordings
from .phone_reactions import load_reactions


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
        self.interrupt = Event()
        self.open_mic = tk.BooleanVar(value=False)
        self.closing = False
        self.opener_number = 0
        self.state = tk.StringVar(value="Готов к звонку")
        self.offline = tk.BooleanVar(value=False)
        self.minutes = tk.StringVar(value="5")
        self.timing = tk.StringVar()

        window.title("Звонок Деду Морозу")
        window.minsize(460, 430)
        frame = ttk.Frame(window, padding=22)
        frame.pack(fill="both", expand=True)
        ttk.Label(frame, text="Звонок Деду Морозу", font=("Segoe UI", 21, "bold")).pack(anchor="w")
        ttk.Label(frame, text="Надень наушники, чтобы Дед Мороз не слышал свой голос.",
                  wraplength=365).pack(anchor="w", pady=(6, 12))
        ttk.Label(frame, textvariable=self.state, font=("Segoe UI", 14)).pack(anchor="w", pady=(0, 10))
        self.input_picker, self.input_devices = self.device_picker(frame, "Микрофон", "input")
        self.output_picker, self.output_devices = self.device_picker(frame, "Куда выводить звук", "output")
        ttk.Label(frame, text="Длительность, минуты").pack(anchor="w")
        self.duration = ttk.Combobox(frame, values=("5", "10"), textvariable=self.minutes, state="readonly")
        self.duration.pack(fill="x", pady=(2, 8))
        self.start = ttk.Button(frame, text="Снять трубку", command=self.start_call)
        self.start.pack(fill="x", pady=3)
        self.stop = ttk.Button(frame, text="Положить трубку", command=self.end_call, state="disabled")
        self.stop.pack(fill="x", pady=3)
        self.interrupt_button = ttk.Button(frame, text="Перебить", command=self.interrupt.set, state="disabled")
        self.interrupt_button.pack(fill="x", pady=3)
        self.overlap = ttk.Checkbutton(frame, text="Перебивать голосом (только с наушниками)",
                                       variable=self.open_mic)
        self.overlap.pack(anchor="w", pady=(8, 0))
        self.reserve = ttk.Checkbutton(frame, text="Проверить режим без интернета", variable=self.offline)
        self.reserve.pack(anchor="w", pady=(8, 0))
        ttk.Label(frame, textvariable=self.timing, wraplength=410).pack(anchor="w", pady=(8, 0))
        window.protocol("WM_DELETE_WINDOW", self.close)
        window.after(50, self.poll)

    @staticmethod
    def device_picker(frame, label, kind):
        ttk.Label(frame, text=label).pack(anchor="w")
        devices = [(None, "Как в Windows")]
        hosts = sd.query_hostapis()
        for index, device in enumerate(sd.query_devices()):
            if device["max_" + kind + "_channels"]:
                host = hosts[device["hostapi"]]["name"]
                devices.append((index, f"{device['name']} · {host}"))
        picker = ttk.Combobox(frame, values=[name for _, name in devices], state="readonly")
        picker.current(0)
        picker.pack(fill="x", pady=(2, 8))
        return picker, devices

    def start_call(self):
        if self.stopped is not None:
            return
        self.stopped = Event()
        self.interrupt.clear()
        opener = OPENERS[self.opener_number % len(OPENERS)]
        self.opener_number += 1
        self.state.set("Соединяемся…")
        self.timing.set("")
        self.start.configure(state="disabled")
        self.reserve.configure(state="disabled")
        self.stop.configure(state="normal")
        self.overlap.configure(state="disabled")
        self.interrupt_button.configure(state="normal")
        input_device = self.input_devices[self.input_picker.current()][0]
        output_device = self.output_devices[self.output_picker.current()][0]
        for picker in (self.input_picker, self.output_picker, self.duration):
            picker.configure(state="disabled")
        Thread(target=self.worker, args=(self.stopped, opener, self.offline.get(),
                                         input_device, output_device, self.open_mic.get(),
                                         int(self.minutes.get()) * 60), daemon=True).start()

    def worker(self, stopped, opener, offline, input_device, output_device, open_mic, story_seconds):
        try:
            voice = None
            if not offline:
                self.queue.put(("status", "Загружаем голос №082…"))
                voice = load_santa_voice(DATA / "phone-082.wav")
            if stopped.is_set():
                self.queue.put(("done", "Готов к звонку"))
                return
            asyncio.run(call(stopped, lambda text: self.queue.put(("status", text)),
                             reserve_audio(), input_device, output_device, opener=opener,
                             offline=offline, interrupt=self.interrupt, open_mic=open_mic, santa_voice=voice,
                             recordings=load_recordings() if voice else None, story_seconds=story_seconds,
                             metrics=lambda event: self.queue.put(("timing", event)),
                             reactions=load_reactions(DATA / "phone-reactions-checked") if voice else None))
        except (OSError, ValueError, RuntimeError, ImportError, sd.PortAudioError) as error:
            logging.warning("Audio pilot failure: %s", type(error).__name__)
            self.queue.put(("done", "Не удалось запустить звук или голос №082. Проверь устройства и файлы голоса."))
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
                    self.overlap.configure(state="normal")
                    self.interrupt_button.configure(state="disabled")
                    for picker in (self.input_picker, self.output_picker, self.duration):
                        picker.configure(state="readonly")
                    self.state.set(text)
                elif kind == "timing" and self.stopped and not self.stopped.is_set():
                    if text["stage"] == "text":
                        self.timing.set("Готовится ответ…")
                    elif text["stage"] == "audio":
                        self.timing.set(f"До начала ответа: {text['total']:.1f} с".replace(".", ","))
                elif self.stopped and not self.stopped.is_set():
                    self.state.set(text)
        except Empty:
            self.window.after(50, self.poll)


if __name__ == "__main__":
    logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(message)s")
    window = tk.Tk()
    Pilot(window)
    window.mainloop()
