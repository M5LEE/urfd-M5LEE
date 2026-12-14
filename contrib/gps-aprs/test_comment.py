import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import control as c
import urf_aprs as a


class Comment(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        root = Path(t.name)
        for m, k, v in [
            (c, "DIR", root),
            (c, "CFG", root / "settings.json"),
            (c, "STATUS", root / "status"),
            (a, "POLICY", root / "settings.json"),
        ]:
            p = patch.object(m, k, v)
            p.start()
            self.addCleanup(p.stop)
        c.CFG.write_text(json.dumps({"mode": "monitor", "source": "ysf"}))

    def get(self):
        return c.handle({"cmd": "aprs_get"})

    def save(self, d, i, rev=None):
        return c.handle(
            {
                "cmd": "aprs_save",
                "mode": "monitor",
                "rev": rev or self.get()["rev"],
                "calls": "comment:v1:" + json.dumps([d, i]),
            }
        )

    def test_comment_on_each_fix(self):
        before = self.get()
        self.assertEqual(before.get("description"), "URF001 A YSF")
        self.assertEqual(before["info"], "")
        s = self.save("Example CQ", "example.org")
        self.assertEqual(s["status"], "ok")
        self.assertEqual(s, self.get())
        self.assertTrue(s["locked"])
        self.assertNotEqual(s["rev"], before["rev"])
        g = a.Gate()
        fmt = a.packet
        lines = []

        def see(*args):
            lines.append(fmt(*args))
            return lines[-1]

        with patch.object(a, "packet", see):
            for who, x, y in [("M0LAB", 54.5, -3), ("G4XYZ", 52.75, 1.25)]:
                self.assertEqual(
                    g.handle(f"{who} {x} {y} 8100".encode(), a.load(), 8100), "eligible"
                )
        for line, who, pos in zip(
            lines, ["M0LAB", "G4XYZ"], ["5430.00N/00300.00W", "5245.00N/00115.00E"]
        ):
            self.assertTrue(line.startswith(who + "-1>"))
            self.assertTrue(line.endswith(pos + "-Example CQ - example.org"))
        self.assertEqual(g.stats["sent"], 0)
        self.assertNotIn("Example", str(g.stats))

    def test_rejects_unsafe(self):
        rev = self.get()["rev"]
        for d, i in [
            ("a" * 41, "b"),
            ("CQ", "Hi\r\nOther"),
            ("text|data|", ""),
            ("123/456", ""),
            ("PHG1234", ""),
            ("CQ", "/A=001000"),
            ("<b>", ""),
            ("a", "\x00"),
            ("cq", "é"),
            ("!w00!", ""),
            ("x", {}),
            ("x", None),
        ]:
            self.assertEqual(self.save(d, i)["status"], "error")
            self.assertEqual(self.get()["rev"], rev)
            self.assertRaises(
                ValueError,
                a.policy,
                {"source": "ysf", "mode": "monitor", "description": d, "info": i},
            )

    def test_limits_and_old_browser(self):
        r = self.get()["rev"]
        s = self.save("a" * 39, "b")
        self.assertEqual(s["status"], "ok")
        self.assertEqual(len(a.comment(a.load())), 43)
        self.assertEqual(self.save("Stale", "", r)["status"], "error")
        self.assertEqual(self.get()["rev"], s["rev"])
        e = c.handle({"cmd": "aprs_save", "calls": "", "mode": "off", "rev": s["rev"]})
        self.assertEqual(e["info"], "b")
        self.assertEqual(a.load()["mode"], "off")
        self.assertEqual(self.save("  ", " foo ")["info"], "foo")
        self.assertEqual(a.comment(a.load()), "foo")
        self.save("", "")
        self.assertEqual(a.comment(a.load()), "")

    def test_edit_does_not_reset_position_throttle(self):
        self.save("CQ", "a")
        g = a.Gate()
        self.assertEqual(g.handle(b"G4XYZ 52 1 8000", a.load(), 8000), "eligible")
        self.save("CQ", "b")
        self.assertEqual(g.handle(b"G4XYZ 52 1 8001", a.load(), 8001), "duplicate")
