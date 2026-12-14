import socket
import unittest

import control as c
import publisher as p
import test_live
import urf_aprs as u
from test_live import fix


class Format(unittest.TestCase):
    def test_format(self):
        for fn in [u.comment, c.comment]:
            d = dict(labels="11111", description="example.radio Network", info="")
            self.assertEqual(
                fn(d, "YSF", "A", "N1RPT"), "example.radio URF001 A YSF 12345 via N1RPT"
            )
            self.assertEqual(
                fn(d, "YSF", "B", ""), "example.radio Network - URF001 B YSF 12345"
            )
            self.assertEqual(
                fn(dict(d, labels="11110"), "YSF", "A", "N1RPT"),
                fn(dict(d, labels="1111")),
            )
            for gw in ["N1RPT", "N2RPT", "M0TEST", "N0CALLX1", "DL4ABCDE"]:
                for mode in u.MODES:
                    v = fn(d, mode, "C", gw)
                    assert len(v) <= 43 and v.endswith(gw) and "URF001 C" in v
            self.assertEqual(
                fn(dict(d, labels="00001", description=""), "DMR", "A", "N1RPT"),
                "via N1RPT",
            )

    def test_packet(self):
        t = test_live.Live()
        t.setUp()
        self.addCleanup(t.doCleanups)
        t.login()
        t.save("live")
        d = u.load()
        d["labels"] = "11111"
        import json

        u.POLICY.write_text(json.dumps(d))
        x, y = socket.socketpair()
        y.settimeout(0.3)
        with x, y:
            g = u.Gate()
            assert p.emit(x, fix() + b" N1RPT", d, g, 0)
            line = y.recv(256)
            assert line.startswith(b"N0LAB-1>") and line.endswith(b"via N1RPT\r\n")
            assert not p.emit(x, fix() + b" N2RPT", d, g, 0)
            for bad in [
                b" BAD CALL",
                b" bad",
                b" 123456",
                b" BAD-1",
                b" N2RPT\r\n",
                b" X" * 10,
            ]:
                assert not p.emit(x, fix("N1XYZ") + bad, d, g, 0)
            assert p.emit(x, fix("W2ABC") + b" -", d, g, 0)
            assert b"via " not in y.recv(256)
