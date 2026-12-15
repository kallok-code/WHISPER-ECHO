#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Suivi historique facultatif des seules sessions expressément désignées.
AWEN_LOCK_ID désigne LOCK_PROGRESS.json et AWEN_SESSION_ID la seconde fenêtre.
AWEN_SESSION_TITLE=1 autorise l’affichage du titre. Aucune progression déduite.
"""
from __future__ import annotations

from contextlib import closing
from datetime import datetime
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import time

DB = os.environ.get("AWEN_HERMES_DB")
DIR = Path(os.environ.get("AWEN_POPUP_DIR", os.getcwd()))
S2 = os.environ.get("AWEN_LOCK_ID", "").strip()
S1 = os.environ.get("AWEN_SESSION_ID", "").strip()
TITRE = os.environ.get("AWEN_SESSION_TITLE") == "1"


def lire(sid):
    if not sid or sid not in (S1, S2):
        raise ValueError("Session non désignée")
    uri = Path(DB).resolve(strict=True).as_uri() + "?mode=ro"
    query = ("SELECT message_count,last_activity_at,title FROM sessions WHERE id=?" if TITRE else
             "SELECT message_count,last_activity_at,NULL FROM sessions WHERE id=?")
    with closing(sqlite3.connect(uri, uri=True, timeout=5)) as con:
        return con.execute(query, (sid,)).fetchone()


def etat(msgs, last, titre, nom):
    actif = last is not None and 0 <= time.time() - last < 240
    heure = datetime.fromtimestamp(last).strftime("%H:%M") if last else "—"
    return {
        "etape": (titre or nom)[:34].upper(), "pct": None, "emoji": "🔥" if actif else "⏸",
        "message": f"{msgs} msgs · en cours · {heure}" if actif else f"{msgs} msgs · dernière activité {heure}",
        "maj": datetime.now().strftime("%Y-%m-%dT%H:%M"),
    }


def publier(path, data):
    # Écriture atomique dans le dossier choisi, même pendant une lecture du popup.
    tmp = tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False)
    try:
        with tmp:
            tmp.write(json.dumps(data, ensure_ascii=False).encode("utf-8"))
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def actualiser():
    if not (S1 or S2):
        raise SystemExit("Définir AWEN_LOCK_ID ou AWEN_SESSION_ID.")
    if not DB or not os.path.isfile(DB):
        raise SystemExit("AWEN_HERMES_DB doit désigner une base locale autorisée.")
    for sid, fichier, nom in [(S2, "LOCK_PROGRESS.json", "LOCK"), (S1, "LOCK_PROGRESS_SESSION1.json", "SESSION")]:
        if not sid:
            continue
        path = DIR / fichier
        try:
            if path.is_symlink():
                continue
            if nom == "LOCK" and path.exists() and json.loads(path.read_text(encoding="utf-8")).get("final"):
                continue
            row = lire(sid)
            if row:
                publier(path, etat(*row, nom))
        except (OSError, sqlite3.Error, ValueError, TypeError, OverflowError, AttributeError):
            # Une erreur de lecture ne déclenche jamais la sélection d’une autre session.
            continue


def boucle():
    while True:
        actualiser()
        time.sleep(6)


if __name__ == "__main__":
    boucle()
