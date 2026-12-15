"""Essais hors ligne. Ni microphone, ni service vocal, ni profil du poste."""
from contextlib import chdir, closing, redirect_stderr, redirect_stdout
from io import BytesIO, StringIO
import json
import os
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "modules" / "popup-awen-echo"))
with patch.dict(os.environ, {}, clear=True):
    import awen_echo_voice_loop as voice
    import awen_lock_progress_updater as progress


class Privacy(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.enterContext(chdir(self.dir))
        self.enterContext(patch.dict(os.environ, {"AWEN_POPUP_DIR": str(self.dir)}))
        self.enterContext(patch.object(voice, "MIC", "micro-fictif"))
        self.http = self.enterContext(patch.object(voice, "HTTPConnection"))
        self.run = self.enterContext(patch.object(voice.subprocess, "run"))
        self.enterContext(patch.object(progress, "DIR", self.dir))
        self.db = self.dir / "état #1.sqlite"
        self.enterContext(patch.object(progress, "DB", str(self.db)))

    def loop(self, *args, expected=0):
        output, errors = StringIO(), StringIO()
        with patch.object(sys, "argv", ["loop", *args]), redirect_stdout(output), redirect_stderr(errors):
            self.assertEqual(voice.main(), expected)
        self.assertNotIn("micro-fictif", errors.getvalue())
        self.assertNotIn("confidentiel", errors.getvalue())
        return json.loads(output.getvalue()) if not expected else output.getvalue()

    def test_no_asr_by_default(self):
        self.run.return_value.stdout = b"\x00\x08" * 16000
        result = self.loop()
        self.assertFalse(result["silence"])
        self.assertNotIn("text", result)
        self.assertEqual(self.run.call_args.args[0][-1], "pipe:1")
        self.run.return_value.stdout = bytes(32000)
        self.assertTrue(self.loop("--avec-texte")["silence"])
        self.http.assert_not_called()

    def test_tts_without_disk(self):
        player = Mock(SND_MEMORY=1, SND_NODEFAULT=2)
        self.run.return_value.stdout = bytes(32000)
        response = self.http.return_value.getresponse.return_value.__enter__.return_value
        response.status, response.read.return_value = 200, b"synthetic"
        with patch.dict(sys.modules, {"winsound": player}):
            self.assertTrue(self.loop("--texte", "confidentiel")["silence"])
        self.http.assert_called_once_with("127.0.0.1", 8783, timeout=90)
        player.PlaySound.assert_called_once_with(b"synthetic", 3)
        self.assertFalse(list(self.dir.iterdir()))

    def test_asr_explicit_segments_only_in_memory(self):
        self.run.return_value.stdout = b"\x00\x08" * (16000 * 13)
        response = self.http.return_value.getresponse.return_value.__enter__.return_value
        response.status = 200
        response.read.return_value = b'{"text":"confidentiel"}'
        result = self.loop("--avec-texte")
        self.assertEqual(result["text"], "confidentiel confidentiel")
        self.http.assert_called_with("127.0.0.1", 8794, timeout=60)
        counts = []
        for call in self.http.return_value.request.call_args_list:
            self.assertEqual(call.args, ("POST", "/transcribe"))
            with wave.open(BytesIO(call.kwargs["body"]), "rb") as w:
                counts.append(w.getnframes())
        self.assertEqual(counts, [192000, 16000])
        self.assertFalse(list(self.dir.iterdir()))

    def test_no_redirect_or_sensitive_error(self):
        self.run.return_value.stdout = b"\x00\x08" * 16000
        self.http.return_value.getresponse.return_value.__enter__.return_value.status = 307
        self.assertEqual(self.loop("--avec-texte", expected=1), "")
        self.assertEqual(self.http.call_count, 1)
        self.run.side_effect = RuntimeError("micro-fictif confidentiel")
        self.assertEqual(self.loop(expected=1), "")

    def test_no_implicit_session(self):
        with patch.object(progress.sqlite3, "connect") as connect:
            with self.assertRaises(SystemExit):
                progress.actualiser()
            connect.assert_not_called()

    def test_selection_is_exact_and_final_is_preserved(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("CREATE TABLE sessions(id TEXT, message_count INTEGER, last_activity_at REAL, title TEXT)")
            db.executemany("INSERT INTO sessions VALUES(?,?,?,?)", [
                ("choix", 5, 1, "confidentiel"), ("autre", 901, 5, "exclu"), ("second", 4, 3, "titre")])
            db.commit()
        initial = self.db.read_bytes()
        first, second = self.dir / "LOCK_PROGRESS.json", self.dir / "LOCK_PROGRESS_SESSION1.json"
        with patch.object(progress, "S2", "choix"):
            progress.actualiser()
            state = json.loads(first.read_text("utf-8"))
            self.assertEqual(state["etape"], "LOCK")
            self.assertIsNone(state["pct"])
            self.assertTrue(state["message"].startswith("5 msgs"))
            self.assertFalse(second.exists())
            with self.assertRaises(ValueError):
                progress.lire("autre")
            first.write_text('{"final":true}', encoding="utf-8")
            with patch.object(progress, "S1", "absent"):
                progress.actualiser()
                self.assertFalse(second.exists())
            with patch.object(progress, "S1", "second"), patch.object(progress, "TITRE", True):
                progress.actualiser()
                self.assertEqual(json.loads(second.read_text("utf-8"))["etape"], "TITRE")
            self.assertEqual(json.loads(first.read_text("utf-8")), {"final": True})
        self.assertEqual(self.db.read_bytes(), initial)


if __name__ == "__main__":
    unittest.main()
