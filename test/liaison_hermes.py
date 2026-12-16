"""Essai autonome du raccordement, uniquement sur un faux profil."""
from pathlib import Path
from tempfile import TemporaryDirectory
import runpy
import sqlite3
import unittest
from unittest.mock import patch

mod = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts' / 'liaison-hermes.py'))
manage, edit = mod['manage'], mod['edit']
config = b"# comments\r\nplugins:\r\n  enabled:\r\n    - one\r\n    - two\r\n    - three\r\n  disabled: []\r\nmodel: {}\r\n"


class Link(unittest.TestCase):
    def test_cycle(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp).resolve()
            profile, home, base = path/'profil', path/'hermes', path/'base'
            for folder in (profile, home/'plugins', base):
                folder.mkdir(parents=True)
            file = home/'config.yaml'
            file.write_bytes(config)
            def call(action):
                return manage(action, home, base, profile)
            self.assertTrue(call('status')['compatible'])
            with patch.dict(manage.__globals__, {'replace_config': lambda *args: (_ for _ in ()).throw(OSError())}):
                with self.assertRaises(OSError):
                    call('link')
            self.assertEqual(config,file.read_bytes())
            self.assertTrue(call('status')['compatible'])
            self.assertFalse((home/'plugins/whisper-echo').exists())
            self.assertTrue(call('link')['backup_verified'])
            self.assertEqual(call('link')['enabled'], 4)
            self.assertEqual(next(home.glob('.we-backup-*/config.yaml.before')).read_bytes(),config)
            f=base/'WhisperEcho/Hermes-v1/daily.sqlite'
            db=sqlite3.connect(f)
            try:
                db.execute("INSERT INTO whisper_events(scope,uid,phase,seq,expires) VALUES ('daily-v1',?,'started',1,1)",('a'*32,))
                db.commit()
            finally:
                db.close()
            self.assertEqual(call('status')['pending'],1)
            file.write_bytes(file.read_bytes()+b'# concurrent\r\n')
            self.assertFalse(call('unlink')['active'])
            self.assertEqual(file.read_bytes(),config+b'# concurrent\r\n')
            self.assertEqual(call('link')['pending'],1)
            plugin=home/'plugins/whisper-echo/plugin.yaml'
            plugin.write_bytes(b'changed')
            with self.assertRaises(ValueError):
                call('unlink')
            self.assertTrue(plugin.exists())

    def test_ambiguous(self):
        for data in (config.replace(b'disabled: []',b'disabled: [whisper-echo]'),
                     config.replace(b'- two',b'- whisper-echo'),
                     config.replace(b'plugins:',b'plugins: {}\nplugins:'),
                     b'other: &defaults\n  - basic\nplugins:\n  enabled: *defaults\n  disabled: []\n',
                     b'plugins: {enabled: [one]}'):
            with self.assertRaises(ValueError):
                edit(data,True)


if __name__ == '__main__':
    unittest.main()
