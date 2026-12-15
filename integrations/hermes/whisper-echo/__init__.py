"""Observation locale et facultative du cycle d'un tour Hermes."""
from __future__ import annotations

import atexit
from collections import OrderedDict
from contextlib import contextmanager
from hashlib import sha256
import hmac
from http.client import HTTPConnection, HTTPException
import json
import os
from pathlib import Path
import queue
import re
import sqlite3
import stat
import threading
import time


CAPTIONS = {"started": ("Tour démarré", "info"), "completed": ("Tour terminé", "success"),
            "cancelled": ("Tour annulé", "warning"), "failed": ("Échec du tour", "critical"),
            "unknown": ("Issue indéterminée", "warning")}


def make_event(uid, phase):
    if not isinstance(uid, str) or not re.fullmatch("[a-f0-9]{32}", uid) or phase not in CAPTIONS:
        raise ValueError("Transition invalide")
    title, level = CAPTIONS[phase]
    return {"title": "Hermes · " + uid[:8], "message": title, "level": level,
            "data": {"task_id": uid, "phase": phase, "seq": 1 if phase == "started" else 2}}


class Outbox:
    """Un seul événement loué par compartiment. Aucune transaction pendant HTTP."""
    limit = 128
    ttl = 120
    lease = 8

    def __init__(self, path, key, port, now=time.time):
        file = Path(path)
        if not file.is_absolute() or str(path).replace(chr(92), "/").startswith("//") or file.is_symlink():
            raise ValueError("Chemin local absolu requis")
        self.path = file
        self.now = now
        self.scope = hmac.new(key.encode(), ("whisper.outbox.v1:" + str(int(port))).encode(), sha256).hexdigest()
        if not file.exists():
            try:
                os.close(os.open(file, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
            except FileExistsError:
                pass
        with self._transaction() as con:
            if con.execute("SELECT 1 FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' "
                           "AND name != 'whisper_events' LIMIT 1").fetchone():
                raise ValueError("Fichier SQLite dédié requis")
            con.execute("""CREATE TABLE IF NOT EXISTS whisper_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, uid TEXT NOT NULL,
                phase TEXT NOT NULL, seq INTEGER NOT NULL, expires INTEGER NOT NULL,
                lease_until INTEGER NOT NULL DEFAULT 0, UNIQUE(scope, uid, seq))""")

    @contextmanager
    def _transaction(self):
        con = sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True, timeout=0.05)
        try:
            with con:
                con.execute("BEGIN IMMEDIATE")
                yield con
        finally:
            con.close()

    def _prune(self, con):
        now = int(self.now())
        con.execute("DELETE FROM whisper_events WHERE expires <= ?", (now,))
        return now

    def put(self, uid, phase):
        seq = make_event(uid, phase)["data"]["seq"]
        with self._transaction() as con:
            now = self._prune(con)
            existing = con.execute("SELECT phase FROM whisper_events WHERE scope=? AND uid=? AND seq>=? "
                                   "ORDER BY seq DESC LIMIT 1", (self.scope, uid, seq)).fetchone()
            if existing:
                return existing[0] == phase
            if con.execute("SELECT count(*) FROM whisper_events").fetchone()[0] >= self.limit:
                return False
            con.execute("INSERT INTO whisper_events(scope,uid,phase,seq,expires) VALUES (?,?,?,?,?)",
                        (self.scope, uid, phase, seq, now + self.ttl))
            return True

    def pending(self):
        with self._transaction() as con:
            self._prune(con)
            return con.execute("SELECT count(*) FROM whisper_events WHERE scope=?", (self.scope,)).fetchone()[0]

    def claim(self):
        with self._transaction() as con:
            now = self._prune(con)
            row = con.execute("SELECT id,uid,phase,seq,lease_until FROM whisper_events "
                              "WHERE scope=? ORDER BY id LIMIT 1", (self.scope,)).fetchone()
            if not row or row[4] > now:
                return None
            row_id, uid, phase, seq, _ = row
            event = make_event(uid, phase)
            if event["data"]["seq"] != seq:
                raise ValueError("Séquence incohérente")
            lease = now + self.lease
            con.execute("UPDATE whisper_events SET lease_until=? WHERE id=?", (lease, row_id))
            return (row_id, lease), event

    def finish(self, receipt, success):
        with self._transaction() as con:
            statement = "DELETE FROM whisper_events" if success else "UPDATE whisper_events SET lease_until=0"
            con.execute(statement + " WHERE scope=? AND id=? AND lease_until=?", (self.scope, *receipt))


def _local_file(path):
    """Fichier existant, sans lien physique multiple ni redirection sur le trajet."""
    if not path.is_absolute() or path.as_posix().startswith("//") or ".." in path.parts:
        raise ValueError("Chemin local absolu requis")
    if os.name == "nt":
        import ctypes
        if not re.fullmatch("[a-zA-Z]:", path.drive):
            raise ValueError("Lecteur invalide")
        if ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(path.anchor)) not in (2, 3, 6):
            raise ValueError("Lecteur non local")
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Lien refusé")
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("Fichier ordinaire requis")
    return info


def _strict_daily(pairs):
    if len(pairs) != 2 or {key for key, _ in pairs} != {"version", "queue"}:
        raise ValueError("Configuration quotidienne invalide")
    return dict(pairs)


class DailyOutbox(Outbox):
    """Producteur direct. Seul le pilote local retire les événements."""
    limit = 512
    ttl = 86400
    scope = "daily-v1"

    def __init__(self, config):
        self.config = config
        self.signature = _local_file(config)
        self.raw = self._read_config()
        data = json.loads(self.raw.decode("utf-8"), object_pairs_hook=_strict_daily)
        if not isinstance(data, dict) or type(data["version"]) is not int or data["version"] != 1:
            raise ValueError("Version quotidienne inconnue")
        if not isinstance(data["queue"], str):
            raise ValueError("Chemin invalide")
        self.path = Path(data["queue"])
        if self.path.name != "daily.sqlite":
            raise ValueError("Nom de file invalide")
        self.identity = _local_file(self.path)
        self.now = time.time
        with self._transaction() as con:
            if not con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='whisper_events'").fetchone():
                raise ValueError("Table absente")
            con.execute("SELECT id,scope,uid,phase,seq,expires,lease_until FROM whisper_events LIMIT 0")

    def _read_config(self):
        # Un profil déjà actif perd immédiatement son droit de déposer si le
        # dossier ou sa configuration est déplacé, même sans rechargement.
        current = _local_file(self.config)
        if not os.path.samestat(current, self.signature):
            raise ValueError("Configuration remplacée")
        with self.config.open("rb") as stream:
            if not os.path.samestat(self.signature, os.fstat(stream.fileno())):
                raise ValueError("Configuration remplacée")
            raw = stream.read(8193)
        if len(raw) > 8192:
            raise ValueError("Configuration trop longue")
        return raw

    @contextmanager
    def _transaction(self):
        deadline = time.monotonic() + 0.05
        if self._read_config() != self.raw:
            raise ValueError("Configuration modifiée")
        if not os.path.samestat(_local_file(self.path), self.identity):
            raise ValueError("File remplacée")
        # mode=rw interdit à SQLite de recréer une file disparue.
        con = sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True, timeout=0)
        try:
            if not os.path.samestat(_local_file(self.path), self.identity):
                raise ValueError("File remplacée")
            with con:
                remaining = int((deadline - time.monotonic()) * 1000)
                if remaining <= 0:
                    raise TimeoutError("File indisponible")
                con.execute("PRAGMA trusted_schema=OFF")
                con.execute("PRAGMA busy_timeout=" + str(remaining))
                con.execute("BEGIN IMMEDIATE")
                con.execute("PRAGMA busy_timeout=0")
                con.set_progress_handler(lambda: int(time.monotonic() >= deadline), 100)
                yield con
                if self._read_config() != self.raw:
                    raise ValueError("Configuration retirée")
                if time.monotonic() >= deadline:
                    raise TimeoutError("Délai de dépôt dépassé")
        finally:
            con.close()

    def _prune(self, con):
        now = int(self.now())
        con.execute("DELETE FROM whisper_events WHERE scope=? AND expires<=?", (self.scope, now))
        return now


class Rejected(OSError):
    """Refus local explicite. Suspendre les envois de cette instance."""


def local_sender(env):
    key = env.get("WHISPER_HERMES_KEY", "")
    port = env.get("WHISPER_PORT", "8788")
    if not re.fullmatch(r"wsk_[0-9a-f]{10}\.[A-Za-z0-9_-]{24,256}", key):
        return None
    if not re.fullmatch("[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        return None

    def send(event):
        data = event["data"]
        body = json.dumps(event, ensure_ascii=False).encode("utf-8")
        headers = {"Authorization": "Bearer " + key, "Content-Type": "application/json",
                   "Idempotency-Key": "hermes:" + data["task_id"] + ":" + str(data["seq"])}
        for attempt in range(2):
            client = HTTPConnection("127.0.0.1", int(port), timeout=0.65)
            try:
                client.request("POST", "/v1/ingest/hermes", body=body, headers=headers)
                response = client.getresponse()
                if response.status in (200, 201):
                    ack = json.loads(response.read(65536))
                    if isinstance(ack, dict) and isinstance(ack.get("id"), str) and ack["id"]:
                        return
                elif response.status < 500:
                    raise Rejected("Requête locale refusée")
            except Rejected:
                raise
            except (OSError, HTTPException, ValueError):
                pass
            finally:
                client.close()
            if not attempt:
                time.sleep(0.12)
        raise OSError("Emission locale impossible")

    return send


class Observer:
    """File courte et ordonnée. Le fil de l'agent n'attend aucune réponse HTTP."""
    captions = CAPTIONS

    def __init__(self, send, outbox=None, salt=None):
        self.send = send
        self.guard = threading.Lock()
        self.salt = salt or os.urandom(32)
        self.turns = OrderedDict()
        self.events = queue.Queue(maxsize=128)
        self.errors = 0
        self.worker = None

        self.outbox = outbox
        self.wake = threading.Event()
        self.stop = threading.Event()
        if self.outbox and self.send:
            self.worker = threading.Thread(target=self._drain, name="whisper-outbox", daemon=True)
            self.worker.start()

    def _drain(self):
        delay = 2
        while not self.stop.is_set():
            try:
                self.wake.clear()
                claimed = self.outbox.claim()
                if not claimed:
                    self.wake.wait(2)
                    continue
                receipt, event = claimed
                try:
                    self.send(event)
                except Exception as exc:
                    self.errors += 1
                    self.outbox.finish(receipt, False)
                    if isinstance(exc, Rejected):
                        return
                    self.stop.wait(delay)
                    delay = min(30, delay * 2)
                    continue
                self.outbox.finish(receipt, True)
                delay = 2
            except (sqlite3.Error, ValueError, OSError):
                self.errors += 1
                self.stop.wait(2)

    def close(self):
        if self.outbox and self.worker:
            self.stop.set()
            self.wake.set()
            self.worker.join(timeout=2)

    def _deliver(self):
        while True:
            try:
                event = self.events.get(timeout=2)
            except queue.Empty:
                with self.guard:
                    if self.events.empty():
                        self.worker = None
                        return
                continue
            try:
                self.send(event)
            except Exception:
                self.errors += 1
            finally:
                self.events.task_done()

    def flush(self, timeout=1.5):
        if self.send is None:
            return True
        end = time.monotonic() + timeout
        while True:
            try:
                if not (self.outbox.pending() if self.outbox else self.events.unfinished_tasks):
                    return True
            except sqlite3.Error:
                pass
            if time.monotonic() >= end:
                return False
            time.sleep(0.01)

    def _publish(self, session, turn, phase):
        if (self.send is None and self.outbox is None) or not isinstance(turn, str) or not turn.strip():
            return
        # Les identifiants bruts ne sont jamais déposés dans les files.
        raw = json.dumps([str(session or ""), turn]).encode()
        uid = hmac.new(self.salt, raw, sha256).hexdigest()[:32]
        with self.guard:
            known = self.turns.get(uid)
            if (phase == "started" and known) or (phase != "started" and known != "started"):
                return
            try:
                if self.outbox:
                    if not self.outbox.put(uid, phase):
                        self.errors += 1
                        return
                    if self.send:
                        self.wake.set()
                else:
                    self.events.put_nowait(make_event(uid, phase))
            except (queue.Full, sqlite3.Error, OSError, ValueError):
                self.errors += 1
                return
            self.turns[uid] = phase
            self.turns.move_to_end(uid)
            if len(self.turns) > 2048:
                self.turns.popitem(last=False)
            if not self.outbox and self.worker is None:
                self.worker = threading.Thread(target=self._deliver, name="whisper-local", daemon=True)
                self.worker.start()

    def begin(self, session_id=None, turn_id=None, **kwargs):
        self._publish(session_id, turn_id, "started")

    def end(self, session_id=None, turn_id=None, completed=False, interrupted=False, failed=False, **kwargs):
        phase = "cancelled" if interrupted else "failed" if failed else "completed" if completed else "unknown"
        self._publish(session_id, turn_id, phase)


def configured_observer(env):
    config = Path(__file__).with_name("daily.json")
    # Seule une absence confirmée autorise le transport d'origine. Un lien
    # cassé est présent pour lstat(), puis refusé par le chemin de lecture.
    try:
        try:
            config.lstat()
        except FileNotFoundError:
            pass
        else:
            return Observer(None, DailyOutbox(config))
    except (sqlite3.Error, OSError, ValueError, TypeError, RecursionError, OverflowError):
        observer = Observer(None)
        observer.errors = 1
        return observer
    send = local_sender(env)
    path = env.get("WHISPER_HERMES_OUTBOX")
    if not path or not send:
        return Observer(send)
    try:
        key, port = env["WHISPER_HERMES_KEY"], env.get("WHISPER_PORT", "8788")
        box = Outbox(path, key, port)
        salt = hmac.new(key.encode(), ("whisper.turn.v1:" + str(int(port))).encode(), sha256).digest()
        return Observer(send, box, salt)
    except (sqlite3.Error, OSError, ValueError):
        observer = Observer(None)
        observer.errors = 1
        return observer


def register(ctx):
    observer = configured_observer(os.environ)
    ctx.register_hook("pre_llm_call", observer.begin)
    ctx.register_hook("on_session_end", observer.end)
    if observer.send:
        atexit.register(observer.close)
        atexit.register(observer.flush)
