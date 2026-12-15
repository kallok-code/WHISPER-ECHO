# Module AWEN ECHO — popups flottants pour Hermes

Popups Windows **glassmorphisme** (verre dépoli + transparence + DPI 4K) qui montrent
la progression d'une session Hermes sans encombrer : **anneau %**, emoji, étape,
message, pastilles d'étapes (`n/N`), barre fine avec reflet.

## Fichiers

| Fichier | Rôle |
|---|---|
| `awen_echo_popup.py` | notification (anneau/emoji/étapes) — `--emoji --titre --message --niveau --progression --etape --secondes` |
| `awen_lock_progress.py` | **popup de suivi flottant** (v4) : lit un JSON d'état ; clic-glisser = déplacer, `[–]`/double-clic = agrandir/réduire, `[×]` = fermer |
| `awen_lock_progress_updater.py` | boucle qui lit `state.db` (SQLite, lecture seule) toutes les 6 s et écrit les JSON `LOCK_PROGRESS*.json` |
| `awen_echo_voice.py` | TTS local **voix Liora** (`POST 127.0.0.1:8783/api/p2/tts` → WAV → lecture) |
| `awen_echo_voice_loop.py` | Liora parle → écoute micro 30 s → si silence total, l'agent continue ; si parole, ASR local (`127.0.0.1:8794/transcribe`) → texte |

## État JSON attendu (par le popup de suivi)

```json
{ "etape": "SCAN LOCAL", "pct": 42, "emoji": "🔎", "etapes_faites": 4,
  "etapes_total": 9, "message": "24 dépôts mesurés" }
```

Champ optionnel `xp_texte` (JOYAUX AWEN PRIMAL) : s'il est présent, une ligne or s'ajoute sous le
message (« Niv.3 💎 Cristal · 350/450 XP »). Voir `docs/JOYAUX_AWEN_PRIMAL.md`.

## Lancer

```powershell
pythonw awen_lock_progress.py --etat-fichier LOCK_PROGRESS.json
pythonw awen_lock_progress.py --etat-fichier LOCK_PROGRESS_SESSION1.json --y-offset 182
python  awen_lock_progress_updater.py
```

## Dépendances

- Windows 10/11, Python 3.11+ avec Tkinter (Tk 8.6+)
- `numpy` et `ffmpeg` seulement pour la boucle voix (`awen_echo_voice_loop.py`)
- TTS Liora : serveur Libellule local sur `127.0.0.1:8783`

## Réglages visuels

Palette : fond `#060d14`, panneau `#0b1a24`, cyan `#7fe8ff`, or `#efd294`,
encre `#ebf3ff`, gris `#8fa6b4`. Animations : easing de l'anneau, reflet glissant sur
la barre — aucun mouvement aléatoire.
