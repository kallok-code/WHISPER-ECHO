#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""awen_echo_audit — garde-fous d'honnêteté de l'état Whisper (plan E10, invariant I1).

Contrôle l'état partagé %LOCALAPPDATA%\\AWEN_ECHO\\AWEN_AGENTS.json :
  - jamais de % hors 0..100 ; état inconnu refusé ;
  - un agent « actif » dont la dernière mise à jour dépasse --max-age-minutes est un fantôme → haute ;
  - une surface réelle est préfixée (hermes: / vscode: / cline: / chatgpt: / libellule:) → sinon constat moyen.

Verdict : PASS (0 constat haute) · FAIL (≥ 1 haute) · UNTESTED (état absent/illisible).
Usage : python awen_echo_audit.py [--etat-fichier F] [--max-age-minutes 180]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone

SCHEMA = "awen.echo.audit.v1"
SURFACES = ("hermes", "vscode", "cline", "chatgpt", "libellule")
ETATS = ("actif", "attente", "termine", "erreur")


def _etat_defaut():
    d = os.environ.get("AWEN_POPUP_DIR")
    if d:
        return os.path.join(d, "AWEN_AGENTS.json")
    return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "AWEN_ECHO", "AWEN_AGENTS.json")


def _age_min(iso, maintenant=None):
    try:
        t = datetime.fromisoformat(str(iso))
        if t.tzinfo is None:
            t = t.replace(tzinfo=timezone.utc)
        maintenant = maintenant or datetime.now(timezone.utc)
        return (maintenant - t).total_seconds() / 60.0
    except (ValueError, TypeError):
        return None


def auditer(path: str, max_age_minutes: float = 180.0) -> dict:
    out = {"schema": SCHEMA, "at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "fichier": path, "verdict": "UNTESTED", "agents_visibles": 0, "constats": []}
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        out["constats"].append({"code": "etat_absent_ou_illisible", "gravite": "haute"})
        return out
    agents = [a for a in (d.get("agents") or []) if isinstance(a, dict) and not a.get("archive")]
    out["agents_visibles"] = len(agents)
    for a in agents:
        aid = str(a.get("id") or "")
        if a.get("etat") not in ETATS:
            out["constats"].append({"code": "etat_invalide", "agent": aid, "gravite": "haute"})
        p = a.get("pct")
        if p is not None:
            try:
                if not (0 <= float(p) <= 100):
                    raise ValueError
            except (TypeError, ValueError):
                out["constats"].append({"code": "pct_hors_bornes", "agent": aid, "gravite": "haute"})
        age = _age_min(a.get("maj"))
        if a.get("etat") == "actif" and age is not None and age > max_age_minutes:
            out["constats"].append({"code": "actif_sans_maj_recente", "agent": aid,
                                    "age_minutes": round(age, 1), "gravite": "haute"})
        if ":" in aid and aid.split(":", 1)[0] not in SURFACES:
            out["constats"].append({"code": "surface_inconnue", "agent": aid, "gravite": "moyenne"})
    hautes = [c for c in out["constats"] if c.get("gravite") == "haute"]
    out["verdict"] = "FAIL" if hautes else "PASS"
    return out


def main(argv):
    ap = argparse.ArgumentParser(description="Audit d'honnêteté de l'état Whisper (E10)")
    ap.add_argument("--etat-fichier", default="")
    ap.add_argument("--max-age-minutes", type=float, default=180.0)
    a = ap.parse_args(argv)
    r = auditer(a.etat_fichier or _etat_defaut(), a.max_age_minutes)
    print(json.dumps(r, ensure_ascii=False))
    return 0 if r["verdict"] in ("PASS", "UNTESTED") else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
