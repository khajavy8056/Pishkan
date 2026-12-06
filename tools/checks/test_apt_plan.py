#!/usr/bin/env python3
"""Offline tests: this does not run apt or modify the host."""
import importlib.util
import pathlib
import unittest

path = pathlib.Path(__file__).resolve().parents[2] / 'scripts/lib/check-apt-plan.py'
spec = importlib.util.spec_from_file_location('apt_plan', path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class AptPlanTests(unittest.TestCase):
    def test_safe_and_held(self):
        self.assertEqual(module.check('Inst foo [1:3.1-1] (1:3.2-2 Stable [amd64])\n1 upgraded, 0 newly installed, 0 to remove and 4 not upgraded.\n'), [])
        self.assertEqual(module.check('0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n'), [])

    def test_major_epoch_new_and_removal_rejected(self):
        for plan in [
            'Inst foo [1.0] (2.0 Stable)\n1 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.',
            'Inst foo [1:1.0] (2:1.0 Stable)\n1 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.',
            'Inst foo (1.0 Stable)\n0 upgraded, 1 newly installed, 0 to remove and 0 not upgraded.',
            'Remv foo [1.0]\n0 upgraded, 0 newly installed, 1 to remove and 0 not upgraded.',
            'Inst foo [unknown] (2.0 Stable)\n1 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.',
            'Inst foo [1.0] (1.1 Stable)\n',
            '1 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.',
        ]:
            with self.subTest(plan=plan):
                self.assertTrue(module.check(plan))

if __name__ == '__main__':
    unittest.main()
