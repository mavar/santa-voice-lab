import asyncio
import csv
import io
import json
import os
import secrets
from datetime import datetime
from ipaddress import ip_address
from uuid import UUID

from fastapi import FastAPI, HTTPException, Request, Response, WebSocket, WebSocketDisconnect
import websockets
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .audio import variants
from .catalog import DATA, ROOT, db, source_path, unpack

WEB = ROOT / "lab/web"
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/assets", StaticFiles(directory=WEB / "assets"), name="assets")

def invitation(connection, code):
    if len(code) != 40 or any(char not in "0123456789abcdef" for char in code):
        return None
    return connection.execute("SELECT * FROM invitation WHERE code=?", (code,)).fetchone()

def authorize(request, admin=False):
    if not admin:
        invite = os.environ.get("SANTA_REVIEW_INVITE", "")
        access = request.cookies.get("santa_review", "")
        if invite and secrets.compare_digest(access.encode(), invite.encode()):
            return
        if access and access != invite:
            with db() as connection:
                if invitation(connection, access):
                    return
    variable = "SANTA_ADMIN_PASSWORD" if admin else "SANTA_REVIEW_PASSWORD"
    password = os.environ.get(variable)
    if not password:
        try:
            local = ip_address(request.client.host).is_loopback
        except (AttributeError, ValueError):
            local = False
        if local and not os.environ.get("SANTA_DEPLOYED"):
            return
    else:
        from base64 import b64decode
        try:
            scheme, encoded = request.headers.get("authorization", "").split(" ", 1)
            user, supplied = b64decode(encoded, validate=True).decode().split(":", 1)
            expected = "admin" if admin else "review"
            if scheme.lower() == "basic" and user == expected and secrets.compare_digest(
                supplied.encode(), password.encode()
            ):
                return
        except (ValueError, UnicodeError):
            pass
    realm = "Santa admin" if admin else "Santa review"
    raise HTTPException(401, "Требуется доступ", {"WWW-Authenticate": f'Basic realm="{realm}"'})

@app.middleware("http")
async def response_headers(request, call_next):
    response = await call_next(request)
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    )
    return response

@app.get("/invite/{code}")
def redeem_invite(code: str, request: Request, trial: int = 0, phone: bool = False):
    invite = os.environ.get("SANTA_REVIEW_INVITE", "")
    with db() as connection:
        if not (invite and secrets.compare_digest(code.encode(), invite.encode())) and not invitation(connection, code):
            raise HTTPException(404)
    response = RedirectResponse("/phone" if phone else f"/?trial={trial}" if trial in (1, 2, 3) else "/", status_code=303)
    response.set_cookie("santa_review", code, httponly=True,
                        secure=bool(os.environ.get("SANTA_DEPLOYED")) or request.url.scheme == "https", samesite="lax",
                        max_age=2592000)
    return response

@app.get("/")
def index(request: Request):
    authorize(request)
    return FileResponse(WEB / "index.html")

@app.get("/phone")
def phone(request: Request):
    authorize(request)
    return FileResponse(WEB / "phone.html")

@app.websocket("/phone/live")
async def phone_proxy(ws: WebSocket):
    if ws.headers.get("origin") != f"https://{ws.headers.get('host')}":
        await ws.close(code=1008)
        return
    try:
        authorize(ws)
    except HTTPException:
        await ws.close(code=1008)
        return
    await ws.accept()
    tasks = []
    try:
        async with websockets.connect("ws://127.0.0.1:18766/live", open_timeout=4, max_size=2**21) as backend:
            async def to_backend():
                while True:
                    message = await ws.receive()
                    if message["type"] == "websocket.disconnect":
                        return
                    payload = message.get("bytes")
                    if payload is None:
                        payload = message.get("text")
                    if payload is not None:
                        await backend.send(payload)

            async def to_browser():
                async for message in backend:
                    if isinstance(message, str):
                        await ws.send_text(message)
                    else:
                        await ws.send_bytes(message)

            tasks = [asyncio.create_task(fn()) for fn in (to_backend, to_browser)]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
    except WebSocketDisconnect:
        pass
    except (OSError, TimeoutError, websockets.WebSocketException):
        try:
            await ws.send_json({"state": "Сейчас линия недоступна. Попробуйте позже."})
        except (RuntimeError, WebSocketDisconnect):
            pass
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        try:
            await ws.close()
        except (RuntimeError, WebSocketDisconnect):
            pass

@app.get("/admin")
def admin_page(request: Request):
    authorize(request, admin=True)
    return FileResponse(WEB / "admin.html")

def session(request, response, connection, *, create=False):
    code = request.cookies.get("santa_review", "")
    if code and (entry := invitation(connection, code)):
        return entry["session"]
    sid = request.cookies.get("santa_session", "")
    if not connection.execute("SELECT 1 FROM session WHERE id=?", (sid,)).fetchone():
        if not create:
            raise HTTPException(409, "Откройте страницу заново, чтобы восстановить сессию")
        sid = secrets.token_urlsafe(24)
        connection.execute("INSERT INTO session(id) VALUES (?)", (sid,))
        response.set_cookie("santa_session", sid, httponly=True, samesite="lax",
                            secure=bool(os.environ.get("SANTA_DEPLOYED")), max_age=2592000)
    return sid

@app.get("/api/catalog")
def catalog(request: Request, response: Response, trial: int = 0):
    authorize(request)
    with db() as connection:
        sid = session(request, response, connection, create=True)
        rows = connection.execute("""
            SELECT s.id, s.generation, COALESCE(r.listens,0) listens, COALESCE(r.vote,0) vote,
                   COALESCE(r.comment,'') comment
            FROM sample s LEFT JOIN rating r ON s.id=r.sample AND r.session=?
            WHERE CASE ? WHEN 3 THEN s.status='expressive' WHEN 2 THEN s.status='alternative' WHEN 1 THEN
                s.status='trial' OR (s.status='published' AND s.id IN (2,3,44,49))
                ELSE s.status='published' END
            ORDER BY CASE s.id WHEN 2 THEN 0 WHEN 49 THEN 1 WHEN 3 THEN 3 WHEN 44 THEN 4 ELSE 2 END * ?
                     , s.id
        """, (sid, trial, trial))
        return [dict(row) for row in rows]

def audio_file(sample_id, public):
    with db() as connection:
        row = connection.execute("SELECT * FROM sample WHERE id=?", (sample_id,)).fetchone()
    if not row or (public and row["status"] not in {"published", "trial", "alternative", "expressive"}):
        raise HTTPException(404)
    return FileResponse(DATA / unpack(row)["audio"], media_type="audio/wav")

@app.get("/audio/{sample_id}")
def audio(sample_id: int, request: Request):
    authorize(request)
    return audio_file(sample_id, True)

@app.get("/admin/audio/{sample_id}")
def admin_audio(sample_id: int, request: Request, original: bool = False):
    authorize(request, admin=True)
    if not original:
        return audio_file(sample_id, False)
    with db() as connection:
        row = connection.execute("SELECT * FROM sample WHERE id=?", (sample_id,)).fetchone()
    if not row:
        raise HTTPException(404)
    sample = unpack(row)
    return FileResponse(source_path(sample),
                        media_type="audio/wav")

class Feedback(BaseModel):
    id: int
    vote: int | None = Field(None, ge=-1, le=1)
    comment: str | None = Field(None, max_length=400)
    event: UUID | None = None

class Submission(BaseModel):
    confirm: bool

@app.post("/api/feedback")
def feedback(entry: Feedback, request: Request, response: Response):
    authorize(request)
    with db() as connection:
        sid = session(request, response, connection)
        if not connection.execute("SELECT 1 FROM sample WHERE id=? AND status IN ('published','trial','alternative','expressive')",
                                  (entry.id,)).fetchone():
            raise HTTPException(404)
        listens = 0
        if entry.event:
            listens = connection.execute("INSERT OR IGNORE INTO play VALUES (?,?)",
                                         (sid, str(entry.event))).rowcount
        connection.execute("""
            INSERT INTO rating VALUES (?,?,?,?,?)
            ON CONFLICT(session,sample) DO UPDATE SET
                listens=rating.listens+excluded.listens,
                vote=COALESCE(?,rating.vote), comment=COALESCE(?,rating.comment)
        """, (sid, entry.id, listens, entry.vote or 0, entry.comment or "", entry.vote, entry.comment))
        connection.execute("DELETE FROM rating WHERE session=? AND sample=? AND vote=0 AND listens=0 AND comment=''",
                           (sid, entry.id))
    return {"saved": True, "vote": entry.vote}

@app.post("/api/submit")
def submit(entry: Submission, request: Request, response: Response):
    authorize(request)
    if not entry.confirm:
        raise HTTPException(400)
    with db() as connection:
        sid = session(request, response, connection)
        connection.execute("UPDATE session SET submitted=? WHERE id=?",
                           (datetime.now().astimezone().isoformat(timespec="seconds"), sid))
    return {"saved": True}

class InvitationLabel(BaseModel):
    label: str = Field(max_length=80)

@app.get("/admin/invitations")
def list_invitations(request: Request):
    authorize(request, admin=True)
    with db() as connection:
        entries = {}
        for row in connection.execute("""
            SELECT i.code, i.label, r.sample, r.vote
            FROM invitation i LEFT JOIN rating r ON i.session=r.session AND r.vote<>0
            ORDER BY i.rowid DESC, r.sample
        """):
            entry = entries.setdefault(row["code"], {
                "code": row["code"], "label": row["label"], "likes": [], "dislikes": []
            })
            if row["vote"] == 1:
                entry["likes"].append(row["sample"])
            elif row["vote"] == -1:
                entry["dislikes"].append(row["sample"])
        return list(entries.values())

@app.post("/admin/invitations", status_code=201)
def create_invitation(entry: InvitationLabel, request: Request):
    authorize(request, admin=True)
    code = secrets.token_hex(20)
    sid = secrets.token_urlsafe(24)
    with db() as connection:
        connection.execute("INSERT INTO session(id) VALUES (?)", (sid,))
        connection.execute("INSERT INTO invitation VALUES (?,?,?)", (code, entry.label.strip(), sid))
    return {"code": code}

@app.post("/admin/invitations/{code}")
def label_invitation(code: str, entry: InvitationLabel, request: Request):
    authorize(request, admin=True)
    with db() as connection:
        result = connection.execute("UPDATE invitation SET label=? WHERE code=?", (entry.label.strip(), code))
        if not result.rowcount:
            raise HTTPException(404)
    return {"saved": True}

@app.get("/admin/catalog")
def admin_catalog(request: Request):
    authorize(request, admin=True)
    with db() as connection:
        samples = []
        for row in connection.execute("""
            SELECT s.*, COALESCE(SUM(r.listens),0) listens, COALESCE(SUM(r.vote=1),0) likes,
                   COALESCE(SUM(r.vote=-1),0) dislikes
            FROM sample s LEFT JOIN rating r ON s.id=r.sample
            GROUP BY s.id ORDER BY likes DESC,s.id
        """):
            sample = unpack(row)
            sample.pop("metadata")
            sample["comments"] = [c[0] for c in connection.execute(
                "SELECT comment FROM rating WHERE sample=? AND comment<>''", (row["id"],))]
            samples.append(sample)
    return samples

class Selection(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=6)

class Visibility(BaseModel):
    published: bool

@app.post("/admin/variants")
def make_variants(selection: Selection, request: Request):
    authorize(request, admin=True)
    try:
        return {"ids": variants(dict.fromkeys(selection.ids))}
    except (ValueError, OSError):
        raise HTTPException(422, "Проверьте исходное аудио и параметры DSP") from None

@app.post("/admin/visibility/{sample_id}")
def visibility(sample_id: int, entry: Visibility, request: Request):
    authorize(request, admin=True)
    with db() as connection:
        if not connection.execute("UPDATE sample SET status=? WHERE id=?",
                                  ("published" if entry.published else "hidden", sample_id)).rowcount:
            raise HTTPException(404)
    return {"saved": True}

@app.get("/admin/export/{format}")
def export(format: str, request: Request):
    authorize(request, admin=True)
    if format not in {"csv", "json"}:
        raise HTTPException(404)
    with db() as connection:
        rows = [dict(row) for row in connection.execute("""
            SELECT r.session, r.sample, s.generation, r.listens, r.vote, r.comment, u.submitted
            FROM rating r JOIN sample s ON r.sample=s.id JOIN session u ON u.id=r.session
            ORDER BY s.id,r.session
        """)]
    headers = {"Content-Disposition": f"attachment; filename=santa-ratings.{format}"}
    if format == "json":
        return Response(json.dumps(rows, ensure_ascii=False), media_type="application/json", headers=headers)
    output = io.StringIO()
    writer = csv.DictWriter(output, fieldnames=["session","sample","generation","listens","vote","comment","submitted"])
    writer.writeheader()
    for row in rows:
        if row["comment"].lstrip().startswith(("=", "+", "-", "@")):
            row["comment"] = "'" + row["comment"]
        writer.writerow(row)
    return Response("\ufeff" + output.getvalue(), media_type="text/csv", headers=headers)
