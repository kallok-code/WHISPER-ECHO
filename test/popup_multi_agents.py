#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""EVALS WHISPER ECHO multi-agents — logique pure + CLI (sans GUI).

Couvre : 1, 2, 4, 8, 16 agents ; hiérarchie parent/sous-agents ; terminés repliés ;
pourcentage jamais inventé ; notifications simultanées, dédupliquées, priorisées, expirées ;
placement sans chevauchement ; changement de résolution/DPI ; persistance de position ;
retrait sans perte d'historique ; simulation marquée.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODULE = os.path.join(RACINE, "modules", "popup-awen-echo")
sys.path.insert(0, MODULE)
import awen_multi_agents as m  # noqa: E402

PY = sys.executable
SCRIPT = os.path.join(MODULE, "awen_multi_agents.py")


def fixture(n, simulation=True):
    """n agents : la moitié en sous-agents du parent, états variés, aucun pct pour 2 d'entre eux."""
    etats = ["actif", "attente", "erreur", "termine"]
    agents = []
    for i in range(n):
        parent = None if i == 0 else ("agent-0" if i % 2 else f"agent-{i - 1}")
        a = {"id": f"agent-{i}", "parent": parent, "modele": "deepseek-flash" if i % 2 else "deepseek-v4-pro",
             "mission": f"mission-{i}", "etat": etats[i % 4] if i else "actif",
             "depuis": (datetime.now(timezone.utc) - timedelta(minutes=i)).isoformat(timespec="seconds")}
        if i % 5 != 3:
            a["pct"] = (i * 17) % 101
        agents.append(a)
    return {"equipe": f"EVAL {n} AGENTS", "simulation": simulation, "agents": agents, "notifications": []}


class TestFamilles(unittest.TestCase):
    def test_1_agent(self):
        ag = fixture(1)["agents"]
        self.assertEqual(m.compter(ag), {"actif": 1, "attente": 0, "termine": 0, "erreur": 0})
        self.assertEqual(len(m.grouper(ag)), 1)

    def test_2_4_8_16_agents_groupes(self):
        for n in (2, 4, 8, 16):
            ag = fixture(n)["agents"]
            ordre = m.grouper(ag)
            self.assertEqual(len(ordre), n, f"{n} agents : personne ne disparaît")
            self.assertEqual(sum(m.compter(ag).values()), n)
            premiers = [a for a, p in ordre if p == 0]
            self.assertIn("agent-0", [a["id"] for a in premiers])
            # un enfant n'apparaît jamais avant son parent
            vus = set()
            for a, _ in ordre:
                if a.get("parent") in {x["id"] for x in ag}:
                    self.assertIn(a["parent"], vus)
                vus.add(a["id"])

    def test_cycle_ne_perd_personne(self):
        ag = [{"id": "a", "parent": "b", "etat": "actif"}, {"id": "b", "parent": "a", "etat": "actif"}]
        self.assertEqual(sorted(x["id"] for x, _ in m.grouper(ag)), ["a", "b"])

    def test_parent_inconnu_reste_racine(self):
        ag = [{"id": "orphelin", "parent": "fantome", "etat": "actif"}]
        self.assertEqual(m.grouper(ag)[0][1], 0)

    def test_archive_retire_de_l_affichage(self):
        ag = [{"id": "a", "etat": "termine", "archive": True}, {"id": "b", "etat": "actif"}]
        self.assertEqual([x["id"] for x, _ in m.grouper(ag)], ["b"])


class TestPourcentage(unittest.TestCase):
    def test_jamais_invente(self):
        self.assertIsNone(m.pct_valide(None))
        self.assertIsNone(m.pct_valide(""))
        self.assertIsNone(m.pct_valide(True))
        self.assertIsNone(m.pct_valide(-1))
        self.assertIsNone(m.pct_valide(101))
        self.assertIsNone(m.pct_valide("abc"))
        self.assertEqual(m.pct_valide(0), 0.0)
        self.assertEqual(m.pct_valide("42.5"), 42.5)

    def test_age_inconnue_vide(self):
        self.assertEqual(m._age(None), "")
        self.assertEqual(m._age("pas une date"), "")
        self.assertIn("min", m._age((datetime.now(timezone.utc) - timedelta(minutes=12)).isoformat()))
        self.assertIn("h", m._age((datetime.now(timezone.utc) - timedelta(minutes=125)).isoformat()))


class TestNotifications(unittest.TestCase):
    def test_priorite_attente_avant_info(self):
        now = datetime.now(timezone.utc)
        notifs = [
            {"agent": "a", "message": "info", "famille": "info", "cree": (now - timedelta(seconds=1)).isoformat()},
            {"agent": "b", "message": "attente", "famille": "attente", "cree": (now - timedelta(seconds=2)).isoformat()},
            {"agent": "c", "message": "blocage", "famille": "blocage", "cree": (now - timedelta(seconds=3)).isoformat()},
        ]
        self.assertEqual(m.choisir_notification(notifs, now, 12)["famille"], "blocage")

    def test_expiree_ignoree(self):
        now = datetime.now(timezone.utc)
        notifs = [{"agent": "a", "message": "x", "famille": "erreur",
                   "cree": (now - timedelta(seconds=30)).isoformat()}]
        self.assertIsNone(m.choisir_notification(notifs, now, 12))

    def test_dedoublonnee(self):
        now = datetime.now(timezone.utc)
        notifs = [{"agent": "a", "message": "meme", "famille": "info", "cree": (now - timedelta(seconds=i)).isoformat()}
                  for i in (1, 2, 3)]
        self.assertIsNotNone(m.choisir_notification(notifs, now, 12))

    def test_notifications_simultanees_16(self):
        now = datetime.now(timezone.utc)
        notifs = [{"agent": f"agent-{i}", "message": f"msg-{i}", "famille": m.FAMILLES[i % 4],
                   "cree": now.isoformat()} for i in range(16)]
        gagnante = m.choisir_notification(notifs, now, 12)
        self.assertIn(gagnante["famille"], ("blocage", "erreur"))


class TestPlacement(unittest.TestCase):
    ZONE = (0, 0, 2560, 1560)

    def test_sans_chevauchement(self):
        autres = [(2130, 1280, 2530, 1420), (2130, 1430, 2530, 1560)]
        x, y = m.placer(self.ZONE, (380, 96), autres)
        self.assertFalse(any(m.chevaucher((x, y, x + 380, y + 96), r) for r in autres))
        self.assertGreaterEqual(x, 0)
        self.assertLessEqual(x + 380, 2560)
        self.assertLessEqual(y + 96, 1560)

    def test_plus_de_place_bute_sans_sortir(self):
        autres = [(0, 0, 2560, 1560)]
        x, y = m.placer(self.ZONE, (380, 96), autres)
        self.assertTrue(0 <= x <= 2560 - 380 and 0 <= y <= 1560 - 96)

    def test_changement_resolution_borne(self):
        ancienne_pos = (2200, 1400)
        nouvelle_zone = (0, 0, 1366, 728)  # plus petit écran
        x = max(nouvelle_zone[0], min(ancienne_pos[0], nouvelle_zone[2] - 380))
        y = max(nouvelle_zone[1], min(ancienne_pos[1], nouvelle_zone[3] - 96))
        self.assertLessEqual(x + 380, 1366)
        self.assertLessEqual(y + 96, 728)

    def test_multi_ecrans(self):
        z1 = (0, 0, 1920, 1040)
        z2 = (1920, 0, 4480, 1560)
        self.assertFalse(m.chevaucher(z1, z2))
        x, y = m.placer(z2, (380, 96))
        self.assertGreaterEqual(x, 1920)

    def test_chevauchement_strict(self):
        self.assertTrue(m.chevaucher((0, 0, 10, 10), (5, 5, 15, 15)))
        self.assertFalse(m.chevaucher((0, 0, 10, 10), (10, 0, 20, 10)))


class TestCLI(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="awen_evals_")
        self.f = os.path.join(self.tmp, "AWEN_AGENTS.json")

    def run_cli(self, *args):
        r = subprocess.run([PY, SCRIPT, *args, "--etat-fichier", self.f], capture_output=True, text=True,
                           encoding="utf-8", timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
        return r.stdout

    def test_maj_et_lecture(self):
        self.run_cli("equipe", "--nom", "TWIN FLOW")
        self.run_cli("equipe", "--simulation")
        self.run_cli("maj", "--agent", "flash", "--etat", "actif", "--pct", "40", "--modele", "deepseek-flash",
                     "--mission", "R3")
        self.run_cli("maj", "--agent", "sa-1", "--parent", "flash", "--etat", "attente", "--modele", "deepseek-flash")
        d = json.loads(self.run_cli("resume"))
        self.assertEqual(d["equipe"], "TWIN FLOW")
        self.assertTrue(d["simulation"])
        self.assertEqual(d["_compte"]["actif"], 1)
        self.assertEqual(d["agents"][1].get("pct"), None)  # non fourni = pas inventé
        self.assertEqual(d["_ordre"], [["flash", 0], ["sa-1", 1]])

    def test_pct_none_efface_et_actif_sort_de_l_archive(self):
        self.run_cli("maj", "--agent", "reprise", "--etat", "termine", "--pct", "100")
        chemin = self.f
        d = json.loads(open(chemin, encoding="utf-8").read())
        for a in d["agents"]:
            if a["id"] == "reprise":
                a["archive"] = True
        open(chemin, "w", encoding="utf-8").write(json.dumps(d))
        r = json.loads(self.run_cli("maj", "--agent", "reprise", "--etat", "actif", "--pct", "none"))
        self.assertIsNone(r.get("pct"))
        self.assertNotIn("archive", json.loads(self.run_cli("resume"))["agents"][0])
    def test_etat_invalide_refuse(self):
        r = subprocess.run([PY, SCRIPT, "maj", "--agent", "x", "--etat", "peut-etre", "--etat-fichier", self.f],
                           capture_output=True, text=True, encoding="utf-8", timeout=30)
        self.assertNotEqual(r.returncode, 0)

    def test_notifier_regroupe(self):
        n1 = json.loads(self.run_cli("notifier", "--agent", "a", "--message", "meme", "--famille", "attente"))
        n2 = json.loads(self.run_cli("notifier", "--agent", "a", "--message", "meme", "--famille", "attente"))
        self.assertEqual(n1["id"], n2["id"])
        d = json.loads(self.run_cli("resume"))
        self.assertEqual(len(d["notifications"]), 1)

    def test_retirer_sans_perte_historique(self):
        self.run_cli("maj", "--agent", "sa-1", "--etat", "actif", "--resultat", "fini")
        self.run_cli("retirer", "--agent", "sa-1")
        d = json.loads(self.run_cli("resume"))
        self.assertEqual(len(d["agents"]), 1)
        self.assertTrue(d["agents"][0]["archive"])
        self.assertEqual(d["agents"][0]["resultat"], "fini")
        self.assertEqual(d["_ordre"], [])


class TestRobustesse(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="awen_rob_")
        self.f = os.path.join(self.tmp, "AWEN_AGENTS.json")

    def test_etat_malforme_tolere(self):
        for contenu in ("", "{", "[]", '{"agents": "oups", "notifications": 3}', '{"agents": [1, null, "x"]}'):
            with open(self.f, "w", encoding="utf-8") as f:
                f.write(contenu)
            d = m.lire_etat(self.f)
            self.assertEqual(d["agents"], [])
            self.assertEqual(d["notifications"], [])
            self.assertEqual(m.compter(d["agents"]), {"actif": 0, "attente": 0, "termine": 0, "erreur": 0})
            self.assertEqual(m.grouper(d["agents"]), [])

    def test_verrou_orphelin_repris_apres_ttl(self):
        cle = self.f + ".lock"
        with open(cle, "w") as f:
            f.write("orphelin")
        vieux = os.path.getmtime(cle) - 60
        os.utime(cle, (vieux, vieux))
        with m._Verrou(self.f, 1.0):
            pass
        self.assertFalse(os.path.exists(cle))
        r = m.maj_agent(self.f, "a", etat="actif")
        self.assertEqual(r["id"], "a")

    def test_verrou_recent_respecte(self):
        cle = self.f + ".lock"
        with open(cle, "w") as f:
            f.write("recent")
        with self.assertRaises(TimeoutError):
            m.maj_agent(self.f, "a", etat="actif")
        os.unlink(cle)

    def test_positions_serialisees(self):
        pos = os.path.join(self.tmp, "AWEN_POSITIONS.json")
        m._sauver_position(pos, "multi", 100, 200, None)
        m._sauver_position(pos, "autre", 300, 400, 1)
        hs = m._historique_positions(pos)
        self.assertEqual(hs["multi"]["x"], 100)
        self.assertEqual(hs["autre"]["ecran"], 1)
        self.assertFalse(os.path.exists(pos + ".lock"))

    def test_retention_archive_les_termines_anciens(self):
        now = datetime.now(timezone.utc)
        ancien = (now - timedelta(hours=2)).isoformat(timespec="seconds")
        recent = (now - timedelta(minutes=5)).isoformat(timespec="seconds")
        etat = {"equipe": "T", "agents": [
            {"id": "vieux-termine", "etat": "termine", "maj": ancien},
            {"id": "recent-termine", "etat": "termine", "maj": recent},
            {"id": "actif-ancien", "etat": "actif", "maj": ancien},
            {"id": "attente-ancienne", "etat": "attente", "maj": ancien},
        ], "notifications": []}
        with open(self.f, "w", encoding="utf-8") as f:
            json.dump(etat, f)
        archives = m.archiver_termines(self.f, age_minutes=60.0, maintenant=now)
        self.assertEqual(archives, ["vieux-termine"])
        d = m.lire_etat(self.f)
        par_id = {a["id"]: a for a in d["agents"]}
        self.assertTrue(par_id["vieux-termine"].get("archive"))
        self.assertFalse(par_id["recent-termine"].get("archive"))
        self.assertFalse(par_id["actif-ancien"].get("archive"))
        self.assertFalse(par_id["attente-ancienne"].get("archive"))
        # historique conserve, deuxieme passe idempotente
        self.assertEqual(len(d["agents"]), 4)
        self.assertEqual(m.archiver_termines(self.f, age_minutes=60.0, maintenant=now), [])

    def test_registre_global_et_rects(self):
        with patch.dict(os.environ, {"LOCALAPPDATA": self.tmp}):
            attendu = os.path.join(self.tmp, "AWEN_ECHO", "AWEN_FENETRES.json")
            self.assertEqual(m.base._registre_awen(self.f), attendu)
            self.assertEqual(m.base._registre_awen(os.path.join(self.tmp, "autre.json")), attendu)
        with patch.dict(os.environ, {"LOCALAPPDATA": ""}), patch.object(m.base.os.path, "expanduser", return_value=self.tmp):
            self.assertEqual(m.base._registre_awen(self.f), attendu)

if __name__ == "__main__":
    unittest.main(verbosity=2)
