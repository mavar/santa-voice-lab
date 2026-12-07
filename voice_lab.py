"""Voice selection, auditions and ratings for the Santa catalog."""
from contextlib import closing
from pathlib import Path
import re
import sqlite3

MODELS = ("s3-pro", "drama-3", "s2.1-pro")
VOICE_ID = re.compile(r"[0-9a-f]{32}")
SAMPLE_TEXT = (
    "Здра́вствуй, Лёша! Слышишь, как хрусти́т снежо́к и звени́т колоко́льчик? "
    "Эх… Щёки щи́плет моро́з, а мы споём у ёлки!"
)
SAMPLE_SCRIPT = "[soft tone] " + SAMPLE_TEXT.replace("Эх…", "[break] Эх…")
SAMPLE_VERSION = "christmas-v1"


class VoiceLab:
    def __init__(self, state: Path):
        self.database = state / "voice-lab.sqlite"
        self.audio = state / "voice-samples" / SAMPLE_VERSION
        self.audio.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db, db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS voices (
                    number INTEGER PRIMARY KEY,
                    voice_id TEXT NOT NULL UNIQUE,
                    title TEXT NOT NULL,
                    available INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS votes (
                    voice INTEGER NOT NULL REFERENCES voices(number),
                    voter TEXT NOT NULL,
                    value INTEGER NOT NULL CHECK(value IN (-1, 1)),
                    PRIMARY KEY(voice, voter)
                );
                CREATE TABLE IF NOT EXISTS sample_votes (
                    version TEXT NOT NULL,
                    voice INTEGER NOT NULL REFERENCES voices(number),
                    model TEXT NOT NULL,
                    voter TEXT NOT NULL,
                    value INTEGER NOT NULL CHECK(value IN (-1, 1)),
                    PRIMARY KEY(version, voice, model, voter)
                );
                CREATE TABLE IF NOT EXISTS selected (
                    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                    voice INTEGER NOT NULL REFERENCES voices(number),
                    model TEXT NOT NULL
                );
            """)

    def connect(self):
        db = sqlite3.connect(self.database, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def import_voices(self, voices):
        with closing(self.connect()) as db, db:
            db.executemany("""
                INSERT INTO voices(voice_id,title,available) VALUES (?,?,?)
                ON CONFLICT(voice_id) DO UPDATE SET title=excluded.title,available=excluded.available
            """, voices)

    def entries(self):
        with closing(self.connect()) as db:
            return [dict(row) for row in db.execute("SELECT * FROM voices ORDER BY number")]

    def voice_by_id(self, voice_id: str):
        with closing(self.connect()) as db:
            row = db.execute("SELECT * FROM voices WHERE voice_id=?", (voice_id,)).fetchone()
            return dict(row) if row else None

    def clip(self, number: int, model: str):
        return self.audio / f"{number}-{model}.mp3"

    def catalog(self, voter: str):
        with closing(self.connect()) as db:
            rows = db.execute("""
                SELECT voice, SUM(value=1) AS likes, SUM(value=-1) AS dislikes,
                       COALESCE(MAX(CASE WHEN voter=? THEN value END),0) AS voted
                  FROM votes GROUP BY voice
            """, (voter,))
            votes = {row["voice"]: dict(row) for row in rows}
            rows = db.execute("""
                SELECT voice, model, SUM(value=1) AS likes, SUM(value=-1) AS dislikes,
                       COALESCE(MAX(CASE WHEN voter=? THEN value END),0) AS voted
                  FROM sample_votes WHERE version=? GROUP BY voice,model
            """, (voter, SAMPLE_VERSION))
            sample_votes = {(row["voice"], row["model"]): dict(row) for row in rows}
        voices = []
        for voice in self.entries():
            number = voice["number"]
            rating = votes.get(number, {"likes": 0, "dislikes": 0, "voted": 0})
            models = [model for model in MODELS if self.clip(number, model).is_file()]
            samples = {}
            for model in models:
                vote = sample_votes.get((number, model), {"likes": 0, "dislikes": 0, "voted": 0})
                samples[model] = {field: vote[field] for field in ("likes", "dislikes", "voted")}
            voices.append({
                "number": number, "title": voice["title"],
                "models": models, "samples": samples,
                "likes": rating["likes"], "dislikes": rating["dislikes"], "voted": rating["voted"],
            })
        return voices

    def vote(self, number: int, voter: str, value: int):
        with closing(self.connect()) as db, db:
            if value == 0:
                db.execute("DELETE FROM votes WHERE voice=? AND voter=?", (number, voter))
            else:
                db.execute("""
                    INSERT INTO votes(voice,voter,value) VALUES (?,?,?)
                    ON CONFLICT(voice,voter) DO UPDATE SET value=excluded.value
                """, (number, voter, value))
            row = db.execute("SELECT SUM(value=1),SUM(value=-1) FROM votes WHERE voice=?", (number,)).fetchone()
            return {"likes": row[0] or 0, "dislikes": row[1] or 0, "voted": value}

    def vote_sample(self, number: int, model: str, voter: str, value: int):
        with closing(self.connect()) as db, db:
            if value == 0:
                db.execute("""
                    DELETE FROM sample_votes WHERE version=? AND voice=? AND model=? AND voter=?
                """, (SAMPLE_VERSION, number, model, voter))
            else:
                db.execute("""
                    INSERT INTO sample_votes(version,voice,model,voter,value) VALUES (?,?,?,?,?)
                    ON CONFLICT(version,voice,model,voter) DO UPDATE SET value=excluded.value
                """, (SAMPLE_VERSION, number, model, voter, value))
            row = db.execute("""
                SELECT SUM(value=1),SUM(value=-1) FROM sample_votes
                WHERE version=? AND voice=? AND model=?
            """, (SAMPLE_VERSION, number, model)).fetchone()
            return {"likes": row[0] or 0, "dislikes": row[1] or 0, "voted": value}

    def choose(self, number: int | None, model: str):
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            if number is None:
                db.execute("DELETE FROM selected")
                return True
            row = db.execute("SELECT available FROM voices WHERE number=?", (number,)).fetchone()
            if row is None or not row["available"] or model not in MODELS:
                return False
            db.execute("""
                INSERT INTO selected VALUES(1,?,?)
                ON CONFLICT(singleton) DO UPDATE SET voice=excluded.voice,model=excluded.model
            """, (number, model))
            return True

    def selected(self):
        with closing(self.connect()) as db:
            row = db.execute("""
                SELECT voice_id,title,number,model FROM selected
                JOIN voices ON voices.number=selected.voice WHERE available=1
            """).fetchone()
            return dict(row) if row else None
