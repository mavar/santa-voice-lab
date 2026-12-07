"""Consent-based call journal, kept on the Santa host."""
import hashlib
import hmac
import json
import queue
import secrets
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path

RETENTION = 30 * 86400
MAX_AGE = 15 * 60


class Journal:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.signing_key = secrets.token_bytes(32)
        self.pending = queue.Queue(maxsize=2048)
        with closing(self.connect()) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""CREATE TABLE IF NOT EXISTS calls
                (id TEXT PRIMARY KEY, created INTEGER NOT NULL, model TEXT NOT NULL,
                 visitor TEXT, transcript TEXT NOT NULL)""")
            db.execute("CREATE INDEX IF NOT EXISTS calls_visitor ON calls(visitor, created)")
            db.execute("DELETE FROM calls WHERE created < ?", (int(time.time()) - RETENTION,))
            db.commit()
        self.thread = threading.Thread(target=self.write, name="santa-journal", daemon=True)
        self.thread.start()

    def connect(self):
        return sqlite3.connect(self.path, timeout=5)

    def visitor(self, identity):
        return hashlib.sha256(identity.encode()).hexdigest() if identity else None

    def last_visit(self, identity):
        if not identity:
            return None
        with closing(self.connect()) as db:
            result = db.execute("SELECT max(created) FROM calls WHERE visitor=? AND created>=?",
                                (identity, int(time.time()) - RETENTION)).fetchone()
        return result[0]

    def issue(self, model, visitor):
        call_id = secrets.token_hex(16)
        payload = f"{call_id}.{int(time.time())}.{model}.{visitor or '-'}"
        signature = hmac.new(self.signing_key, payload.encode(), hashlib.sha256).hexdigest()
        return payload + "~" + signature

    def decode(self, token):
        payload, _, signature = token.rpartition("~")
        expected = hmac.new(self.signing_key, payload.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise ValueError("Invalid journal ticket")
        call_id, created, rest = payload.split(".", 2)
        model, visitor = rest.rsplit(".", 1)
        if time.time() - int(created) > MAX_AGE:
            raise ValueError("Expired journal ticket")
        return call_id, int(created), model, None if visitor == "-" else visitor

    def append(self, ticket, messages):
        call = self.decode(ticket)
        body = json.dumps(messages, ensure_ascii=False)
        self.pending.put_nowait((*call, body))

    def write(self):
        # One writer owns write transactions. Each batch either commits or retries.
        with closing(self.connect()) as db:
            while True:
                try:
                    job = self.pending.get(timeout=3600)
                except queue.Empty:
                    with db:
                        db.execute("DELETE FROM calls WHERE created < ?", (int(time.time()) - RETENTION,))
                    continue
                if job is None:
                    return
                batch = [job]
                stopping = False
                while len(batch) < 64:
                    try:
                        item = self.pending.get_nowait()
                    except queue.Empty:
                        break
                    if item is None:
                        stopping = True
                        break
                    batch.append(item)
                delay = .1
                while True:
                    try:
                        with db:
                            db.executemany("""INSERT INTO calls VALUES(?,?,?,?,?)
                                ON CONFLICT(id) DO UPDATE SET transcript=excluded.transcript
                                WHERE length(excluded.transcript)>length(calls.transcript)""", batch)
                            db.execute("DELETE FROM calls WHERE created < ?", (int(time.time()) - RETENTION,))
                        break
                    except sqlite3.OperationalError:
                        time.sleep(delay)
                        delay = min(delay * 2, 1)
                if stopping:
                    return

    def close(self):
        self.pending.put(None, timeout=5)
        self.thread.join(timeout=8)

    def read(self, before=None, limit=100):
        with closing(self.connect()) as db:
            db.row_factory = sqlite3.Row
            after = int(time.time()) - RETENTION
            rows = db.execute("""SELECT id, created, model, transcript FROM calls
                WHERE created>=? AND (? IS NULL OR created<?)
                ORDER BY created DESC,id DESC LIMIT ?""", (after, before, before, limit))
            return [{**dict(row), "transcript": json.loads(row["transcript"])} for row in rows]

    def stream(self):
        with closing(self.connect()) as db:
            rows = db.execute("SELECT id,created,model,transcript FROM calls WHERE created>=? ORDER BY created",
                              (int(time.time()) - RETENTION,))
            for call_id, created, model, raw in rows:
                yield json.dumps({"id": call_id, "created": created, "model": model,
                                  "transcript": json.loads(raw)}, ensure_ascii=False) + "\n"
