# SPDX-License-Identifier: GPL-3.0-or-later
"""URFD private operations broker. Authenticated by kernel peer PID/UID, never HTTP."""

import os, sys, time, json, sqlite3, re, secrets, hashlib, hmac, socket, struct, select, subprocess, pwd
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
PERMS = {
    "identity_set": "radio.write",
    "identity_get": "stations.read",
    "guard_get": "protection.read",
    "guard_save": "protection.write",
    "guard_action": "protection.write",
    "station_get": "stations.read",
    "station_set": "stations.write",
    "audio_get": "audio.read",
    "audio_set": "audio.write",
    "tc_stats": "audio.read",
    "fm_get": "audio.read",
    "fm_save": "audio.write",
    "module_get": "modules.read",
    "module_save": "modules.write",
    "bridge_get": "bridges.read",
    "bridge_save": "bridges.write",
    "backup_list": "backups.read",
    "backup_create": "backups.write",
    "server_get": "server.read",
    "notify_get": "notifications.read",
    "ops_audit": "audit.read",
    "gps_reports": "gps.read",
}
CONFIG = {
    "acl_get",
    "acl_change",
    "module_get",
    "module_save",
    "bridge_get",
    "bridge_save",
    "backup_list",
    "backup_create",
    "backup_restore",
}
SERVER = {"server_get", "server_updates", "server_restart", "notify_get", "notify_save"}
READ = {
    "acl_get",
    "identity_get",
    "guard_get",
    "ops_me",
    "ops_users",
    "ops_audit",
    "status",
    "log",
    "fm_get",
    "ysf_return_status",
    "ysf_return_get",
    "aprs_get",
    "station_get",
    "audio_get",
    "tc_stats",
    "module_get",
    "bridge_get",
    "backup_list",
    "server_get",
    "notify_get",
    "credentials_status",
    "gps_reports",
    "tg_list",
    "dcs_map_list",
    "dextra_map_list",
    "dplus_map_list",
    "ysf_map_list",
    "svxs_user_list",
    "svxs_peer_list",
    "mmdvm_user_list",
    "mmdvm_tg_list",
    "mmdvm_peer_list",
    "whitelist_list",
    "blacklist_list",
}


def ok(**kw):
    return dict(status="ok", **kw)


def err(msg="Access denied", code="forbidden"):
    return dict(status="error", message=msg, code=code)


def kdf(pw, salt):
    return hashlib.scrypt(
        pw.encode(), salt=salt, n=32768, r=8, p=1, maxmem=67108864, dklen=32
    )


def valid(n):
    return isinstance(n, str) and re.fullmatch("[a-z][a-z0-9_.-]{2,30}", n)


class Broker:
    def __init__(self, root):
        self.root = root
        d = root / "var/lib/urfd-ops"
        d.mkdir(parents=True, mode=0o700, exist_ok=True)
        if (
            d.is_symlink()
            or d.stat().st_mode & 0o077
            or d.stat().st_uid != os.geteuid()
        ):
            raise PermissionError("unsafe directory")
        self.db = sqlite3.connect(d / "ops.sqlite", isolation_level=None)
        self.db.executescript("""CREATE TABLE IF NOT EXISTS accounts(name TEXT PRIMARY KEY, salt BLOB, verifier BLOB, rights TEXT, enabled INTEGER, version INTEGER);
  CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER, actor TEXT, action TEXT, result TEXT, target TEXT);""")
        self.monitor = None
        self.reports = {}
        self.next_backup = time.monotonic() + 60

    def log(self, actor, action, result, target=""):
        cur = self.db.execute(
            "INSERT INTO audit(ts,actor,action,result,target) VALUES(?,?,?,?,?)",
            (int(time.time()), actor, action, result, target),
        )
        i = cur.lastrowid
        if i % 200 == 0:
            self.db.execute("DELETE FROM audit WHERE id<=?", (i - 20000,))
        return i

    def row(self, n):
        return self.db.execute(
            "SELECT salt,verifier,rights,enabled,version FROM accounts WHERE name=?",
            (n,),
        ).fetchone()

    def rev(self):
        return self.db.execute(
            "SELECT coalesce(sum(version),0) FROM accounts"
        ).fetchone()[0]

    def login(self, x):
        if x.get("owner") is True:
            self.log("owner", "login", "ok")
            reserved = x["reserved"].lower()
            expected = os.environ.get("URFD_OPS_OWNER", "").strip().lower()
            return ok(
                principal=dict(
                    owner=True,
                    reserved=reserved,
                    pinned=bool(expected and expected == reserved),
                )
            )
        n = x["name"].lower()
        p = x["password"]
        r = self.row(n) if valid(n) else None
        if len(p.encode()) > 256:
            return err()
        digest = kdf(p, r[0] if r else bytes(16))
        if not (
            r
            and r[3]
            and n != x["reserved"].lower()
            and hmac.compare_digest(digest, r[1])
        ):
            self.log("anonymous", "login", "failed")
            return err()
        self.log(n, "login", "ok")
        return ok(principal=dict(name=n, version=r[4]))

    def users(self):
        return ok(
            rev=self.rev(),
            permissions=sorted(set(PERMS.values())),
            users=[
                dict(name=n, rights=json.loads(r), enabled=bool(e))
                for n, r, e in self.db.execute(
                    "SELECT name,rights,enabled FROM accounts ORDER BY name"
                )
            ],
        )

    def change(self, a, who):
        n = a["name"]
        pw = a.get("password", "")
        rights = a["rights"]
        enabled = a["enabled"]
        bad = err(
            "Check username, permissions and password (16–128 characters).", "invalid"
        )
        if a.get("rev") != self.rev():
            return err("Accounts changed. Refresh first.", "stale")
        if (
            not valid(n)
            or n in {"owner", "anonymous", "system", who["reserved"]}
            or type(enabled) != bool
            or not isinstance(rights, list)
            or not set(rights) <= set(PERMS.values())
        ):
            return bad
        r = self.row(n)
        if not r and len(self.users()["users"]) >= 40:
            return err("Account limit reached.", "limit")
        if pw:
            if (
                not isinstance(pw, str)
                or not 16 <= len(pw) <= 128
                or len(pw.encode()) > 256
            ):
                return bad
            salt = secrets.token_bytes(16)
            verifier = kdf(pw, salt)
        elif r:
            salt, verifier = r[:2]
        else:
            return bad
        self.db.execute(
            "INSERT OR REPLACE INTO accounts VALUES(?,?,?,?,?,?)",
            (
                n,
                salt,
                verifier,
                json.dumps(sorted(set(rights))),
                int(enabled),
                1 + r[4] if r else 1,
            ),
        )
        return self.users()

    def run(self, x):
        op = x["op"]
        if op == "login":
            return self.login(x)
        if op == "finish":
            self.db.execute(
                "UPDATE audit SET result=? WHERE id=? AND result='requested'",
                ("ok" if x.get("success") is True else "error", x["event"]),
            )
            return ok()
        if op != "run":
            return err()
        who = x["who"]
        a = x["args"]
        cmd = a["cmd"]
        owner = who.get("owner") is True
        actor = "owner" if owner else who["name"]
        rights = []
        if not owner:
            r = self.row(actor)
            if not r or not r[3] or who["version"] != r[4]:
                return err("Sign in again", "auth")
            rights = json.loads(r[2])
        if not re.fullmatch("[a-z][a-z0-9_]{0,48}", cmd):
            return err()
        if cmd == "ops_me":
            return ok(owner=owner, name=actor, rights=rights)
        if not owner and PERMS.get(cmd) not in rights:
            self.log(
                actor,
                cmd if cmd in READ | CONFIG | SERVER | set(PERMS) else "restricted",
                "forbidden",
            )
            return err()
        if (
            cmd == "identity_set"
            and a.get("kind") not in ("dmr", "ysf")
            and not (owner and who.get("pinned") is True)
        ):
            self.log(actor, "identity_set", "forbidden")
            return err()
        # A restored INI may name a different owner. Never expose raw endpoints to it.
        if cmd in (
            "log",
            "status",
            "mmdvm_peer_list",
            "mmdvm_user_list",
            "svxs_peer_list",
            "svxs_user_list",
            "blacklist_list",
            "whitelist_list",
            "acl_get",
            "acl_change",
        ) and not (owner and who.get("pinned") is True):
            return err()
        if cmd == "ops_users":
            return self.users()
        if cmd == "ops_audit":
            events = [
                dict(zip(("ts", "actor", "action", "result", "target"), row))
                for row in self.db.execute(
                    "SELECT ts,actor,action,result,target FROM audit ORDER BY id DESC LIMIT 100"
                )
            ]
            if not owner or who.get("pinned") is not True:
                for e in events:
                    if re.search(
                        r"(?:\d{1,3}\.){3}\d{1,3}|(?:[A-Fa-f0-9]*:){2,}", e["target"]
                    ):
                        e["target"] = "[private]"
            return ok(events=events)
        if cmd == "gps_reports":
            return ok(reports=self.recent())
        target = {
            "guard_action": "lock",
            "guard_save": "confirm",
            "ops_user_save": "name",
            "station_set": "call",
            "module_save": "module",
            "bridge_save": "key",
            "server_restart": "service",
        }.get(cmd)
        target = str(a.get(target, "")) if target else ""
        if not re.fullmatch("[A-Za-z0-9_.-]{1,45}", target) or target.count(".") >= 3:
            target = ""
        label = (
            cmd
            if cmd
            in CONFIG
            | SERVER
            | set(PERMS)
            | {
                "ops_user_save",
                "aprs_login_save",
                "aprs_save",
                "ysf_return_save",
                "reconnect",
                "clear_users",
                "block",
                "unblock",
                "kerchunk",
                "credentials_flush",
                "block_reset",
            }
            or re.fullmatch(
                "(tg|ysf_map|dcs_map|dplus_map|dextra_map|mmdvm_user|svxs_user|mmdvm_tg)_(add|remove)",
                cmd,
            )
            else "native_extension"
        )
        if (
            cmd == "acl_change"
            and a.get("which") in ("blacklist", "whitelist")
            and a.get("action") in ("add", "edit", "remove")
        ):
            label = a["which"] + ":" + a["action"]
            target = (
                a["call"]
                if re.fullmatch("[A-Z0-9]{3,8}", str(a.get("call", "")))
                else ""
            )
            if (
                a["action"] == "edit"
                and re.fullmatch("[A-Z0-9]{3,8}", str(a.get("original", "")))
                and a["original"] != target
            ):
                target = a["original"] + " → " + target
        if cmd == "identity_set":
            label = (
                "identity:"
                + str(
                    a.get("kind")
                    if a.get("kind") in ("ip", "ysf", "dmr", "pin")
                    else "unknown"
                )
                + (":" + a["op"] if a.get("op") in ("add", "remove") else "")
            )
        if cmd == "guard_action" and a.get("action") in ("release", "extend"):
            label += ":" + a["action"]
        if cmd == "station_set" and a.get("action") in ("kick", "mute", "ban", "clear"):
            label += ":" + a["action"]
        if cmd in ("identity_set", "station_set"):
            # Never put addresses, endpoints, radio bindings or free text in the shared audit.
            if cmd == "identity_set":
                value = str(a.get("value", ""))
                target = (
                    value
                    if a.get("kind") in ("dmr", "ysf", "pin")
                    and re.fullmatch("[A-Za-z0-9]{3,8}", value)
                    else "private"
                )
            if a.get("reason") in (
                "Abuse",
                "Interference",
                "Impersonation",
                "Loop",
                "Operator request",
                "Other",
            ):
                target += " · " + a["reason"]
            minutes = a.get("minutes")
            if type(minutes) == int and 0 < minutes <= 43200:
                target += " · " + str(minutes) + " min"
        event = self.log(actor, label, "requested", target) if cmd not in READ else None
        try:
            if cmd == "ops_user_save":
                result = self.change(a, who)
            elif cmd in CONFIG:
                import config_ops

                if cmd == "backup_restore":
                    a["id"] = a.get("backup_id")
                if cmd == "bridge_save":
                    a["_observed_tc"] = self.mon().current_tc()
                result = config_ops.handle(a, self.root)
            elif cmd in SERVER:
                result = self.mon().handle(a)
            else:
                return ok(route="native", **({"event": event} if event else {}))
        except Exception:
            result = err(
                "Operation unavailable or invalid. Refresh and check service health.",
                "failed",
            )
        if event:
            self.run(
                dict(op="finish", event=event, success=result.get("status") == "ok")
            )
        result.pop("route", None)
        return result

    def mon(self):
        if self.monitor is None:
            from monitor import Monitor

            self.monitor = Monitor(self.root)
        return self.monitor

    def recent(self):
        now = time.monotonic()
        self.reports = {k: v for k, v in self.reports.items() if 0 <= now - v[0] < 1800}
        return [
            v[1]
            for v in sorted(self.reports.values(), key=lambda v: v[0], reverse=True)[
                :80
            ]
        ]

    def report(self, x):
        if (
            set(x) != {"call", "module", "mode"}
            or not re.fullmatch("[A-Z0-9]{3,6}-1", x["call"])
            or not re.fullmatch("[A-Z]", x["module"])
            or x["mode"] not in ("DMR", "YSF", "DSTAR", "M17")
        ):
            return
        self.recent()
        self.reports[x["call"]] = (time.monotonic(), dict(x, ts=int(time.time())))
        if len(self.reports) > 128:
            del self.reports[min(self.reports, key=lambda k: self.reports[k][0])]

    def incident(self, x):
        if not isinstance(x, dict) or set(x) != {
            "reason",
            "path",
            "result",
            "call",
            "seconds",
        }:
            return
        if x["reason"] not in (
            "Audio loop",
            "Rapid PTT",
            "Stuck TX",
            "Kerchunk",
            "Possible loop",
            "TX rule",
        ) or x["result"] not in ("simulation", "enforced", "advisory"):
            return
        if not re.fullmatch(
            "[A-Z0-9._-]{1,32}:[A-Z0-9._-]{1,32}:[A-Z]", x["path"]
        ) or not re.fullmatch("[A-Z0-9._-]{1,32}", x["call"]):
            return
        if type(x["seconds"]) != int or not 0 <= x["seconds"] <= 86400:
            return
        self.log(
            "protection",
            x["reason"],
            x["result"],
            x["path"] + " / " + x["call"] + " / " + str(x["seconds"]) + "s",
        )
        if x["result"] == "enforced":
            self.mon().incident(x["reason"])

    def periodic(self, now):
        if now < self.next_backup:
            return
        self.next_backup = now + 900
        try:
            if self.backup().get("status") == "ok":
                self.next_backup = now + 86400
        except Exception:
            self.log("system", "backup_create", "error")

    def backup(self):
        import config_ops

        res = config_ops.handle({"cmd": "backup_create"}, self.root)
        self.log("system", "backup_create", res["status"])
        return res


def authorised(c, labpid):
    pid, uid, gid = struct.unpack(
        "3i", c.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
    )
    if labpid:
        return pid == labpid and uid == os.getuid()
    return trusted(pid, uid, "urfd.service")


def trusted(pid, uid, unit):
    # Both callers run as dedicated non-root accounts; Debian need not provide nss-systemd.
    try:
        directory = Path(
            {
                "urfd.service": "/run/urfd-ng",
                "urf-gps-publish.service": "/run/urf-gps-publish",
            }[unit]
        )
        st = directory.lstat()
        return bool(
            pid > 1
            and uid > 0
            and uid == st.st_uid
            and not st.st_mode & 0o022
            and not directory.is_symlink()
            and directory.is_dir()
            and Path(f"/proc/{pid}/cgroup").read_text().strip()
            == "0::/system.slice/" + unit
        )
    except (OSError, KeyError):
        return False


def intake(sock, b, labpid=None):
    data, anc, flags, _ = sock.recvmsg(320, socket.CMSG_SPACE(12))
    if flags or not anc:
        return
    level, kind, cred = anc[0]
    if level != socket.SOL_SOCKET or kind != socket.SCM_CREDENTIALS:
        return
    pid, uid, _ = struct.unpack("3i", cred)
    if labpid is not None:
        if pid == labpid and uid == os.getuid():
            b.incident(json.loads(data))
    elif trusted(pid, uid, "urf-gps-publish.service"):
        b.report(json.loads(data))
    elif trusted(pid, uid, "urfd.service"):
        b.incident(json.loads(data))


def watch(monitor):
    import asyncio, websockets

    async def snapshot():
        async with websockets.connect(
            "ws://127.0.0.1:10102/ws", open_timeout=2, close_timeout=1
        ) as ws:
            for _ in range(6):
                r = json.loads(await asyncio.wait_for(ws.recv(), 2))
                if r.get("event_type") == "state_snapshot":
                    return r["payload"]

    while True:
        try:
            snap = asyncio.run(snapshot())
        except Exception:
            snap = None
        try:
            monitor.tick(snap)
        except Exception:
            print("Operations monitor tick failed", flush=True)
        time.sleep(30)


def serve(sock, broker, labpid):
    sockets = [sock]
    import threading

    report = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    report.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
    path = Path("/run/urfd-ops/reports")
    if labpid:
        path.parent.mkdir(mode=0o700, exist_ok=True)
    path.unlink(missing_ok=True)
    report.bind(str(path))
    path.chmod(0o600 if labpid else 0o666)
    sockets.append(report)
    if not labpid:
        threading.Thread(target=watch, args=(broker.mon(),), daemon=True).start()
    while True:
        if not labpid:
            broker.periodic(time.monotonic())
        ready = select.select(sockets, [], [], 5)[0]
        if report in ready:
            try:
                intake(report, broker, labpid)
            except Exception:
                pass
        if sock not in ready:
            continue
        c, _ = sock.accept()
        with c:
            try:
                c.settimeout(0.4)
                if not authorised(c, labpid):
                    continue
                raw = c.recv(16385)
                if len(raw) > 16384:
                    continue
                response = broker.run(json.loads(raw))
                buf = json.dumps(
                    response, separators=(",", ":"), allow_nan=False
                ).encode()
                c.sendall(
                    buf
                    if len(buf) < 65536
                    else b'{"status":"error","message":"Response too large"}'
                )
            except Exception:
                try:
                    c.sendall(b'{"status":"error","message":"Request rejected"}')
                except OSError:
                    pass


if __name__ == "__main__":
    os.umask(0o077)
    if (
        len(sys.argv) == 4
        and sys.argv[1] == "lab"
        and os.path.ismount("/run")
        and os.environ.get("URFD_PARENT_NETNS")
        and os.readlink("/proc/self/ns/net") != os.environ["URFD_PARENT_NETNS"]
    ):
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        sock.bind("/run/urfd-ops.sock")
        sock.listen(10)
        serve(sock, Broker(Path(sys.argv[3])), int(sys.argv[2]))
    elif (
        sys.argv[1:] == ["serve"]
        and os.environ.get("LISTEN_PID") == str(os.getpid())
        and os.environ.get("LISTEN_FDS") == "1"
    ):
        serve(socket.socket(fileno=3), Broker(Path("/")), None)
    else:
        raise SystemExit(
            "Requires systemd socket activation or isolated test namespace"
        )
