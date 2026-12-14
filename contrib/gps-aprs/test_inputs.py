import json
import unittest

import control as c
import test_comment
import urf_aprs as a


class Sources(unittest.TestCase):
    setUp = test_comment.Comment.setUp
    get = test_comment.Comment.get

    def edit(self, bits, mode="monitor"):
        return c.handle(
            {
                "cmd": "aprs_save",
                "mode": mode,
                "rev": self.get()["rev"],
                "calls": "comment:v3:"
                + json.dumps(["Example radio network", "", "1111", bits]),
            }
        )

    def test_switches(self):
        self.assertEqual(self.get().get("inputs"), "1000")
        self.assertEqual(
            a.Gate().handle(b"M1LAB 54 -3 8000 DMR", a.load(), 8000), "denied"
        )
        for i, mode in enumerate(["YSF", "DSTAR", "M17", "DMR"]):
            r = self.edit("".join("1" if k == i else "0" for k in range(4)))
            self.assertEqual(r["status"], "ok")
            self.assertEqual(self.get(), r)
            self.assertTrue(r["locked"])
            self.assertEqual(r["source"], "multi")
            for key in ("YSF", "DSTAR", "M17", "DMR"):
                g = a.Gate()
                ok = key == mode
                self.assertEqual(
                    g.handle(("M1LAB 54 -3 8000 " + key).encode(), a.load(), 8000),
                    "eligible" if ok else "denied",
                )
                self.assertEqual(g.stats["by_mode"][key], int(ok))
                self.assertEqual(g.stats["sent"], 0)
                self.assertEqual(r["previews"][key], a.comment(a.load(), key))
        self.assertEqual(self.edit("1111", "off")["status"], "ok")
        self.assertEqual(
            a.Gate().handle(b"M1LAB 54 -3 8000 M17", a.load(), 8000), "off"
        )

    def test_safety(self):
        for mask in ["11", False, {}, None, "ALL", "1112", "1111\n"]:
            self.assertEqual(self.edit(mask)["status"], "error")
        self.assertEqual(self.edit("1111", "publish")["status"], "error")
        self.assertEqual(self.edit("1111")["status"], "ok")
        rev = self.get()["rev"]
        self.assertEqual(
            c.handle(
                {
                    "cmd": "aprs_save",
                    "mode": "monitor",
                    "rev": rev,
                    "calls": "comment:v2:" + json.dumps(["stale", "", "1111"]),
                }
            )["status"],
            "error",
        )
        self.assertEqual(self.get()["rev"], rev)
        for f in [{"source": "ysf"}, {"inputs": "1111x"}, {"source": "NXDN"}]:
            self.assertRaises(ValueError, a.policy, dict(a.load(), **f))
        g = a.Gate()
        self.assertEqual(g.handle(b"M1LAB 54 -3 8000 DMR", a.load(), 8000), "eligible")
        self.assertEqual(g.handle(b"M1LAB 54 -3 8500 M17", a.load(), 8500), "duplicate")
