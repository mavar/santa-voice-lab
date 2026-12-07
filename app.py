"""Local FastAPI gateway for the Fish Audio Web SDK."""
import argparse
import getpass
import json
import os
import re
import threading
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

ROOT = Path(__file__).resolve().parent
PORT = 8765
ORIGIN = f"http://127.0.0.1:{PORT}"
API = "https://api.fish.audio"
ID = re.compile(r"[a-f0-9]{32}")
MODELS = ("s3-pro", "drama-3", "s2.1-pro")
BROWSER_TEAM_PROFILES = {
    "s3-pro": "945e0c09c017499aaa1c9c467352a02d",
    "drama-3": "fff98b51acd247ebaf83f96c0b71674b",
    "s2.1-pro": "a5c28ff0036f4208bf98b0ec14106544",
}
MESSAGES = {
    400: "Fish Audio отклонил параметры.",
    401: "Fish Audio отклонил API-ключ.",
    402: "Недостаточно кредита Fish Audio.",
    403: "Нет доступа. Проверьте права ключа и разрешения на смену голоса или промпта.",
    404: "Fish Audio не нашёл указанный ресурс.",
    409: "Для этой модели нужна приватная опубликованная версия агента.",
    422: "Fish Audio не принял настройки сессии.",
    429: "Лимит Fish Audio. Дождитесь окончания другого звонка.",
}


class SessionOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str
    voice: str = Field(default="", max_length=32)
    prompt: str = Field(default="", max_length=16000)
    confirmed: bool = False


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def error_response(status, message=None):
    return JSONResponse({"error": message or MESSAGES.get(status, f"Ошибка Fish Audio HTTP {status}.")},
                        status_code=status, headers={"Cache-Control": "no-store"})


def fish_request(key, path, payload=None):
    headers = {"Authorization": "Bearer " + key} if key else {}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode()
    request = urllib.request.Request(API + path, data=data, headers=headers)
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=12) as result:
        return json.load(result)


def load_profiles():
    profiles = json.loads((ROOT / "fish-profiles.json").read_text(encoding="utf-8-sig"))
    return {model: agent for model, agent in profiles.items() if model in MODELS and ID.fullmatch(agent)}


def create_app(key, profiles):
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1"])
    lock = threading.Lock()
    active_profiles = profiles

    @app.post("/credential")
    async def credential(request: Request):
        nonlocal key, active_profiles
        if request.headers.get("origin") != ORIGIN:
            return error_response(403, "Ключ можно подключить только в локальном интерфейсе.")
        try:
            body = await request.json()
        except (ValueError, UnicodeError):
            return error_response(400, "Введите ключ Fish Audio.")
        raw = body.get("key") if isinstance(body, dict) else None
        if not isinstance(raw, str):
            return error_response(400, "Введите ключ Fish Audio.")
        candidate = raw.strip()
        if not candidate:
            key = ""
            return JSONResponse({"key_ready": False}, headers={"Cache-Control": "no-store"})
        if not re.fullmatch(r"sk-fish-[A-Za-z0-9_-]{20,180}", candidate):
            return error_response(400, "Ожидается API-ключ Fish Audio с префиксом sk-fish-.")
        try:
            info = await run_in_threadpool(fish_request, candidate, "/apikey/self")
            if info.get("spend_limit_exceeded"):
                return error_response(402, "Исчерпан лимит расходов этого ключа Fish Audio.")
            scopes = info.get("effective_scopes", [])
            if info.get("key_type") == "scoped" and "agents:session" not in scopes:
                return error_response(403, "Ключ действителен. Добавьте разрешение agents:session в Fish Audio, чтобы запускать приватные звонки.")
            agents = await run_in_threadpool(fish_request, candidate, "/v1/agent/agents")
        except urllib.error.HTTPError as error:
            code = error.code
            error.close()
            return error_response(code)
        except (OSError, ValueError):
            return error_response(502, "Не удалось связаться с Fish Audio для проверки ключа.")
        available = {entry.get("agent_id") for entry in agents.get("agents", [])
                     if entry.get("publication_state") == "live" and entry.get("public_enabled") is False}
        matching = next((group for group in (profiles, BROWSER_TEAM_PROFILES)
                         if set(group.values()).issubset(available)), None)
        if matching is None:
            return error_response(403, "Этот ключ не видит приватные профили Santa.")
        active_profiles = matching
        key = candidate
        return JSONResponse({"key_ready": True}, headers={"Cache-Control": "no-store"})

    @app.get("/status")
    def status():
        return JSONResponse({"key_ready": bool(key), "models": list(active_profiles)}, headers={"Cache-Control": "no-store"})

    @app.get("/voice/{voice_id}")
    def voice(voice_id: str):
        if not ID.fullmatch(voice_id):
            return error_response(400, "Введите корректный ID голоса.")
        try:
            result = fish_request(key, "/model/" + voice_id)
            title = result.get("title")
            if not isinstance(title, str) or not title.strip():
                return error_response(502, "Fish Audio не вернул название голоса.")
            return {"title": title.strip()[:160]}
        except urllib.error.HTTPError as error:
            code = error.code
            error.close()
            return error_response(code)
        except (OSError, ValueError):
            return error_response(502, "Не удалось получить название из Fish Audio.")

    @app.post("/session")
    def session(options: SessionOptions, request: Request):
        if request.headers.get("origin") != ORIGIN:
            return error_response(403, "Звонок доступен из локального интерфейса.")
        if not key:
            return error_response(401, "Откройте вкладку «API-ключ» и подключите ключ Fish Audio.")
        if not options.confirmed:
            return error_response(400, "Подтвердите запуск звонка.")
        if options.model not in active_profiles:
            return error_response(409)
        if options.voice and not ID.fullmatch(options.voice):
            return error_response(400, "Некорректный ID голоса.")
        payload = {"agent_id": active_profiles[options.model], "record_audio": False}
        overrides = {}
        if options.voice:
            overrides["voice_id"] = options.voice
        if options.prompt.strip():
            overrides["system_prompt"] = options.prompt.strip()
        if overrides:
            payload["overrides"] = overrides
        if not lock.acquire(blocking=False):
            return error_response(429, "Подключение уже создаётся.")
        try:
            result = fish_request(key, "/v1/agent/sessions", payload)
            return JSONResponse(result, headers={"Cache-Control": "no-store"})
        except urllib.error.HTTPError as error:
            with error:
                try:
                    details = json.loads(error.read(4096))
                except (ValueError, UnicodeError):
                    details = {}
            if isinstance(details, dict) and details.get("required_scope") == "agents:session":
                return error_response(403, "Ключ Fish Audio действителен, но ему не выдано разрешение agents:session.")
            return error_response(error.code)
        except (OSError, ValueError):
            return error_response(502, "Fish Audio не ответил. Повторите вручную.")
        finally:
            lock.release()

    @app.get("/")
    def index():
        return FileResponse(ROOT / "out" / "index.html", headers={"Cache-Control": "no-store"})

    @app.get("/favicon.ico")
    def favicon():
        return Response(status_code=204)

    app.mount("/_next", StaticFiles(directory=ROOT / "out" / "_next", check_dir=False), name="next")
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prompt-key", action="store_true")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    if not (ROOT / "out" / "index.html").is_file():
        parser.exit(1, "Frontend build required: npm ci and npm run build.\n")
    key = getpass.getpass("Fish Audio API key: ").strip() if args.prompt_key else os.getenv("FISH_API_KEY", "").strip()
    app = create_app(key, load_profiles())
    config = uvicorn.Config(app, host="127.0.0.1", port=PORT, access_log=False)

    class DesktopServer(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets)
            if self.started and not args.no_browser:
                threading.Thread(target=webbrowser.open, args=(ORIGIN,), daemon=True).start()

    DesktopServer(config).run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
