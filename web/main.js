import { AgentSession } from "@fishaudio/agent-client";

const byId = id => document.getElementById(id);
const ui = Object.fromEntries(["status", "start", "stop", "interrupt", "elapsed", "level",
  "devices", "microphone", "speaker", "voice", "prompt", "confirmed", "transcript", "metric"]
  .map(id => [id, byId(id)]));
const modes = { listening: "Слушает", thinking: "Думает", speaking: "Говорит" };
let ready = false;
let active;

function controls() {
  ui.start.disabled = Boolean(active) || !ready || !ui.confirmed.checked;
  ui.stop.disabled = !active;
  ui.interrupt.disabled = !active?.session;
  ui.devices.disabled = Boolean(active);
}

async function listDevices(requestPermission = false) {
  if (requestPermission) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach(track => track.stop());
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  for (const [select, kind] of [[ui.microphone, "audioinput"], [ui.speaker, "audiooutput"]]) {
    const previous = select.value;
    select.replaceChildren(new Option("По умолчанию", ""));
    devices.filter(item => item.kind === kind && item.deviceId && item.deviceId !== "default")
      .forEach((item, index) => select.add(new Option(item.label || "Устройство " + (index + 1), item.deviceId)));
    if (Array.from(select.options).some(option => option.value === previous)) select.value = previous;
  }
}

function finish(call, label) {
  if (active !== call) return;
  active = undefined;
  call.abort.abort();
  clearInterval(call.timer);
  ui.level.value = 0;
  ui.status.textContent = label;
  controls();
}

async function hangUp() {
  const call = active;
  if (!call) return;
  finish(call, "Звонок завершён");
  try { await call.session?.end(); } catch { ui.status.textContent = "Соединение прервано"; }
}

function showLine(call, role, segmentId, text) {
  const key = role + ":" + segmentId;
  let row = call.lines.get(key);
  if (!row) {
    row = document.createElement("div");
    call.lines.set(key, row);
    ui.transcript.append(row);
  }
  row.textContent = role + ": " + text;
}

async function start() {
  if (active || !ready || !ui.confirmed.checked) return;
  const call = { abort: new AbortController(), lines: new Map(), turn: 0 };
  active = call;
  controls();
  ui.elapsed.textContent = "00:00";
  ui.transcript.replaceChildren();
  ui.metric.textContent = "Финальная расшифровка → начало реплики в интерфейсе: —";
  ui.status.textContent = "Подключение…";
  try {
    const response = await fetch("/session", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: call.abort.signal,
      body: JSON.stringify({ voice: ui.voice.value.trim(), prompt: ui.prompt.value, confirmed: true }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    if (active !== call) return;
    const session = await AgentSession.start({
      sessionToken: body,
      audio: { inputDeviceId: ui.microphone.value || undefined, outputDeviceId: ui.speaker.value || undefined },
      callbacks: {
        onModeChange: mode => { if (active === call) ui.status.textContent = modes[mode] ?? mode; },
        onDisconnect: ({ reason }) => finish(call, "Звонок завершён: " + reason),
        onError: ({ code }) => { if (active === call) ui.status.textContent = "Ошибка SDK: " + code; },
        onUserTranscript: ({ segmentId, text, final }) => {
          if (active !== call) return;
          showLine(call, "Вы", segmentId, text);
          if (final && call.lastFinal !== segmentId) {
            call.lastFinal = segmentId;
            call.pending = { turn: ++call.turn, time: performance.now(), previous: call.agentSegment };
          }
        },
        onAgentResponseDelta: ({ segmentId, text }) => {
          if (active !== call) return;
          call.agentSegment = segmentId;
          showLine(call, "Дед Мороз", segmentId, text);
          if (call.pending && text.trim() && segmentId !== call.pending.previous) {
            const ms = Math.round(performance.now() - call.pending.time);
            ui.metric.textContent = "Ход " + call.pending.turn + " · финальная расшифровка → начало реплики в интерфейсе: " + ms + " мс";
            call.pending = null;
          }
        },
        onAgentResponse: ({ segmentId, text }) => {
          if (active === call) showLine(call, "Дед Мороз", segmentId, text);
        },
      },
    });
    if (active !== call) { await session.end(); return; }
    call.session = session;
    ui.status.textContent = modes[session.mode] || "Соединено";
    controls();
    const connectedAt = performance.now();
    call.timer = setInterval(() => {
      const seconds = Math.floor((performance.now() - connectedAt) / 1000);
      ui.elapsed.textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
      ui.level.value = session.getInputVolume();
      if (seconds >= 300) void hangUp();
    }, 100);
  } catch (error) {
    finish(call, error.code ? "Ошибка SDK: " + error.code : error.message);
  }
}

ui.start.onclick = start;
ui.stop.onclick = hangUp;
ui.interrupt.onclick = () => {
  Promise.resolve().then(() => active?.session?.interrupt()).catch(() => {
    ui.status.textContent = "Команда перебивания не доставлена";
  });
};
ui.confirmed.onchange = controls;
ui.devices.onclick = () => listDevices(true).catch(() => { ui.status.textContent = "Микрофон недоступен"; });
window.addEventListener("pagehide", () => { void hangUp(); });
fetch("/status").then(response => response.json()).then(status => {
  ready = status.key_ready;
  ui.status.textContent = ready ? "Готово к подключению" : "Для собственного клиента нужен новый API-ключ. Черновик доступен в Builder.";
  controls();
  return listDevices();
}).catch(() => { ui.status.textContent = "Проверьте доступность локального сервера и микрофона"; });
