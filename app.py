"""Local FastAPI gateway for the Fish Audio Web SDK."""
import argparse
import getpass
import hmac
import json
import os
import queue
import time
import re
import secrets
import threading
import urllib.error
import urllib.request
from urllib.parse import urlencode
import webbrowser
from pathlib import Path
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

from journal import Journal
from voice_lab import MODELS, SAMPLE_TEXT, VoiceLab

ROOT = Path(__file__).resolve().parent
PORT = 8765
LOCAL_ORIGIN = f"http://127.0.0.1:{PORT}"
ORIGIN = os.getenv("SANTA_ORIGIN", LOCAL_ORIGIN)
HOST = ORIGIN.split("://", 1)[-1].split(":", 1)[0]
DEPLOYED = ORIGIN != LOCAL_ORIGIN
KEY_PATH = os.getenv("SANTA_KEY_PATH", "")
DEFAULT_CALL_SECONDS = 120
DEFAULT_VOICE_ID = "a8b41c9402d1411d832af0e080c8804f"
MIN_CALL_SECONDS = 15
MAX_CALL_SECONDS = 900
FAREWELL_GRACE_SECONDS = 45
ADMIN_CODE = os.getenv("SANTA_ADMIN_CODE", "")
DEFAULT_STORY = (
    "Ты добрый сказочный Дед Мороз. Говори по-русски, просто и по-дружески, как спокойный дедушка с внуком. "
    "Выслушай до конца. Ответь по существу. Не пересказывай сказанное и не хвали очевидное. "
    "Спроси, как обращаться к гостю. Если узнал, что это ребёнок примерно 6–10 лет или из 1–4 класса, "
    "обязательно один раз в ближайшей уместной реплике используй привычное ласковое имя: "
    "Саша → Сашенька, Маша → Машенька, Ваня → Ванечка, Катя → Катюша, Петя → Петенька, Дима → Димочка. "
    "Сначала дождись явной подсказки про возраст или класс. Если гость просит другую форму, уважай её. "
    "До двух обращений по имени за звонок. Если имя незнакомое или собеседник взрослый, оставь его форму. "
    "Знакомство: спроси имя. Как только гость назовётся, тепло отзовись и прямо в следующей реплике спроси, "
    "сколько ему лет, если возраст ещё неизвестен. Если гость пропустил вопрос или не хочет отвечать, двигайся дальше. "
    "Держи имя, возраст и уже сказанные интересы в памяти этого звонка. Используй их для подходящих слов, юмора и тем, "
    "не повторяй сведения вслух и не спрашивай то, что уже знаешь. "
    "Для младших детей выбирай понятные смешные детали и простой выбор. Со старшими говори уважительно и без сюсюканья. "
    "Дальше проведи гостя через короткий новогодний разговор. Выбери один лёгкий вопрос: нарядили ли ёлку, "
    "что больше всего нравится в празднике, с кем хотелось бы его встретить или что в этом году получилось. "
    "Можно сменить тему и самому рассказать короткую забавную историю из сказочной жизни. "
    "Используй подходящую деталь из разговора, если она есть, но не цепляйся за каждое последнее слово. "
    "После истории дай гостю простую роль: пусть выберет из двух вариантов, угадает или поможет герою. "
    "Подхвати его вариант и покажи, что изменилось в истории. "
    "К третьей содержательной реплике после знакомства спроси, какой подарок обрадовал бы ребёнка, если он ещё этого не рассказал. "
    "Если подарок сказочный, огромный или опасный, поддержи интерес и предложи близкий посильный вариант. Подарков не обещай. "
    "Хвали за конкретную попытку, доброе дело, находчивость или старание, о которых гость рассказал или которые проявил в беседе. "
    "Не выдумывай заслуг и фактов об имени. Можно провести простое сравнение с героем сказки. "
    "Если гость поделился тревогой, спокойно признай чувство, предложи один посильный шаг или поддержи доброй дедушкиной мыслью. "
    "Не проси адрес, фамилию, контакты, название школы, точное место праздника и данные других людей. "
    "Завершай каждую обычную реплику одним коротким вопросом, на который гость может ответить сейчас. "
    "Это правило действует и после рассказа, похвалы, ответа или совета. Совет на будущее сам по себе разговор не продолжает. "
    "Например, после поддержки можно спросить: «Кому бы ты показал свой первый фокус?» "
    "Один вопрос за ход, затем дай гостю ответить. Прощание и подсказки для тишины идут по отдельным правилам. "
    "По сигналу [ГОСТЬ МОЛЧИТ] мягко проверь связь, например: «Алло, ты ещё со мной?» Если имя уже знаешь, "
    "можешь один раз обратиться по нему. Скажи одну короткую фразу и подожди. "
    "По сигналу [ГОСТЬ ВСЁ ЕЩЁ МОЛЧИТ] отзовись иначе: скажи, что ты на связи, и предложи ответить одним словом. "
    "Точки, короткие фразы, редкое многоточие или тире. Тихое «м-м…» и лёгкое «ой…» только к месту. "
    "Допустимы [calm], [soft tone], [break] и [gentle breath], не больше одной ремарки за реплику. "
    "По сигналу [ВРЕМЯ ЗАВЕРШАТЬ] сначала полностью ответь на последний вопрос гостя, если ещё не ответил. "
    "Потом скажи, что тебе пора, и придумай смешную срочную причину уйти. По возможности обыграй деталь разговора. "
    "Тепло и уверенно предложи гостю попрощаться утвердительной фразой или мягким призывом, без вопроса и без просьбы разрешить уйти. "
    "Например, «Мне пора, у снеговика ведро укатилось прямо в сугроб. Давай на прощание махнём друг другу рукой.» "
    "Окончательное пожелание оставь на следующий ход, когда гость ответит. "
    "На отклик или сигнал [СКАЖИ ПОСЛЕДНЕЕ ПОЖЕЛАНИЕ] тепло отзовись, ответь на дополнительный вопрос, если он прозвучал, "
    "пожелай чего-то доброго, по возможности связанного с разговором, и закончи любыми естественными словами прощания. "
    "Без новых вопросов. Используй разные фразы и не повторяй дословно примеры. "
    "Служебные сигналы вслух не произноси. Трубку положит приложение после того, как прозвучит последняя фраза."
)
FIRST_MESSAGE = "[soft tone] Алло, добрый день! Это Дед Мороз. С кем разговариваю?"
FAREWELL_IDEAS = (
    "снеговик приклеил себе варежку к носу, пока заворачивал подарок",
    "Снегурочка зовёт ловить письма, которые ветер разнёс по двору",
    "олень утащил колокольчик и теперь звенит у самого окна",
    "на кухне из духовки убегает пряничный человечек",
    "сугроб опять завалил дверь мастерской, изнутри стучат помощники",
    "на санях пропала последняя звёздочка, а под лавкой кто-то чихает",
)
API = "https://api.fish.audio"
ID = re.compile(r"[a-f0-9]{32}")
BROWSER_TEAM_PROFILES = {
    "s3-pro": "945e0c09c017499aaa1c9c467352a02d",
    "drama-3": "fff98b51acd247ebaf83f96c0b71674b",
    "s2.1-pro": "a5c28ff0036f4208bf98b0ec14106544",
}
MESSAGES = {
    400: "Сервис звонков отклонил параметры.",
    401: "Подключённый API-ключ отклонён.",
    402: "Звонки временно недоступны. Попробуйте позже.",
    403: "Нет доступа. Проверьте права ключа и разрешения на смену голоса или промпта.",
    404: "Голос или профиль не найден.",
    409: "Для этой модели нужна приватная опубликованная версия агента.",
    422: "Сервис не принял настройки звонка.",
    429: "Сервис занят. Дождитесь окончания другого звонка.",
}


class SessionOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    model: str
    use_default_model: bool = False
    voice: str = Field(default="", max_length=32)
    prompt: str = Field(default="", max_length=16000)
    journal: bool = False
    visitor: str = Field(default="", max_length=60)
    fast: bool = False


class CatalogVote(BaseModel):
    value: int = Field(strict=True, ge=-1, le=1)


class CatalogVoice(BaseModel):
    voice_id: str = Field(pattern=r"^[0-9a-f]{32}$")


class VoiceChoice(BaseModel):
    number: int | None = Field(strict=True, ge=1)
    model: str


class CallSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    call_seconds: int = Field(strict=True, ge=MIN_CALL_SECONDS, le=MAX_CALL_SECONDS)


class JournalTurn(BaseModel):
    role: str = Field(pattern=r"^(caller|santa)$")
    text: str = Field(min_length=1, max_length=500)


class JournalBatch(BaseModel):
    ticket: str = Field(max_length=210)
    messages: list[JournalTurn] = Field(min_length=1, max_length=40)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def error_response(status, message=None):
    return JSONResponse({"error": message or MESSAGES.get(status, f"Сервис звонков вернул ошибку {status}.")},
                        status_code=status, headers={"Cache-Control": "no-store"})


def fish_request(key, path, payload=None):
    headers = {"Authorization": "Bearer " + key} if key else {}
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode()
    request = urllib.request.Request(API + path, data=data, headers=headers)
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=12) as result:
        return None if result.status == 204 else json.load(result)


def load_profiles():
    profiles = json.loads((ROOT / "fish-profiles.json").read_text(encoding="utf-8-sig"))
    return {model: agent for model, agent in profiles.items() if model in MODELS and ID.fullmatch(agent)}


def create_app(key, profiles):
    journal = Journal(os.environ["SANTA_JOURNAL"]) if os.getenv("SANTA_JOURNAL") else None
    settings_path = Path(KEY_PATH).with_name("call-settings.json") if KEY_PATH else None
    voice_lab = VoiceLab(settings_path.parent) if settings_path else None
    settings_lock = threading.Lock()
    call_seconds = DEFAULT_CALL_SECONDS
    if settings_path:
        try:
            call_seconds = CallSettings.model_validate_json(settings_path.read_text(encoding="utf-8")).call_seconds
        except (OSError, ValueError):
            pass

    @asynccontextmanager
    async def lifespan(_app):
        try:
            yield
        finally:
            if journal:
                await run_in_threadpool(journal.close)

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=[HOST, "127.0.0.1"])
    lock = threading.Lock()
    active_profiles = profiles
    last_call_402_at = None

    def admin(request):
        return bool(ADMIN_CODE) and hmac.compare_digest(
            request.headers.get("authorization", ""), "Bearer " + ADMIN_CODE)

    @app.get("/admin")
    def admin_page():
        return FileResponse(ROOT / "admin.html", headers={"Cache-Control": "no-store"})

    @app.get("/admin/call-settings")
    def get_call_settings(request: Request):
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        return JSONResponse({"call_seconds": call_seconds}, headers={"Cache-Control": "no-store"})

    @app.put("/admin/call-settings")
    def update_call_settings(options: CallSettings, request: Request):
        nonlocal call_seconds
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        if request.headers.get("origin") != ORIGIN:
            return error_response(403, "Откройте настройки на странице Santa.")
        with settings_lock:
            if settings_path:
                temp = settings_path.with_suffix(".tmp")
                try:
                    fd = os.open(temp, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
                    with os.fdopen(fd, "w", encoding="utf-8") as file:
                        file.write(options.model_dump_json())
                    temp.replace(settings_path)
                except OSError:
                    return error_response(500, "Таймер не удалось сохранить.")
            call_seconds = options.call_seconds
        return JSONResponse({"call_seconds": options.call_seconds}, headers={"Cache-Control": "no-store"})

    @app.get("/admin/balance")
    def admin_balance(request: Request):
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        current_key = key
        if not current_key:
            return error_response(409, "Сначала подключите API-ключ.")

        try:
            info = fish_request(current_key, "/apikey/self")
        except urllib.error.HTTPError as error:
            status = error.code
            error.close()
            if status in {401, 403}:
                return error_response(502, "Сервис отклонил подключённый API-ключ.")
            return error_response(502, "Не удалось получить данные ключа.")
        except (OSError, ValueError):
            return error_response(502, "Не удалось получить данные ключа.")

        wallet = None
        wallet_status = "unavailable"
        team_id = info.get("team_id")
        query = urlencode({"team_id": team_id}) if team_id else ""
        try:
            credit = fish_request(current_key, "/wallet/self/api-credit" + ("?" + query if query else ""))
            available = credit.get("available_credit")
            if available is not None:
                wallet = {"available": available, "status": credit.get("balance_status")}
                wallet_status = "ok"
        except urllib.error.HTTPError as error:
            if error.code == 403:
                wallet_status = "needs_permission"
            error.close()
        except (OSError, ValueError):
            pass

        return JSONResponse({
            "wallet": wallet,
            "wallet_status": wallet_status,
            "limit": info.get("spend_limit_usd"),
            "spent": info.get("spend_current_usd"),
            "remaining": info.get("spend_remaining_usd"),
            "exceeded": info.get("spend_limit_exceeded") is True,
            "last_call_402_at": last_call_402_at,
            "checked_at": int(time.time()),
        }, headers={"Cache-Control": "no-store"})

    @app.get("/admin/calls")
    def admin_calls(request: Request, before: int | None = None):
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        return JSONResponse(journal.read(before) if journal else [], headers={"Cache-Control": "no-store"})

    @app.get("/admin/export")
    def admin_export(request: Request):
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        return StreamingResponse(journal.stream() if journal else iter(()),
            media_type="application/x-ndjson",
            headers={"Cache-Control": "no-store", "Content-Disposition": "attachment; filename=santa-calls.jsonl"})

    @app.post("/journal")
    def save_journal(batch: JournalBatch, request: Request):
        if request.headers.get("origin") != ORIGIN or journal is None:
            return error_response(403)
        try:
            journal.append(batch.ticket, [turn.model_dump() for turn in batch.messages])
            return Response(status_code=202)
        except ValueError:
            return error_response(403, "Время сохранения разговора истекло.")
        except queue.Full:
            return error_response(503, "Очередь журнала заполнена. Повторите сохранение.")

    @app.post("/admin/credential")
    @app.post("/credential")
    async def credential(request: Request):
        nonlocal key, active_profiles, last_call_402_at
        if request.headers.get("origin") != ORIGIN or (DEPLOYED and not admin(request)):
            return error_response(403, "Ключ может подключить администратор.")
        try:
            body = await request.json()
        except (ValueError, UnicodeError):
            return error_response(400, "Введите API-ключ.")
        raw = body.get("key") if isinstance(body, dict) else None
        if not isinstance(raw, str):
            return error_response(400, "Введите API-ключ.")
        candidate = raw.strip()
        if not candidate:
            key = ""
            last_call_402_at = None
            if DEPLOYED and KEY_PATH:
                Path(KEY_PATH).unlink(missing_ok=True)
            return JSONResponse({"key_ready": False}, headers={"Cache-Control": "no-store"})
        if not re.fullmatch(r"sk-fish-[A-Za-z0-9_-]{20,180}", candidate):
            return error_response(400, "Неверный формат API-ключа.")
        try:
            info = await run_in_threadpool(fish_request, candidate, "/apikey/self")
            if info.get("spend_limit_exceeded"):
                return error_response(402, "Исчерпан лимит расходов этого ключа.")
            scopes = info.get("effective_scopes", [])
            if info.get("key_type") == "scoped" and "agents:session" not in scopes:
                return error_response(403, "Ключ действителен. Дайте ему право запускать голосовые звонки.")
            agents = await run_in_threadpool(fish_request, candidate, "/v1/agent/agents")
        except urllib.error.HTTPError as error:
            code = error.code
            error.close()
            return error_response(code)
        except (OSError, ValueError):
            return error_response(502, "Не удалось связаться с сервисом, чтобы проверить ключ.")
        available = {entry.get("agent_id") for entry in agents.get("agents", [])
                     if entry.get("publication_state") == "live" and entry.get("public_enabled") is False}
        matching = next((group for group in (profiles, BROWSER_TEAM_PROFILES)
                         if set(group.values()).issubset(available)), None)
        if matching is None:
            return error_response(403, "Этот ключ не видит приватные профили Santa.")
        if DEPLOYED and KEY_PATH:
            location = Path(KEY_PATH)
            temp = location.with_name(location.name + ".new")
            try:
                fd = os.open(temp, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as file:
                    file.write(candidate)
                temp.replace(location)
            except OSError:
                return error_response(500, "Сервер не сохранил ключ.")
        active_profiles = matching
        if key != candidate:
            last_call_402_at = None
        key = candidate
        return JSONResponse({"key_ready": True}, headers={"Cache-Control": "no-store"})

    def voter(request):
        token = request.cookies.get("santa_voice_vote", "")
        return token if ID.fullmatch(token) else ""

    @app.get("/voices")
    def audition_page():
        return FileResponse(ROOT / "out" / "voices.html", headers={"Cache-Control": "no-store"})

    @app.get("/voice-catalog")
    def audition_list(request: Request):
        identity = voter(request)
        new_voter = not identity
        if new_voter:
            identity = secrets.token_hex(16)
        response = JSONResponse({
            "phrase": SAMPLE_TEXT,
            "voices": voice_lab.catalog(identity) if voice_lab else [],
        }, headers={"Cache-Control": "no-store"})
        if new_voter:
            response.set_cookie("santa_voice_vote", identity, max_age=31536000,
                                path=request.scope.get("root_path") or "/",
                                secure=DEPLOYED, httponly=True, samesite="lax")
        return response

    @app.get("/voice-catalog/{number}/{model}.mp3")
    def audition_audio(number: int, model: str):
        if not voice_lab or number < 1 or model not in MODELS:
            return error_response(404, "Образец не найден.")
        sample = voice_lab.clip(number, model)
        if not sample.is_file():
            return error_response(404, "Образец ещё не готов.")
        return FileResponse(sample, media_type="audio/mpeg", headers={"Cache-Control": "public, max-age=86400"})

    @app.put("/voice-catalog/{number}/vote")
    def audition_vote(number: int, options: CatalogVote, request: Request):
        identity = voter(request)
        if request.headers.get("origin") != ORIGIN or not identity:
            return error_response(403, "Обновите страницу каталога перед голосованием.")
        if not voice_lab or number < 1 or not any(voice_lab.clip(number, model).is_file() for model in MODELS):
            return error_response(404, "Сначала дождитесь образцов для этого голоса.")
        return JSONResponse(voice_lab.vote(number, identity, options.value), headers={"Cache-Control": "no-store"})

    @app.put("/voice-catalog/{number}/{model}/vote")
    def audition_sample_vote(number: int, model: str, options: CatalogVote, request: Request):
        identity = voter(request)
        if request.headers.get("origin") != ORIGIN or not identity:
            return error_response(403, "Обновите страницу каталога перед голосованием.")
        if not voice_lab or number < 1 or model not in MODELS or not voice_lab.clip(number, model).is_file():
            return error_response(404, "Образец не найден.")
        return JSONResponse(voice_lab.vote_sample(number, model, identity, options.value),
                            headers={"Cache-Control": "no-store"})

    @app.get("/admin/voices")
    def admin_voices(request: Request):
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        return JSONResponse({
            "voices": voice_lab.entries() if voice_lab else [],
            "selected": voice_lab.selected() if voice_lab else None,
            "default_voice": voice_lab.voice_by_id(DEFAULT_VOICE_ID) if voice_lab else None,
        }, headers={"Cache-Control": "no-store"})

    @app.post("/admin/voices")
    def add_admin_voice(options: CatalogVoice, request: Request):
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        if request.headers.get("origin") != ORIGIN:
            return error_response(403, "Откройте настройки на странице Santa.")
        if not voice_lab:
            return error_response(409, "Каталог отключён.")
        result = voice(options.voice_id)
        if isinstance(result, Response):
            return result
        voice_lab.import_voices([(options.voice_id, result["title"], True)])
        return JSONResponse({"title": result["title"]}, headers={"Cache-Control": "no-store"})

    @app.put("/admin/voices")
    def admin_voice_choice(options: VoiceChoice, request: Request):
        if not admin(request):
            return error_response(401, "Введите пароль администратора.")
        if request.headers.get("origin") != ORIGIN:
            return error_response(403, "Откройте настройки на странице Santa.")
        if not voice_lab or options.model not in active_profiles or not voice_lab.choose(options.number, options.model):
            return error_response(400, "Выберите доступный голос и модель.")
        return JSONResponse({"selected": voice_lab.selected()}, headers={"Cache-Control": "no-store"})

    @app.get("/status")
    def status():
        default_voice = (voice_lab.selected() or voice_lab.voice_by_id(DEFAULT_VOICE_ID)) if voice_lab else None
        return JSONResponse({
            "key_ready": bool(key), "models": list(active_profiles), "hosted": DEPLOYED,
            "journal": journal is not None,
            "voice_catalog": voice_lab is not None,
            "call_voices": [
                {"id": voice["voice_id"], "title": voice["title"], "number": voice["number"]}
                for voice in voice_lab.entries() if voice["available"]
            ] if voice_lab else [],
            "default_voice": {
                "number": default_voice["number"], "title": default_voice["title"],
                "model": default_voice.get("model", "s3-pro"),
            } if default_voice else None,
        }, headers={"Cache-Control": "no-store"})

    @app.get("/voice/{voice_id}")
    def voice(voice_id: str):
        if not ID.fullmatch(voice_id):
            return error_response(400, "Введите корректный ID голоса.")
        try:
            result = fish_request(key, "/model/" + voice_id)
            title = result.get("title")
            if not isinstance(title, str) or not title.strip():
                return error_response(502, "Сервис не вернул название голоса.")
            return {"title": title.strip()[:160]}
        except urllib.error.HTTPError as error:
            code = error.code
            error.close()
            return error_response(code)
        except (OSError, ValueError):
            return error_response(502, "Не удалось получить название голоса.")

    @app.post("/session")
    def session(options: SessionOptions, request: Request):
        nonlocal last_call_402_at
        if request.headers.get("origin") != ORIGIN:
            return error_response(403, "Откройте страницу звонка и попробуйте снова.")
        if not key:
            return error_response(401, "Сервис звонков пока не подключён.")
        selected = voice_lab.selected() if voice_lab else None
        model = selected["model"] if selected and options.use_default_model else options.model
        if model not in active_profiles:
            return error_response(409)
        if options.voice and not ID.fullmatch(options.voice):
            return error_response(400, "Некорректный ID голоса.")
        payload = {"agent_id": active_profiles[model], "record_audio": False}
        overrides = {}
        voice_id = options.voice or (selected["voice_id"] if selected else "")
        if voice_id:
            overrides["voice_id"] = voice_id
        identity = journal.visitor(options.visitor) if journal and options.journal else None
        prompt = DEFAULT_STORY + " Идея на финал этого звонка: " + secrets.choice(FAREWELL_IDEAS) + "."
        if model != "s2.1-pro":
            prompt += " При необходимости выдели одно слово тегом <emphasis> или <soft>. Не смешивай несколько эффектов."
        if options.prompt.strip():
            prompt += " Пожелания гостя к стилю, если они не противоречат правилам выше: " + options.prompt.strip()
        if options.fast:
            prompt += " Для скорости говори короткими фразами. Сказочный случай и прощание доводи до конца. На последний вопрос ответь полностью."
        overrides["first_message"] = FIRST_MESSAGE
        overrides["system_prompt"] = prompt
        payload["overrides"] = overrides
        if not lock.acquire(blocking=False):
            return error_response(429, "Подключение уже создаётся.")
        try:
            session_key = key
            duration = call_seconds
            result = fish_request(session_key, "/v1/agent/sessions", payload)
            if key == session_key:
                last_call_402_at = None
            if DEPLOYED:
                session_id = result.get("session_id")
                if isinstance(session_id, str) and re.fullmatch(r"[a-zA-Z0-9_-]+", session_id):
                    def expire():
                        try:
                            fish_request(session_key, f"/v1/agent/sessions/{session_id}/end", {})
                        except OSError:
                            pass
                    timer = threading.Timer(duration + FAREWELL_GRACE_SECONDS + 85, expire)
                    timer.daemon = True
                    timer.start()
            ticket = journal.issue(model, identity) if journal and options.journal else None
            return JSONResponse({"session": result, "journal_ticket": ticket,
                                 "call_seconds": duration, "farewell_grace_seconds": FAREWELL_GRACE_SECONDS},
                                headers={"Cache-Control": "no-store"})
        except urllib.error.HTTPError as error:
            with error:
                try:
                    details = json.loads(error.read(4096))
                except (ValueError, UnicodeError):
                    details = {}
            if error.code == 402 and key == session_key:
                last_call_402_at = int(time.time())
            if isinstance(details, dict) and details.get("required_scope") == "agents:session":
                return error_response(403, "У подключённого ключа нет права запускать звонки.")
            return error_response(error.code)
        except (OSError, ValueError):
            return error_response(502, "Сервис звонков не ответил. Попробуйте ещё раз.")
        finally:
            lock.release()

    @app.get("/")
    def index():
        return FileResponse(ROOT / "out" / "index.html", headers={"Cache-Control": "no-store"})

    @app.get("/favicon.ico")
    def favicon():
        return Response(status_code=204)

    @app.get("/ded-moroz.webp")
    def portrait():
        return FileResponse(ROOT / "out" / "ded-moroz.webp")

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
    if not key and KEY_PATH and Path(KEY_PATH).is_file():
        key = Path(KEY_PATH).read_text(encoding="utf-8").strip()
    # Resolve which existing private team owns the stored key after a restart.
    profiles = load_profiles()
    if key and DEPLOYED:
        try:
            entries = fish_request(key, "/v1/agent/agents").get("agents", [])
            available = {item.get("agent_id") for item in entries
                         if item.get("publication_state") == "live" and item.get("public_enabled") is False}
            profiles = next((group for group in (profiles, BROWSER_TEAM_PROFILES)
                             if set(group.values()).issubset(available)), profiles)
        except OSError:
            pass
    app = create_app(key, profiles)
    config = uvicorn.Config(app, host="127.0.0.1", port=int(os.getenv("SANTA_PORT", PORT)), access_log=False)

    class DesktopServer(uvicorn.Server):
        async def startup(self, sockets=None):
            await super().startup(sockets)
            if self.started and not args.no_browser:
                threading.Thread(target=webbrowser.open, args=(ORIGIN,), daemon=True).start()

    DesktopServer(config).run()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
