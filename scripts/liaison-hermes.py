"""Raccordement explicite d'un pilote privé à un profil Hermes Windows existant."""
from __future__ import annotations

import argparse
import copy
import ctypes
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import sys
import tempfile
import uuid

import yaml

NAME = 'whisper-echo'
SOURCE = Path(__file__).resolve().parents[1] / 'integrations' / 'hermes' / NAME
FILES = ('__init__.py', 'plugin.yaml')
SCHEMA = """CREATE TABLE whisper_events (
id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, uid TEXT NOT NULL,
phase TEXT NOT NULL, seq INTEGER NOT NULL, expires INTEGER NOT NULL,
lease_until INTEGER NOT NULL DEFAULT 0, UNIQUE(scope,uid,seq))"""


def ensure(ok, reason):
    if not ok:
        raise ValueError(reason)


def local(p):
    ensure(p.is_absolute() and not p.as_posix().startswith('//') and '..' not in p.parts, 'chemin')
    for component in (*p.parents, p):
        s = component.lstat()
        ensure(not stat.S_ISLNK(s.st_mode) and not getattr(s, 'st_file_attributes', 0) &
               stat.FILE_ATTRIBUTE_REPARSE_POINT, 'lien')
    ensure(p.is_dir() or (p.is_file() and p.stat().st_nlink == 1), 'type')
    return p


def field(node, name):
    keys = [v for k, v in node.value if k.value == name]
    ensure(len(keys) == 1, 'champ unique')
    return keys[0]


def edit(raw, add):
    # Conserver exactement les commentaires, l'encodage et les autres paramètres.
    text = raw.decode('utf-8')
    if any(isinstance(event, yaml.events.AliasEvent) for event in yaml.parse(text)):
        raise ValueError('alias YAML')
    original = yaml.safe_load(text)
    plugins = original['plugins']
    enabled = plugins['enabled']
    ensure(isinstance(enabled, list) and enabled and all(type(x) is str for x in enabled)
           and NAME not in (plugins.get('disabled') or []), 'liste activée explicite')
    ensure(enabled.count(NAME) == (0 if add else 1), 'état inattendu')
    seq = field(field(yaml.compose(text), 'plugins'), 'enabled')
    ensure(isinstance(seq, yaml.SequenceNode) and not seq.flow_style, 'liste YAML en bloc requise')
    lines = text.splitlines(keepends=True)
    item = seq.value[0 if add else enabled.index(NAME)]
    idx = item.start_mark.line
    prefix = lines[idx][:item.start_mark.column]
    ensure(prefix.strip() == '-' and item.end_mark.line == idx, 'syntaxe')
    line = prefix + NAME + '  # WHISPER-ECHO quotidien v1'
    expected = copy.deepcopy(original)
    target = expected['plugins']['enabled']
    if add:
        lines.insert(idx, line + ('\r\n' if '\r\n' in text else '\n'))
        target.insert(0, NAME)
    else:
        ensure(lines[idx].rstrip('\r\n') == line, 'marque absente')
        lines.pop(idx)
        target.remove(NAME)
    changed = ''.join(lines).encode('utf8')
    ensure(yaml.safe_load(changed) == expected, 'autre effet YAML')
    return changed


def replace_config(path, before, after):
    # Uniquement le fichier du profil visé. ReplaceFileW conserve sa DACL.
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.we-', delete=False) as f:
        f.write(after)
        f.flush()
        os.fsync(f.fileno())
    tmp = Path(f.name)
    try:
        ensure(local(path).read_bytes() == before, 'édition concurrente')
        if os.name == 'nt':
            replace = ctypes.WinDLL('kernel32', use_last_error=True).ReplaceFileW
            replace.argtypes = [ctypes.c_wchar_p]*3 + [ctypes.c_ulong, ctypes.c_void_p, ctypes.c_void_p]
            if not replace(str(path), str(tmp), None, 0, None, None):
                raise OSError('remplacement')
        else:
            os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def persist(path, doc):
    with path.open('x', encoding='utf8') as f:
        json.dump(doc, f, ensure_ascii=True)
        f.flush()
        os.fsync(f.fileno())


def manage(action, home, base, profile):
    config = local(local(home) / 'config.yaml')
    plugin = local(home / 'plugins') / NAME
    work = local(base) / 'WhisperEcho'
    root = work / 'Hermes-v1'
    queue, receipt = root / 'daily.sqlite', root / 'owner.json'
    target = {'version': 1, 'profile': str(local(profile).resolve())}
    marker = {'version': 1, 'queue': str(queue)}
    raw = config.read_bytes()
    active = receipt.exists()
    if active:
        ensure(json.loads(local(receipt).read_bytes()) == target, 'autre propriétaire')
        ensure(json.loads(local(plugin / 'daily.json').read_bytes()) == marker, 'autre file')
        ensure(all(local(plugin / n).read_bytes() == (SOURCE / n).read_bytes() for n in FILES), 'code différent')
        ensure({p.name for p in plugin.iterdir()} <= {*FILES, 'daily.json', '__pycache__'}, 'contenu ajouté')
        reverted = edit(raw, False)
        local(queue)
        db = sqlite3.connect(queue.as_uri() + '?mode=ro', uri=True, timeout=1)
        try:
            ensure(db.execute('PRAGMA quick_check').fetchone()[0] == 'ok', 'file')
            pending = db.execute('SELECT count(*) FROM whisper_events').fetchone()[0]
        finally:
            db.close()
        if action == 'unlink':
            # Un retrait ne rétablit jamais une ancienne configuration par-dessus
            # des modifications effectuées depuis la mise en place.
            safe = home / ('.we-retired-' + uuid.uuid4().hex)
            plugin.rename(safe)
            try:
                replace_config(config, raw, reverted)
            except Exception:
                safe.rename(plugin)
                raise
            receipt.rename(root / ('retired-' + uuid.uuid4().hex + '.json'))
            ensure(config.read_bytes() == reverted and not plugin.exists(), 'retrait à vérifier')
            return {'active': False, 'retained': True}
        return {'active': True, 'plugin_identical': True, 'queue_ok': True, 'pending': pending,
                'enabled': len(yaml.safe_load(raw)['plugins']['enabled'])}
    ensure(not plugin.exists() and not plugin.is_symlink(), 'plugin existant')
    wanted = edit(raw, True)
    ensure(edit(wanted, False) == raw, 'réversibilité')
    if work.exists():
        local(work)
    if root.exists():
        local(root)
        ensure(local(queue).is_file() and
               any(json.loads(local(f).read_bytes()) == target for f in root.glob('retired-*.json')),
               'dossier déjà présent')
    if action != 'link':
        return {'active': False, 'compatible': True}
    work.mkdir(mode=0o700, exist_ok=True)
    local(work)
    if not root.exists():
        # Le reçu inactif permet de reprendre après une erreur de remplacement du YAML.
        staging = work / ('.we-queue-' + uuid.uuid4().hex)
        staging.mkdir(mode=0o700)
        db = sqlite3.connect(staging / 'daily.sqlite')
        try:
            db.execute(SCHEMA)
            db.commit()
        finally:
            db.close()
        persist(staging / 'retired-initial.json', target)
        staging.rename(root)
    backup = home / ('.we-backup-' + uuid.uuid4().hex)
    backup.mkdir(mode=0o700)
    copyfile = backup / 'config.yaml.before'
    shutil.copy2(config, copyfile)
    ensure(copyfile.read_bytes() == raw, 'sauvegarde')
    stage = backup / 'plugin'
    stage.mkdir(mode=0o700)
    for n in FILES:
        shutil.copyfile(local(SOURCE / n), stage / n)
    persist(stage / 'daily.json', marker)
    stage.rename(plugin)
    try:
        persist(receipt, target)
        try:
            replace_config(config, raw, wanted)
        except Exception:
            receipt.unlink()
            raise
    except Exception:
        plugin.rename(stage)
        raise
    ensure(config.read_bytes() == wanted, 'configuration à vérifier')
    return {**manage('status', home, base, profile), 'backup_verified': True, 'other_settings_unchanged': True}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['status', 'link', 'unlink'])
    parser.add_argument('--profile', type=Path)
    args = parser.parse_args()
    try:
        ensure(sys.platform == 'win32', 'Windows requis')
        base = Path(os.environ['LOCALAPPDATA'])
        profile = args.profile or base / 'WhisperEcho' / 'profil'
        ensure(((profile / 'pilot.txt').is_file() and (profile / 'pilot.txt').read_bytes() == b'WHISPER-ECHO-PILOT/1') or
               (args.profile is not None and profile.name == 'profil' and not any(profile.iterdir())),
               'profil du pilote requis')
        print(json.dumps(manage(args.action, Path(os.environ['HERMES_HOME']), base, profile)))
    except Exception as exc:
        # Ne jamais exposer un extrait du YAML ou un chemin privé en cas d'erreur.
        print(json.dumps({'error': type(exc).__name__, 'stage': args.action, 'inspect_locally': True}))
        sys.exit(1)
