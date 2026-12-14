import itertools
import json
import unittest

import control as c
import test_comment as tests
import urf_aprs as a


class Labels(unittest.TestCase):
    setUp = tests.Comment.setUp
    get = tests.Comment.get

    def edit(self, mask, desc="Example radio network", info="", rev=None):
        return c.handle(
            {
                "cmd": "aprs_save",
                "mode": "monitor",
                "calls": "comment:v2:" + json.dumps([desc, info, mask]),
                "rev": rev or self.get()["rev"],
            }
        )

    def test_reflector(self):
        r = self.edit("1111")
        self.assertEqual(r["status"], "ok")
        self.assertEqual(r["labels"], "1111")
        self.assertEqual(r["preview"], "Example radio network - URF001 A YSF 12345")
        self.assertEqual(r, self.get())
        self.assertEqual(r["preview"], a.comment(a.load()))
        self.assertTrue(r["locked"])
        self.assertEqual(r["sent"], 0)
        for bits in itertools.product("01", repeat=4):
            mask = "".join(bits)
            s = self.edit(mask)
            self.assertEqual(s["status"], "ok")
            self.assertEqual(s["labels"], mask)
            expected = " ".join(
                k for k, b in zip(["URF001", "A", "YSF", "12345"], bits) if b == "1"
            )
            self.assertEqual(
                a.comment(a.load()),
                "Example radio network" + (" - " + expected if expected else ""),
            )

    def test_limits(self):
        self.assertEqual(self.edit("1111", "x" * 22)["status"], "ok")
        rev = self.get()["rev"]
        for m in [
            "111",
            "11111",
            "12345",
            "yes",
            None,
            1,
            {},
            ["1"],
            True,
            "aaaa",
            "1111\n",
        ]:
            self.assertEqual(self.edit(m)["status"], "error")
            self.assertRaises(ValueError, a.policy, dict(a.load(), labels=m))
        self.assertEqual(self.edit("1111", "x" * 23)["status"], "error")
        self.assertEqual(self.edit("1111", info="x")["status"], "error")
        self.assertEqual(self.edit("0000", rev="stale")["status"], "error")
        self.assertEqual(self.get()["rev"], rev)
        self.assertEqual(tests.Comment.save(self, "old client", "")["status"], "error")
        self.assertEqual(self.get()["rev"], rev)
        self.assertEqual(self.edit("0000", "x" * 43)["status"], "ok")
        self.assertEqual(self.edit("0111", "", "")["preview"], "A YSF 12345")
