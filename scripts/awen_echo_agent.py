#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""awen_echo_agent — déclaration Whisper unique pour TOUS les agents et sous-agents (Règle 53).

Un seul geste pour chaque surface (hermes, vscode, cline, chatgpt, libellule) :

  python awen_echo_agent.py debut --agent hermes-flash --surface hermes --mission "LOCK FULL AUTO" [--pct 10]
  python awen_echo_agent.py maj   --agent hermes-flash --etat actif --pct 60
  python awen_echo_agent.py notif --agent hermes-flash --message "lot livré" --famille info
  python awen_echo_agent.py fin   --agent hermes-flash [--etat termine] [--pct 100] [--retirer]

Écrit dans l'état partagé %LOCALAPPDATA%\\AWEN_ECHO\\AWEN_AGENTS.json (défaut de awen_multi_agents.py).
Le pourcentage n'est jamais inventé : --pct absent = none (affiché « — »).
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

ICI = os.path.dirname(os.path.abspath(__file__))
CLI = os.path.join(os.path.dirname(ICI), "modules", "popup-awen-echo", "awen_multi_agents.py")
SURFACES = ("hermes", "vscode", "cline", "chatgpt", "libellule")


def _run(args):
    r = subprocess.run([sys.executable, CLI] + args, capture_output=True, text=True, timeout=60)
    out = (r.stdout or "").strip()
    try:
        data = json.loads(out.splitlines()[-1]) if out else {}
    except Exception:
        data = {"raw": out[:300]}
    return r.returncode, data


def _assurer_equipe(etat_fichier):
    rc, cur = _run(["resume"] + (["--etat-fichier", etat_fichier] if etat_fichier else []))
    if not (cur.get("equipe") or "").strip():
        _run(["equipe", "--nom", "ECHO AWEN"] + (["--etat-fichier", etat_fichier] if etat_fichier else []))


def main(argv):
    ap = argparse.ArgumentParser(description="Déclaration Whisper d'un agent (Règle 53)")
    ap.add_argument("action", choices=["debut", "maj", "notif", "fin"])
    ap.add_argument("--agent", required=True)
    ap.add_argument("--surface", choices=SURFACES, default=None)
    ap.add_argument("--modele", default=None)
    ap.add_argument("--mission", default=None)
    ap.add_argument("--parent", default=None)
    ap.add_argument("--etat", default=None)
    ap.add_argument("--pct", default=None)
    ap.add_argument("--message", default=None)
    ap.add_argument("--famille", default="info")
    ap.add_argument("--etat-fichier", default="")
    ap.add_argument("--retirer", action="store_true")
    a = ap.parse_args(argv)

    f = ["--etat-fichier", a.etat_fichier] if a.etat_fichier else []
    agent_id = f"{a.surface}:{a.agent}" if a.surface and ":" not in a.agent else a.agent
    parent_id = f"{a.surface}:{a.parent}" if a.surface and a.parent and ":" not in a.parent else a.parent

    if a.action == "debut":
        _assurer_equipe(a.etat_fichier)
        ch = ["maj", "--agent", agent_id, "--etat", a.etat or "actif"]
        if a.modele:
            ch += ["--modele", a.modele]
        if a.mission:
            ch += ["--mission", a.mission]
        if parent_id:
            ch += ["--parent", parent_id]
        ch += ["--pct", a.pct if a.pct is not None else "none"] + f
        rc, d = _run(ch)
    elif a.action == "maj":
        ch = ["maj", "--agent", agent_id]
        if a.etat:
            ch += ["--etat", a.etat]
        if a.mission:
            ch += ["--mission", a.mission]
        ch += ["--pct", a.pct if a.pct is not None else "none"] + f
        rc, d = _run(ch)
    elif a.action == "notif":
        rc, d = _run(["notifier", "--agent", agent_id, "--message", a.message or "", "--famille", a.famille] + f)
    else:  # fin
        ch = ["maj", "--agent", agent_id, "--etat", a.etat or "termine", "--pct", a.pct if a.pct is not None else "100"] + f
        rc, d = _run(ch)
        if a.retirer:
            rc2, d2 = _run(["retirer", "--agent", agent_id] + f)
            d = {"maj": d, "retirer": d2}
    print(json.dumps({"action": a.action, "agent": agent_id, "rc": rc, "resultat": d}, ensure_ascii=False))
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
