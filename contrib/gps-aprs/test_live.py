import json
import secrets
import socket
import tempfile
import time
import unittest
from pathlib import Path

import control as c
import urf_aprs as u


def now():
    return time.monotonic_ns() // 1000000


def fix(call="N0LAB", module="A", mode="YSF", age=0, x="10.123456"):
    return f"{call} {x} -10.012345 {now() - age} {mode} {module}".encode()


class Live(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        p = Path(t.name)
        c.DIR = p
        u.POLICY = c.CFG = p / "settings.json"
        c.STATUS = p / "monitor"
        c.PUB = p / "pub"
        c.TRIAL = p / "trial"
        self.cfg = dict(
            mode="monitor",
            source="multi",
            inputs="1111",
            enabled_modules="ABC",
            symbol="/n",
            info="",
            description="Lab",
            labels="1111",
        )
        u.POLICY.write_text(json.dumps(self.cfg))
        self.code = str(secrets.randbelow(30000) + 1000)

    def login(self):
        assert (
            c.handle(
                dict(
                    cmd="aprs_login_save",
                    gateway="N0GAT",
                    passcode=self.code,
                    login_rev="new",
                )
            )["status"]
            == "ok"
        )
        import hashlib

        c.PUB.write_text(
            json.dumps(
                dict(
                    updated=int(time.time()),
                    key_id=hashlib.sha256(
                        c.login_public()["login_rev"].encode()
                    ).hexdigest(),
                )
            )
        )

    def test_no_stale_credentials(self):
        self.login()
        c.PUB.unlink()
        assert self.save("live")["status"] == "error"

    def save(self, mode, mods="ABC", mask="1111", rev=None):
        return c.handle(
            dict(
                cmd="aprs_save",
                mode=mode,
                rev=rev or c.read()[1],
                calls="comment:v5:" + json.dumps(["Lab", "", "1111", mask, "/n", mods]),
            )
        )

    def test_mode(self):
        assert self.save("live")["status"] == "error"
        self.login()
        rev = c.read()[1]
        assert self.save("live", "")["status"] == "error"
        assert self.save("live", mask="0000")["status"] == "error"
        r = self.save("live")
        self.assertEqual(r["status"], "ok")
        assert (
            not r["locked"]
            and not r["sent"]
            and "passcode" not in r
            and "passcode" not in u.POLICY.read_text()
        )
        assert self.save("off", rev=rev)["status"] == "error"
        assert self.save("monitor")["locked"]
        assert self.save("off")["locked"]

    def test_publish(self):
        self.login()
        self.save("live")
        out = []
        g = u.Gate()
        g.publish = lambda raw: out.append(raw) or True
        for m, mode, call in [
            ("A", "YSF", "N0LAB"),
            ("B", "M17", "W1ABC"),
            ("C", "DMR", "F4XYZ"),
            ("A", "DSTAR", "G3ABC"),
        ]:
            raw = fix(call, m, mode)
            self.assertEqual(g.handle(raw, u.load(), now()), "eligible")
            self.assertEqual(out[-1], raw)
        self.assertEqual(g.handle(fix(module="D"), u.load(), now()), "denied")
        self.assertEqual(g.handle(fix(age=6000), u.load(), now()), "invalid")
        self.assertEqual(g.handle(fix(), u.load(), now()), "duplicate")
        self.assertEqual(g.handle(fix(x="10.654321"), u.load(), now()), "limited")
        self.save("monitor")
        g.handle(fix("W1TST"), u.load(), now())
        self.save("off")
        g.handle(fix("W2TST"), u.load(), now())
        self.assertEqual(len(out), 4)

    def test_sender(self):
        import publisher as p

        self.login()
        self.save("live")
        d = u.load()
        g = u.Gate()
        sock, server = socket.socketpair()
        self.addCleanup(sock.close)
        self.addCleanup(server.close)
        server.settimeout(0.1)
        for mod, mode, who in [
            ("A", "YSF", "W3ABC"),
            ("B", "DMR", "N0TST"),
            ("C", "DSTAR", "F4XYZ"),
            ("A", "M17", "N3TEST"),
        ]:
            raw = fix(who, mod, mode)
            assert p.emit(sock, raw, d, g, 0)
            line = server.recv(256)
            assert (
                line.startswith((who + "-1>APRS,TCPIP*:@").encode())
                and line.endswith(b"\r\n")
                and ("URF001 " + mod + " ").encode() in line
                and b"N0GAT" not in line
            )
            assert not p.emit(sock, raw, d, g, 0)
        for bad in [
            fix(module="D"),
            fix(age=6001),
            fix() + b"\r\n",
            fix(call="BAD"),
            fix("N0AAA", mode="P25"),
            fix().rsplit(b" ", 1)[0],
        ]:
            assert not p.emit(sock, bad, d, g, 0)
        assert not p.emit(sock, fix(), d, g, now() + 5)
        self.save("monitor")
        assert not p.emit(sock, fix(), d, g, 0)
        with self.assertRaises(TimeoutError):
            server.recv(256)

    def test_login(self):
        import publisher as p

        for answer in ["unverified", "verified"]:
            x, y = socket.socketpair()
            x.settimeout(1)
            y.settimeout(1)
            with x, y:
                y.sendall(
                    ("# test\r\n# logresp N0GAT " + answer + ", test\r\n").encode()
                )
                if answer == "unverified":
                    with self.assertRaises(ValueError):
                        p.login(x, self.code, "N0GAT")
                else:
                    p.login(x, self.code, "N0GAT")
                wire = y.recv(512)
                assert (
                    wire.startswith(b"user N0GAT pass ")
                    and wire.count(b"\r\n") == 1
                    and b">APRS" not in wire
                )


if __name__ == "__main__":
    unittest.main()
