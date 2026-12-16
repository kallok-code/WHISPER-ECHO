"""Un tour sans outil, sur un vrai modèle Ollama local, dans un profil jetable."""
import os
import json
from pathlib import Path
import shutil
import stat
import sys
import threading
import time
import traceback


def output(**d):
    print("WHISPER_QA " + json.dumps(d, ensure_ascii=True),flush=True)


def installed_file(path):
    """Lecture bornée des trois fichiers ordinaires de la copie installée."""
    if not path.is_absolute() or path.as_posix().startswith("//") or ".." in path.parts:
        raise RuntimeError("Chemin du module")
    for element in (*reversed(path.parents), path):
        info = element.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise RuntimeError("Lien")
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > 131072:
        raise RuntimeError("Fichier du module")
    with path.open("rb") as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            raise RuntimeError("Fichier déplacé")
        return stream.read(131073)


def prepare_plugin(source, target, code):
    daily = os.environ.get("WE_QA_DAILY_PLUGIN")
    if daily is None:
        shutil.copytree(source, target, ignore=shutil.ignore_patterns("daily.json"))
        return {11434, int(os.environ["WHISPER_PORT"])}
    plugin = Path(daily)
    if os.name != "nt" or plugin != code.parent / "plugins" / "whisper-echo":
        raise RuntimeError("Module non installé")
    if any(name in os.environ for name in ("WHISPER_HERMES_KEY", "WHISPER_PORT", "WHISPER_HERMES_OUTBOX")):
        raise RuntimeError("Transport inattendu")
    target.mkdir(parents=True)
    for name in ("__init__.py", "plugin.yaml"):
        installed = installed_file(plugin / name)
        if installed != installed_file(source / name):
            raise RuntimeError("Version installée différente")
        (target / name).write_bytes(installed)
    raw = installed_file(plugin / "daily.json")
    config = json.loads(raw.decode("utf-8"))
    if config != {"version": 1, "queue": os.environ["WE_QA_DAILY_QUEUE"]}:
        raise RuntimeError("Destination quotidienne inattendue")
    (target / "daily.json").write_bytes(raw)
    output(stage="daily", verified=True, http=False)
    return {11434}


def run():
    global stage
    profile=Path(os.environ["HERMES_HOME"])
    if not (profile.name=="profil" and profile.parent.name.startswith("we-hermes-") and not profile.exists()):
        raise RuntimeError("Profil non isolé")
    profile.mkdir()
    os.chdir(profile)
    bundled=profile.parent/"empty-bundled"
    bundled.mkdir()
    os.environ.update(HERMES_BUNDLED_PLUGINS=str(bundled), HERMES_DISABLE_LAZY_INSTALLS="1", PIP_NO_INDEX="1", UV_OFFLINE="1", PIP_DISABLE_PIP_VERSION_CHECK="1")
    code=Path(os.environ["WE_AGENT_ROOT"])
    sys.path.insert(0,str(code))
    sys.dont_write_bytecode=True
    here=Path(__file__).resolve().parents[1]
    allowed = prepare_plugin(here/"integrations/hermes/whisper-echo", profile/"plugins/whisper-echo", code)
    (profile/"config.yaml").write_text(
        "plugins:\n  enabled: [whisper-echo]\nmodel:\n  default: 'llama3.2:latest'\n"
        "  provider: custom\n  base_url: 'http://127.0.0.1:11434/v1'\n"
        "memory:\n  memory_enabled: false\n  user_profile_enabled: false\n"
        "agent:\n  max_turns: 1\n  max_retries: 0\n",encoding="utf-8")
    def local_only(event, args):
        if event=="subprocess.Popen":
            cmd=str(args[1]).lower()
            if any(word in cmd for word in (" install ", "pip install", "uv sync", "git pull")):
                raise PermissionError("Installation hors périmètre")
        if event == "socket.connect":
            dest=args[1]
            if not isinstance(dest,tuple) or dest[0] not in ("127.0.0.1","::1") or dest[1] not in allowed:
                raise PermissionError("Hors du banc local")
        if event=="socket.getaddrinfo" and args[0] not in ("127.0.0.1","::1","localhost",None):
            raise PermissionError("Hors du banc local")
    sys.addaudithook(local_only)
    stage="discovery"
    from hermes_constants import get_hermes_home
    if Path(get_hermes_home()).resolve()!=profile.resolve():
        raise RuntimeError("profil")
    from hermes_cli.plugins import discover_plugins, get_plugin_manager
    discover_plugins()
    manager=get_plugin_manager()
    hooks=getattr(manager,'_hooks',{})
    registered={k:len(hooks.get(k,())) for k in ('pre_llm_call','on_session_end')}
    output(stage=stage,registered=registered)
    stage="agent"
    from run_agent import AIAgent
    stage="init"
    output(stage=stage)
    agent=AIAgent(base_url="http://127.0.0.1:11434/v1",api_key="local-test-only",provider="custom",
                  model="llama3.2:latest",api_mode="chat_completions",max_iterations=1,run_budget_seconds=65,
                  max_tokens=32,quiet_mode=True,enabled_toolsets=[],skip_context_files=True,
                  skip_memory=True,skip_background_review=True,save_trajectories=False,
                  load_soul_identity=False,platform="cli",cwd=str(profile),fallback_model=None)
    if getattr(agent,'tools',None):
        raise RuntimeError("outils actifs")
    if not agent.base_url.rstrip("/")=="http://127.0.0.1:11434/v1":
        raise RuntimeError("route")
    output(stage=stage,model=agent.model,tools=0)
    stage="turn"
    t=time.monotonic()
    result=agent.run_conversation(user_message="Calcule 17 plus 25. Réponds seulement avec le nombre.")
    answer=str(result.get("final_response") or "").strip()
    output(stage="result",success=result.get('completed'),interrupted=result.get('interrupted'),
           error=bool(result.get('error')),answer42=answer.strip(" .!*")=="42",
           nonempty=bool(answer),iterations=result.get("api_calls"),duration=round(time.monotonic()-t,2))
    if not answer or result.get("error") or result.get("interrupted"):
        raise RuntimeError("tour incomplet")
    time.sleep(0.4)


stage="preflight"
def deadline():
    for wait in [18,25,37]:
        time.sleep(wait)
        if stage=="done":
            return
        main=sys._current_frames().get(threading.main_thread().ident)
        output(stage=stage,slow=[(Path(f.filename).name,f.name,f.lineno) for f in traceback.extract_stack(main)[-7:]])
    os._exit(4)

threading.Thread(target=deadline,daemon=True).start()
try:
    run()
    stage="done"
except Exception as e:
    output(stage=stage,error=type(e).__name__,at=[(Path(f.filename).name,f.lineno) for f in traceback.extract_tb(e.__traceback__)[-4:]])
    sys.exit(2)
