import unittest
from unittest.mock import patch

import urf_aprs as a

cfg = {
    "source": "multi",
    "inputs": "1111",
    "mode": "monitor",
    "labels": "1111",
    "description": "Example radio network",
    "info": "",
}


class Inputs(unittest.TestCase):
    def test_origins(self):
        fmt = a.packet
        lines = []
        g = a.Gate()

        def save(*args):
            lines.append(fmt(*args))
            return lines[-1]

        with patch.object(a, "packet", save):
            for i, mode in enumerate(["DSTAR", "M17", "DMR", "YSF"]):
                cs = "G" + str(i) + "LAB"
                data = f"{cs} 54.5 -3 8100 {mode}".encode()
                self.assertEqual(g.handle(data, cfg, 8100), "eligible", mode)
                self.assertTrue(lines[-1].startswith(cs + "-1>"))
                self.assertIn("5430.00N/00300.00W-", lines[-1])
                self.assertLessEqual(len(lines[-1].split("W-")[-1]), 43)
                self.assertTrue(
                    lines[-1].endswith(
                        "Example radio network - URF001 A "
                        + {
                            "DSTAR": "D-Star",
                            "M17": "M17",
                            "DMR": "DMR",
                            "YSF": "YSF 12345",
                        }[mode]
                    )
                )
        self.assertEqual(g.stats["sent"], 0)

    def test_bad_modes(self):
        g = a.Gate()
        for m in ["NXDN", "P25", "USRP", "DMR 123", "dmr", ""]:
            self.assertEqual(
                g.handle(("M0LAB 54 -3 8100 " + m).encode(), cfg, 8100), "invalid"
            )
        self.assertEqual(
            g.handle(b"M0LAB 54 -3 8100 DMR", dict(cfg, mode="off"), 8100), "off"
        )
