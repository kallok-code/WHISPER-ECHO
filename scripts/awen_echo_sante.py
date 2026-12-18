#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""awen_echo_sante — sonde unique de santé d'AWEN ECHO (V2).

  python awen_echo_sante.py [--json]

Vérifie, par mesure réelle :
  - l'état canonique : visibles / actifs / terminés / archivés ;
  - l'audit d'honnêteté (awen_echo_audit) ;
  - les processus en marche (panneau + 3 veilleurs) ;
  - les fenêtres enregistrées (AWEN_FENETRES.json).
Verdict : PASS (audit PASS + panneau + au moins 1 veilleur), DEGRADE (partiel), FAIL (audit FAIL).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

ICI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ICI)
import awen_echo_audit as audit  # noqa: E402

ATTENDUS = ("awen_multi_agents.py", "awen_echo_hermes_watch.py",
            "awen_echo_libellule_watch.py", "awen_echo_cline_watch.py")


def _processus():
    try:
        import psutil
    except Exception:
        return {"disponible": False, "trouves": {}, "erreur": "psutil absent"}
    trouves = {nom: [] for nom in ATTENDUS}
    for p in psutil.process_iter(["pid", "cmdline"]):
        try:
            ligne = " ".join(p.info.get("cmdline") or [])
        except Exception:
            continue
        for nom in ATTENDUS:
            if nom in ligne and "awen_echo_sante" not in ligne:
                trouves[nom].append(p.info["pid"])
    return {"disponible": True, "trouves": trouves}


def sante(etat=None):
    etat = etat or audit._etat_defaut()
    a = audit.auditer(etat)
    d = {}
    try:
        with open(etat, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        pass
    agents = [x for x in (d.get("agents") or []) if isinstance(x, dict)]
    visibles = [x for x in agents if not x.get("archive")]
    compte = {"visibles": len(visibles),
              "actifs": sum(1 for x in visibles if x.get("etat") == "actif"),
              "termines": sum(1 for x in visibles if x.get("etat") == "termine"),
              "archives": sum(1 for x in agents if x.get("archive"))}
    proc = _processus()
    registre = os.path.join(os.path.dirname(os.path.abspath(etat)), "AWEN_FENETRES.json")
    fenetres = []
    try:
        with open(registre, encoding="utf-8") as f:
            fenetres = [{"cle": k, "pid": v.get("pid"), "rect": v.get("rect")} for k, v in json.load(f).items()]
    except (OSError, ValueError):
        pass
    veilleurs = [n for n in ATTENDUS[1:] if proc.get("trouves", {}).get(n)]
    panneau = bool(proc.get("trouves", {}).get(ATTENDUS[0]))
    if a.get("verdict") == "FAIL" or not proc.get("disponible"):
        verdict = "FAIL" if a.get("verdict") == "FAIL" else "UNTESTED"
    elif panneau and veilleurs:
        verdict = "PASS"
    else:
        verdict = "DEGRADE"
    return {"schema": "awen.echo.sante.v1",
            "at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "verdict": verdict, "etat": etat, "comptes": compte,
            "audit": {"verdict": a.get("verdict"), "constats": len(a.get("constats") or [])},
            "processus": proc, "veilleurs_actifs": len(veilleurs), "panneau": panneau,
            "fenetres": fenetres}


def main(argv):
    ap = argparse.ArgumentParser(description="Santé AWEN ECHO (V2)")
    ap.add_argument("--etat-fichier", default=None)
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    s = sante(a.etat_fichier)
    if a.json:
        print(json.dumps(s, ensure_ascii=False))
    else:
        print(f"AWEN ECHO santé : {s['verdict']} | visibles {s['comptes']['visibles']} "
              f"(actifs {s['comptes']['actifs']}, terminés {s['comptes']['termines']}, archivés {s['comptes']['archives']}) "
              f"| audit {s['audit']['verdict']} | panneau {s['panneau']} | veilleurs {s['veilleurs_actifs']}/3 "
              f"| fenêtres {len(s['fenetres'])}")
    return 0 if s["verdict"] in ("PASS", "DEGRADE", "UNTESTED") else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
