#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO — popup flottant v5 « compact premium » (glassmorphisme + transparence).

- Compact : 400×140 (petit) / 560×196 (grand). 1 ligne de titre auto-ajustée + message optionnel.
- Glass : alpha 0.86 (transparence réelle) + acrylic (flou d'arrière-plan) + reflets (rim light,
  highlight haut-gauche) + dégradé vertical de panneau (verre) + liseré or→cyan.
- Animations sobres : easing de l'anneau, reflet glissant sur la barre. Aucun mouvement aléatoire.
- Contrôles : clic-glisser = déplacer · [–] ou double-clic = agrandir/réduire · [×] = fermer.
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import sys
from datetime import datetime, timezone
import tkinter as tk
from tkinter import font as tkfont

# Palette « OR R17 » — design/tokens.json : surface #101d29, text #eafaff, accent #7fe8ff, focus #efd294
BG      = "#060f19"   # fond AWEN (Midnight Ink)
PANN1   = "#16304a"   # verre haut (Liquid Diamond)
PANN2   = "#0a1725"   # verre bas
INK     = "#eafaff"
SUB     = "#9fb6cc"
CYAN    = "#7fe8ff"
GOLD    = "#efd294"
GRIS    = "#22384c"
GLOSS   = "#ffffff"   # reflets spéculaires du verre

def _dossier_etat():
    """Dossier d'état partagé par TOUS les agents (Whisper = source unique)."""
    d = os.environ.get("AWEN_POPUP_DIR")
    if d:
        return d
    return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "AWEN_ECHO")


ETAT_DEFAUT = os.path.join(_dossier_etat(), "LOCK_PROGRESS.json")


class _AP(ctypes.Structure):
    _fields_ = [("AccentState", ctypes.c_int), ("AccentFlags", ctypes.c_int),
                ("GradientColor", ctypes.c_uint), ("AnimationId", ctypes.c_int)]

class _WD(ctypes.Structure):
    _fields_ = [("Attribute", ctypes.c_int), ("Data", ctypes.c_void_p), ("SizeOfData", ctypes.c_size_t)]


def _hwnd(root):
    try:
        return int(root.wm_frame(), 16)
    except Exception:
        return root.winfo_id()


def _verre(hwnd):
    try:
        pol = _AP(4, 2, 0xD82A1A0C, 0)      # acrylic + teinte sombre #0c1a2a, alpha 216 (verre premium)
        dat = _WD(19, ctypes.cast(ctypes.pointer(pol), ctypes.c_void_p), ctypes.sizeof(pol))
        ctypes.windll.user32.SetWindowCompositionAttribute(wt.HWND(hwnd), ctypes.byref(dat))
    except Exception:
        pass
    try:
        p = wt.DWORD(2)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(wt.HWND(hwnd), 33, ctypes.byref(p), ctypes.sizeof(p))
    except Exception:
        pass


def _dpi():
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(2)
    except Exception:
        pass


def _zone(root):
    """Zone de travail du moniteur courant, en excluant la barre des tâches."""
    try:
        class Info(ctypes.Structure):
            _fields_ = [("taille", wt.DWORD), ("total", wt.RECT), ("zone", wt.RECT), ("flags", wt.DWORD)]
        user = ctypes.windll.user32
        monitor = user.MonitorFromWindow
        monitor.restype = wt.HANDLE
        handle = monitor(wt.HWND(_hwnd(root)), 2)
        info = Info()
        info.taille = ctypes.sizeof(info)
        if handle and user.GetMonitorInfoW(wt.HANDLE(handle), ctypes.byref(info)):
            z = info.zone
            return z.left, z.top, z.right, z.bottom
    except (AttributeError, OSError, ValueError):
        pass
    return 0, 0, root.winfo_screenwidth(), root.winfo_screenheight()


def _position(zone, x, y, largeur, hauteur):
    gauche, haut, droite, bas = zone
    return max(gauche, min(x, droite - largeur)), max(haut, min(y, bas - hauteur))


def _assainir_bubble_rect(zone, largeur, hauteur):
    """E5 : un bubble_rect.json laissé hors écran (ex. 3748,253 sur un écran 2560) est ramené dans la zone."""
    p = os.path.join(_dossier_etat(), "bubble_rect.json")
    try:
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        x, y = int(d.get("x")), int(d.get("y"))
    except (OSError, ValueError, TypeError):
        return None
    nx, ny = _position(zone, x, y, largeur, hauteur)
    if (nx, ny) == (x, y):
        return None
    try:
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"x": nx, "y": ny}, f)
        os.replace(tmp, p)
        return {"avant": [x, y], "apres": [nx, ny]}
    except OSError:
        return None


def _mix(c1, c2, k):
    a = [int(c1[i:i+2], 16) for i in (1, 3, 5)]
    b = [int(c2[i:i+2], 16) for i in (1, 3, 5)]
    return "#%02x%02x%02x" % tuple(int(a[i] + (b[i]-a[i])*k) for i in range(3))


def _pour_affichage(etat, maintenant=None):
    """État visible, recalculé même si le fichier du pont reste figé."""
    if etat.get("bridge") != "whisper.v2":
        return etat  # Les anciennes fenêtres lisent des instantanés manuels.

    def suspendre(statut, message):
        return {"etape": "Hermes", "message": message, "pct": None, "status": statut,
                "emoji": "■" if statut == "stopped" else "?"}

    statut = etat.get("status")
    maintenant = maintenant or datetime.now(timezone.utc)
    if statut == "stopped":
        return suspendre("stopped", "Pont arrêté")
    try:
        age = (maintenant - datetime.fromisoformat(etat["observed_at"])).total_seconds()
        if age < 0:
            return suspendre("unknown", "Horodatage non confirmé")
        if etat.get("watch") and age >= 20:
            return suspendre("stopped", "Pont sans signal")
        if statut == "stale":
            return suspendre("stale", "État périmé")
        if statut != "fresh":
            return suspendre("unknown", "État inconnu")
        delai = (maintenant - datetime.fromisoformat(etat["maj"])).total_seconds()
        if delai < 0:
            return suspendre("unknown", "Horodatage non confirmé")
        if delai >= 120:
            return suspendre("stale", "État périmé")
    except (KeyError, ValueError, TypeError, OverflowError):
        return suspendre("unknown", "Horodatage non confirmé")
    if "phase" in etat:
        # Le cycle d'une tâche n'est jamais une mesure d'XP ni de progression.
        return {k: etat[k] for k in ("etape", "message", "emoji", "maj", "phase", "status") if k in etat}
    return etat


# --- registre partagé des fenêtres AWEN (même dossier que l'état) — anti-chevauchement ---
def _registre_awen(path):
    """Registre GLOBAL des fenêtres AWEN (partagé entre dossiers d'état, machine locale)."""
    base_dir = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "AWEN_ECHO")
    try:
        os.makedirs(base_dir, exist_ok=True)
    except OSError:
        pass
    return os.path.join(base_dir, "AWEN_FENETRES.json")


def _verrou_court(fichier, attente=1.0):
    cle = fichier + ".lock"
    import time as _t
    fin = _t.time() + attente
    while True:
        try:
            fd = os.open(cle, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            os.close(fd)
            return cle
        except FileExistsError:
            try:
                if _t.time() - os.stat(cle).st_mtime > 30.0:
                    os.unlink(cle)  # verrou orphelin (crash) : repris
                    continue
            except OSError:
                pass
            if _t.time() > fin:
                return None
            _t.sleep(0.04)
        except OSError:
            return ""  # FS sans verrou : on continue


def _liberer_verrou(cle):
    try:
        if cle:
            os.unlink(cle)
    except OSError:
        pass


def rects_awen(path, hwnd_exclu=0):
    """Rectangles des autres fenêtres AWEN vivantes inscrites au registre."""
    try:
        with open(_registre_awen(path), encoding="utf-8") as f:
            d = json.load(f)
        user = ctypes.windll.user32
        return [tuple(v["rect"]) for v in d.values()
                if v.get("hwnd") and int(v["hwnd"]) != int(hwnd_exclu or 0)
                and user.IsWindow(int(v["hwnd"])) and v.get("rect")]
    except (OSError, ValueError, AttributeError, KeyError, TypeError):
        return []


def enregistrer_fenetre(path, hwnd, rect, cle=None):
    fichier = _registre_awen(path)
    verrou = _verrou_court(fichier)
    try:
        try:
            with open(fichier, encoding="utf-8") as f:
                d = json.load(f)
            if not isinstance(d, dict):
                d = {}
        except (OSError, ValueError):
            d = {}
        user = ctypes.windll.user32
        nom = cle or ("w-%d" % os.getpid())
        d = {k: v for k, v in d.items()
             if k == nom or (v.get("hwnd") and user.IsWindow(int(v["hwnd"])))}
        d[nom] = {"hwnd": int(hwnd), "rect": [int(x) for x in rect], "pid": os.getpid()}
        tmp = fichier + ("." + str(os.getpid()) + ".tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(d, f)
        os.replace(tmp, fichier)
    except (OSError, ValueError, TypeError):
        pass
    finally:
        _liberer_verrou(verrou)


def battement():
    """Battement de coeur sur disque (state/awen_lock_progress_coeur.json) : la sonde PBO
    distingue ainsi une veille vivante d'un processus orphelin (même règle que les veilleurs)."""
    try:
        dossier = os.path.join(os.path.dirname(os.path.abspath(__file__)), "state")
        os.makedirs(dossier, exist_ok=True)
        cible = os.path.join(dossier, "awen_lock_progress_coeur.json")
        tmp = cible + "." + str(os.getpid()) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"pid": os.getpid(), "maj": datetime.now(timezone.utc).isoformat(timespec="seconds")}, f)
        os.replace(tmp, cible)
    except OSError:
        pass


class Popup(tk.Tk):
    PETIT = (400, 140)
    GRAND = (560, 196)

    def __init__(self, path, y_offset=0, centre=False):
        _dpi()
        self.centre = centre
        super().__init__()
        self.path = path
        self.y_offset = y_offset
        self.mtime = 0
        self.etat = {"etape": "Hermes", "message": "État inconnu", "pct": None}
        self.grand = False
        self.W, self.H = self.PETIT
        self.overrideredirect(True)
        self.attributes("-topmost", True)
        try:
            self.attributes("-alpha", 0.86)       # OPACITÉ / transparence
        except tk.TclError:
            pass
        self.configure(bg=BG)
        sw, sh = self.winfo_screenwidth(), self.winfo_screenheight()
        if getattr(self, "centre", False):
            self.x = (sw - self.W) // 2
            self.y = (sh - self.H) // 2
        else:
            self.x = sw - self.W - 16
            self.y = sh - self.H - 50 - self.y_offset
        self.x, self.y = _position(_zone(self), self.x, self.y, self.W, self.H)
        self.rect_repare = _assainir_bubble_rect(_zone(self), self.W, self.H)
        self.geometry(f"{self.W}x{self.H}+{self.x}+{self.y}")
        self.c = tk.Canvas(self, width=self.W, height=self.H, bg=BG, highlightthickness=0, bd=0)
        self.c.pack(fill="both", expand=True)
        self.pct_anim = 0.0
        self.shimmer = 0.0
        self._lire()
        self.update_idletasks()
        _verre(_hwnd(self))
        battement()
        self._battements = 0
        enregistrer_fenetre(self.path, _hwnd(self), (self.x, self.y, self.x + self.W, self.y + self.H))
        self.c.bind("<ButtonPress-1>", self._press)
        self.c.bind("<B1-Motion>", self._drag)
        self.c.bind("<Double-Button-1>", lambda e: self._basculer())
        self.c.bind("<ButtonRelease-1>", lambda e: enregistrer_fenetre(self.path, _hwnd(self), (self.winfo_x(), self.winfo_y(), self.winfo_x() + self.W, self.winfo_y() + self.H)))
        self.c.tag_bind("btn_moins", "<Button-1>", lambda e: self._basculer())
        self.c.tag_bind("btn_close", "<Button-1>", lambda e: self.destroy())
        self._dessiner()
        self.after(50, self._anim)

    # ---------------- état / contrôles ----------------
    def _lire(self):
        try:
            st = os.stat(self.path)
            if st.st_mtime != self.mtime:
                with open(self.path, encoding="utf-8-sig") as source:
                    nouveau = json.load(source)
                if not isinstance(nouveau, dict):
                    raise ValueError("État invalide")
                self.etat = nouveau
                self.mtime = st.st_mtime
                return True
        except (ValueError, OSError):
            self.mtime = 0
            self.etat = {"etape": "Hermes", "message": "État inconnu", "pct": None}
        return False

    def _press(self, e):
        self._dx = e.x_root - self.winfo_x(); self._dy = e.y_root - self.winfo_y()

    def _drag(self, e):
        self.geometry(f"+{e.x_root - self._dx}+{e.y_root - self._dy}")

    def _basculer(self):
        zone = _zone(self)
        x, y = self.winfo_x(), self.winfo_y()
        w, h = self.W, self.H
        self.grand = not self.grand
        self.W, self.H = self.GRAND if self.grand else self.PETIT
        # L'ancrage suit le bord le plus proche, même après un déplacement.
        if self.centre:
            x += (w - self.W) // 2
            y += (h - self.H) // 2
        else:
            if 2 * x + w >= zone[0] + zone[2]:
                x += w - self.W
            if 2 * y + h >= zone[1] + zone[3]:
                y += h - self.H
        x, y = _position(zone, x, y, self.W, self.H)
        self.geometry(f"{self.W}x{self.H}+{x}+{y}")
        self.c.configure(width=self.W, height=self.H)
        self._dessiner()
        enregistrer_fenetre(self.path, _hwnd(self), (x, y, x + self.W, y + self.H))

    # ---------------- dessin ----------------
    def _pgon(self, x1, y1, x2, y2, r, **kw):
        c = self.c
        pts = [x1+r, y1, x2-r, y1, x2, y1, x2, y1+r, x2, y2-r, x2, y2,
               x2-r, y2, x1+r, y2, x1, y2, x1, y2-r, x1, y1+r, x1, y1]
        return c.create_polygon(pts, smooth=True, **kw)

    def _fit(self, txt, maxw, smax, smin):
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

    def _dessiner(self):
        c = self.c
        W, H = self.W, self.H
        c.delete("all")

        # ---- verre : dégradé vertical en 5 bandes + highlight ----
        n = 6
        for i in range(n):
            y0 = 1 + (H - 2) * i / n
            y1 = 1 + (H - 2) * (i + 1) / n + 1
            col = _mix(PANN1, PANN2, i / (n - 1))
            self._pgon(2, y0, W-2, y1 + 6, 14, fill=col, outline="")
        # rim light (haut) + reflet gauche
        c.create_line(22, 2, W-22, 2, fill=_mix(PANN1, "#ffffff", 0.55), width=1)
        c.create_line(6, 20, 6, H-24, fill=_mix(PANN1, "#ffffff", 0.18), width=1)
        # liseré or -> cyan
        seg = 18
        for i in range(seg):
            x0 = 10 + (W - 20) * i / seg
            c.create_line(x0, 1, x0 + (W-20)/seg + 1, 1, fill=_mix(GOLD, CYAN, i/(seg-1)), width=1)
        # ---- glassmorphism premium : gloss haut, liseré interne, éclat diamant ----
        c.create_polygon(4, 3, W - 4, 3, W - 28, 26, 4, 26, fill=_mix(PANN1, GLOSS, 0.10), outline="")
        c.create_polygon(6, 4, 34, 4, 20, 14, 6, 14, fill=_mix(CYAN, GLOSS, 0.40), outline="")
        self._pgon(4, 4, W - 4, H - 4, 13, fill="", outline=_mix(PANN1, GLOSS, 0.22), width=1)
        self._pgon(1, 1, W-1, H-1, 16, fill="", outline=_mix(CYAN, PANN2, 0.30), width=1)

        # ---- contrôles discrets ----
        c.create_text(W-34, 13, text="–", fill=SUB, font=("Segoe UI", 10), tags="btn_moins")
        c.create_text(W-16, 13, text="×", fill=SUB, font=("Segoe UI", 10), tags="btn_close")

        e = _pour_affichage(self.etat)
        pourcentage = self._pourcentage()
        connu = pourcentage is not None

        # ---- colonne texte (gauche) ----
        tx = 18
        emoji = str(e.get("emoji", "⚡"))[:2]
        c.create_text(tx, 30, anchor="w", text=emoji, fill=INK, font=("Segoe UI Emoji", 15))
        tx += 30
        maxw = W - tx - 92
        titre = str(e.get("etape", "LOCK")).upper()
        titre, s = self._fit(titre, maxw, 10 if not self.grand else 12, 8)
        c.create_text(tx, 25, anchor="w", text=titre, fill=INK, font=("Segoe UI", s, "bold"))
        msg = str(e.get("message", ""))
        msg, s2 = self._fit(msg, maxw, 8 if not self.grand else 9, 7)
        c.create_text(tx, 43, anchor="w", text=msg, fill=SUB, font=("Segoe UI", s2))

        # ---- ligne XP (JOYAUX AWEN PRIMAL) : optionnelle, champ "xp_texte" ----
        xpt = str(e.get("xp_texte", "") or "").strip()
        if not xpt and e.get("maj"):
            xpt = "Instantané · " + str(e["maj"])[:24]
        if xpt:
            xpt, s3 = self._fit(xpt, maxw, 8 if not self.grand else 9, 6)
            c.create_text(tx, 61, anchor="w", text=xpt, fill=GOLD,
                          font=("Segoe UI", s3, "bold"))

        # ---- anneau compact (droite) ----
        cx, cy, R = W - 48, 62, 26
        c.create_oval(cx-R, cy-R, cx+R, cy+R, outline="#152734", width=3)
        if connu:
            c.create_arc(cx-R, cy-R, cx+R, cy+R, start=90, extent=-max(0.01, self.pct_anim * 3.6),
                         style="arc", outline=CYAN, width=3)
            c.create_text(cx, cy-1, text=str(int(round(pourcentage))), fill=INK,
                          font=("Segoe UI", 14, "bold"))
            c.create_text(cx, cy+12, text="%", fill=SUB, font=("Segoe UI", 6))
        else:
            c.create_text(cx, cy, text="—", fill=SUB, font=("Segoe UI", 14))

        # ---- barre fine + shimmer (bas) ----
        bx1, bx2, by = 18, W - 18, H - 16
        self._pgon(bx1, by, bx2, by+3, 2, fill="#15242f", outline="")
        fin = bx1 + (bx2 - bx1) * (self.pct_anim / 100.0)
        if connu and fin > bx1 + 4:
            self._pgon(bx1, by, fin, by+3, 2, fill=CYAN, outline="")
            sw = 22
            sx = bx1 + max(0.0, (fin - bx1 - sw)) * self.shimmer
            c.create_rectangle(sx, by, min(sx + sw, fin), by + 3, fill="#e6fbff", outline="")

        # ---- pastilles compactes (au-dessus de la barre, à gauche) ----
        try:
            nn = int(e.get("etapes_faites", 0)); N = int(e.get("etapes_total", 0))
        except Exception:
            nn, N = 0, 0
        if N and self.grand:
            for i in range(min(N, 12)):
                c.create_oval(18 + i*11, H-34, 18 + i*11 + 5, H-29,
                              fill=GOLD if i < nn else GRIS, outline="")
            c.create_text(W-16, H-32, anchor="e", text=f"{nn}/{N}", fill=SUB, font=("Segoe UI", 7))

    def _pourcentage(self):
        valeur = _pour_affichage(self.etat).get("pct")
        if valeur is None or isinstance(valeur, bool):
            return None
        try:
            valeur = float(valeur)
            return valeur if 0 <= valeur <= 100 else None
        except (ValueError, TypeError, OverflowError):
            return None

    def _anim(self):
        self._battements += 1
        if self._battements % 600 == 0:   # ~30 s
            battement()
        self._lire()
        cible = self._pourcentage()
        self.pct_anim = 0.0 if cible is None else self.pct_anim + (cible - self.pct_anim) * 0.08
        self.shimmer = (self.shimmer + 0.012) % 1.0
        self._dessiner()
        self.after(50, self._anim)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--etat-fichier", default=ETAT_DEFAUT)
    ap.add_argument("--y-offset", type=int, default=0)
    ap.add_argument("--centre", action="store_true")
    a = ap.parse_args()
    Popup(a.etat_fichier, a.y_offset, a.centre).mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
