#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO — panneau multi-agents (WHISPER ECHO, module popup-awen-echo).

Un seul fichier d'état partagé (AWEN_AGENTS.json) décrit l'équipe :
  - chaque agent / sous-agent : id, parent, modele, mission, sous_mission, etat,
    pct (0-100 ou null), depuis (ISO), resultat, attente, erreur, archive ;
  - une liste `notifications` (priorité attente/erreur/blocage > info, dédupliquée 60 s).
L'affichage regroupe les sous-agents sous leur parent, replie les terminés,
et ne montre JAMAIS un pourcentage qui n'est pas fourni.

CLI (écriture, un seul propriétaire par composant) :
  python awen_multi_agents.py maj      --etat-fichier F --agent ID --etat actif --pct 40
  python awen_multi_agents.py notifier --etat-fichier F --agent ID --message "..." --famille attente
  python awen_multi_agents.py retirer  --etat-fichier F --agent ID
  python awen_multi_agents.py equipe   --etat-fichier F --nom "TWIN FLOW"
  python awen_multi_agents.py resume   --etat-fichier F
Affichage :
  python awen_multi_agents.py [--etat-fichier F] [--y-offset N] [--discret auto|off]
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timezone

import tkinter as tk

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import awen_lock_progress as base  # même module : verre, zone, DPI, couleurs

BG, PANN1, PANN2 = base.BG, base.PANN1, base.PANN2
INK, SUB, CYAN, GOLD, GRIS = base.INK, base.SUB, base.CYAN, base.GOLD, base.GRIS
VERT = "#7fd9a8"
ROUGE = "#ff8a80"

ETAT_DEFAUT = os.path.join(base._dossier_etat(), "AWEN_AGENTS.json")
ETATS = ("actif", "attente", "termine", "erreur")
FAMILLES = ("info", "attente", "erreur", "blocage")
PRIORITE = {"info": 1, "attente": 2, "erreur": 3, "blocage": 3}
COULEUR_ETAT = {"actif": CYAN, "attente": GOLD, "termine": VERT, "erreur": ROUGE}
SURFACES = ("hermes", "vscode", "cline", "chatgpt", "libellule")
COULEUR_SURFACE = {"hermes": "#7fe8ff", "vscode": "#6aa9ff", "cline": "#f0b18b",
                   "chatgpt": "#8ce6b7", "libellule": "#c6a5ff"}


def surface_agent(aid):
    """Badge de surface : préfixe `hermes:` / `vscode:` / `cline:` / `chatgpt:` / `libellule:`."""
    s = str(aid or "")
    if ":" in s and s.split(":", 1)[0] in SURFACES:
        return s.split(":", 1)[0]
    return ""


def jouer_cue(famille):
    """Cue audio R17 — son VOLONTAIRE : inactif sauf AWEN_ECHO_SON=1 (jamais de bruit implicite)."""
    if os.environ.get("AWEN_ECHO_SON") != "1":
        return False
    try:
        import winsound
        nom = {"erreur": "error.wav", "blocage": "error.wav", "attente": "attention.wav"}.get(famille, "message.wav")
        chemin = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "audio", nom)
        if os.path.isfile(chemin):
            winsound.PlaySound(chemin, winsound.SND_FILENAME | winsound.SND_ASYNC)
            return True
    except Exception:
        pass
    return False

# ---------------------------------------------------------------- logique pure


def chevaucher(a, b):
    """a, b = (l, t, r, b). Chevauchement strict de deux rectangles."""
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def placer(zone, taille, autres=(), ancre="bas-droite", marge=16, pas=8):
    """Positionne un panneau dans la zone de travail, sans chevaucher `autres`."""
    g, h, d, b = zone
    w, ht = taille
    if ancre == "bas-droite":
        x, y = d - w - marge, b - ht - marge
    elif ancre == "haut-droite":
        x, y = d - w - marge, h + marge
    else:
        x, y = g + marge, h + marge
    x = max(g, min(x, d - w))
    y = max(h, min(y, b - ht))
    for _ in range(40):
        rect = (x, y, x + w, y + ht)
        hits = [o for o in autres if chevaucher(rect, o)]
        if not hits:
            break
        # remonte au-dessus du plus haut chevaucheur
        y = min(o[1] for o in hits) - ht - pas
        if y < h:
            y = max(h, min(o[3] for o in hits) + pas)  # plus de place en haut : redescend dessous
            if any(chevaucher((x, y, x + w, y + ht), o) for o in autres):
                break
    return max(g, min(x, d - w)), max(h, min(y, b - ht))


def _age(depuis, maintenant=None):
    """Durée écoulée lisible ; '' si inconnue (jamais inventée)."""
    if not depuis:
        return ""
    try:
        m = datetime.fromisoformat(str(depuis))
        if m.tzinfo is None:
            m = m.replace(tzinfo=timezone.utc)
        s = max(0, int(((maintenant or datetime.now(timezone.utc)) - m).total_seconds()))
    except (ValueError, TypeError):
        return ""
    if s < 60:
        return f"{s} s"
    if s < 3600:
        return f"{s // 60} min"
    return f"{s // 3600} h {(s % 3600) // 60:02d}"


def pct_valide(v):
    if v is None or isinstance(v, bool):
        return None
    try:
        f = float(v)
    except (ValueError, TypeError):
        return None
    return f if 0 <= f <= 100 else None


def grouper(agents):
    """Renvoie [(agent, profondeur)] : parents dans l'ordre, enfants groupés sous leur parent."""
    actifs = [a for a in agents if isinstance(a, dict) and a.get("id") and not a.get("archive")]
    par_id = {a["id"]: a for a in actifs}
    enfants = {}
    racines = []
    for a in actifs:
        p = a.get("parent")
        if p and p in par_id and p != a["id"]:
            enfants.setdefault(p, []).append(a)
        else:
            racines.append(a)
    ordre = []
    vus = set()

    def descendre(a, prof, pile):
        if a["id"] in vus or prof > 3:
            return
        vus.add(a["id"])
        ordre.append((a, prof))
        for e in enfants.get(a["id"], []):
            if e["id"] not in pile:
                descendre(e, prof + 1, pile | {a["id"]})

    for r in racines:
        descendre(r, 0, set())
    for a in actifs:  # cycle ou parent inconnu : ne rien perdre
        if a["id"] not in vus:
            descendre(a, 0, set())
    return ordre


def compter(agents):
    c = {"actif": 0, "attente": 0, "termine": 0, "erreur": 0}
    for a in agents:
        if isinstance(a, dict) and not a.get("archive") and a.get("etat") in c:
            c[a["etat"]] += 1
    return c


def choisir_notification(notifs, maintenant=None, secondes=12):
    """La plus prioritaire non expirée ; dédoublonnée par (agent, message)."""
    maintenant = maintenant or datetime.now(timezone.utc)
    vues, vivantes = set(), []
    for n in sorted([n for n in notifs or [] if isinstance(n, dict)],
                    key=lambda n: str(n.get("cree", "")), reverse=True):
        cle = (n.get("agent"), n.get("message"))
        if cle in vues:
            continue
        vues.add(cle)
        try:
            age = (maintenant - datetime.fromisoformat(str(n["cree"]))).total_seconds()
        except (KeyError, ValueError, TypeError):
            continue
        if -5 <= age <= secondes:
            vivantes.append(n)
    if not vivantes:
        return None
    vivantes.sort(key=lambda n: (PRIORITE.get(n.get("famille"), 1), str(n.get("cree", ""))), reverse=True)
    return vivantes[0]


# ---------------------------------------------------------------- état partagé


def lire_etat(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            d = json.load(f)
        if not isinstance(d, dict):
            raise ValueError("état invalide")
        if not isinstance(d.get("agents"), list):
            d["agents"] = []
        if not isinstance(d.get("notifications"), list):
            d["notifications"] = []
        d["agents"] = [a for a in d["agents"] if isinstance(a, dict)]
        d["notifications"] = [n for n in d["notifications"] if isinstance(n, dict)]
        return d
    except (OSError, ValueError):
        return {"equipe": "", "agents": [], "notifications": []}


def _ecrire_atomique(path, d):
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


class _Verrou:
    """Verrou de fichier O_EXCL avec TTL : un verrou orphelin (crash) est repris après TTL."""

    TTL = 30.0

    def __init__(self, path, attente=2.0):
        self.path = path + ".lock"
        self.attente = attente

    def __enter__(self):
        fin = time.time() + self.attente
        while True:
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.close(fd)
                return self
            except FileExistsError:
                try:
                    if time.time() - os.stat(self.path).st_mtime > self.TTL:
                        os.unlink(self.path)  # verrou orphelin : on le reprend
                        continue
                except OSError:
                    continue
                if time.time() > fin:
                    raise TimeoutError("verrou d'état occupé") from None
                time.sleep(0.05)
            except OSError:
                return self  # FS sans verrou : on continue sans bloquer l'agent

    def __exit__(self, *a):
        try:
            os.unlink(self.path)
        except OSError:
            pass


def maj_agent(path, agent_id, **champs):
    """Met à jour l'entrée de l'agent (création si absente), sous verrou."""
    with _Verrou(path):
        d = lire_etat(path)
        cible = next((a for a in d["agents"] if a.get("id") == agent_id), None)
        if cible is None:
            cible = {"id": agent_id}
            d["agents"].append(cible)
        for k, v in champs.items():
            if k == "pct":
                v = pct_valide(v)
                if v is None:
                    cible["pct"] = None
                    continue
            if k == "etat" and v not in ETATS:
                raise ValueError(f"état invalide : {v}")
            if k == "depuis" and v and not cible.get("depuis"):
                cible["depuis"] = v
            elif k == "depuis":
                if v:
                    cible["depuis"] = v
            elif v is not None:
                cible[k] = v
        if champs.get("etat") == "actif" and not cible.get("depuis"):
            cible["depuis"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if champs.get("etat") == "actif":
            cible.pop("archive", None)
        cible["maj"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        d["maj"] = cible["maj"]
        _ecrire_atomique(path, d)
    return cible


def notifier(path, agent_id, message, famille="info", regroupement=60):
    """Ajoute une notification ; regroupe les doublons < regroupement secondes."""
    if famille not in FAMILLES:
        raise ValueError(f"famille invalide : {famille}")
    maintenant = datetime.now(timezone.utc)
    with _Verrou(path):
        d = lire_etat(path)
        notifs = d["notifications"][-200:]
        for n in reversed(notifs):
            if n.get("agent") == agent_id and n.get("message") == message:
                try:
                    age = (maintenant - datetime.fromisoformat(str(n.get("cree")))).total_seconds()
                except (ValueError, TypeError):
                    age = 0
                if age < regroupement:
                    notifs[-1] = n
                    d["notifications"] = notifs
                    return n  # regroupée : pas de nouvelle ligne
                break
        n = {"id": "n-" + maintenant.strftime("%H%M%S%f")[:11], "agent": agent_id,
             "message": str(message)[:140], "famille": famille,
             "cree": maintenant.isoformat(timespec="seconds")}
        notifs.append(n)
        d["notifications"] = notifs
        d["maj"] = n["cree"]
        _ecrire_atomique(path, d)
    return n


def retirer(path, agent_id):
    """Retire de l'affichage actif SANS perdre l'historique (archive=true)."""
    return maj_agent(path, agent_id, archive=True, etat="termine")


def perimer_actifs(path, age_minutes=180.0, maintenant=None):
    """Fantômes : un agent resté « actif » sans mise à jour depuis age_minutes est clos
    (« termine »), sans toucher au pct ni à l'historique. Même seuil que l'audit
    d'honnêteté (awen_echo_audit --max-age-minutes 180)."""
    maintenant = maintenant or datetime.now(timezone.utc)
    perimes = []
    with _Verrou(path):
        d = lire_etat(path)
        for a in d.get("agents") or []:
            if a.get("archive") or a.get("etat") != "actif":
                continue
            try:
                t = datetime.fromisoformat(str(a.get("maj") or a.get("depuis") or ""))
                if t.tzinfo is None:
                    t = t.replace(tzinfo=timezone.utc)
            except (ValueError, TypeError):
                continue
            if (maintenant - t).total_seconds() >= age_minutes * 60:
                a["etat"] = "termine"
                a["expire"] = True
                a["maj"] = maintenant.isoformat(timespec="seconds")
                perimes.append(a.get("id"))
        if perimes:
            d["maj"] = maintenant.isoformat(timespec="seconds")
            _ecrire_atomique(path, d)
    return perimes


def archiver_termines(path, age_minutes=60.0, maintenant=None):
    """Rétention : archive (sans perdre l'historique) les agents « termine » dont la maj
    dépasse age_minutes. Les actifs et les attentes ne sont jamais touchés."""
    maintenant = maintenant or datetime.now(timezone.utc)
    archives = []
    with _Verrou(path):
        d = lire_etat(path)
        for a in d.get("agents") or []:
            if a.get("archive") or a.get("etat") != "termine":
                continue
            try:
                t = datetime.fromisoformat(str(a.get("maj") or a.get("depuis") or ""))
                if t.tzinfo is None:
                    t = t.replace(tzinfo=timezone.utc)
            except (ValueError, TypeError):
                continue
            if (maintenant - t).total_seconds() >= age_minutes * 60:
                a["archive"] = True
                archives.append(a.get("id"))
        if archives:
            d["maj"] = maintenant.isoformat(timespec="seconds")
            _ecrire_atomique(path, d)
    return archives


# ---------------------------------------------------------------- spatial Windows


def _moniteurs():
    out = []

    class RECT(ctypes.Structure):
        _fields_ = [("l", ctypes.c_long), ("t", ctypes.c_long), ("r", ctypes.c_long), ("b", ctypes.c_long)]

    class MI(ctypes.Structure):
        _fields_ = [("taille", wt.DWORD), ("moniteur", wt.RECT), ("travail", wt.RECT), ("flags", wt.DWORD)]

    user = ctypes.windll.user32
    PROC = ctypes.WINFUNCTYPE(ctypes.c_int, wt.HANDLE, wt.HDC, ctypes.POINTER(RECT), wt.LPARAM)

    def cb(hm, hdc, pr, lp):
        info = MI()
        info.taille = ctypes.sizeof(info)
        try:
            if user.GetMonitorInfoW(hm, ctypes.byref(info)):
                z = info.travail
                out.append((z.l, z.t, z.r, z.b, bool(info.flags & 1)))
        except (AttributeError, OSError):
            pass
        return 1

    try:
        user.EnumDisplayMonitors(None, None, PROC(cb), 0)
    except (AttributeError, OSError):
        pass
    out.sort(key=lambda z: (z[1], z[0]))
    return out


def _zone_n(ecran):
    """Zone de travail du moniteur demandé (repli : primaire, puis écran Tk)."""
    ms = _moniteurs()
    if not ms:
        return None
    if ecran is not None and 0 <= ecran < len(ms):
        return ms[ecran][:4]
    prim = next((m for m in ms if m[4]), ms[0])
    return prim[:4]


def _pid_vivant(pid):
    """Vrai si le PID existe encore ; en cas de doute (psutil absent) on conserve l'entrée."""
    try:
        pid = int(pid)
    except (TypeError, ValueError):
        return False
    if pid <= 0:
        return False
    try:
        import psutil
    except Exception:
        return True
    try:
        return psutil.pid_exists(pid)
    except Exception:
        return True


def _deposer_registre(registre, cle, hwnd, rect):
    """Registre partagé des fenêtres AWEN : évite les chevauchements entre instances."""
    user = ctypes.windll.user32
    try:
        with _Verrou(registre, 0.6):
            try:
                with open(registre, encoding="utf-8") as f:
                    d = json.load(f)
            except (OSError, ValueError):
                d = {}
            d = {k: v for k, v in d.items()
                 if k == cle or (v.get("hwnd") and user.IsWindow(v["hwnd"]) and _pid_vivant(v.get("pid")))}
            d[cle] = {"hwnd": int(hwnd), "rect": list(rect), "pid": os.getpid(),
                      "maj": datetime.now(timezone.utc).isoformat(timespec="seconds")}
            _ecrire_atomique(registre, d)
        return d
    except (TimeoutError, OSError):
        return {}


def _autres_rects(registre, cle, hwnd):
    user = ctypes.windll.user32
    try:
        with open(registre, encoding="utf-8") as f:
            d = json.load(f)
    except (OSError, ValueError):
        return []
    return [tuple(v["rect"]) for k, v in d.items()
            if k != cle and v.get("hwnd") != int(hwnd) and user.IsWindow(v.get("hwnd", 0)) and v.get("rect")]


def _historique_positions(path):
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
        return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _sauver_position(path, cle, x, y, ecran):
    verrou = None
    try:
        verrou = _Verrou(path, 0.5)
        verrou.__enter__()
        d = _historique_positions(path)
        d[cle] = {"x": int(x), "y": int(y), "ecran": ecran,
                  "maj": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        _ecrire_atomique(path, d)
    except (OSError, TimeoutError):
        pass
    finally:
        if verrou is not None:
            verrou.__exit__()


def _mutex_unique(path):
    """Empêche une deuxième instance sur le même fichier d'état."""
    nom = "Local\\AWEN_ECHO_" + hashlib.sha1(os.path.abspath(path).encode("utf-8")).hexdigest()[:16]
    try:
        h = ctypes.windll.kernel32.CreateMutexW(None, False, nom)
        if ctypes.windll.kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
            return None
        return h
    except (AttributeError, OSError):
        return True


# ---------------------------------------------------------------- affichage Tk


def battement_multi():
    """Battement de coeur sur disque (state/awen_multi_agents_coeur.json) pour la sonde PBO."""
    try:
        dossier = os.path.join(os.path.dirname(os.path.abspath(__file__)), "state")
        os.makedirs(dossier, exist_ok=True)
        cible = os.path.join(dossier, "awen_multi_agents_coeur.json")
        tmp = cible + "." + str(os.getpid()) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"pid": os.getpid(), "maj": datetime.now(timezone.utc).isoformat(timespec="seconds")}, f)
        os.replace(tmp, cible)
    except OSError:
        pass


class Panneau(tk.Tk):
    PETIT = (380, 96)
    LARGE = 470
    LIGNE = 24
    MAX_LIGNES = 14

    def __init__(self, path, y_offset=0, ecran=None, discret="auto", toast=12, centre=False, ouvrir=False):
        base._dpi()
        self.centre = centre
        self.path = path
        self.y_offset = y_offset
        self.ecran = ecran
        self.discret = discret
        self.toast_s = toast
        self.registre = base._registre_awen(path)
        self.positions = os.path.join(os.path.dirname(os.path.abspath(path)), "AWEN_POSITIONS.json")
        self.cle = "multi"
        self.cle_registre = f"multi-{os.getpid()}"
        self.hwnd_mutex = _mutex_unique(path)
        super().__init__()
        self.mtime = 0
        self.etat = lire_etat(path)
        self.plie_termines = True
        self.grand = bool(ouvrir)
        if self.grand:
            self.W = self.LARGE
            self.H = 50 + len(self._lignes()) * self.LIGNE + 20
        else:
            self.W, self.H = self.PETIT
        self.overrideredirect(True)
        self.attributes("-topmost", True)
        try:
            self.attributes("-alpha", 0.86)
        except tk.TclError:
            pass
        self.configure(bg=BG)
        self.zone = self._choisir_zone()
        self.x, self.y = self._position_initiale()
        self.geometry(f"{self.W}x{self.H}+{self.x}+{self.y}")
        self.c = tk.Canvas(self, width=self.W, height=self.H, bg=BG, highlightthickness=0, bd=0)
        self.c.pack(fill="both", expand=True)
        self._lire(force=True)
        self.update_idletasks()
        self._sans_focus()
        base._verre(base._hwnd(self))
        self.c.bind("<ButtonPress-1>", self._press)
        self.c.bind("<B1-Motion>", self._drag)
        self.c.bind("<ButtonRelease-1>", self._relache)
        self.c.bind("<Double-Button-1>", lambda e: self._basculer())
        self.c.tag_bind("btn_moins", "<Button-1>", lambda e: self._basculer())
        self.c.tag_bind("btn_close", "<Button-1>", lambda e: self._fermer())
        self.c.tag_bind("ligne_termines", "<Button-1>", lambda e: self._plie())
        self._tick = 0
        self._notif_vue = None
        battement_multi()
        self._dessiner()
        self.after(100, self._anim)

    # ------------- spatial
    def _choisir_zone(self):
        h = _historique_positions(self.positions).get(self.cle, {})
        ecran = self.ecran if self.ecran is not None else h.get("ecran")
        z = _zone_n(ecran)
        if z is None:
            return 0, 0, self.winfo_screenwidth(), self.winfo_screenheight()
        return z

    def _position_initiale(self):
        g, tp, d, b = self.zone
        if self.centre:
            x, y = g + (d - g - self.W) // 2, tp + (b - tp - self.H) // 2
            _sauver_position(self.positions, self.cle, x, y, self.ecran)
            return x, y
        h = _historique_positions(self.positions).get(self.cle, {})
        hwnd = base._hwnd(self)
        autres = base.rects_awen(self.path, hwnd) + _autres_rects(self.registre, self.cle_registre, hwnd)
        if h.get("x") is not None and h.get("y") is not None:
            x = max(g, min(int(h["x"]), d - self.W))
            y = max(tp, min(int(h["y"]), b - self.H))
            if any(chevaucher((x, y, x + self.W, y + self.H), o) for o in autres):
                x, y = placer((g, tp, d, b - self.y_offset), (self.W, self.H), autres, "bas-droite")
        else:
            x, y = placer((g, tp, d, b - self.y_offset), (self.W, self.H), autres, "bas-droite")
        _sauver_position(self.positions, self.cle, x, y, self.ecran)
        return x, y

    def _sans_focus(self):
        try:
            hwnd = base._hwnd(self)
            user = ctypes.windll.user32
            GWL_EXSTYLE = -20
            ex = user.GetWindowLongW(wt.HWND(hwnd), GWL_EXSTYLE)
            ex = (ex | 0x08000000 | 0x80) & ~0x00040000  # NOACTIVATE | TOOLWINDOW, sans APPWINDOW
            user.SetWindowLongW(wt.HWND(hwnd), GWL_EXSTYLE, ex)
            _deposer_registre(self.registre, self.cle_registre, hwnd, (self.x, self.y, self.x + self.W, self.y + self.H))
        except (AttributeError, OSError, ctypes.ArgumentError):
            pass

    def _relache(self, _e):
        if self.centre:
            return
        user = ctypes.windll.user32
        ecran = self.ecran
        try:
            new = _zone_n(self.ecran)
            if new and tuple(new) != tuple(self.zone):
                self.zone = new
            _sauver_position(self.positions, self.cle, self.winfo_x(), self.winfo_y(), ecran)
            _deposer_registre(self.registre, self.cle_registre, base._hwnd(self),
                              (self.winfo_x(), self.winfo_y(), self.winfo_x() + self.W, self.winfo_y() + self.H))
        except (OSError, AttributeError):
            pass

    # ------------- état
    def _lire(self, force=False):
        try:
            st = os.stat(self.path)
            signature = (st.st_mtime_ns, st.st_size)
            if force or signature != self.mtime:
                self.etat = lire_etat(self.path)
                self.mtime = (st.st_mtime_ns, st.st_size)
                return True
        except OSError:
            pass
        return False

    def _fermer(self):
        if not self.centre:
            _sauver_position(self.positions, self.cle, self.winfo_x(), self.winfo_y(), self.ecran)
        self.destroy()

    def _press(self, e):
        self._dx = e.x_root - self.winfo_x()
        self._dy = e.y_root - self.winfo_y()

    def _drag(self, e):
        if self.centre:
            return
        g, tp, d, b = self.zone
        x = max(g, min(e.x_root - self._dx, d - self.W))
        y = max(tp, min(e.y_root - self._dy, b - self.H))
        self.geometry(f"+{x}+{y}")

    def _plie(self):
        self.plie_termines = not self.plie_termines
        self.grand = True
        self._dimensionner()
        self._dessiner()

    def _basculer(self):
        self.grand = not self.grand
        self._dimensionner()
        self._dessiner()

    def _dimensionner(self):
        lignes = self._lignes()
        if self.grand:
            self.W = self.LARGE
            self.H = 50 + len(lignes) * self.LIGNE + 20
        else:
            self.W, self.H = self.PETIT
        g, tp, d, b = self.zone
        x = self.winfo_x()
        y = self.winfo_y()
        if 2 * x + self.W > g + d:  # ancrage au bord le plus proche
            x = x + (self.PETIT[0] - self.W if self.grand else 0)
        x = max(g, min(x, d - self.W))
        y = max(tp, min(y, b - self.H))
        self.geometry(f"{self.W}x{self.H}+{x}+{y}")
        self.c.configure(width=self.W, height=self.H)
        try:
            _deposer_registre(self.registre, self.cle_registre, base._hwnd(self), (x, y, x + self.W, y + self.H))
            _sauver_position(self.positions, self.cle, x, y, self.ecran)
        except (OSError, AttributeError):
            pass

    def _lignes(self):
        """Lignes visibles : parents puis enfants groupés ; terminés repliés."""
        agents = self.etat.get("agents", [])
        ordre = grouper(agents)
        lignes = []
        termines = [a for a, p in ordre if a.get("etat") == "termine"]
        for a, prof in ordre:
            if a.get("etat") == "termine":
                continue
            lignes.append((a, prof))
        if termines:
            lignes.append(("__termines__", len(termines)))
            if not self.plie_termines:
                for a in termines:
                    lignes.append((a, 1))
        if len(lignes) > self.MAX_LIGNES:
            lignes = lignes[: self.MAX_LIGNES - 1] + [("__plus__", len(lignes) - self.MAX_LIGNES + 1)]
        return lignes

    # ------------- dessin
    def _fit(self, txt, maxw, smax, smin):
        from tkinter import font as tkfont
        f = tkfont.Font(family="Segoe UI", size=smax, weight="bold")
        if f.measure(txt) <= maxw:
            return txt, smax
        s = smax
        while s > smin:
            s -= 1
            f = tkfont.Font(family="Segoe UI", size=s, weight="bold")
            if f.measure(txt) <= maxw:
                return txt, s
        f = tkfont.Font(family="Segoe UI", size=smin, weight="bold")
        t = txt
        while f.measure(t + "…") > maxw and len(t) > 4:
            t = t[:-1]
        return (t + "…") if len(t) < len(txt) else txt, smin

    def _anim(self):
        self._tick += 1
        if self._tick % 300 == 0:   # ~30 s
            battement_multi()
        change = self._lire()
        # Crash tcl90.dll (2026-12-18 22:06:55) apres des heures de redessin a 10 Hz :
        # on ne redessine que si l'etat a change, ou une fois par seconde (expiration des toasts).
        if change or self._tick % 10 == 0:
            self._dessiner()
        if self._tick % 40 == 0:  # toutes les ~4 s : écran / DPI / discret
            self._surveiller()
        self.after(100, self._anim)

    def _surveiller(self):
        try:
            z = _zone_n(self.ecran)
            if z and tuple(z) != tuple(self.zone):
                self.zone = z
                x = max(z[0], min(self.winfo_x(), z[2] - self.W))
                y = max(z[1], min(self.winfo_y(), z[3] - self.H))
                self.geometry(f"+{x}+{y}")
            if self.discret != "off":
                self._discret_auto()
            if self._tick % 400 == 0:  # ~40 s : purge les fenêtres mortes du registre partagé
                try:
                    hwnd = base._hwnd(self)
                    _deposer_registre(self.registre, self.cle_registre, hwnd,
                                      (self.winfo_x(), self.winfo_y(), self.winfo_x() + self.W, self.winfo_y() + self.H))
                except (OSError, AttributeError, ctypes.ArgumentError):
                    pass
        except (AttributeError, OSError, tk.TclError):
            pass

    def _discret_auto(self):
        """Baisse l'opacité si une fenêtre humaine occupe tout l'écran (sans rien voler)."""
        try:
            user = ctypes.windll.user32
            fg = user.GetForegroundWindow()
            if not fg or fg == base._hwnd(self):
                return
            r = wt.RECT()
            user.GetWindowRect(wt.HWND(fg), ctypes.byref(r))
            g, tp, d, b = self.zone
            couvre = (r.right - r.left) * (r.bottom - r.top) >= 0.9 * (d - g) * (b - tp)
            # n'appeler -alpha que si la valeur change (4 s x des heures : milliers d'appels Tk inutiles)
            _a = 0.5 if couvre else 0.86
            if getattr(self, "_alpha", None) != _a:
                self.attributes("-alpha", _a)
                self._alpha = _a
        except (AttributeError, OSError, tk.TclError, ctypes.ArgumentError):
            pass

    def _dessiner(self):
        c = self.c
        W, H = self.W, self.H
        c.delete("all")
        # verre : bandes + reflet (même langage que la bulle compacte)
        for i in range(6):
            c.create_rectangle(0, H * i / 6, W, H * (i + 1) / 6 + 1,
                               fill=base._mix(PANN1, PANN2, i / 5.0), outline="")
        c.create_polygon(12, 0, W - 40, 0, 12, 44, fill=base._mix(PANN1, BG, 0.55), outline="")
        c.create_line(14, 1, W - 14, 1, fill=GOLD, width=1)
        c.create_line(W - 180, H - 1, W - 14, H - 1, fill=CYAN, width=1)
        # glassmorphism premium : gloss haut, liseré interne, éclat diamant (même verre que la bulle)
        c.create_polygon(3, 2, W - 3, 2, W - 26, 22, 3, 22, fill=base._mix(PANN1, base.GLOSS, 0.10), outline="")
        c.create_polygon(5, 3, 30, 3, 18, 12, 5, 12, fill=base._mix(CYAN, base.GLOSS, 0.40), outline="")
        c.create_rectangle(3, 3, W - 3, H - 3, fill="", outline=base._mix(PANN1, base.GLOSS, 0.22))
        c.create_rectangle(1, 1, W - 1, H - 1, fill="", outline=base._mix(CYAN, PANN2, 0.30))

        etat = self.etat
        sim = bool(etat.get("simulation"))
        eq = str(etat.get("equipe") or "AWEN ECHO")
        titre = ("SIMULATION · " if sim else "") + eq
        titre, s = self._fit(titre.upper(), W - 120, 10, 7)
        c.create_text(16, 20, anchor="w", text=titre, fill=GOLD if sim else INK, font=("Segoe UI", s, "bold"))
        # boutons
        c.create_text(W - 46, 18, text="–", fill=SUB, font=("Segoe UI", 11, "bold"), tags="btn_moins")
        c.create_text(W - 24, 18, text="×", fill=SUB, font=("Segoe UI", 11, "bold"), tags="btn_close")

        agents = etat.get("agents", [])
        n = compter(agents)
        invalide = [a for a in agents if isinstance(a, dict) and a.get("etat") not in ETATS and not a.get("archive")]
        resume = " · ".join(x for x in [
            f"{n['actif']} actif{'s' if n['actif'] > 1 else ''}" if n["actif"] else "",
            f"{n['attente']} attente" if n["attente"] else "",
            f"{n['erreur']} erreur" if n["erreur"] else "",
            f"{n['termine']} terminé{'s' if n['termine'] != 1 else ''}" if n["termine"] else "",
        ] if x) or "aucun agent"
        if invalide:
            resume += f" · {len(invalide)} état invalide"
        c.create_text(16, 38, anchor="w", text=resume, fill=SUB, font=("Segoe UI", 8))

        notif = choisir_notification(etat.get("notifications"), secondes=self.toast_s)
        if notif and notif.get("id") != getattr(self, "_notif_vue", None):
            self._notif_vue = notif.get("id")
            jouer_cue(notif.get("famille"))
        if not self.grand:
            if notif:
                txt = f"⚑ {notif.get('agent')} : {notif.get('message')}"
                txt, s2 = self._fit(txt, W - 32, 9, 7)
                col = ROUGE if notif.get("famille") in ("erreur", "blocage") else GOLD
                self._pastille(c, 10, 46, W - 10, 72, base._mix(PANN2, col, 0.16), base._mix(col, base.GLOSS, 0.25))
                c.create_text(16, 58, anchor="w", text=txt, fill=col, font=("Segoe UI", s2, "bold"))
                c.create_text(16, H - 16, anchor="w", text="double-clic : détail de l'équipe",
                              fill=SUB, font=("Segoe UI", 7))
            else:
                ordre = [(a, p) for a, p in grouper(agents) if a.get("etat") != "termine"]
                if ordre:
                    a0, _ = next(((a, p) for a, p in ordre if a.get("etat") in ("erreur", "attente")), ordre[0])
                    t = self._texte_agent(a0)
                    t, s2 = self._fit(t, W - 32, 9, 7)
                    c.create_text(16, 62, anchor="w", text=t, fill=COULEUR_ETAT.get(a0.get("etat"), SUB),
                                  font=("Segoe UI", s2))
            self._barre(8, H - 10, W - 8, H - 7, n, agents)
            return

        # ---- vue détaillée : lignes groupées ----
        y = 52
        for item, prof in self._lignes():
            if item == "__termines__":
                c.create_text(16, y + 10, anchor="w", text=f"✓ {prof} terminé{'s' if prof > 1 else ''} — cliquer pour {'voir' if self.plie_termines else 'replier'}",
                              fill=VERT, font=("Segoe UI", 8, "bold"), tags="ligne_termines")
            elif item == "__plus__":
                c.create_text(16, y + 10, anchor="w", text=f"… +{prof} autres (fichier d'état)", fill=SUB,
                              font=("Segoe UI", 8))
            else:
                a = item
                col = COULEUR_ETAT.get(a.get("etat"), SUB)
                x0 = 16 + (prof * 16 if prof <= 2 else 32)
                if prof:
                    c.create_text(x0 - 10, y + 10, text="└", fill=SUB, font=("Segoe UI", 9))
                c.create_oval(x0, y + 6, x0 + 8, y + 14, fill=col, outline="")
                raw = str(a.get("id"))
                surf = surface_agent(raw)
                txt = raw.split(":", 1)[1] if surf else raw
                if prof:
                    txt = txt[-26:]
                lx = 0
                if surf:
                    from tkinter import font as tkfont
                    badge = f"[{surf}]"
                    lx = tkfont.Font(family="Segoe UI", size=7, weight="bold").measure(badge) + 6
                    c.create_text(x0 + 14, y + 10, anchor="w", text=badge,
                                  fill=COULEUR_SURFACE.get(surf, SUB), font=("Segoe UI", 7, "bold"))
                txt, s = self._fit(txt, max(30, 144 - lx), 9, 7)
                c.create_text(x0 + 14 + lx, y + 10, anchor="w", text=txt, fill=INK,
                              font=("Segoe UI", s, "bold" if not prof else "normal"))
                modele = str(a.get("modele") or "modèle ?")
                modele, sm = self._fit(modele, 92, 7, 6)
                c.create_text(x0 + 14 + 150, y + 10, anchor="w", text=modele, fill=SUB, font=("Segoe UI", sm))
                p = pct_valide(a.get("pct"))
                c.create_text(W - 70, y + 10, anchor="e", text=("—" if p is None else f"{p:.0f} %"),
                              fill=col, font=("Segoe UI", 8, "bold"))
                age = _age(a.get("depuis"))
                c.create_text(W - 14, y + 10, anchor="e", text=age or "—", fill=SUB, font=("Segoe UI", 7))
            y += self.LIGNE
        if notif:
            txt = f"⚑ {notif.get('agent')} : {notif.get('message')}"
            txt, s2 = self._fit(txt, W - 32, 8, 7)
            col = ROUGE if notif.get("famille") in ("erreur", "blocage") else GOLD
            self._pastille(c, 10, H - 26, W - 10, H - 4, base._mix(PANN2, col, 0.16), base._mix(col, base.GLOSS, 0.25))
            c.create_text(16, H - 14, anchor="w", text=txt, fill=col, font=("Segoe UI", s2, "bold"))

    def _pastille(self, c, x1, y1, x2, y2, fill, outline):
        """Verre arrondi pour une ligne de notification (même langage que la bulle)."""
        r = 8
        pts = [x1 + r, y1, x2 - r, y1, x2, y1 + r, x2, y2 - r, x2 - r, y2, x1 + r, y2, x1, y2 - r, x1, y1 + r]
        c.create_polygon(pts, smooth=True, fill=fill, outline=outline)

    def _texte_agent(self, a):
        p = pct_valide(a.get("pct"))
        raw = str(a.get("id"))
        surf = surface_agent(raw)
        nom = raw.split(":", 1)[1] if surf else raw
        morceaux = ([f"[{surf}]"] if surf else []) + [nom, "·", str(a.get("etat"))]
        if p is not None:
            morceaux.append(f"· {p:.0f} %")
        if a.get("modele"):
            morceaux.append(f"· {a.get('modele')}")
        age = _age(a.get("depuis"))
        if age:
            morceaux.append(f"· {age}")
        return " ".join(morceaux)

    def _barre(self, x1, y1, x2, y2, n, agents):
        total = max(1, sum(n.values()))
        x = x1
        for k, col in (("termine", VERT), ("actif", CYAN), ("attente", GOLD), ("erreur", ROUGE)):
            if n[k]:
                w = (x2 - x1) * n[k] / total
                self.c.create_rectangle(x, y1, x + w, y2, fill=col, outline="")
                x += w


def _cli(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("commande", nargs="?", choices=["maj", "notifier", "retirer", "equipe", "resume"])
    ap.add_argument("--etat-fichier", default=ETAT_DEFAUT)
    ap.add_argument("--agent")
    ap.add_argument("--parent")
    ap.add_argument("--modele")
    ap.add_argument("--mission")
    ap.add_argument("--sous-mission", dest="sous_mission")
    ap.add_argument("--etat")
    ap.add_argument("--pct")
    ap.add_argument("--depuis")
    ap.add_argument("--resultat")
    ap.add_argument("--attente")
    ap.add_argument("--erreur")
    ap.add_argument("--message")
    ap.add_argument("--famille", default="info")
    ap.add_argument("--nom")
    ap.add_argument("--simulation", action="store_true")
    ap.add_argument("--y-offset", type=int, default=0)
    ap.add_argument("--ecran", type=int, default=None)
    ap.add_argument("--discret", default="auto", choices=["auto", "off"])
    ap.add_argument("--toast-secondes", type=int, default=12)
    ap.add_argument("--centre", action="store_true")
    ap.add_argument("--ouvrir", action="store_true")
    a = ap.parse_args(argv)

    if a.commande == "maj":
        ch = {k: getattr(a, k) for k in ("parent", "modele", "mission", "sous_mission", "etat",
                                         "depuis", "resultat", "attente", "erreur") if getattr(a, k) is not None}
        ch["pct"] = None if a.pct in (None, "none") else a.pct
        r = maj_agent(a.etat_fichier, a.agent, **ch)
        print(json.dumps(r, ensure_ascii=False))
        return 0
    if a.commande == "notifier":
        print(json.dumps(notifier(a.etat_fichier, a.agent, a.message, a.famille), ensure_ascii=False))
        return 0
    if a.commande == "retirer":
        print(json.dumps(retirer(a.etat_fichier, a.agent), ensure_ascii=False))
        return 0
    if a.commande == "equipe":
        with _Verrou(a.etat_fichier):
            d = lire_etat(a.etat_fichier)
            if a.nom:
                d["equipe"] = a.nom
            if a.simulation:
                d["simulation"] = True
            d["maj"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            _ecrire_atomique(a.etat_fichier, d)
        print(json.dumps({"equipe": d.get("equipe", ""), "simulation": bool(d.get("simulation"))}, ensure_ascii=False))
        return 0
    if a.commande == "resume":
        d = lire_etat(a.etat_fichier)
        d["_compte"] = compter(d.get("agents", []))
        d["_ordre"] = [(x.get("id"), p) for x, p in grouper(d.get("agents", []))]
        print(json.dumps(d, ensure_ascii=False))
        return 0

    h = _mutex_unique(a.etat_fichier)
    if h is None:
        print("instance déjà active pour ce fichier d'état — aucune deuxième fenêtre")
        return 0
    Panneau(a.etat_fichier, a.y_offset, a.ecran, a.discret, a.toast_secondes, a.centre, a.ouvrir).mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(_cli(sys.argv[1:]))
