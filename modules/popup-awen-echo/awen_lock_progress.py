#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO — popup flottant premium v4 (layout strict, zéro chevauchement).

Grille : marque (haut-gauche) · boutons (haut-droite) · anneau % (gauche) ·
emoji + titre + message (droite, auto-ajustés) · barre fine (sous le texte) ·
pastilles d'étapes + n/N (ligne du bas).
Verre : acrylic + alpha 0.94 + DPI aware 4K.
Animations sobres : easing de l'anneau, reflet glissant sur la barre, lueur fixe.
Contrôles : clic-glisser = déplacer · [–] ou double-clic = agrandir/réduire · [×] = fermer.
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import sys
import tkinter as tk
from tkinter import font as tkfont

BG      = "#060d14"
PANNEAU = "#0b1a24"
INK     = "#ebf3ff"
SUB     = "#8fa6b4"
CYAN    = "#7fe8ff"
CYAN2   = "#3aa6c9"
GOLD    = "#efd294"
GRIS    = "#2a3b4a"

ETAT_DEFAUT = r"C:\Users\inves\Documents\LIBELLULE_AUDITS\TWIN_FLOW_AWEN_20261214\LOCK_PROGRESS.json"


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
        pol = _AP(4, 2, 0xCC2A1609, 0)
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


def _mix(c1, c2, k):
    a = [int(c1[i:i+2], 16) for i in (1, 3, 5)]
    b = [int(c2[i:i+2], 16) for i in (1, 3, 5)]
    return "#%02x%02x%02x" % tuple(int(a[i] + (b[i]-a[i])*k) for i in range(3))


class Popup(tk.Tk):
    PETIT = (470, 168)
    GRAND = (640, 224)

    def __init__(self, path, y_offset=0):
        _dpi()
        super().__init__()
        self.path = path
        self.y_offset = y_offset
        self.mtime = 0
        self.etat = {}
        self.grand = False
        self.W, self.H = self.PETIT
        self.overrideredirect(True)
        self.attributes("-topmost", True)
        try:
            self.attributes("-alpha", 0.94)
        except tk.TclError:
            pass
        self.configure(bg=BG)
        sw, sh = self.winfo_screenwidth(), self.winfo_screenheight()
        self.x = sw - self.W - 18
        self.y = sh - self.H - 54 - self.y_offset
        self.geometry(f"{self.W}x{self.H}+{self.x}+{self.y}")
        self.c = tk.Canvas(self, width=self.W, height=self.H, bg=BG, highlightthickness=0, bd=0)
        self.c.pack(fill="both", expand=True)
        self.pct_anim = 0.0
        self.shimmer = 0.0
        self._lire()
        self.update_idletasks()
        _verre(_hwnd(self))
        self.c.bind("<ButtonPress-1>", self._press)
        self.c.bind("<B1-Motion>", self._drag)
        self.c.bind("<Double-Button-1>", lambda e: self._basculer())
        self.c.tag_bind("btn_moins", "<Button-1>", lambda e: self._basculer())
        self.c.tag_bind("btn_close", "<Button-1>", lambda e: self.destroy())
        self._dessiner()
        self.after(50, self._anim)

    def _lire(self):
        try:
            st = os.stat(self.path)
            if st.st_mtime != self.mtime:
                self.mtime = st.st_mtime
                self.etat = json.load(open(self.path, encoding="utf-8"))
                return True
        except Exception:
            pass
        return False

    def _press(self, e):
        self._dx = e.x_root - self.winfo_x(); self._dy = e.y_root - self.winfo_y()

    def _drag(self, e):
        self.geometry(f"+{e.x_root - self._dx}+{e.y_root - self._dy}")

    def _basculer(self):
        self.grand = not self.grand
        self.W, self.H = self.GRAND if self.grand else self.PETIT
        self.geometry(f"{self.W}x{self.H}+{self.winfo_x()}+{self.winfo_y()}")
        self.c.configure(width=self.W, height=self.H)
        self._dessiner()

    def _pgon(self, x1, y1, x2, y2, r, **kw):
        c = self.c
        pts = [x1+r, y1, x2-r, y1, x2, y1, x2, y1+r, x2, y2-r, x2, y2,
               x2-r, y2, x1+r, y2, x1, y2, x1, y2-r, x1, y1+r, x1, y1]
        return c.create_polygon(pts, smooth=True, **kw)

    def _fit(self, txt, maxw, smax, smin):
        """réduit la police jusqu'à rentrer ; ajoute … si même le minimum dépasse"""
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

        self._pgon(0, 0, W, H, 16, fill=PANNEAU, outline="")
        seg = 20
        for i in range(seg):
            k = i / (seg - 1)
            x0 = 8 + (W - 16) * i / seg
            c.create_line(x0, 1, x0 + (W-16)/seg + 1, 1, fill=_mix(GOLD, CYAN, k), width=1)
        self._pgon(1, 1, W-1, H-1, 16, fill="", outline="#14303f", width=1)

        # --- bandeau : marque / boutons ---
        c.create_text(14, 14, anchor="w", text="AWEN ECHO", fill=CYAN2, font=("Segoe UI", 7, "bold"))
        c.create_text(W-36, 14, text="–", fill=SUB, font=("Segoe UI", 11), tags="btn_moins")
        c.create_text(W-18, 14, text="×", fill=SUB, font=("Segoe UI", 11), tags="btn_close")

        e = self.etat
        cible = max(0.0, min(100.0, float(e.get("pct", 0) or 0)))

        # --- anneau (colonne gauche) ---
        cx, cy, R = 50, 76, 30
        c.create_oval(cx-R, cy-R, cx+R, cy+R, outline="#152734", width=4)
        c.create_arc(cx-R, cy-R, cx+R, cy+R, start=90, extent=-max(0.01, self.pct_anim * 3.6),
                     style="arc", outline=CYAN, width=4)
        c.create_text(cx, cy-2, text=str(int(round(self.pct_anim))), fill=INK,
                      font=("Segoe UI", 16, "bold"))
        c.create_text(cx, cy+13, text="%", fill=SUB, font=("Segoe UI", 7))

        # --- emoji ---
        c.create_text(92, cy - 2, anchor="w", text=str(e.get("emoji", "⚡"))[:2], fill=INK,
                      font=("Segoe UI Emoji", 19 if not self.grand else 24))

        # --- titre + message (colonne droite, auto-ajustés) ---
        tx = 124
        maxw = W - tx - 14
        titre = str(e.get("etape", "LOCK")).upper()
        titre, s = self._fit(titre, maxw, 11 if not self.grand else 13, 8)
        c.create_text(tx, 34, anchor="w", text=titre, fill=INK, font=("Segoe UI", s, "bold"))
        msg = str(e.get("message", ""))
        msg, s2 = self._fit(msg, maxw, 8 if not self.grand else 9, 7)
        c.create_text(tx, 52, anchor="w", text=msg, fill=SUB, font=("Segoe UI", s2))

        # --- barre fine + reflet ---
        bx1, bx2, by = tx, W - 16, 70
        self._pgon(bx1, by, bx2, by+3, 2, fill="#152734", outline="")
        fin = bx1 + (bx2 - bx1) * (self.pct_anim / 100.0)
        if fin > bx1 + 4:
            self._pgon(bx1, by, fin, by+3, 2, fill=CYAN, outline="")
            sw = 24
            sx = bx1 + max(0.0, (fin - bx1 - sw)) * self.shimmer
            c.create_rectangle(sx, by, min(sx + sw, fin), by + 3, fill="#d8f7ff", outline="")

        # --- pastilles + n/N ---
        try:
            n = int(e.get("etapes_faites", 0)); N = int(e.get("etapes_total", 9))
        except Exception:
            n, N = 0, 9
        if N:
            x0, y0 = tx, H - 26
            esp = 12 if N <= 12 else 9
            for i in range(min(N, 16)):
                c.create_oval(x0 + i*esp, y0, x0 + i*esp + 5, y0 + 5,
                              fill=GOLD if i < n else GRIS, outline="")
            c.create_text(W - 16, y0 + 2, anchor="e", text=f"{n}/{N}", fill=SUB, font=("Segoe UI", 8))

        # --- pied discret ---
        c.create_text(14, H - 26, anchor="w", text="LOCK", fill=CYAN2, font=("Segoe UI", 7, "bold"))

    def _anim(self):
        cible = max(0.0, min(100.0, float(self.etat.get("pct", 0) or 0)))
        self.pct_anim += (cible - self.pct_anim) * 0.08
        self.shimmer = (self.shimmer + 0.012) % 1.0
        self._lire()
        self._dessiner()
        self.after(50, self._anim)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--etat-fichier", default=ETAT_DEFAUT)
    ap.add_argument("--y-offset", type=int, default=0)
    a = ap.parse_args()
    Popup(a.etat_fichier, a.y_offset).mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
