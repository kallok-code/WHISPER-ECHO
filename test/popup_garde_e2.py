#!/usr/bin/env python3
"""E2 — garde du popup AWEN ECHO : jamais plus de 4 h, fermeture 4 s après 100 %."""
import os
import sys
import unittest

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(RACINE, "modules", "popup-awen-echo"))
import awen_echo_popup as p  # noqa: E402


class TestGardeE2(unittest.TestCase):
    def test_defaut(self):
        self.assertEqual(p.duree_vie(14), 14)

    def test_persistant_borne_a_4h(self):
        self.assertEqual(p.duree_vie(0, True), 4 * 3600)
        self.assertEqual(p.duree_vie(14, True), 4 * 3600)

    def test_demande_trop_longue_bornee(self):
        self.assertEqual(p.duree_vie(10 ** 6), 4 * 3600)

    def test_fermeture_a_100(self):
        self.assertEqual(p.duree_vie(14, False, 100), 4.0)
        self.assertEqual(p.duree_vie(0, True, 100), 4.0)
        self.assertEqual(p.duree_vie(14, False, 99), 14)

    def test_sans_limite_quand_cent_absent(self):
        self.assertEqual(p.duree_vie(14, False, None), 14)
        self.assertEqual(p.duree_vie(14, False, -1), 14)


if __name__ == "__main__":
    unittest.main(verbosity=2)
