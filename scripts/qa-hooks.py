"""Essais hors ligne avec doublures et récepteur éphémère sur 127.0.0.1."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import shutil
import time
from unittest.mock import patch
import secrets
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

import importlib.util
from pathlib import Path
import threading
import unittest

root = Path(__file__).resolve().parents[1]
# Les essais n'importent jamais une configuration quotidienne du poste.
isolated = TemporaryDirectory()
test_root = Path(isolated.name).resolve()
shutil.copyfile(root / "integrations/hermes/whisper-echo/__init__.py", test_root / "__init__.py")
spec = importlib.util.spec_from_file_location("whisper_test", test_root / "__init__.py")
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)
unittest.addModuleCleanup(isolated.cleanup)


class HookTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.w = plugin.Observer(self.calls.append)
        self.private = dict(user_message="prive-test", model="secret-test", session_id="session-test",
                            assistant_response="prive-test", conversation_history=["secret-test"])

    def test_interleaving_late_retry_and_privacy(self):
        for i in ['one','two','one']:
            self.assertIsNone(self.w.begin(turn_id=i, **self.private))
        self.w.end(turn_id="two", failed=True, completed=False, **self.private)
        self.w.end(turn_id="one", completed=True, **self.private)
        self.w.end(turn_id="two", completed=True, **self.private)
        self.w.begin(turn_id="two", **self.private)
        self.assertTrue(self.w.flush(2))
        self.assertEqual([k["data"]["phase"] for k in self.calls], ["started","started","failed","completed"])
        a,b,c,d = [k['data']['task_id'] for k in self.calls]
        self.assertEqual((a,b),(d,c))
        self.assertNotEqual(a,b)
        for raw in self.private.values():
            self.assertNotIn(str(raw), str(self.calls))
        self.assertNotIn("pct",str(self.calls))

    def test_interrupt_and_missing_identity(self):
        self.w.end(session_id="orphan", completed=True)
        self.w.begin()
        self.w.begin(turn_id="example", **self.private)
        self.w.end(turn_id="example", completed=True, interrupted=True, **self.private)
        self.assertTrue(self.w.flush(2))
        self.assertEqual([x["data"]["phase"] for x in self.calls],["started","cancelled"])

    def test_receiver_down_and_time_bound(self):
        entered,release = threading.Event(),threading.Event()
        def offline(x):
            entered.set()
            release.wait(2)
            raise OSError("simulated")
        o=plugin.Observer(offline)
        o.begin(turn_id="turn", **self.private)
        self.assertTrue(entered.wait(1))
        o.end(turn_id="turn", failed=True, **self.private)
        self.assertFalse(o.flush(0.01))
        release.set()
        self.assertTrue(o.flush(2))
        self.assertEqual(o.errors,2)

    def test_invalid_credentials(self):
        self.assertIsNone(plugin.local_sender({"WHISPER_HERMES_KEY":"wadm_invalid"}))
        self.assertIsNone(plugin.local_sender({"WHISPER_HERMES_KEY":"wsk_"+"a"*10+"."+"t"*30,
                                               "WHISPER_PORT":"http://example.invalid"}))



def synthetic_key():
    return "wsk_" + secrets.token_hex(5) + "." + secrets.token_hex(20)


class DurableTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.file = Path(temp.name) / "test é.db"
        self.key = synthetic_key()
        self.now = 100
        self.uid = "a" * 32
        self.box = self.open_box()

    def open_box(self, key=None, port=8788):
        return plugin.Outbox(self.file, key or self.key, port, now=lambda: self.now)

    def test_scopes_order_and_expired_lease(self):
        self.assertTrue(self.box.put(self.uid, "started"))
        self.assertTrue(self.box.put(self.uid, "completed"))
        self.assertFalse(self.box.put(self.uid, "failed"))
        self.assertFalse(self.box.put(self.uid, "started"))
        for other in (self.open_box(synthetic_key()), self.open_box(port=8789)):
            self.assertIsNone(other.claim())
            self.assertEqual(other.pending(), 0)
            self.assertTrue(other.put(self.uid, "started"))
            receipt, _ = other.claim()
            other.finish(receipt, True)
        first, event = self.box.claim()
        again = self.open_box()
        self.assertIsNone(again.claim())
        self.now += self.box.lease
        second, retry = again.claim()
        self.assertEqual(event, retry)
        self.box.finish(first, True)
        self.assertEqual(again.pending(), 2)
        again.finish(second, True)
        self.assertEqual(self.box.claim()[1]["data"]["phase"], "completed")

    def test_bound_and_ttl_do_not_refresh_duplicate(self):
        self.box.limit = 2
        self.assertTrue(self.box.put(self.uid, "started"))
        self.now += 1
        self.assertTrue(self.box.put(self.uid, "started"))
        self.assertTrue(self.box.put(self.uid, "cancelled"))
        self.assertFalse(self.box.put("b" * 32, "started"))
        self.now += self.box.ttl - 1
        self.assertEqual(self.box.pending(), 1)
        self.now += 1
        self.assertIsNone(self.box.claim())
        self.assertTrue(self.box.put("b" * 32, "started"))

    def test_rejected_path_no_fallback_and_strict_fields(self):
        env = {"WHISPER_HERMES_KEY": self.key, "WHISPER_HERMES_OUTBOX": "relative.db"}
        invalid = plugin.configured_observer(env)
        self.assertIsNone(invalid.send)
        self.assertEqual(invalid.errors, 1)
        with self.assertRaises(ValueError):
            self.box.put("user text", "started")
        with self.assertRaises(ValueError):
            self.box.put(self.uid, "user text")
        self.assertEqual(self.box.pending(), 0)
        unrelated = self.file.with_name("other.db")
        con = sqlite3.connect(unrelated)
        try:
            con.execute("CREATE TABLE other (i INTEGER)")
            env["WHISPER_HERMES_OUTBOX"] = str(unrelated)
            self.assertIsNone(plugin.configured_observer(env).send)
            self.assertEqual(con.execute("SELECT name FROM sqlite_master").fetchall(), [("other",)])
        finally:
            con.close()

    def test_pending_http_does_not_hold_the_database_or_agent(self):
        entered, release, returned = threading.Event(), threading.Event(), threading.Event()
        calls = []
        def blocked(event):
            calls.append(event)
            entered.set()
            release.wait(3)

        observer = plugin.Observer(blocked, self.box)
        self.addCleanup(observer.close)
        try:
            observer.begin(turn_id="private-turn")
            self.assertTrue(entered.wait(1))
            def finish():
                observer.end(turn_id="private-turn", failed=True)
                returned.set()
            thread = threading.Thread(target=finish)
            thread.start()
            self.assertTrue(returned.wait(1))
            thread.join(1)
            self.assertEqual(self.box.pending(), 2)
            self.assertFalse(observer.flush(0.02))
        finally:
            release.set()
        self.assertTrue(observer.flush(2))
        self.assertEqual([e["data"]["seq"] for e in calls], [1, 2])

    def test_rejected_head_waits_for_reopen(self):
        attempts = []
        def refuse(event):
            attempts.append(event)
            raise plugin.Rejected("refus de test")

        observer = plugin.Observer(refuse, self.box)
        self.addCleanup(observer.close)
        observer.begin(turn_id="local")
        observer.end(turn_id="local", completed=True)
        observer.worker.join(2)
        self.assertFalse(observer.worker.is_alive())
        self.assertEqual(len(attempts), 1)
        self.assertEqual(self.box.pending(), 2)
        self.assertEqual(self.box.claim()[1], attempts[0])

    def test_strict_revalidation_on_reopen(self):
        self.box.put(self.uid, "started")
        con = sqlite3.connect(self.file)
        try:
            with con:
                con.execute("UPDATE whisper_events SET phase='unrecognized'")
        finally:
            con.close()
        with self.assertRaises(ValueError):
            self.open_box().claim()

    def test_receiver_persists_then_loses_ack_across_processes(self):
        attempts, effects = [], {}
        class Receiver(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                identifier = self.headers["Idempotency-Key"]
                attempts.append((self.path, identifier, body))
                duplicate = identifier in effects
                effects.setdefault(identifier, body)
                if len(attempts) <= 2:
                    self.close_connection = True
                    return
                self.send_response(200 if duplicate else 201)
                self.end_headers()
                self.wfile.write(b'{"id":"local-test"}')

        server = HTTPServer(("127.0.0.1", 0), Receiver)
        thread = threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        env = {"WHISPER_HERMES_KEY": self.key, "WHISPER_PORT": str(server.server_port),
               "WHISPER_HERMES_OUTBOX": str(self.file)}
        # Le processus producteur reçoit les paramètres sur son entrée standard.
        child = """
import importlib.util, json, sys, time
spec = importlib.util.spec_from_file_location("qa", sys.argv[1])
p = importlib.util.module_from_spec(spec)
spec.loader.exec_module(p)
o = p.configured_observer(json.load(sys.stdin))
o.begin(session_id="private-session", turn_id="private-turn", user_message="private-content")
o.end(session_id="private-session", turn_id="private-turn", completed=True, assistant_response="private-answer")
deadline = time.monotonic() + 3
while not o.errors and time.monotonic() < deadline:
    time.sleep(0.01)
if o.flush(0.02) or not o.errors or o.outbox.pending() != 2:
    raise SystemExit(1)
o.close()
"""
        subprocess.run([sys.executable, "-I", "-B", "-c", child, spec.origin],
                       input=json.dumps(env), text=True, check=True, timeout=8)
        self.assertEqual(len(attempts), 2)
        self.assertEqual(len(effects), 1)
        binary = self.file.read_bytes()
        for value in ("private-session", "private-turn", "private-content", "private-answer", self.key):
            self.assertNotIn(value.encode(), binary)
            self.assertNotIn(value, str(attempts))
        resumed = plugin.configured_observer(env)
        self.addCleanup(resumed.close)
        self.assertTrue(resumed.flush(3))
        self.assertEqual(len(attempts), 4)
        self.assertEqual(attempts[0], attempts[1])
        self.assertEqual(attempts[0], attempts[2])
        self.assertEqual([e["data"]["seq"] for e in effects.values()], [1, 2])
        self.assertEqual(len({e["data"]["task_id"] for e in effects.values()}), 1)
        for path, identifier, event in attempts:
            self.assertEqual(path, "/v1/ingest/hermes")
            self.assertEqual(set(event), {"title", "message", "level", "data"})
            self.assertEqual(set(event["data"]), {"phase", "seq", "task_id"})
            self.assertEqual(identifier, "hermes:{}:{}".format(event["data"]["task_id"], event["data"]["seq"]))
        self.assertEqual(resumed.outbox.pending(), 0)


class DailyTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.queue = self.home / "daily.sqlite"
        self.folder = self.home / "plugins" / "whisper-echo"
        self.folder.mkdir(parents=True)
        self.config = self.folder / "daily.json"
        # Seul le code est copié vers le profil de test.
        shutil.copyfile(spec.origin, self.folder / "__init__.py")
        mod = importlib.util.spec_from_file_location("daily_test", self.folder / "__init__.py")
        self.plugin = importlib.util.module_from_spec(mod)
        mod.loader.exec_module(self.plugin)
        self.env = {"WHISPER_HERMES_KEY": synthetic_key(), "WHISPER_PORT": "8788"}
        self.connect = patch.object(self.plugin, "local_sender", side_effect=AssertionError("transport HTTP"))
        self.connect.start()
        self.addCleanup(self.connect.stop)
        self.write_config()
        self.execute("""CREATE TABLE whisper_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, uid TEXT NOT NULL,
            phase TEXT NOT NULL, seq INTEGER NOT NULL, expires INTEGER NOT NULL,
            lease_until INTEGER NOT NULL DEFAULT 0, UNIQUE(scope,uid,seq))""")

    def execute(self, sql, params=()):
        con = sqlite3.connect(self.queue)
        try:
            with con:
                return con.execute(sql, params).fetchall()
        finally:
            con.close()

    def write_config(self, **options):
        data = {"version": 1, "queue": str(self.queue)}
        data.update(options)
        self.config.write_text(json.dumps(data), encoding="utf-8")

    def muted(self):
        observer = self.plugin.configured_observer(self.env)
        observer.begin(turn_id="private-turn")
        self.assertIsNone(observer.send)
        self.assertIsNone(observer.outbox)
        self.assertIsNone(observer.worker)
        self.assertTrue(observer.flush(0))

    def test_private_daily_local_no_send_no_worker_or_flush(self):
        start = int(time.time())
        for env in ({}, self.env):
            observer = self.plugin.configured_observer(env)
            self.assertIsNone(observer.send)
            self.assertIsNone(observer.worker)
            args = dict(session_id="forbidden-session", turn_id="forbidden-turn",
                        conversation_history=["forbidden-content"], user_message="forbidden-content")
            observer.begin(**args)
            observer.begin(**args)
            observer.end(completed=True, **args)
            observer.end(interrupted=True, **args)
            self.assertTrue(observer.flush(0))
            self.assertEqual(observer.errors, 0)
        rows = self.execute("SELECT scope,uid,phase,seq,expires,lease_until FROM whisper_events ORDER BY id")
        self.assertEqual([(r[2], r[3]) for r in rows], [("started", 1), ("completed", 2)] * 2)
        self.assertEqual(rows[0][1], rows[1][1])
        self.assertNotEqual(rows[0][1], rows[2][1])
        for scope, uid, _, _, expires, lease in rows:
            self.assertEqual(scope, "daily-v1")
            self.assertRegex(uid, r"^[a-f0-9]{32}$")
            self.assertTrue(start + 86400 <= expires <= int(time.time()) + 86400)
            self.assertEqual(lease, 0)
        for token in (b"forbidden-", self.env["WHISPER_HERMES_KEY"].encode()):
            self.assertNotIn(token, self.queue.read_bytes())

    def test_strict_config_no_network_fallback(self):
        for raw in ('', '[]', '{}', '{', '{"version":1,"version":1,"queue":' + json.dumps(str(self.queue)) + '}'):
            self.config.write_text(raw, encoding="utf-8")
            self.muted()
        for options in ({"version": True}, {"version": 1.0}, {"version": 2}, {"extra": 1},
                        {"queue": 3}, {"queue": "daily.sqlite"}, {"queue": "//invalid/daily.sqlite"},
                        {"queue": str(self.home / "other.db")}):
            self.write_config(**options)
            self.muted()
        self.assertEqual(self.execute("SELECT count(*) FROM whisper_events"), [(0,)])

    def test_no_creation_no_fallback_if_queue_disappears_or_has_wrong_schema(self):
        observer = self.plugin.configured_observer(self.env)
        self.queue.unlink()
        observer.begin(turn_id="discard")
        self.assertEqual(observer.errors, 1)
        self.muted()
        self.assertFalse(self.queue.exists())
        self.queue.touch()
        self.muted()
        self.assertEqual(self.queue.stat().st_size, 0)
        self.execute("CREATE TABLE whisper_events(other_column INTEGER)")
        self.muted()
        self.queue.unlink()
        self.queue.mkdir()
        self.muted()

    def test_plugin_retired_mid_session_and_redirect_refused(self):
        observer = self.plugin.configured_observer(self.env)
        observer.begin(turn_id="one")
        original = self.config.stat()
        self.write_config(queue=str(self.home / "other" / "daily.sqlite"))
        os.utime(self.config, ns=(original.st_atime_ns, original.st_mtime_ns))
        observer.end(turn_id="one", completed=True)
        self.assertEqual(observer.errors, 1)
        self.write_config()
        self.folder.rename(self.home / "disabled")
        observer.begin(turn_id="two")
        observer.end(turn_id="one", completed=True)
        self.assertEqual(observer.errors, 3)
        self.assertIsNone(observer.worker)
        self.assertTrue(observer.flush(0))
        self.assertEqual(self.execute("SELECT phase FROM whisper_events"), [("started",)])

    def test_hardlinks_and_changed_file_identity(self):
        observer = self.plugin.configured_observer({})
        other = self.queue.with_name("copy.db")
        other.hardlink_to(self.queue)
        self.muted()
        other.unlink()
        renamed = self.queue.rename(other)
        shutil.copyfile(renamed, self.queue)
        observer.begin(turn_id="discard")
        self.assertEqual(self.execute("SELECT count(*) FROM whisper_events"), [(0,)])
        self.config.with_name("config-copy").hardlink_to(self.config)
        self.muted()

    def test_symbolic_links_rejected(self):
        other = self.queue.rename(self.home / "real.db")
        try:
            self.queue.symlink_to(other)
        except OSError:
            # Un poste Windows standard peut interdire la création de liens symboliques.
            self.assertFalse(self.queue.exists())
            self.muted()
            return
        self.muted()
        self.queue.unlink()
        other.rename(self.queue)
        linked = self.home / "linked"
        linked.symlink_to(self.home, target_is_directory=True)
        self.write_config(queue=str(linked / "daily.sqlite"))
        self.muted()
        self.write_config()
        self.config.rename(self.home / "actual.json")
        self.config.symlink_to(self.home / "actual.json")
        self.muted()

    def test_full_queue_expiry_and_database_lock(self):
        observer = self.plugin.configured_observer({})
        self.execute("""WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<512)
                       INSERT INTO whisper_events(scope,uid,phase,seq,expires)
                       SELECT 'daily-v1',printf('%032x',i),'started',1,? FROM n""", (int(time.time())+120,))
        observer.begin(turn_id="overflow")
        self.assertEqual(observer.errors, 1)
        self.execute("UPDATE whisper_events SET expires=0 WHERE id=1")
        observer.begin(turn_id="recovery")
        self.assertEqual(self.execute("SELECT count(*) FROM whisper_events"), [(512,)])
        self.assertEqual(self.execute("SELECT max(id) FROM whisper_events"), [(513,)])
        lock = sqlite3.connect(self.queue)
        try:
            lock.execute("BEGIN IMMEDIATE")
            start = time.monotonic()
            observer.begin(turn_id="locked")
            self.assertLess(time.monotonic() - start, 0.3)
            self.assertEqual(observer.errors, 2)
        finally:
            lock.close()


if __name__ == "__main__":
    unittest.main()
