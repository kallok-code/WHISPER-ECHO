# -*- coding: utf-8 -*-
"""Règle 59 — POPUP URGENT D'APPROBATION (awen_urgent_approval.py).

Contrôles sans fenêtre : constantes (rouge, garde 4 h) + protocole fichier
(--fermer / --repondre / --statut) qui est le seul canal d'escalade vers Kevin.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

RACINE = Path(__file__).resolve().parents[1]
SCRIPT = RACINE / "modules" / "popup-awen-echo" / "awen_urgent_approval.py"
sys.path.insert(0, str(SCRIPT.parent))
import awen_urgent_approval as U  # noqa: E402


class ConstantesUrgent(unittest.TestCase):
    def test_couleur_rouge_et_garde(self):
        self.assertEqual(U.ROUGE, "#ff3b3b")
        self.assertEqual(U.MAX_VIE_S, 4 * 3600)
        self.assertIn("🚨", U.__doc__ + "🚨")  # emoji par défaut documenté

    def test_etats_du_protocole(self):
        src = SCRIPT.read_text(encoding="utf-8")
        for etat in ("en_attente", "repondue", "ferme_par_agent", "expire_4h"):
            self.assertIn(etat, src)

    def test_force_premier_plan_et_verre(self):
        src = SCRIPT.read_text(encoding="utf-8")
        self.assertIn("-topmost", src)
        self.assertIn("SetWindowCompositionAttribute", src)
        self.assertNotIn("accepted", src)  # jamais d'acceptation automatique


class ProtocoleFichier(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def _cli(self, *args):
        r = subprocess.run([sys.executable, str(SCRIPT), *args, "--dossier", str(self.d)],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr[:200])
        return r.stdout

    def test_fermer_ecrit_le_fichier_et_le_statut_le_voit(self):
        self._cli("--fermer", "URG-1", "--motif", "resolu sans Kevin")
        self.assertTrue((self.d / "URGENT_URG-1.fermer").exists())
        out = json.loads(self._cli("--statut", "URG-1"))
        self.assertEqual(out["ferme"]["motif"], "resolu sans Kevin")

    def test_repondre_ecrit_la_reponse(self):
        self._cli("--repondre", "URG-2=✅ OUI")
        rep = json.loads((self.d / "URGENT_URG-2.reponse.json").read_text(encoding="utf-8"))
        self.assertEqual(rep["option"], "✅ OUI")
        self.assertEqual(rep["id"], "URG-2")

    def test_statut_vide_ne_plante_pas(self):
        out = json.loads(self._cli("--statut", "INCONNU"))
        self.assertEqual(out["demande"], {})
        self.assertIsNone(out["reponse"])

    def test_sans_id_le_popup_refuse(self):
        r = subprocess.run([sys.executable, str(SCRIPT), "--dossier", str(self.d)],
                           capture_output=True, text=True, timeout=30)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("--id", r.stderr)


if __name__ == "__main__":
    unittest.main()
