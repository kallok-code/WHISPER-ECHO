#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""AWEN ECHO — POPUP URGENT D'APPROBATION (règle 59, Kevin 2026-12-19 17:13).

Seul canal d'escalade vers Kevin quand (et seulement quand) une décision humaine est
réellement indispensable (ex. DEV MAJ de Whisper Echo Console). Rouge, émojis, au premier
plan, OBLIGATOIRE : il reste devant jusqu'à une réponse ou une fermeture par l'agent.

Flux (100 % fichier, aucun serveur) :
  1. l'agent lance :  pythonw awen_urgent_approval.py --id <ID> --titre "…" --details "…"
                      --question "…" --option "✅ OUI" --option "⛔ NON"
  2. pendant l'attente, l'agent CONTINUE (règle 59) : il analyse / scanne / cherche une
     solution sans Kevin.
  3. succès sans Kevin :  python awen_urgent_approval.py --fermer <ID> --motif "…"
     (le popup se ferme tout seul, l'état passe « ferme_par_agent »).
  4. Kevin clique une option : <ID>.reponse.json est écrit, le popup se ferme.
  5. l'agent lit :  python awen_urgent_approval.py --statut <ID>

Dossier par défaut : C:\\Users\\inves\\Documents\\LIBELLULE_AUDITS\\URGENT_APPROBATIONS
Garde de vie : 4 h maximum (aucun popup éternel), battement PBO écrit si le module
WHISPER-ECHO est présent (sinon la sonde PBO compterait un orphelin).
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wt
import json
import os
import sys
import time
import tkinter as tk
from pathlib import Path

DOSSIER_DEFAUT = Path(r"C:\Users\inves\Documents\LIBELLULE_AUDITS\URGENT_APPROBATIONS")
STATE_PBO = Path(__file__).resolve().parent / "state"
MAX_VIE_S = 4 * 3600
POLL_MS = 700
RE_TOP_MS = 1500

BG      = "#1b0606"
PANNEAU = "#2a0b0b"
ROUGE   = "#ff3b3b"
ROUGE2  = "#ff8a8a"
OR      = "#ffd166"
INK     = "#fff4f4"
SUB     = "#f3c4c4"
GRIS    = "#3a1616"


# ---- verre (acrylic) — même mécanique que awen_echo_popup.py ---------------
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
        # acrylic, teinte rouge sombre 0x1F0606 (ABGR -> 0xCC06061F)
        pol = _ACCENT_POLICY(4, 2, 0xCC06061F, 0)
        dat = _WINCOMPDATA(19, ctypes.cast(ctypes.pointer(pol), ctypes.c_void_p), ctypes.sizeof(pol))
        ctypes.windll.user32.SetWindowCompositionAttribute(wt.HWND(hwnd), ctypes.byref(dat))
    except Exception:
        pass
    try:
        p = wt.DWORD(2)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(wt.HWND(hwnd), 33, ctypes.byref(p), ctypes.sizeof(p))
    except Exception:
        pass


def _force_premier_plan(root: tk.Tk) -> None:
    """Le popup est OBLIGATOIRE : on le remet devant périodiquement (topmost + focus)."""
    try:
        root.attributes("-topmost", True)
        root.lift()
    except Exception:
        pass
    try:
        root.after(RE_TOP_MS, lambda: _force_premier_plan(root))
    except Exception:
        pass


def _ecrire_atomique(path: Path, charge: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(path.suffix + ".tmp")
        tmp.write_text(json.dumps(charge, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        pass


def _lire(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def _enregistrer_fenetre(pid: int, hwnd: int, cle: str) -> None:
    """Registre GLOBAL des fenêtres AWEN (best effort, même clé que les autres bulles)."""
    reg = Path(os.environ.get("LOCALAPPDATA", "")) / "AWEN_ECHO" / "AWEN_FENETRES.json"
    try:
        reg.parent.mkdir(parents=True, exist_ok=True)
        doc = _lire(reg) or {}
        if not isinstance(doc, dict):
            doc = {}
        doc[cle] = {"hwnd": int(hwnd), "pid": int(pid), "maj": int(time.time())}
        _ecrire_atomique(reg, doc)
    except Exception:
        pass


class Urgent(tk.Tk):
    W = 720

    def __init__(self, a: argparse.Namespace, dossier: Path):
        super().__init__()
        self.a = a
        self.dossier = dossier
        self.debut = time.time()
        self.demande = dossier / f"URGENT_{a.id}.json"
        self.reponse = dossier / f"URGENT_{a.id}.reponse.json"
        self.fermer = dossier / f"URGENT_{a.id}.fermer"
        details = (a.details or "").strip() or "—"
        question = (a.question or "").strip() or "Approbation demandée."
        options = list(a.option or []) or ["✅ OK"]

        # hauteur selon la longueur (plafonnée) — le détail reste lisible sans scroll
        lignes = details.count("\n") + 2 + (len(details) // 95)
        self.H = min(560, max(300, 210 + 22 * lignes))
        self.overrideredirect(True)
        self.attributes("-topmost", True)
        try:
            self.attributes("-alpha", 0.0)
        except tk.TclError:
            pass
        self.configure(bg=BG)
        sw, sh = self.winfo_screenwidth(), self.winfo_screenheight()
        self.geometry(f"{self.W}x{self.H}+{max(0, (sw - self.W) // 2)}+{max(0, (sh - self.H) // 3)}")

        self.c = tk.Canvas(self, width=self.W, height=self.H, bg=BG, highlightthickness=0, bd=0)
        self.c.pack(fill="both", expand=True)

        # bandeau rouge + contour
        c = self.c
        c.create_rectangle(0, 0, self.W, 6, fill=ROUGE, outline="")
        c.create_rectangle(1, 7, self.W - 2, self.H - 2, outline=ROUGE, width=2)
        c.create_text(34, 44, text=a.emoji or "🚨", font=("Segoe UI Emoji", 44))
        c.create_text(96, 34, anchor="w", text=(a.titre or "URGENT").upper(),
                      fill=INK, font=("Segoe UI", 17, "bold"))
        c.create_text(96, 62, anchor="w", text="ACTION REQUISE DE KEVIN · RÈGLE 59",
                      fill=OR, font=("Segoe UI", 10, "bold"))
        c.create_text(34, 92, anchor="w", text="DÉTAILS", fill=ROUGE2, font=("Segoe UI", 9, "bold"))
        # zone de détail (wrap auto, lecture seule)
        txt = tk.Text(self, bg=PANNEAU, fg=INK, bd=0, highlightthickness=0, wrap="word",
                      font=("Segoe UI", 10), height=6, insertbackground=INK)
        txt.insert("1.0", details)
        txt.configure(state="disabled")
        txt.place(x=30, y=106, width=self.W - 60, height=self.H - 106 - 132)
        c.create_text(30, self.H - 122, anchor="w", text="❓ " + question, fill=OR,
                      font=("Segoe UI", 12, "bold"), width=self.W - 60)
        c.create_text(30, self.H - 92, anchor="w",
                      text=f"{a.id}  ·  réponse → {self.reponse.name}  ·  fermer → --fermer {a.id}",
                      fill=SUB, font=("Segoe UI", 8))

        # boutons d'option (Kevin répond en un clic)
        i = 0
        x = 30
        for opt in options[:4]:
            libelle = str(opt)
            b = tk.Button(self, text=libelle, command=lambda o=libelle: self._repondre(o),
                          bg="#5a1010", fg=INK, activebackground=ROUGE, activeforeground=INK,
                          relief="flat", bd=0, highlightthickness=0, font=("Segoe UI", 12, "bold"),
                          padx=16, pady=8, cursor="hand2")
            b.place(x=x, y=self.H - 70)
            x += 20 + max(150, 10 + 8 * len(libelle))
            i += 1

        _ecrire_atomique(self.demande, {
            "id": a.id, "ts": time.time(), "titre": a.titre, "details": details,
            "question": question, "options": options, "pid": os.getpid(), "etat": "en_attente"})

        self.update_idletasks()
        h = _hwnd(self)
        _verre(h)
        _enregistrer_fenetre(os.getpid(), h, f"urgent-{os.getpid()}")
        try:
            self.attributes("-alpha", 0.97)
        except tk.TclError:
            pass
        _force_premier_plan(self)
        try:
            self.focus_force()
        except Exception:
            pass
        self._dernier_battement = 0.0
        self._surveiller()

    # ---- actions ----------------------------------------------------------
    def _repondre(self, option: str) -> None:
        _ecrire_atomique(self.reponse, {"id": self.a.id, "ts": time.time(), "option": option,
                                        "par": "kevin_clic"})
        self._clore("repondue")

    def _clore(self, etat: str) -> None:
        d = _lire(self.demande) or {}
        d["etat"] = etat
        d["clos_le"] = time.time()
        _ecrire_atomique(self.demande, d)
        try:
            self.destroy()
        except Exception:
            pass

    # ---- surveillance : réponse de Kevin, fermeture par l'agent, garde 4 h --
    def _surveiller(self) -> None:
        if self.fermer.exists():
            self._clore("ferme_par_agent")
            return
        if self.reponse.exists():
            self._clore("repondue")
            return
        if time.time() - self.debut > MAX_VIE_S:
            self._clore("expire_4h")
            return
        # battement PBO (~30 s) : le popup vivant n'est jamais un orphelin
        if time.time() - self._dernier_battement > 30:
            self._dernier_battement = time.time()
            try:
                if STATE_PBO.is_dir():
                    _ecrire_atomique(STATE_PBO / "awen_urgent_approval_coeur.json",
                                     {"pid": os.getpid(), "maj": time.time(), "id": self.a.id})
            except Exception:
                pass
        self.after(POLL_MS, self._surveiller)


def _dossier(a: argparse.Namespace) -> Path:
    return Path(a.dossier) if a.dossier else DOSSIER_DEFAUT


def main() -> int:
    # CLI en cp1252 sur Windows : sans ceci, un emoji dans --repondre fait planter la sortie.
    for flux in (sys.stdout, sys.stderr):
        try:
            flux.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    ap = argparse.ArgumentParser(description="AWEN ECHO — popup urgent d'approbation (règle 59)")
    ap.add_argument("--id", default="")
    ap.add_argument("--emoji", default="🚨")
    ap.add_argument("--titre", default="URGENT")
    ap.add_argument("--details", default="")
    ap.add_argument("--question", default="")
    ap.add_argument("--option", action="append", default=[])
    ap.add_argument("--dossier", default="")
    ap.add_argument("--fermer", default="", help="ferme le popup <id> (l'agent a résolu seul)")
    ap.add_argument("--motif", default="", help="motif de fermeture par l'agent")
    ap.add_argument("--statut", default="", help="lit l'état de la demande <id>")
    ap.add_argument("--repondre", default="", help="réponse scriptée <id>=<option>")
    a = ap.parse_args()
    d = _dossier(a)

    if a.fermer:
        d.mkdir(parents=True, exist_ok=True)
        f = d / f"URGENT_{a.fermer}.fermer"
        f.write_text(json.dumps({"ts": time.time(), "motif": a.motif}, ensure_ascii=False), encoding="utf-8")
        print(json.dumps({"ferme": a.fermer, "motif": a.motif, "fichier": str(f)}, ensure_ascii=False))
        return 0
    if a.repondre:
        ident, _, opt = a.repondre.partition("=")
        d.mkdir(parents=True, exist_ok=True)
        _ecrire_atomique(d / f"URGENT_{ident}.reponse.json",
                         {"id": ident, "ts": time.time(), "option": opt, "par": "script"})
        print(json.dumps({"repondu": ident, "option": opt}, ensure_ascii=False))
        return 0
    if a.statut:
        dem = _lire(d / f"URGENT_{a.statut}.json") or {}
        rep = _lire(d / f"URGENT_{a.statut}.reponse.json")
        fer = _lire(d / f"URGENT_{a.statut}.fermer")
        print(json.dumps({"demande": dem, "reponse": rep, "ferme": fer}, ensure_ascii=False))
        return 0

    if not a.id:
        ap.error("--id est requis pour afficher le popup")
    d.mkdir(parents=True, exist_ok=True)
    Urgent(a, d).mainloop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
