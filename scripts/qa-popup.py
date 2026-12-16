"""Essai local volontaire. Ouvre et ferme uniquement la fenêtre de test."""
import tempfile, json, pathlib, sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent.parent/'modules'/'popup-awen-echo'))
from awen_lock_progress import Popup, _zone
with tempfile.TemporaryDirectory(prefix='whisper-qa-') as d:
    f=pathlib.Path(d)/'WHISPER_HERMES.json'
    f.write_text(json.dumps(dict(etape="WHISPER QA",message="Test local",pct=40,etapes_faites=2,etapes_total=5)),encoding="utf-8")
    p=Popup(str(f))
    try:
        p.update()
        def inspect():
            p.update_idletasks()
            texts=[p.c.itemcget(i,'text') for i in p.c.find_all() if p.c.type(i)=='text']
            x,y,w,h=p.winfo_x(),p.winfo_y(),p.winfo_width(),p.winfo_height()
            sw,sh=p.winfo_screenwidth(),p.winfo_screenheight()
            left,top,right,bottom=_zone(p)
            ok=x>=left and y>=top and x+w<=right and y+h<=bottom
            print(json.dumps(dict(tk=p.tk.call("info","patchlevel"),screen=[sw,sh],rect=[x,y,w,h],work=[left,top,right,bottom],visible=p.winfo_viewable(),inbounds=ok,textsOK='40' in texts and 'Test local' in texts)))
            return ok and p.winfo_viewable() and '40' in texts and 'Test local' in texts
        anchor=(p.winfo_x(),p.winfo_y())
        r=[inspect()]
        for _ in range(2):
            p._basculer()
            p.update()
            r.append(inspect())
        if not all(r) or (p.winfo_x(),p.winfo_y())!=anchor:
            raise RuntimeError('Fenêtre hors zone, non visible, texte ou ancrage incorrect')
    finally:
        p.destroy()
