#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO WIN v3 — popup visuel (moins de texte, formes, couleurs, emojis).

Style AWEN design (FRONTEND-ECHO / awen-design) : fond #080d14, or #efd294,
cyan #91e8ce, bleu #87ccff, encre #ebf3ff.  Anneau de progression (arc),
pastilles d'étapes, emoji géant, 2 lignes de texte maximum.

Usage :
  pythonw awen_echo_popup.py --emoji "⚡" --titre "SYNC" --message "8783 ✓ 8420 ✓"
      [--niveau ok|info|alerte|bloque] [--progression 0-100 | -1 spinner]
      [--etape 4/9] [--secondes 14] [--persistant]
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import math
import os
import sys
import tkinter as tk

BG      = "#080d14"
PANNEAU = "#0c121c"
GOLD    = "#efd294"
CYAN    = "#91e8ce"
BLUE    = "#87ccff"
BLUSH   = "#ff7aa8"
INK     = "#ebf3ff"
SUB     = "#9baec2"

NIVEAUX = {"info": GOLD, "ok": CYAN, "alerte": GOLD, "bloque": BLUSH}

MAX_VIE_S = 4 * 3600      # 14400 s : garde absolue, même en --persistant


def duree_vie(secondes, persistant=False, progression=None):
    """Durée d'affichage : jamais plus de 14400 s, 4 s après 100 %, sinon la valeur demandée."""
    if persistant:
        duree = MAX_VIE_S
    else:
        duree = secondes if secondes and secondes > 0 else MAX_VIE_S
    duree = min(duree, MAX_VIE_S)
    pct = progression
    if pct is not None and pct >= 100:
        duree = min(duree, 4.0)
    return duree


# ---- verre (acrylic) -------------------------------------------------------
class _ACCENT_POLICY(ctypes.Structure):
    _fields_ = [("AccentState", ctypes.c_int), ("AccentFlags", ctypes.c_int),
                ("GradientColor", ctypes.c_uint), ("AnimationId", ctypes.c_int)]


class _WINCOMPDATA(ctypes.Structure):
    _fields_ = [("Attribute", ctypes.c_int), ("Data", ctypes.c_void_p),
                ("SizeOfData", ctypes.c_size_t)]


def _hwnd(root: tk.Tk) -> int:
    try:
        return int(root.wm_frame(), 16)
    except Exception:
        return root.winfo_id()


def _verre(hwnd: int) -> None:
    try:
        pol = _ACCENT_POLICY(4, 2, 0xCC1F120A, 0)  # acrilyc, teinte #0a121f (ABGR)
        dat = _WINCOMPDATA(19, ctypes.cast(ctypes.pointer(pol), ctypes.c_void_p), ctypes.sizeof(pol))
        ctypes.windll.user32.SetWindowCompositionAttribute(wt.HWND(hwnd), ctypes.byref(dat))
    except Exception:
        pass
    try:
        p = wt.DWORD(2)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(wt.HWND(hwnd), 33, ctypes.byref(p), ctypes.sizeof(p))
    except Exception:
        pass


class Popup(tk.Tk):
    W, H = 430, 150

    def __init__(self, a: argparse.Namespace):
        super().__init__()
        self.a = a
        self.acc = NIVEAUX.get(a.niveau, GOLD)
        self.overrideredirect(True)
        self.attributes("-topmost", True)
        try:
            self.attributes("-alpha", 0.0)
        except tk.TclError:
            pass
        self.configure(bg=BG)
        sw, sh = self.winfo_screenwidth(), self.winfo_screenheight()
        self.geometry(f"{self.W}x{self.H}+{sw - self.W - 20}+{sh - self.H - 58}")

        self.c = tk.Canvas(self, width=self.W, height=self.H, bg=BG, highlightthickness=0, bd=0)
        self.c.pack(fill="both", expand=True)
        self._dessiner()
        self.update_idletasks()
        h = _hwnd(self)
        _verre(h)
        try:
            self.attributes("-alpha", 1.0)
        except tk.TclError:
            pass
        self.bind("<Button-1>", lambda e: self.destroy())
        self.bind("<Escape>", lambda e: self.destroy())

        self._t = 0
        vie = duree_vie(a.secondes, a.persistant, a.progression)
        if vie and vie > 0:
            self.after(int(vie * 1000), self.destroy)
        self._animer()

    def _pgon(self, x1, y1, x2, y2, r, **kw):
        c = self.c
        pts = [x1+r, y1, x2-r, y1, x2, y1, x2, y1+r, x2, y2-r, x2, y2,
               x2-r, y2, x1+r, y2, x1, y2, x1, y2-r, x1, y1+r, x1, y1]
        return c.create_polygon(pts, smooth=True, **kw)

    def _dessiner(self):
        c, W, H = self.c, self.W, self.H
        # cadre + panneau
        self._pgon(1, 1, W-1, H-1, 18, fill=PANNEAU, outline=self.acc, width=1)
        # petite barre accentuée en haut
        c.create_line(18, 1, W - 18, 1, fill=self.acc, width=2)

        # ---- anneau de progression à gauche ----
        cx, cy, R = 66, 76, 44
        c.create_oval(cx-R, cy-R, cx+R, cy+R, outline="#1b2532", width=7)
        self.arc = c.create_arc(cx-R, cy-R, cx+R, cy+R, start=90, extent=0,
                               style="arc", outline=self.acc, width=7)
        self.centre = c.create_text(cx, cy - 4, text="0", fill=INK,
                                    font=("Segoe UI", 21, "bold"))
        c.create_text(cx, cy + 17, text="%", fill=SUB, font=("Segoe UI", 9))

        # ---- emoji géant + textes courts ----
        c.create_text(126, 66, anchor="w", text=self.a.emoji, fill=INK,
                      font=("Segoe UI Emoji", 34))
        c.create_text(182, 46, anchor="w", text=self.a.titre.upper(), fill=INK,
                      font=("Segoe UI", 13, "bold"))
        c.create_text(182, 72, anchor="w", text=self.a.message, fill=SUB,
                      font=("Segoe UI", 10), width=W - 200)

        # ---- pastilles d'étapes (forme, pas de texte) ----
        if self.a.etape:
            try:
                n, N = (int(x) for x in self.a.etape.split("/"))
            except Exception:
                n = N = 0
            if N:
                x0, y0 = 128, H - 26
                for i in range(N):
                    col = self.acc if i < n else "#27364a"
                    c.create_oval(x0 + i * 17, y0, x0 + i * 17 + 10, y0 + 10,
                                  fill=col, outline="")
                c.create_text(W - 16, H - 20, anchor="e", text=f"{n}/{N}",
                              fill=SUB, font=("Segoe UI", 9))

        # barre fine en bas (double encodage visuel)
        self.bar = c.create_rectangle(18, H - 8, 18, H - 5, fill=self.acc, outline="")

    def _animer(self):
        c = self.c
        W, H = self.W, self.H
        a = self.a
        if a.progression is None:
            p = 0
        elif a.progression < 0:
            # spinner : arc tournant
            self._t = (self._t + 14) % 360
            c.itemconfigure(self.arc, start=(self._t) % 360, extent=110)
            c.itemconfigure(self.centre, text="…")
            c.coords(self.bar, 18, H-8, 18 + int((W-36) * ((self._t % 360) / 360)), H-5)
        else:
            p = max(0, min(100, a.progression))
            c.itemconfigure(self.arc, start=90, extent=-(p * 3.6))
            c.itemconfigure(self.centre, text=f"{int(p)}")
            c.coords(self.bar, 18, H-8, 18 + int((W-36) * p / 100), H-5)
        self.after(80, self._animer)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--emoji", default="⚡")
    ap.add_argument("--titre", default="AWEN")
    ap.add_argument("--message", default="")
    ap.add_argument("--niveau", default="info", choices=sorted(NIVEAUX))
    ap.add_argument("--progression", type=float, default=None)
    ap.add_argument("--etape", default="")
    ap.add_argument("--secondes", type=float, default=14.0)
    ap.add_argument("--persistant", action="store_true")
    a = ap.parse_args()
    if a.persistant:
        a.secondes = 0
    Popup(a).mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
