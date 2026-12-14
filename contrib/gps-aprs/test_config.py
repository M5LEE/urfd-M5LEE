import os
import unittest
from unittest.mock import patch

import forward as f
import urf_aprs as u


class Config(unittest.TestCase):
    def test_missing_trial_config(self):
        with patch.dict(os.environ, {}, clear=True), self.assertRaises(ValueError):
            f.destination()

    def test_no_injection(self):
        for value in ["*", "N0LAB\r\n", "N0LAB-1", "N0LAB N1LAB", ""]:
            with patch.object(u, "STATION", value), self.assertRaises(ValueError):
                f.destination()

    def test_no_forward_without_station(self):
        g = u.Gate()
        out = []
        g.forward = out.append
        with patch.object(u, "STATION", ""):
            self.assertEqual(
                g.handle(
                    b"N0LAB 51 -2 123 YSF", {"source": "ysf", "mode": "monitor"}, 123
                ),
                "eligible",
            )
        self.assertFalse(out)
