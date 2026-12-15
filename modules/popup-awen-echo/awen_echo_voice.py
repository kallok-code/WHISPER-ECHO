#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO — résumé vocal rapide avec la voix Liora.

POST http://127.0.0.1:8783/api/p2/tts  {"text": ..., "voice": "Liora"}  -> WAV
puis lecture locale (PowerShell SoundPlayer).

Usage:
  python awen_echo_voice.py --texte "Ici Libellule ECHO. ..."
  python awen_echo_voice.py --texte "..." --ne-pas-jouer
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import urllib.request

URL = "http://127.0.0.1:8783/api/p2/tts"
DIR = r"C:\Users\inves\AppData\Local\hermes\cache\scratch"


def dire(texte: str, jouer: bool = True, voix: str = "Liora") -> str:
    data = json.dumps({"text": texte, "voice": voix}).encode("utf-8")
    req = urllib.request.Request(URL, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        audio = r.read()
        ct = r.headers.get("Content-Type", "")
    if not audio or len(audio) < 2000:
        raise RuntimeError(f"audio trop court ({len(audio)} o, {ct})")
    path = os.path.join(DIR, "awen_echo_voice_%d.wav" % (int(__import__('time').time()) % 100000))
    with open(path, "wb") as f:
        f.write(audio)
    if jouer:
        ps = ("$p = New-Object System.Media.SoundPlayer '%s'; $p.Load(); $p.PlaySync()" % path.replace("'", "''"))
        subprocess.run(["powershell", "-NoProfile", "-Command", ps], timeout=180, check=False)
    return path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--texte", required=True)
    ap.add_argument("--voix", default="Liora")
    ap.add_argument("--ne-pas-jouer", action="store_true")
    a = ap.parse_args()
    p = dire(a.texte, jouer=not a.ne_pas_jouer, voix=a.voix)
    print("ok", p, os.path.getsize(p), "octets")
    return 0


if __name__ == "__main__":
    sys.exit(main())
