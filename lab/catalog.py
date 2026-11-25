import json
import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("SANTA_DATA", ROOT / "lab_data")).resolve()
LEGACY_ORIGINALS = Path(os.environ.get("SANTA_LEGACY_ORIGINALS", ROOT / "voice_samples")).resolve()
CONFIG = json.loads((ROOT / "lab/config.json").read_text(encoding="utf-8"))

@contextmanager
def db():
    DATA.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(DATA / "catalog.sqlite3", timeout=20)
    connection.row_factory = sqlite3.Row
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.executescript("""
            CREATE TABLE IF NOT EXISTS sample (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                fingerprint TEXT UNIQUE NOT NULL,
                generation INTEGER NOT NULL,
                parent INTEGER REFERENCES sample(id),
                status TEXT NOT NULL,
                metadata TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS session (
                id TEXT PRIMARY KEY,
                submitted TEXT
            );
            CREATE TABLE IF NOT EXISTS invitation (
                code TEXT PRIMARY KEY,
                label TEXT NOT NULL,
                session TEXT NOT NULL UNIQUE REFERENCES session(id)
            );
            CREATE TABLE IF NOT EXISTS rating (
                session TEXT REFERENCES session(id),
                sample INTEGER REFERENCES sample(id),
                listens INTEGER NOT NULL DEFAULT 0,
                vote INTEGER NOT NULL DEFAULT 0,
                comment TEXT NOT NULL DEFAULT '',
                PRIMARY KEY(session, sample)
            );
            CREATE TABLE IF NOT EXISTS play (
                session TEXT REFERENCES session(id),
                event TEXT,
                PRIMARY KEY(session, event)
            );
        """)
        with connection:
            yield connection
    finally:
        connection.close()

def unpack(row):
    return {**dict(row), **json.loads(row["metadata"])}

def source_path(sample):
    origin = Path(sample["origin"])
    return DATA / origin if sample.get("origin_in_data") else LEGACY_ORIGINALS / origin.name
