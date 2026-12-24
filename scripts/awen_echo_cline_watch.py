#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""awen_echo_cline_watch — publie les sessions Cline RÉELLEMENT actives dans Whisper (E12).

Lecture seule de %USERPROFILE%\\.cline\\data\\db\\sessions.db (mode=ro, query_only).
Session active = dernière activité (ended_at ou started_at) dans la fenêtre (défaut 240 s).
Identifiant : cline:<session_id tronqué 16>. Modèle = colonne model.
Aucune session active => 0 publication, statut nommé (jamais de simulation).

Usage :
  python awen_echo_cline_watch.py [--db CHEMIN] [--fenetre 240] [--max 4]
  python awen_echo_cline_watch.py --boucle 30
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time
from datetime import datetime, timezone

MOD = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "modules", "popup-awen-echo")
sys.path.insert(0, MOD)
import awen_multi_agents as ma  # noqa: E402


def _db_defaut():
    return os.path.join(os.path.expanduser("~"), ".cline", "data", "db", "sessions.db")


def _pubs_fichier(etat):
    return os.path.join(os.path.dirname(os.path.abspath(etat)), "AWEN_ECHO_CLINE_PUBS.json")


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


def _epoch(iso):
    try:
        t = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        if t.tzinfo is None:
            t = t.replace(tzinfo=timezone.utc)
        return t.timestamp()
    except (ValueError, TypeError):
        return None


def sessions_actives(db, fenetre=240.0, maximum=4):
    uri = "file:" + db.replace("\\", "/") + "?mode=ro"
    con = sqlite3.connect(uri, uri=True, timeout=5)
    try:
        con.execute("PRAGMA query_only=ON")
        seuil = time.time() - fenetre
        rows = con.execute(
            "SELECT session_id, COALESCE(ended_at, started_at) AS last, model, status, cwd "
            "FROM sessions ORDER BY last DESC LIMIT ?", (maximum * 3,)).fetchall()
        out = []
        for r in rows:
            t = _epoch(r[1])
            if t is not None and t >= seuil:
                out.append({"id": r[0], "last": t, "model": r[2], "status": r[3], "cwd": r[4]})
            if len(out) >= maximum:
                break
        return out
    finally:
        con.close()


def une_passe(db, etat, fenetre=240.0, maximum=4):
    if not os.path.isfile(db):
        return {"publies": [], "statut": "UNTESTED_SOURCE_ABSENTE"}
    actives = sessions_actives(db, fenetre, maximum)
    publies = set()
    for s in actives:
        aid = "cline:" + str(s["id"])[:16]
        dossier = os.path.basename(str(s.get("cwd") or "").rstrip("\\/")) or "session Cline"
        ma.maj_agent(os.path.abspath(etat), aid, etat="actif", modele=str(s.get("model") or ""),
                     mission=f"Cline — {dossier}"[:60], pct=None, archive=False)
        publies.add(aid)
    avant = set(_lire_pubs(etat))
    for aid in avant - publies:
        try:
            ma.maj_agent(os.path.abspath(etat), aid, etat="termine", pct=100)
        except Exception:
            pass
    _ecrire_pubs(etat, publies)
    try:
        ma.perimer_actifs(os.path.abspath(etat))
        ma.archiver_termines(os.path.abspath(etat))
    except Exception:
        pass
    return {"publies": sorted(publies), "statut": "ACTIF" if publies else "AUCUNE_SESSION_ACTIVE"}


def main(argv):
    ap = argparse.ArgumentParser(description="Publie les sessions Cline actives dans Whisper (E12)")
    ap.add_argument("--db", default=_db_defaut())
    ap.add_argument("--etat-fichier", default=ma.ETAT_DEFAUT)
    ap.add_argument("--fenetre", type=float, default=240.0)
    ap.add_argument("--max", type=int, default=4)
    ap.add_argument("--boucle", type=float, default=0.0)
    a = ap.parse_args(argv)
    if a.boucle <= 0:
        print(json.dumps(une_passe(a.db, a.etat_fichier, a.fenetre, a.max), ensure_ascii=False))
        return 0
    while True:
        try:
            une_passe(a.db, a.etat_fichier, a.fenetre, a.max)
        except Exception:
            pass
        time.sleep(a.boucle)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
