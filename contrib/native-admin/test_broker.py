import os, tempfile, sys, time, json, secrets, unittest, socket
from pathlib import Path
from unittest.mock import patch

base = Path(__file__).resolve().parent
sys.path.insert(0, str(base.parent / "gps-aprs"))
import broker, publisher


class Local(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.b = broker.Broker(self.root)
        self.addCleanup(self.b.db.close)
        self.o = self.b.login(dict(owner=True, reserved="Lab"))["principal"]

    def test_rbac(self):
        p = secrets.token_urlsafe(24)
        a = dict(
            cmd="ops_user_save",
            name="operator",
            rights=["audio.read"],
            enabled=True,
            rev=0,
            password=p,
        )
        run = lambda who, **kw: self.b.run(dict(op="run", who=who, args=kw))
        self.assertEqual(run(self.o, **a)["status"], "ok")
        self.assertEqual(run(self.o, **a)["code"], "stale")
        user = self.b.login(
            dict(owner=False, reserved="Lab", name="operator", password=p)
        )["principal"]
        self.assertEqual(run(user, cmd="audio_get")["route"], "native")
        self.assertEqual(run(user, cmd="ops_users")["code"], "forbidden")
        a.update(rev=1, password="", enabled=False)
        self.assertEqual(run(self.o, **a)["status"], "ok")
        self.assertEqual(run(user, cmd="audio_get")["code"], "auth")
        self.assertNotIn(p, json.dumps(run(self.o, cmd="ops_audit")))

    def test_reports(self):
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as d:
            path = str(self.root / "r")
            d.bind(path)
            d.settimeout(0.5)
            publisher.report("N0ABC", "YSF", "B", path)
            r = json.loads(d.recv(200))
            self.assertEqual(r, dict(call="N0ABC-1", mode="YSF", module="B"))
            self.b.report(r)
            self.b.report(dict(r, lat=0))
            self.assertEqual(len(self.b.recent()), 1)
            with patch("time.monotonic", return_value=time.monotonic() + 1801):
                self.assertFalse(self.b.recent())
        publisher.report("N0ABC", "YSF", "B", path)

    def test_transcoder(self):
        ini = self.root / "etc/urfd-ng/urfd.ini"
        ini.parent.mkdir(parents=True)
        ini.write_text(
            "[Modules]\nModules = ABC\n[USRP]\nModule = A\n[Transcoder]\nModules = auto\n"
        )
        ini.chmod(0o600)

        def call(cmd, **kw):
            return self.b.run(dict(op="run", who=self.o, args=dict(cmd=cmd, **kw)))

        rev = call("bridge_get")["rev"]
        args = dict(key="USRP", module="B", rev=rev, transcoded="ABC")
        self.assertEqual(call("bridge_save", **args)["status"], "error")
        self.b.mon().tick(dict(links=[], peers=[], open_channels=[], transcoded="AC"))
        self.assertEqual(call("bridge_save", **args)["status"], "error")
        self.b.mon().tick(dict(links=[], peers=[], open_channels=[], transcoded="ABC"))
        self.assertEqual(call("bridge_save", **args)["status"], "ok")
        self.assertIn("Module = B", ini.read_text())

    def test_incident(self):
        x = dict(
            reason="Audio loop",
            path="YSF:N0TEST:A",
            result="simulation",
            call="N0TST",
            seconds=60,
        )
        self.b.incident(x)
        self.b.incident(dict(x, raw="SECRET"))
        self.b.incident(dict(x, path="!!!"))
        self.b.incident(dict(x, seconds=-2))
        ev = self.b.run(dict(op="run", who=self.o, args=dict(cmd="ops_audit")))[
            "events"
        ]
        events = [e for e in ev if e["actor"] == "protection"]
        assert len(events) == 1 and "SECRET" not in str(events)
        assert "YSF:N0TEST:A" in events[0]["target"]
        assert events[0]["result"] == "simulation"

    def test_periodic(self):
        with patch.object(self.b, "backup", return_value={"status": "ok"}) as f:
            now = time.monotonic()
            self.b.periodic(now)
            f.assert_not_called()
            self.b.periodic(now + 62)
            self.b.periodic(now + 65)
            f.assert_called_once()
            self.b.periodic(now + 87000)
            self.assertEqual(f.call_count, 2)

    def test_owner_pin(self):
        def principal(name):
            return self.b.login(dict(owner=True, reserved=name))["principal"]

        def status(who):
            return self.b.run(dict(op="run", who=who, args={"cmd": "status"}))

        with patch.dict(os.environ, {"URFD_OPS_OWNER": "N0LAB"}):
            owner = principal("N0LAB")
            self.assertTrue(owner["pinned"])
            self.assertEqual(status(owner)["route"], "native")
            other = principal("newadmin")
            self.assertFalse(other["pinned"])
            self.assertEqual(status(other)["code"], "forbidden")
        with patch.dict(os.environ, {"URFD_OPS_OWNER": ""}):
            self.assertFalse(principal("")["pinned"])


if __name__ == "__main__":
    unittest.main()
