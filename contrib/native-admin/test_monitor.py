import unittest, tempfile, secrets, json
from pathlib import Path
from monitor import Monitor


class Test(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.sent = []
        self.m = Monitor(self.root)
        self.m.send = self.sent.append

    def test_guard(self):
        self.m.metrics = lambda: {"disk": 12, "memory": 20, "load": 0.5, "services": {}}
        self.m.ready = lambda: True
        snap = dict(links=[], peers=[], open_channels=[])
        self.m.handle(dict(cmd="notify_save", enabled=True, targets=[], rev=0))
        self.m.incident("Audio loop")
        self.m.tick(snap)
        self.assertFalse(self.sent)
        self.assertEqual(
            self.m.handle(
                dict(cmd="notify_save", enabled=True, targets=[], guard=True, rev=1)
            )["status"],
            "ok",
        )
        self.m.incident("Audio loop")
        self.m.incident("Audio loop")
        self.m.tick(snap)
        self.m.tick(snap)
        self.assertEqual(len(self.sent), 1)
        self.assertIn("Audio loop", self.sent[0])
        self.assertNotIn("N0ABC", self.sent[0])
        self.m.incident("Audio loop")
        self.m.tick(snap)
        self.assertEqual(len(self.sent), 1)
        self.m.handle(
            dict(cmd="notify_save", enabled=False, targets=[], guard=False, rev=2)
        )
        self.m.incident("Rapid PTT")
        self.m.tick(snap)
        self.assertEqual(len(self.sent), 1)

    def test_down(self):
        self.m.metrics = lambda: {"disk": 12, "memory": 20, "load": 0.5, "services": {}}
        self.m.ready = lambda: True
        self.assertEqual(
            self.m.handle(
                dict(cmd="notify_save", targets=["N0TEST"], enabled=True, rev=0)
            )["status"],
            "ok",
        )
        s = dict(
            links=[dict(callsign="N0TEST", modules="A")], peers=[], open_channels=[]
        )
        self.m.tick(s)
        self.m.tick(dict(s, links=[]))
        self.assertFalse(self.sent)
        for _ in range(6):
            self.m.tick(dict(s, links=[]))
        self.assertEqual(len(self.sent), 1)
        self.m.tick(s)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(
            self.m.handle(dict(cmd="notify_save", targets=[], enabled=False, rev=0))[
                "status"
            ],
            "error",
        )

    def test_denial(self):
        self.assertEqual(
            self.m.handle(
                dict(cmd="notify_save", enabled=True, targets=["TEST"], rev=0)
            )["status"],
            "error",
        )
        self.assertEqual(
            self.m.handle(dict(cmd="server_restart", service="urfd", confirm="urfd"))[
                "status"
            ],
            "error",
        )
        self.assertFalse(self.sent)

    def test_metrics(self):
        self.assertIn("memory", self.m.handle(dict(cmd="server_get"))["metrics"])

    def test_restart(self):
        import unittest.mock

        allow = unittest.mock.patch("monitor.RESTART", ("urf-gps.service",))
        allow.start()
        self.addCleanup(allow.stop)
        self.m.allow = True
        self.m.restart = lambda unit: self.sent.append(unit) or True
        self.m.tick(dict(links=[], peers=[], open_channels=[{}]))
        req = dict(
            cmd="server_restart", service="urf-gps.service", confirm="urf-gps.service"
        )
        self.assertEqual(self.m.handle(req)["status"], "error")
        self.m.tick(dict(links=[], peers=[], open_channels=[]))
        self.assertEqual(self.m.handle(req)["status"], "ok")
        self.assertEqual(self.sent, ["urf-gps.service"])


if __name__ == "__main__":
    unittest.main()
