"""Saved tracks and play history, in one SQLite file on the home box."""
from __future__ import annotations

import json
import sqlite3
import threading
import time

FIELDS = ("source", "id", "title", "artist", "duration", "thumb", "origin", "kind")


class Library:
    def __init__(self, path: str):
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.lock = threading.Lock()
        with self.lock, self.db:
            self.db.executescript(
                """
                CREATE TABLE IF NOT EXISTS tracks (key TEXT PRIMARY KEY, data TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS saved (key TEXT PRIMARY KEY, at REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS plays (key TEXT NOT NULL, at REAL NOT NULL);
                CREATE INDEX IF NOT EXISTS plays_at ON plays(at);
                """
            )

    @staticmethod
    def clean(t: dict) -> dict:
        out = {k: t.get(k) for k in FIELDS}
        if out["source"] not in ("youtube", "soundcloud") or not out["id"]:
            raise ValueError("bad track")
        out["id"] = str(out["id"])[:64]
        out["title"] = str(out["title"] or "Untitled")[:300]
        out["artist"] = str(out["artist"] or "")[:200]
        out["thumb"] = str(out["thumb"] or "")[:1000]
        out["key"] = f"{out['source']}:{out['id']}"
        return out

    def _put(self, t: dict) -> str:
        self.db.execute("INSERT OR REPLACE INTO tracks VALUES (?, ?)", (t["key"], json.dumps(t)))
        return t["key"]

    def save(self, track: dict) -> None:
        t = self.clean(track)
        with self.lock, self.db:
            self._put(t)
            self.db.execute("INSERT OR REPLACE INTO saved VALUES (?, ?)", (t["key"], time.time()))

    def unsave(self, key: str) -> None:
        with self.lock, self.db:
            self.db.execute("DELETE FROM saved WHERE key = ?", (key,))

    def played(self, track: dict) -> None:
        t = self.clean(track)
        with self.lock, self.db:
            self._put(t)
            self.db.execute("INSERT INTO plays VALUES (?, ?)", (t["key"], time.time()))
            # keep the last 2,000 plays
            self.db.execute("DELETE FROM plays WHERE at < (SELECT at FROM plays ORDER BY at DESC LIMIT 1 OFFSET 1999)")

    def _tracks(self, sql: str, args=()) -> list[dict]:
        with self.lock:
            rows = self.db.execute(sql, args).fetchall()
        return [json.loads(r[0]) for r in rows]

    def saved(self) -> list[dict]:
        return self._tracks("SELECT t.data FROM saved s JOIN tracks t USING(key) ORDER BY s.at DESC")

    def recent(self, n: int = 30) -> list[dict]:
        return self._tracks(
            "SELECT t.data FROM (SELECT key, MAX(at) AS last FROM plays GROUP BY key) p "
            "JOIN tracks t USING(key) ORDER BY p.last DESC LIMIT ?", (n,))

    def most_played(self, days: int = 30, n: int = 20) -> list[dict]:
        since = time.time() - days * 86400
        return self._tracks(
            "SELECT t.data FROM (SELECT key, COUNT(*) AS c, MAX(at) AS last FROM plays WHERE at > ? "
            "GROUP BY key HAVING c > 1) p JOIN tracks t USING(key) ORDER BY p.c DESC, p.last DESC LIMIT ?",
            (since, n))

    def saved_keys(self) -> list[str]:
        with self.lock:
            return [r[0] for r in self.db.execute("SELECT key FROM saved")]
