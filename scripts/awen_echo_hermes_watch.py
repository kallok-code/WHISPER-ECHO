#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""awen_echo_hermes_watch — publie les sessions Hermes RÉELLEMENT actives dans Whisper (E6).

Lecture seule de state.db (mode=ro, query_only). Une session est publiée si
last_activity_at est dans la fenêtre (défaut 240 s), non archivée, non cachée.
Identifiant : hermes:<16 premiers caractères de l'id>. Modèle = colonne model.
Le % n'est jamais inventé (pct = None -> « — »).

Usage :
  python awen_echo_hermes_watch.py [--db CHEMIN] [--fenetre 240] [--max 4]
  python awen_echo_hermes_watch.py --boucle 30        (rafraîchit toutes les 30 s)
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time

MOD = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "modules", "popup-awen-echo")
sys.path.insert(0, MOD)
import awen_multi_agents as ma  # noqa: E402


def _db_defaut():
    return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "hermes", "state.db")


def _pubs_fichier(etat):
    return os.path.join(os.path.dirname(os.path.abspath(etat)), "AWEN_ECHO_HERMES_PUBS.json")


def _lire_pubs(etat):
    try:
        with open(_pubs_fichier(etat), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def _ecrire_pubs(etat, ids):
    try:
        with open(_pubs_fichier(etat), "w", encoding="utf-8") as f:
            json.dump(sorted(ids), f)
    except OSError:
        pass


def sessions_actives(db, fenetre=240.0, maximum=4):
    uri = "file:" + db.replace("\\", "/") + "?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=5)
    try:
        con.execute("PRAGMA query_only=ON")
        maintenant = time.time()
        rows = con.execute(
            "SELECT id, title, model, last_activity_at, message_count FROM sessions "
            "WHERE archived=0 AND hidden=0 AND last_activity_at >= ? "
            "ORDER BY last_activity_at DESC LIMIT ?", (maintenant - fenetre, maximum)).fetchall()
        return [{"id": r[0], "title": r[1], "model": r[2], "last": r[3], "n": r[4]} for r in rows]
    finally:
        con.close()


def une_passe(db, etat, fenetre=240.0, maximum=4):
    actives = sessions_actives(db, fenetre, maximum)
    publies = set()
    for s in actives:
        aid = "hermes:" + str(s["id"])[:16]
        titre = (s.get("title") or "session Hermes").strip()[:60]
        ma.maj_agent(os.path.abspath(etat), aid, etat="actif", modele=str(s.get("model") or ""),
                     mission=titre, pct=None, archive=False)
        publies.add(aid)
    avant = set(_lire_pubs(etat))
    for aid in avant - publies:
        try:
            # session devenue inactive : on la marque terminée (elle reste visible dans le groupe « terminés »)
            ma.maj_agent(os.path.abspath(etat), aid, etat="termine", pct=100)
        except Exception:
            pass
    _ecrire_pubs(etat, publies)
    try:
        ma.perimer_actifs(os.path.abspath(etat))
        ma.archiver_termines(os.path.abspath(etat))
    except Exception:
        pass
    return sorted(publies)


def main(argv):
    ap = argparse.ArgumentParser(description="Publie les sessions Hermes actives dans Whisper (E6)")
    ap.add_argument("--db", default=_db_defaut())
    ap.add_argument("--etat-fichier", default=ma.ETAT_DEFAUT)
    ap.add_argument("--fenetre", type=float, default=240.0)
    ap.add_argument("--max", type=int, default=4)
    ap.add_argument("--boucle", type=float, default=0.0)
    a = ap.parse_args(argv)
    if not os.path.isfile(a.db):
        print(json.dumps({"error": "state.db absent", "db": a.db}))
        return 2
    if a.boucle <= 0:
        print(json.dumps({"publies": une_passe(a.db, a.etat_fichier, a.fenetre, a.max)}, ensure_ascii=False))
        return 0
    while True:
        try:
            une_passe(a.db, a.etat_fichier, a.fenetre, a.max)
        except Exception:
            pass
        time.sleep(a.boucle)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
