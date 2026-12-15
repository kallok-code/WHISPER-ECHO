#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO — alimente les 2 popups de progression (cette session + session LOCK).

Lit state.db (lecture seule) toutes les 6 s et écrit :
  LOCK_PROGRESS.json        -> session LOCK (local-24f19acf…)
  LOCK_PROGRESS_SESSION1.json -> session d'orchestration (local-f1787395…)
"""
from __future__ import annotations

import json
import os
import sqlite3
import time
from datetime import datetime

DB = r"C:\Users\inves\AppData\Local\hermes\state.db"
DIR = r"C:\Users\inves\Documents\LIBELLULE_AUDITS\TWIN_FLOW_AWEN_20261214"
S1 = "local-f1787395cb227799524d0f62887f55d5aac048a045e90e1aa8e2902fc0834443"
S2 = "local-24f19acf7f68aea29098f0fc7260ac3cc6c13f15fdae315cfc99b6f6b22ce391"


def lire(sid):
    try:
        con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5)
        cur = con.cursor()
        cur.execute("SELECT message_count,last_activity_at,title FROM sessions WHERE id=?", (sid,))
        r = cur.fetchone()
        con.close()
        return r
    except Exception:
        return None


def etat(msgs, last, titre, base, nom):
    actif = (time.time() - (last or 0)) < 240
    pct = min(95.0, base + max(0, msgs) * 1.1)
    etape = (titre or nom)[:34].upper()
    if actif:
        emoji = "🔥"
        msg = f"{msgs} msgs · en cours · {datetime.fromtimestamp(last).strftime('%H:%M')}"
    else:
        emoji = "⏸"
        msg = f"{msgs} msgs · dernière activité {datetime.fromtimestamp(last).strftime('%H:%M') if last else '—'}"
    return {
        "etape": etape, "pct": round(pct, 0), "emoji": emoji,
        "etapes_faites": min(8, int(pct // 12)),
        "etapes_total": 9, "message": msg,
        "maj": datetime.now().strftime("%Y-%m-%dT%H:%M"),
    }


def boucle():
    while True:
        try:
            r2 = lire(S2)
            p2 = os.path.join(DIR, "LOCK_PROGRESS.json")
            final = False
            try:
                final = bool(json.load(open(p2, encoding="utf-8")).get("final"))
            except Exception:
                final = False
            if r2 and not final:
                d = etat(r2[0], r2[1], r2[2], 8, "LOCK")
                json.dump(d, open(p2, "w", encoding="utf-8"), ensure_ascii=False)
            r1 = lire(S1)
            if r1:
                d = etat(r1[0], r1[1], r1[2], 8, "SESSION 1")
                json.dump(d, open(os.path.join(DIR, "LOCK_PROGRESS_SESSION1.json"), "w", encoding="utf-8"), ensure_ascii=False)
        except Exception:
            pass
        time.sleep(6)


if __name__ == "__main__":
    boucle()
