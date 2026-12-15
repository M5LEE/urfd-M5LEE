import unittest, tempfile, os, json, secrets
from pathlib import Path
from config_ops import handle


class Test(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.p = self.root / "etc/urfd-ng/urfd.ini"
        self.p.parent.mkdir(parents=True)
        self.secret = secrets.token_hex(16)
        self.p.write_text(
            "[Modules]\nModules = ABC # note\nDescriptionA = One\n[YSF]\nAutoLinkModule = A\n[USRP]\nModule = A\n[Transcoder]\nModules = A\n[Admin]\nPassword = "
            + self.secret
            + "\n"
        )
        self.p.chmod(0o600)
        self.peers = self.p.parent / "urfd.interlink"
        self.peers.write_text(
            "URF123 test.invalid A 10017 # note\nXLX123 test.invalid B\n"
        )
        self.peers.chmod(0o600)

    def c(self, cmd, **kw):
        x = handle(dict(cmd=cmd, **kw), self.root)
        self.assertNotIn(self.secret, json.dumps(x))
        return x

    def test_restore(self):
        orig = self.p.read_bytes()
        r = self.c("module_get")
        rev = r["rev"]
        s = self.c("module_save", module="D", name="New room", rev=rev)
        self.assertTrue(s["restart_required"])
        self.assertIn("ABCD # note", self.p.read_text())
        self.assertEqual(
            self.c("module_save", module="A", name="Test", rev=rev)["status"], "error"
        )
        b = self.c("backup_list")
        self.assertEqual(len(b["backups"]), 1)
        self.assertEqual(
            self.c("backup_restore", id=b["backups"][0]["id"], rev=b["rev"])["status"],
            "ok",
        )
        self.assertEqual(orig, self.p.read_bytes())
        self.assertEqual(len(self.c("backup_list")["backups"]), 2)

    def test_routes(self):
        for key in ("YSF", "URF123", "XLX123"):
            rev = self.c("bridge_get")["rev"]
            r = self.c("bridge_save", rev=rev, key=key, module="C")
            self.assertEqual(r["status"], "ok", r)
        self.assertIn("C 10017 # note", self.peers.read_text())
        self.assertIn("AutoLinkModule = C", self.p.read_text())
        self.assertEqual(
            self.c(
                "bridge_save", key="USRP", module="B", rev=self.c("bridge_get")["rev"]
            )["status"],
            "error",
        )

    def test_guard(self):
        rev = self.c("module_get")["rev"]
        self.assertEqual(
            self.c("module_save", module="A", name="x\n[Admin]", rev=rev)["status"],
            "error",
        )
        self.assertEqual(
            self.c("backup_restore", id="../x", rev=rev)["status"], "error"
        )
        self.p.unlink()
        self.p.symlink_to(self.peers)
        self.assertEqual(self.c("module_get")["status"], "error")


if __name__ == "__main__":
    unittest.main()
