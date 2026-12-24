#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""awen_echo_garde_panneau — relance le panneau AWEN ECHO quand il a disparu.

Constat 2026-12-18 22:06:55 : le panneau awen_multi_agents.py (PID 544) a crashe
dans tcl90.dll (0x80000003) et rien ne l'a relance ; la sonde disait DEGRADE et
Kevin ne voyait plus ses agents. Les 3 veilleurs restaient actifs.

Cette garde boucle (defaut 20 s) : si aucun processus awen_multi_agents.py n'est
vivant, elle relance le panneau (pythonw, meme interpreteur) et journalise
l'evenement dans modules/popup-awen-echo/state/garde_panneau.jsonl.

Usage :
  python awen_echo_garde_panneau.py --une-passe [--sans-relance]
  python awen_echo_garde_panneau.py --boucle 20
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone

ICI = os.path.dirname(os.path.abspath(__file__))
RACINE = os.path.dirname(ICI)
MODULE = os.path.join(RACINE, "modules", "popup-awen-echo")
PANNEAU = os.path.join(MODULE, "awen_multi_agents.py")
JOURNAL = os.path.join(MODULE, "state", "garde_panneau.jsonl")
CIBLE = "awen_multi_agents.py"


def _pythonw():
    exe = sys.executable
    dossier, nom = os.path.split(exe)
    candidat = os.path.join(dossier, nom.replace("python.exe", "pythonw.exe"))
    return candidat if os.path.isfile(candidat) else exe


def panneaux():
    """PIDs des processus du panneau (None si psutil absent)."""
    try:
        import psutil
    except Exception:
        return None
    pids = []
    for p in psutil.process_iter(["pid", "cmdline"]):
        try:
            ligne = " ".join(p.info.get("cmdline") or [])
        except Exception:
            continue
        if CIBLE in ligne and "garde_panneau" not in ligne and p.info.get("pid") != os.getpid():
            pids.append(p.info["pid"])
    return pids


def _journaliser(evt):
    try:
        os.makedirs(os.path.dirname(JOURNAL), exist_ok=True)
        with open(JOURNAL, "a", encoding="utf-8") as f:
            f.write(json.dumps(evt, ensure_ascii=False) + "\n")
    except OSError:
        pass


def relancer():
    """Lance le panneau detache (pythonw, sans console) et rend son PID."""
    flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen([_pythonw(), PANNEAU], cwd=MODULE, creationflags=flags, close_fds=True)
    return proc.pid


def perimer_fantomes(age_minutes=180.0):
    """AWEN_ECHEC_FIX_R74 (2026-12-24) : un agent « actif » sans mise a jour depuis
    age_minutes est un fantome (mesure : 7 agents actifs figes depuis 68 h). On reutilise
    perimer_actifs du panneau : il passe l'agent a « termine » sans effacer son historique."""
    if MODULE not in sys.path:
        sys.path.insert(0, MODULE)
    try:
        import awen_multi_agents as ma
        cibles = [ma.ETAT_DEFAUT,
                  r"C:\Users\inves\Documents\LIBELLULE_AUDITS\TWIN_FLOW_AWEN_20261214\AWEN_AGENTS.json"]
        out = []
        for chemin in cibles:
            if os.path.isfile(chemin):
                for pid in ma.perimer_actifs(chemin, age_minutes=age_minutes):
                    out.append(os.path.basename(os.path.dirname(chemin)) + ":" + str(pid))
        return out
    except Exception as exc:
        return ["erreur:" + type(exc).__name__]


def une_passe(relancer_si_absent=True, journaliser=True):
    pids = panneaux()
    evt = {"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"), "panneaux": pids}
    perimes = perimer_fantomes()
    if perimes:
        evt["perimes"] = perimes
    if pids is None:
        evt["erreur"] = "psutil absent"
    elif not pids and relancer_si_absent:
        try:
            evt["relance_pid"] = relancer()
            evt["action"] = "relance"
        except OSError as exc:
            evt["erreur"] = str(exc)
            evt["action"] = "echec"
    if journaliser:
        _journaliser(evt)
    return evt


def main(argv):
    ap = argparse.ArgumentParser(description="Garde du panneau AWEN ECHO (relance si absent)")
    ap.add_argument("--boucle", type=float, default=20.0)
    ap.add_argument("--une-passe", action="store_true")
    ap.add_argument("--sans-relance", action="store_true")
    a = ap.parse_args(argv)
    if a.une_passe:
        print(json.dumps(une_passe(not a.sans_relance), ensure_ascii=False))
        return 0
    while True:
        try:
            une_passe(not a.sans_relance)
        except Exception:
            pass
        time.sleep(max(5.0, a.boucle))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
