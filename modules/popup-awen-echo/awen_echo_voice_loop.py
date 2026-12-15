#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO — boucle voix (Kevin, 14 déc 2026).

1. Liora parle (TTS /api/p2/tts voice Liora -> wav joué).
2. L'agent écoute le micro jusqu'à 30 s.
3. Si AUCUNE parole pendant 30 s -> l'écoute s'arrête, l'agent improvise / réfléchit / continue.
4. Si Kevin parle -> ASR local 127.0.0.1:8794/transcribe -> texte retourné (JSON).

Usage :  python awen_echo_voice_loop.py --texte "..." [--ecoute 30]
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
import urllib.request
import wave

import numpy as np

DIR = r"C:\Users\inves\AppData\Local\hermes\cache\scratch"
TTS = "http://127.0.0.1:8783/api/p2/tts"
ASR = "http://127.0.0.1:8794/transcribe"
MIC = "Microphone Array (Intel® Smart Sound Technology for Digital Microphones)"
SEUIL_RMS = 350
SEG_MAX = 12.0


def dire(texte: str, voix: str = "Liora") -> str:
    data = json.dumps({"text": texte, "voice": voix}).encode("utf-8")
    req = urllib.request.Request(TTS, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=90) as r:
        audio = r.read()
    path = os.path.join(DIR, "awen_voice_loop_%d.wav" % (int(time.time()) % 100000))
    open(path, "wb").write(audio)
    ps = ("$p = New-Object System.Media.SoundPlayer '%s'; $p.Load(); $p.PlaySync()" % path.replace("'", "''"))
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], timeout=240, check=False)
    return path


def enregistrer(secondes: float, chemin: str) -> str:
    cmd = ["ffmpeg", "-y", "-loglevel", "error", "-f", "dshow", "-i", f"audio={MIC}",
           "-t", str(int(secondes)), "-ac", "1", "-ar", "16000", chemin]
    subprocess.run(cmd, capture_output=True, timeout=secondes + 40)
    return chemin


def energie_par_secondes(chemin: str):
    with wave.open(chemin, "rb") as w:
        n = w.getnframes(); sr = w.getframerate(); raw = w.readframes(n)
    arr = np.frombuffer(raw, dtype=np.int16).astype(np.float32)
    if sr <= 0:
        return []
    return [float(np.sqrt(np.mean(arr[i:i + sr] ** 2))) for i in range(0, len(arr), sr)]


def transcrire(chemin: str) -> str:
    with wave.open(chemin, "rb") as w:
        sr, n, nch, sw = w.getframerate(), w.getnframes(), w.getnchannels(), w.getsampwidth()
    textes = []
    with wave.open(chemin, "rb") as src:
        for _ in range(0, int(n), int(sr * SEG_MAX)):
            seg = os.path.join(DIR, "_seg_asr.wav")
            with wave.open(seg, "wb") as dst:
                dst.setnchannels(nch); dst.setsampwidth(sw); dst.setframerate(sr)
                dst.writeframes(src.readframes(int(sr * SEG_MAX)))
            try:
                req = urllib.request.Request(ASR, data=open(seg, "rb").read(),
                                             headers={"Content-Type": "audio/wav"})
                js = json.loads(urllib.request.urlopen(req, timeout=60).read().decode())
                if js.get("text"):
                    textes.append(js["text"])
            except Exception:
                pass
    return " ".join(textes).strip()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--texte", default="")
    ap.add_argument("--voix", default="Liora")
    ap.add_argument("--ecoute", type=float, default=30.0)
    a = ap.parse_args()
    if a.texte:
        dire(a.texte, a.voix)
    wav = os.path.join(DIR, "awen_voice_ecoute.wav")
    enregistrer(a.ecoute, wav)
    en = energie_par_secondes(wav)
    maxi = max(en) if en else 0.0
    if maxi < SEUIL_RMS:
        print(json.dumps({"silence": True, "ecoute_s": a.ecoute, "max_rms": round(maxi, 1)}))
        return 0
    print(json.dumps({"silence": False, "text": transcrire(wav), "max_rms": round(maxi, 1)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
