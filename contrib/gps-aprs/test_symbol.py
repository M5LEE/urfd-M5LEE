import json
import unittest

import aprslib

import control as c
import forward as f
import test_comment
import urf_aprs as u
from test_trial import CFG, fix, stamp


class Symbol(unittest.TestCase):
    setUp = test_comment.Comment.setUp
    get = test_comment.Comment.get

    def save(self, sym, rev=None, version=4):
        parts = ["Example radio network", "", "1111", "1111", sym][: version + 1]
        return c.handle(
            {
                "cmd": "aprs_save",
                "mode": "monitor",
                "rev": rev or self.get()["rev"],
                "calls": f"comment:v{version}:" + json.dumps(parts),
            }
        )

    def test_end_to_end(self):
        c.CFG.write_text(json.dumps(CFG))
        self.assertEqual(self.get().get("symbol"), "/-")
        for sym in ("/n", "/[", "/>", "/<", "/b", "/-"):
            r = self.save(sym)
            self.assertEqual(r["status"], "ok")
            self.assertEqual(r, self.get())
            self.assertTrue(r["locked"])
            self.assertEqual(r["symbol"], sym)
            config = u.load()
            self.assertEqual(config, dict(CFG, symbol=sym))
            pkt = f.report(fix(), config, stamp() + 5000).decode().strip()
            d = aprslib.parse(pkt)
            self.assertEqual(d["symbol_table"] + d["symbol"], sym)
            self.assertEqual(d["from"], "N0LAB-1")
            self.assertEqual(d["comment"], r["preview"])
            self.assertEqual((d["latitude"], d["longitude"]), (51.25, -2.5))

    def test_safety(self):
        orig = self.get()["rev"]
        self.assertEqual(self.save("/n")["status"], "ok")
        r = self.get()
        for x in (
            "/!",
            "/n\r\n",
            "/",
            "n",
            "",
            None,
            True,
            ["/n"],
            {},
            "\\n",
            "/N",
            "/nxyz",
        ):
            self.assertEqual(self.save(x)["status"], "error")
            self.assertEqual(self.get(), r)
            self.assertRaises(ValueError, u.policy, dict(CFG, symbol=x))
        self.assertEqual(self.save("/-", rev=orig)["status"], "error")
        self.assertEqual(self.save("/-", version=3)["status"], "error")
        self.assertEqual(self.get(), r)
        self.assertEqual(
            c.handle({"cmd": "aprs_save", "mode": "off", "rev": r["rev"], "calls": ""})[
                "symbol"
            ],
            "/n",
        )
        self.assertEqual(u.load()["mode"], "off")

    def test_duplicate(self):
        g = u.Gate()
        self.assertEqual(g.handle(fix(), CFG, stamp()), "eligible")
        self.assertEqual(g.handle(fix(), dict(CFG, symbol="/n"), stamp()), "duplicate")
