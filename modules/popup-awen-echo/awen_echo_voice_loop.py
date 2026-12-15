#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Échange vocal local Windows. L’audio reste en mémoire dans cette boucle.
--avec-texte demande l’ASR local et inclut sa transcription dans la sortie JSON.
"""
from __future__ import annotations

import argparse
from array import array
from http.client import HTTPConnection
from io import BytesIO
import json
import math
import os
import subprocess
import sys
import wave

MIC = os.environ.get("AWEN_MIC")
SEUIL_RMS = 350
FREQUENCE = 16000
SEG_MAX = 12


def envoyer(port, chemin, contenu, type_media, delai):
    # Connexion directe à la boucle locale. Aucun proxy ni suivi de redirection.
    conn = HTTPConnection("127.0.0.1", port, timeout=delai)
    try:
        conn.request("POST", chemin, body=contenu, headers={"Content-Type": type_media})
        with conn.getresponse() as response:
            if response.status != 200:
                raise RuntimeError("Service vocal local indisponible")
            return response.read()
    finally:
        conn.close()


def dire(texte: str, voix: str = "Liora") -> None:
    import winsound
    data = json.dumps({"text": texte, "voice": voix}).encode("utf-8")
    audio = envoyer(8783, "/api/p2/tts", data, "application/json", 90)
    winsound.PlaySound(audio, winsound.SND_MEMORY | winsound.SND_NODEFAULT)


def enregistrer(secondes: float) -> bytes:
    cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-f", "dshow", "-i", f"audio={MIC}",
           "-t", str(secondes), "-ac", "1", "-ar", str(FREQUENCE), "-f", "s16le", "pipe:1"]
    return subprocess.run(cmd, capture_output=True, check=True, timeout=secondes + 40).stdout


def energie_par_secondes(pcm: bytes):
    samples = array("h", pcm)
    if sys.byteorder != "little":
        samples.byteswap()
    for i in range(0, len(samples), FREQUENCE):
        bloc = samples[i:i + FREQUENCE]
        yield math.sqrt(sum(x * x for x in bloc) / len(bloc))


def transcrire(pcm: bytes) -> str:
    textes = []
    taille = FREQUENCE * SEG_MAX * 2
    for i in range(0, len(pcm), taille):
        segment = BytesIO()
        with wave.open(segment, "wb") as dst:
            dst.setnchannels(1)
            dst.setsampwidth(2)
            dst.setframerate(FREQUENCE)
            dst.writeframes(pcm[i:i + taille])
        reponse = envoyer(8794, "/transcribe", segment.getvalue(), "audio/wav", 60)
        texte = json.loads(reponse).get("text")
        if isinstance(texte, str) and texte.strip():
            textes.append(texte.strip())
    return " ".join(textes)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--texte", default="")
    ap.add_argument("--voix", default="Liora")
    ap.add_argument("--ecoute", type=float, default=30.0)
    ap.add_argument("--avec-texte", action="store_true", help="Transcrire la voix et inclure le texte dans le JSON.")
    a = ap.parse_args()
    if not MIC:
        ap.error("AWEN_MIC doit désigner le microphone DirectShow à utiliser.")
    if not 0 < a.ecoute <= 300:
        ap.error("Durée d’écoute attendue entre 0 (exclu) et 300 secondes.")
    try:
        if a.texte:
            dire(a.texte, a.voix)
        pcm = enregistrer(a.ecoute)
        if not pcm:
            raise RuntimeError("Capture vide")
        maxi = max(energie_par_secondes(pcm))
        resultat = {"silence": maxi < SEUIL_RMS, "ecoute_s": a.ecoute, "max_rms": round(maxi, 1)}
        if a.avec_texte and not resultat["silence"]:
            resultat["text"] = transcrire(pcm)
    except Exception:
        # Ne pas recopier les arguments du micro, les réponses ou les erreurs locales.
        print(json.dumps({"error": "voice_unavailable"}), file=sys.stderr)
        return 1
    print(json.dumps(resultat))
    return 0


if __name__ == "__main__":
    sys.exit(main())
