import unittest
from unittest.mock import patch

import urf_aprs as a

cfg = {"mode": "monitor", "source": "ysf"}


class Automatic(unittest.TestCase):
    def test_station_pair(self):
        now = 12345678
        g = a.Gate()
        rows = []
        fmt = a.packet

        def observe(*args):
            rows.append(fmt(*args))
            return rows[-1]

        with patch.object(a, "packet", observe):
            for call, lat, lon in [
                ("M0LAB", 54.5, -3),
                ("G4XYZ", 52.75, 1.25),
                ("2E0ABC", 54.5, -3),
                ("M0LAB", 54.5, -3),
            ]:
                result = g.handle(f"{call} {lat} {lon} {now}".encode(), cfg, now)
        self.assertEqual(result, "duplicate")
        self.assertEqual((g.stats["eligible"], g.stats["sent"]), (3, 0))
        self.assertIn("5430.00N/00300.00W", rows[0])
        self.assertIn("5245.00N/00115.00E", rows[1])
        self.assertEqual(
            [r.split(">")[0] for r in rows],
            ["M0LAB-1", "G4XYZ-1", "2E0ABC-1", "M0LAB-1"],
        )
        self.assertNotIn("N0LAB", str(rows))
        self.assertNotIn("M0LAB", str(g.stats))
        self.assertNotIn("54.5", str(g.stats))

    def test_no_fix(self):
        g = a.Gate()
        now = 8000
        for raw in [
            b"NO CALL 51 0 8000",
            b"M0LAB 51 0 1",
            b"M0LAB 0 0 8000",
            b"M0LAB nan 1 8000",
            b"M0LAB 1 181 8000",
            b"M0LAB",
            b"M0LAB 1 1 8001",
        ]:
            self.assertEqual(g.handle(raw, cfg, now), "invalid")
        self.assertEqual(
            g.handle(b"M0LAB 52 0 8000", dict(cfg, mode="off"), now), "off"
        )
        self.assertEqual(g.stats["eligible"], 0)

    def test_locked(self):
        self.assertEqual(a.policy(cfg), cfg)
        for d in [
            {"mode": "monitor", "calls": ["N0LAB"]},
            dict(cfg, mode="publish"),
            dict(cfg, source="*"),
        ]:
            self.assertRaises(ValueError, a.policy, d)
        self.assertEqual(
            a.Gate().handle(b"M0LAB 52 1 8000", dict(cfg, mode="publish"), 8000), "off"
        )
