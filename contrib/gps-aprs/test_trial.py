import socket
import tempfile
import threading
import time
import unittest
from pathlib import Path

import urf_aprs as u

CFG = {
    "source": "multi",
    "inputs": "1111",
    "labels": "1111",
    "description": "Example radio network",
    "info": "",
    "mode": "monitor",
}


def stamp():
    return int(time.monotonic() * 1000)


def fix(st="N0LAB", origin="YSF", age=0):
    return f"{st} 51.250000 -2.500000 {stamp() - age} {origin}".encode()


class Trial(unittest.TestCase):
    def test_native(self):
        import json

        import control as c

        with tempfile.TemporaryDirectory() as root:
            c.TRIAL = Path(root) / "current.json"
            c.TRIAL.write_text(
                json.dumps(
                    {
                        "state": "armed",
                        "expires": int(time.time()) + 55,
                        "updated": int(time.time()),
                        "payload": "forbidden",
                    }
                )
            )
            self.assertEqual(c.trial_status()["state"], "armed")
            self.assertNotIn("payload", c.trial_status())
            c.TRIAL.write_text("{}")
            self.assertEqual(c.trial_status()["state"], "off")

    def test_wire(self):
        import forward as f

        for auth, revoked, send in [
            ("verified", False, True),
            ("unverified", False, False),
            ("verified", True, False),
            ("wrong", False, False),
        ]:
            a, b = socket.socketpair()
            b.settimeout(2)
            lines = []

            def server(b=b, lines=lines, auth=auth):
                with b, b.makefile("rb") as sock:
                    b.sendall(b"# lab\r\n")
                    lines.append(sock.readline())
                    b.sendall(f"# logresp N0GAT {auth}, server LAB\r\n".encode())
                    lines.append(sock.readline())

            t = threading.Thread(target=server)
            t.start()
            with a:

                def policy(revoked=revoked):
                    return dict(CFG, mode="off") if revoked else CFG

                try:
                    result = f.transmit(a, "0000", fix(), policy, stamp() + 60000)
                except ValueError:
                    result = False
            t.join(3)
            self.assertFalse(t.is_alive())
            self.assertEqual(bool(result), send)
            self.assertTrue(lines[0].startswith(b"user N0GAT "))
            self.assertEqual(bool(lines[1]), send)
            if send:
                self.assertTrue(lines[1].startswith(b"N0LAB-1>APRS,TCPIP*:@"))
                self.assertTrue(
                    lines[1].endswith(b"Example radio network - URF001 A YSF 12345\r\n")
                )
                import aprslib

                d = aprslib.parse(lines[1].decode().rstrip())
                self.assertEqual(d["from"], "N0LAB-1")
                self.assertEqual((d["latitude"], d["longitude"]), (51.25, -2.5))

    def test_deny(self):
        import forward as f

        for raw in [
            fix("N0GAT"),
            fix("N0LAB", "DMR"),
            fix("N0LAB", "M17"),
            fix("N0LAB", "DSTAR"),
            fix("G4ABC"),
            fix(age=5999),
            fix(age=-15000),
            fix().replace(b"51.250000", b"nan"),
            fix() + b"\r\n",
            fix()[:-4],
        ]:
            with self.assertRaises(ValueError):
                f.report(raw, CFG, stamp() + 60000)
        with self.assertRaises(ValueError):
            f.report(fix(), CFG, stamp() - 1)
        with self.assertRaises(ValueError):
            f.report(fix(), dict(CFG, inputs="0111"), stamp() + 60000)

    def test_only_authorized(self):
        hits = []
        g = u.Gate()
        g.forward = hits.append
        good = fix()
        for item in [
            fix("N0GAT"),
            fix("G4ABC"),
            fix("N0LAB", "M17"),
            fix("N0LAB", "DMR"),
            fix("N0LAB", "DSTAR"),
            fix("N0LAB", age=5500),
            good + b"\nX",
            good,
            good,
        ]:
            g = u.Gate() if item != good else g
            g.forward = hits.append
            g.handle(item, CFG, stamp())
        self.assertEqual(len(hits), 1)
        self.assertEqual(hits[0], good)

    def test_policy(self):
        for cfg in [
            dict(CFG, mode="off"),
            dict(CFG, inputs="0111"),
            {},
            dict(CFG, mode="publish"),
        ]:
            g = u.Gate()
            g.forward = lambda raw: self.fail("not authorized")
            g.handle(fix(), cfg, stamp())
