import json
import secrets
import socket
import threading
import unittest

import control as c
import forward as f
import test_comment
import urf_aprs as u
from test_trial import CFG, fix, stamp


class Modules(unittest.TestCase):
    setUp = test_comment.Comment.setUp
    get = test_comment.Comment.get

    def save(self, letters, mode="monitor"):
        return c.handle(
            dict(
                cmd="aprs_save",
                mode=mode,
                rev=self.get()["rev"],
                calls="comment:v5:"
                + json.dumps(
                    ["example.radio Network", "", "1111", "1111", "/n", letters]
                ),
            )
        )

    def test_policy(self):
        self.assertEqual(self.get()["enabled_modules"], "A")
        self.assertEqual(self.save("BG")["status"], "ok")
        r = self.get()
        self.assertEqual(r["enabled_modules"], "BG")
        self.assertTrue(r["locked"])
        self.assertEqual(r["symbol"], "/n")
        self.assertEqual(
            c.handle(
                dict(
                    cmd="aprs_save",
                    mode="monitor",
                    rev=r["rev"],
                    calls="comment:v4:" + json.dumps(["", "", "1111", "1111", "/n"]),
                )
            )["status"],
            "error",
        )
        for bad in ["A,A", "*", "BB", "b", "B\n", None, 1, {}, ["A"]]:
            self.assertEqual(self.save(bad)["status"], "error")
        self.assertEqual(r, self.get())
        self.assertEqual(self.save("")["status"], "ok")
        self.assertEqual(u.Gate().handle(fix(), u.load(), stamp()), "denied")

    def test_fixes(self):
        self.assertEqual(self.save("BG")["status"], "ok")
        cfg = u.load()
        for origin in u.MODES:
            g = u.Gate()
            g.forward = lambda x: self.fail("must not arm B")
            for mod in ["", " A", " C"]:
                self.assertEqual(
                    g.handle(fix(origin=origin) + mod.encode(), cfg, stamp()), "denied"
                )
            self.assertEqual(
                g.handle(fix(origin=origin) + b" B", cfg, stamp()), "eligible"
            )
            self.assertEqual(g.stats["by_module"]["B"], 1)
            self.assertIn("URF001 B ", u.comment(cfg, origin, "B"))
            self.assertEqual(
                g.handle(fix(origin=origin) + b" G", cfg, stamp()), "duplicate"
            )
            self.assertEqual(
                g.handle(fix(origin=origin, age=6001) + b" G", cfg, stamp()), "invalid"
            )
            self.assertEqual(g.stats["sent"], 0)
        self.assertEqual(
            u.Gate().handle(fix() + b" B", dict(cfg, mode="off"), stamp()), "off"
        )
        self.assertRaises(ValueError, f.report, fix() + b" B", cfg, stamp() + 5000)

    def test_login(self):
        r = self.get()
        code = str(secrets.randbelow(30000) + 1000)
        self.assertFalse(r["has_code"])
        self.assertEqual(r["gateway"], "")

        def save(gate="N0LAB", pin=code, rev=None):
            return c.handle(
                dict(
                    cmd="aprs_login_save",
                    login_rev=rev or self.get()["login_rev"],
                    gateway=gate,
                    passcode=pin,
                )
            )

        for gate, pin in [
            ("N0LAB", ""),
            ("N0LAB", "-1"),
            ("N0LAB", "32768"),
            ("N0LAB", "123\n"),
            ("N0LAB\r\n", "123"),
            ("N0LAB-16", "123"),
            ("N0LAB", True),
        ]:
            self.assertEqual(save(gate, pin)["status"], "error")
        got = save()
        self.assertEqual(got["status"], "ok")
        self.assertTrue(got["has_code"])
        self.assertNotIn("passcode", json.dumps(got))
        self.assertEqual(got["gateway"], "N0LAB")
        self.assertEqual(self.get()["rev"], r["rev"])
        self.assertNotIn("gateway", c.CFG.read_text())
        self.assertEqual(save(rev=r["login_rev"])["status"], "error")
        self.assertEqual(save("K2XYZ", "")["status"], "error")
        self.assertEqual(save(pin="")["status"], "ok")
        p = c.DIR / ".private" / "aprs-login"
        self.assertEqual(p.stat().st_mode & 0o777, 0o600)
        self.assertEqual(p.parent.stat().st_mode & 0o777, 0o700)
        self.assertEqual(
            (c.login_read()["gateway"], c.login_read()["passcode"]), ("N0LAB", code)
        )
        self.assertEqual(self.save("B")["status"], "ok")
        self.assertEqual(
            (c.login_read()["gateway"], c.login_read()["passcode"]), ("N0LAB", code)
        )

    def test_wire_identity(self):
        a, b = socket.socketpair()
        lines = []

        def server():
            with b, b.makefile("rb") as stream:
                b.sendall(b"# lab\r\n")
                lines.append(stream.readline().split()[1])
                b.sendall(b"# logresp N0GAT verified, server LAB\r\n")
                lines.append(stream.readline().split(b">")[0])

        t = threading.Thread(target=server)
        t.start()
        try:
            with a:
                f.transmit(
                    a, str(secrets.randbelow(30000)), fix(), lambda: CFG, stamp() + 5000
                )
        finally:
            t.join(3)
        self.assertEqual(lines, [b"N0GAT", b"N0LAB-1"])
