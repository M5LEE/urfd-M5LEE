# SPDX-License-Identifier: GPL-3.0-or-later
import time, os, json, shutil, subprocess, re, urllib.request, threading, ssl
from pathlib import Path
from config_ops import atomic, data

SERVICES = ("urfd.service",) + (
    ("urf-gps.service", "urf-gps-control.service", "urf-gps-publish.service")
    if os.getenv("URFD_MONITOR_GPS") == "1"
    else ()
)
RESTART = ("urf-gps.service",) if "urf-gps.service" in SERVICES else ()


class Direct(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url, payload=None):
    r = urllib.request.Request(
        url,
        data=json.dumps(payload).encode() if payload else None,
        headers={"Content-Type": "application/json", "User-Agent": "urfd-ops/1"},
    )
    with urllib.request.build_opener(urllib.request.ProxyHandler({}), Direct()).open(
        r, timeout=1.5
    ) as response:
        return json.loads(response.read(250000))


class Monitor:
    def __init__(self, root):
        self.root = root
        self.db = root / "var/lib/urfd-ops/alerts.json"
        self.db.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.allow = root == Path("/") and os.getenv("ALLOW_HELPER_RESTART") == "1"
        self.last = 0
        self.idle = False
        self.count = {}
        self.down = set()
        self.last_error = False
        self.last_delivery = 0
        self.next = 0
        self.version = None
        self.settings = dict(enabled=False, targets=[], rev=0)
        if self.db.exists():
            self.settings = json.loads(data(self.db))
        self.settings.setdefault("guard", False)
        self.alerts = set()
        self.earliest = 0

    def incident(self, reason):
        if self.settings["enabled"] and self.settings["guard"]:
            self.alerts.add(reason)

    def credentials(self):
        path = Path(os.environ["CREDENTIALS_DIRECTORY"])
        token = (path / "telegram-token").read_text().strip()
        dest = (path / "telegram-chat").read_text().strip()
        if not re.fullmatch(
            "[0-9]{5,15}:[A-Za-z0-9_-]{25,80}", token
        ) or not re.fullmatch("-?[0-9]{4,20}", dest):
            raise ValueError()
        return token, dest

    def ready(self):
        try:
            self.credentials()
            return True
        except Exception:
            return False

    def send(self, text):
        token, chat = self.credentials()
        r = fetch(
            "https://api.telegram.org/bot" + token + "/sendMessage",
            dict(chat_id=chat, text=text, disable_notification=False),
        )
        if r.get("ok") is not True:
            raise ValueError()

    def metrics(self):
        mem = {
            l.split(":")[0]: int(l.split()[1])
            for l in Path("/proc/meminfo").read_text().splitlines()
            if l.startswith(("MemTotal:", "MemAvailable:"))
        }
        d = shutil.disk_usage(self.root)
        services = {}
        if self.root == Path("/"):
            result = subprocess.run(
                ["/usr/bin/systemctl", "is-active", *SERVICES],
                timeout=1,
                capture_output=True,
                text=True,
            )
            services = dict(zip(SERVICES, result.stdout.splitlines()))
        return dict(
            memory=round(100 * (1 - mem["MemAvailable"] / mem["MemTotal"]), 1),
            disk=round(d.used / d.total * 100, 1),
            load=round(os.getloadavg()[0], 2),
            services=services,
        )

    def restart(self, name):
        if self.root != Path("/") or name not in RESTART:
            return False
        return (
            subprocess.run(
                ["/usr/bin/systemctl", "try-restart", name],
                timeout=1.5,
                capture_output=True,
            ).returncode
            == 0
            and self.metrics()["services"].get(name) == "active"
        )

    def handle(self, a):
        try:
            cmd = a["cmd"]
            out = dict(status="ok")
            if cmd == "server_get":
                return dict(
                    out,
                    metrics=self.metrics(),
                    restartable=list(RESTART) if self.allow else [],
                    latest=self.version,
                )
            if cmd == "server_updates":
                if time.monotonic() >= self.next:
                    self.next = time.monotonic() + 300
                    v = fetch(
                        "https://api.github.com/repos/jcmerg/urfd-ng/releases/latest"
                    )["tag_name"]
                    if not re.fullmatch(r"v?\d+\.\d+\.\d+(?:[-.][\w.-]+)?", v):
                        raise ValueError()
                    self.version = v
                if not self.version:
                    raise ValueError()
                return dict(
                    out,
                    message="Latest published upstream release: "
                    + self.version
                    + ". No software installed.",
                    latest=self.version,
                )
            if cmd == "server_restart":
                k = a["service"]
                if not (
                    self.allow
                    and k in RESTART
                    and a.get("confirm") == k
                    and self.idle
                    and time.monotonic() - self.last < 35
                ):
                    return dict(
                        status="error",
                        message="Restart locked, reflector busy or status stale.",
                    )
                if not self.restart(k):
                    raise ValueError()
                return dict(out, message="Helper restart completed; service active.")
            with self.lock:
                if cmd == "notify_get":
                    return dict(
                        out,
                        **self.settings,
                        ready=self.ready(),
                        down=sorted(self.down),
                        error=self.last_error,
                        last_delivery=self.last_delivery,
                    )
                if cmd == "notify_save":
                    targets = a["targets"]
                    on = a["enabled"]
                    if (
                        not isinstance(targets, list)
                        or len(targets) > 40
                        or not all(
                            re.fullmatch(r"[A-Z0-9/-]{3,12}", v) for v in targets
                        )
                        or type(on) != bool
                        or a["rev"] != self.settings["rev"]
                        or (on and not self.ready())
                    ):
                        raise ValueError()
                    guard = a.get("guard", False)
                    if type(guard) != bool:
                        raise ValueError()
                    self.alerts.clear()
                    settings = dict(
                        enabled=on,
                        guard=on and guard,
                        targets=sorted(set(targets)),
                        rev=a["rev"] + 1,
                    )
                    atomic(self.db, json.dumps(settings))
                    self.settings = settings
                    self.down.clear()
                    self.count.clear()
                    self.last_error = False
                    return out
        except Exception:
            pass
        return dict(
            status="error",
            message="Action unavailable. Check settings, permissions, credentials or upstream connectivity.",
        )

    def current_tc(self):
        observed, when = getattr(self, "tc", ("", 0))
        return observed if time.monotonic() - when < 35 else ""

    def tick(self, snapshot):
        valid = isinstance(snapshot, dict) and all(
            isinstance(snapshot.get(k), list)
            for k in ("links", "peers", "open_channels")
        )
        self.idle = valid and not snapshot["open_channels"]
        self.last = time.monotonic()
        mods = snapshot.get("transcoded", "") if valid else ""
        self.tc = (
            mods
            if isinstance(mods, str) and re.fullmatch("[A-Z]{1,26}", mods) and self.idle
            else "",
            self.last,
        )
        if not self.settings["enabled"]:
            return
        try:
            m = self.metrics()
        except Exception:
            m = None
        with self.lock:
            if not self.settings["enabled"]:
                return
            errors = {"Reflector feed": not valid, "Resource monitor": m is None}
            if m:
                errors.update(
                    {
                        "Disk above 90%": m["disk"] >= 90,
                        "Memory above 95%": m["memory"] >= 95,
                    }
                )
                errors.update(
                    {name: state != "active" for name, state in m["services"].items()}
                )
            if valid:
                present = {
                    str(x.get("callsign", "")).split(" ")[0].upper()
                    for x in snapshot["links"] + snapshot["peers"]
                }
                errors.update(
                    {"Bridge " + k: k not in present for k in self.settings["targets"]}
                )
            for key, bad in errors.items():
                self.count[key] = self.count.get(key, 0) + 1 if bad else 0
            warn = [k for k in errors if self.count[k] >= 3 and k not in self.down]
            up = [k for k in errors if not errors[k] and k in self.down]
            notices = []
            if (
                self.settings["guard"]
                and self.alerts
                and time.monotonic() >= self.earliest
            ):
                recent, self.alerts = self.alerts, set()
                self.earliest = time.monotonic() + 300
                notices = [
                    "Protection: " + item + " — check native Admin"
                    for item in sorted(recent)
                ]
            if not warn and not up and not notices:
                return
            try:
                self.send(
                    "URFD monitor\n"
                    + (
                        "\n".join(
                            ["Problem: " + k for k in warn]
                            + ["Recovered: " + k for k in up]
                            + notices
                        )
                    )
                )
                self.down.update(warn)
                self.down.difference_update(up)
                self.last_error = False
                self.last_delivery = int(time.time())
            except Exception:
                self.last_error = True
