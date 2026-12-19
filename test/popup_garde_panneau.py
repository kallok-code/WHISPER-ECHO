#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""EVALS garde du panneau AWEN ECHO (sans GUI) — relance si le panneau a disparu.

Constat 2026-12-18 : crash tcl90.dll (0x80000003) du panneau awen_multi_agents.py,
aucune relance. La garde doit : relancer si absent, ne rien faire si vivant,
ne pas relancer en --sans-relance, signaler psutil absent.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS = os.path.join(RACINE, "scripts")
sys.path.insert(0, SCRIPTS)
import awen_echo_garde_panneau as g  # noqa: E402

PY = sys.executable
SCRIPT = os.path.join(SCRIPTS, "awen_echo_garde_panneau.py")


class TestGardePanneau(unittest.TestCase):
    def test_absent_relance(self):
        with patch.object(g, "panneaux", return_value=[]), \
             patch.object(g, "relancer", return_value=4321) as r:
            evt = g.une_passe(journaliser=False)
        self.assertEqual(evt.get("action"), "relance")
        self.assertEqual(evt.get("relance_pid"), 4321)
        self.assertEqual(r.call_count, 1)

    def test_present_ne_relance_pas(self):
        with patch.object(g, "panneaux", return_value=[123]), \
             patch.object(g, "relancer") as r:
            evt = g.une_passe(journaliser=False)
        self.assertNotIn("action", evt)
        self.assertEqual(r.call_count, 0)
        self.assertEqual(evt["panneaux"], [123])

    def test_sans_relance(self):
        with patch.object(g, "panneaux", return_value=[]), patch.object(g, "relancer") as r:
            evt = g.une_passe(relancer_si_absent=False, journaliser=False)
        self.assertNotIn("action", evt)
        self.assertEqual(r.call_count, 0)

    def test_psutil_absent(self):
        with patch.object(g, "panneaux", return_value=None):
            evt = g.une_passe(journaliser=False)
        self.assertEqual(evt.get("erreur"), "psutil absent")

    def test_relance_en_echec(self):
        with patch.object(g, "panneaux", return_value=[]), \
             patch.object(g, "relancer", side_effect=OSError("pythonw absent")):
            evt = g.une_passe(journaliser=False)
        self.assertEqual(evt.get("action"), "echec")
        self.assertIn("pythonw", evt.get("erreur", ""))

    def test_journal_ecrit(self):
        with tempfile.TemporaryDirectory() as d:
            j = os.path.join(d, "garde.jsonl")
            with patch.object(g, "panneaux", return_value=[7]), patch.object(g, "JOURNAL", j):
                g.une_passe()
            with open(j, encoding="utf-8") as f:
                lignes = [json.loads(x) for x in f if x.strip()]
        self.assertEqual(len(lignes), 1)
        self.assertEqual(lignes[0]["panneaux"], [7])

    def test_cli_une_passe(self):
        r = subprocess.run([PY, "-B", SCRIPT, "--une-passe", "--sans-relance"],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        evt = json.loads(r.stdout.strip().splitlines()[-1])
        self.assertIn("ts", evt)


if __name__ == "__main__":
    unittest.main(verbosity=2)
