"""Local-only backend for the official Fish Agents browser SDK."""
import argparse
import getpass
import json
import os
import re
import threading
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
AGENT_ID = "945e0c09c017499aaa1c9c467352a02d"
API = "https://api.fish.audio"
MESSAGES = {
    400: "Fish Audio отклонил параметры.",
    401: "Fish Audio отклонил ключ.",
    402: "Fish Audio сообщает о недостаточном балансе.",
    403: "У ключа нет доступа к агенту или настройкам этой сессии.",
    404: "Агент или ресурс недоступен этому ключу.",
    409: "Нужна опубликованная версия агента. Публичный доступ для неё не требуется.",
    422: "Fish Audio отклонил настройки. Проверьте допустимость переопределений.",
    429: "Лимит Fish Audio. Дождитесь окончания других звонков и повторите вручную.",
}


def session_payload(options):
    if not isinstance(options, dict) or options.get("confirmed") is not True:
        raise ValueError("Подтвердите проверку баланса и согласие на пробный звонок.")
    voice = options.get("voice", "")
    prompt = options.get("prompt", "")
    if not isinstance(voice, str) or not re.fullmatch(r"[a-f0-9]{32}|", voice):
        raise ValueError("Введите 32 символа ID голоса или оставьте поле пустым.")
    if not isinstance(prompt, str) or len(prompt) > 16000:
        raise ValueError("Промпт должен занимать не более 16 000 символов.")
    overrides = {}
    if voice:
        overrides["voice_id"] = voice
    if prompt.strip():
        overrides["system_prompt"] = prompt.strip()
    payload = {"agent_id": AGENT_ID, "record_audio": False}
    if overrides:
        payload["overrides"] = overrides
    return payload


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Handler(BaseHTTPRequestHandler):
    def reply(self, status, content, mime="application/json; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        try:
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def json_reply(self, status, value):
        self.reply(status, json.dumps(value, ensure_ascii=False).encode())

    def same_host(self):
        return self.headers.get("Host") == self.server.host_header

    def do_GET(self):
        if not self.same_host():
            self.json_reply(403, {"error": "Локальный адрес недоступен."})
            return
        if self.path == "/status":
            self.json_reply(200, {"key_ready": bool(self.server.fish_key)})
            return
        assets = {"/": ("index.html", "text/html"), "/client.js": ("client.js", "text/javascript")}
        if self.path not in assets:
            self.json_reply(404, {"error": "Страница не найдена."})
            return
        name, mime = assets[self.path]
        try:
            content = (ROOT / "web" / name).read_bytes()
        except FileNotFoundError:
            self.json_reply(503, {"error": "Соберите клиент: npm ci, затем npm run build."})
            return
        self.reply(200, content, mime + "; charset=utf-8")

    def do_POST(self):
        valid_origin = self.headers.get("Origin") == self.server.url
        if self.path != "/session" or not self.same_host() or not valid_origin:
            self.json_reply(403, {"error": "Сессия доступна только из локального клиента."})
            return
        if not self.server.fish_key:
            self.json_reply(401, {"error": "Подключите новый ключ через Start-Santa-Lab.cmd --prompt-key."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 128000 or self.headers.get_content_type() != "application/json":
                raise ValueError("Некорректный запрос запуска.")
            payload = session_payload(json.loads(self.rfile.read(length)))
        except (ValueError, UnicodeError) as error:
            message = str(error) if type(error) is ValueError else "Некорректный запрос запуска."
            self.json_reply(400, {"error": message})
            return
        if not self.server.creation_lock.acquire(blocking=False):
            self.json_reply(429, {"error": "Уже создаётся одна сессия."})
            return
        request = urllib.request.Request(
            API + "/v1/agent/sessions", data=json.dumps(payload).encode(),
            headers={"Authorization": "Bearer " + self.server.fish_key, "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.build_opener(NoRedirect()).open(request, timeout=12) as result:
                self.reply(200, result.read())
        except urllib.error.HTTPError as error:
            self.json_reply(error.code, {"error": MESSAGES.get(error.code, f"Ошибка Fish Audio HTTP {error.code}.")})
            error.close()
        except (urllib.error.URLError, OSError):
            self.json_reply(502, {"error": "Fish Audio не ответил. Повторите вручную."})
        finally:
            self.server.creation_lock.release()

    def log_message(self, *_):
        return


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prompt-key", action="store_true", help="Read the key without echo or storage.")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    key = getpass.getpass("Fish Audio API key: ").strip() if args.prompt_key else os.getenv("FISH_API_KEY", "").strip()
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        server.host_header = "127.0.0.1:" + str(server.server_port)
        server.url = "http://" + server.host_header
        server.fish_key = key
        server.creation_lock = threading.Lock()
        print(server.url, flush=True)
        if not args.no_browser:
            webbrowser.open(server.url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
