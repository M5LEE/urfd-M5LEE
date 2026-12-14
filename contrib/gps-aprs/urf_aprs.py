# SPDX-License-Identifier: GPL-3.0-or-later
"""URFD local multimode GPS gateway. No file-backed positions, queues or packet logs."""

import hashlib
import json
import os
import re
import socket
import struct
import time
from pathlib import Path

CALL = re.compile(r"(?=[A-Z0-9]{3,6}\Z)(?=[A-Z0-9]*[A-Z])[A-Z0-9]+[0-9][A-Z]+")
POLICY = Path("/run/urf-gps-policy/settings.json")
STATUS = Path("/run/urf-gps/status.json")
REFLECTOR = os.getenv("APRS_REFLECTOR", "")
YSF_NUMBER = os.getenv("APRS_YSF_NUMBER", "")
STATION = os.getenv("APRS_STATION", "")
if not re.fullmatch(r"(?:URF[A-Z0-9]{3})?", REFLECTOR) or not re.fullmatch(
    r"(?:[0-9]{5})?", YSF_NUMBER
):
    raise ValueError("Invalid network labels")
DEFAULT = (REFLECTOR + " A YSF").strip()
MODES = {
    "YSF": ("YSF", YSF_NUMBER),
    "DSTAR": ("D-Star", ""),
    "M17": ("M17", ""),
    "DMR": ("DMR", ""),
}
SYMBOLS = ("/-", "/n", "/[", "/>", "/b", "/<")


def inputs(d):
    if not isinstance(d, dict) or d.get("mode") not in ("monitor", "off"):
        raise ValueError()
    base = {"mode", "source"}
    text = base | {"description", "info"}
    labeled = text | {"labels"}
    if d.get("source") == "ysf" and set(d) in (base, text, labeled):
        return "1000"
    if d.get("source") != "multi" or set(d) - {"symbol"} != labeled | {"inputs"}:
        raise ValueError()
    if d.get("symbol", "/-") not in SYMBOLS:
        raise ValueError()
    mask = d["inputs"]
    if not isinstance(mask, str) or not re.fullmatch("[01]{4}", mask):
        raise ValueError()
    return mask


def comment(d, origin="YSF"):
    if origin not in MODES:
        raise ValueError()
    mode, number = MODES[origin]
    parts = [d.get("description", DEFAULT), d.get("info", "")]
    if not all(
        isinstance(p, str)
        and len(p) <= 43
        and re.fullmatch(r"[A-Za-z0-9 .,:/+'()&@_#?=\-]*", p)
        for p in parts
    ):
        raise ValueError()
    mask = d.get("labels", "0000")
    if not isinstance(mask, str) or not re.fullmatch("[01]{4}", mask):
        raise ValueError()
    parts.append(
        " ".join(
            value
            for bit, value in zip(mask, (REFLECTOR, "A", mode, number))
            if bit == "1" and value
        )
    )
    text = " - ".join(p.strip(" ") for p in parts if p.strip(" "))
    if len(text) > 43 or re.search(
        r"^(?:\d{3}/\d{3}|(?:PHG|DFS|RNG)\d{4})|/A=", text, re.IGNORECASE
    ):
        raise ValueError()
    return text


def previews(d):
    return {key: comment(d, key) for key in MODES}


def policy(d):
    inputs(d)
    previews(d)
    return d


def coord(v, lat):
    deg, mins = divmod(round(abs(v) * 6000), 6000)
    return (
        f"{deg:0{2 if lat else 3}d}{mins // 100:02d}.{mins % 100:02d}"
        + ("NS" if lat else "EW")[v < 0]
    )


def packet(call, x, y, text=DEFAULT, symbol="/-"):
    if symbol not in SYMBOLS:
        raise ValueError()
    if (
        not CALL.fullmatch(call)
        or not (-90 < x < 90 and -180 < y < 180)
        or (x == 0 and y == 0)
    ):
        raise ValueError()
    return (
        call
        + "-1>APRS,TCPIP*:@"
        + time.strftime("%d%H%Mz", time.gmtime())
        + coord(x, True)
        + symbol[0]
        + coord(y, False)
        + symbol[1]
        + text
    )


TRIAL = Path("/run/urf-gps-trial")


def peer_ok(sock, unit, directory):
    pid, uid, _ = struct.unpack(
        "3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
    )
    return bool(
        uid
        and uid == directory.stat().st_uid
        and Path(f"/proc/{pid}/cgroup").read_text().strip()
        == f"0::/system.slice/{unit}.service"
    )


def forward(data):
    # Local opt-in listener only. Absent by default. Never buffer fixes.
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as s:
            s.settimeout(0.05)
            s.connect(str(TRIAL / "input"))
            if peer_ok(s, "urf-gps-trial", TRIAL):
                s.send(data)
    except OSError:
        pass


class Gate:
    forward = None

    def __init__(self):
        self.last = {}
        self.stats = dict.fromkeys(
            (
                "eligible",
                "denied",
                "invalid",
                "limited",
                "duplicate",
                "sent",
                "failed",
                "off",
                "last_eligible",
            ),
            0,
        )
        self.stats["by_mode"] = dict.fromkeys(MODES, 0)

    def handle(self, data, cfg, now):
        def count(k):
            self.stats[k] += 1
            return k

        try:
            enabled = policy(cfg)["mode"] == "monitor"
        except ValueError:
            enabled = False
        if not enabled:
            return count("off")
        try:
            fields = data.decode("ascii").split(" ")
            if len(fields) == 4:
                fields.append("YSF")  # previous private YSF-only producer
            call, lat, lon, stamp, origin = fields
            if not 0 <= now - int(stamp) <= 5000 or not CALL.fullmatch(call):
                raise ValueError()
            if origin not in MODES:
                raise ValueError()
            if inputs(cfg)[tuple(MODES).index(origin)] != "1":
                return count("denied")
            packet(
                call,
                float(lat),
                float(lon),
                comment(cfg, origin),
                cfg.get("symbol", "/-"),
            )
        except (UnicodeError, ValueError, OverflowError):
            return count("invalid")
        self.last = {k: v for k, v in self.last.items() if now - v[0] < 1800000}
        # Compare the position only: changing the map icon must not re-send a fix.
        fingerprint = hashlib.blake2s(
            (coord(float(lat), True) + coord(float(lon), False)).encode()
        ).digest()
        if call in self.last:
            t, prev = self.last[call]
            if prev == fingerprint:
                return count("duplicate")
            if now - t < 60000:
                return count("limited")
        if len(self.last) >= 2048 and call not in self.last:
            self.last.pop(next(iter(self.last)))
        self.last[call] = (now, fingerprint)
        self.stats["last_eligible"] = int(time.time())
        count("eligible")
        self.stats["by_mode"][origin] += 1
        if (
            self.forward
            and call == STATION
            and origin == "YSF"
            and data.count(b" ") == 4
        ):
            self.forward(data)
        return "eligible"


def load():
    try:
        fd = os.open(POLICY, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as f:
            return policy(json.loads(f.read(4097)))
    except (OSError, ValueError, TypeError):
        return {"mode": "off", "source": "ysf"}


def receive(sock):
    data, anc, flags, _ = sock.recvmsg(128, socket.CMSG_SPACE(12))
    if flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC):
        return None
    for lev, typ, buf in anc:
        if lev == socket.SOL_SOCKET and typ == socket.SCM_CREDENTIALS:
            pid, uid, _gid = struct.unpack("3i", buf)
            try:
                if (
                    uid == os.stat("/run/urfd-aprs-sender").st_uid
                    and Path(f"/proc/{pid}/cgroup").read_text().strip()
                    == "0::/system.slice/urfd.service"
                    and Path(f"/proc/{pid}/comm").read_text().strip() == "urfd"
                ):
                    return data
            except OSError:
                pass
    return None


def run():
    assert (
        os.getenv("LISTEN_PID") == str(os.getpid()) and os.getenv("LISTEN_FDS") == "1"
    )
    sock = socket.socket(fileno=3)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
    sock.settimeout(2)
    gate = Gate()
    gate.forward = forward
    due = 0
    start = int(time.time())
    prior = None
    while True:
        cfg = load()
        if cfg["mode"] != prior:
            gate.last.clear()
            prior = cfg["mode"]
        if time.monotonic() >= due:
            tmp = STATUS.with_suffix(".new")
            tmp.write_text(
                json.dumps(
                    dict(
                        gate.stats,
                        mode=cfg["mode"],
                        source=cfg["source"],
                        locked=True,
                        start=start,
                        updated=int(time.time()),
                    )
                )
            )
            tmp.replace(STATUS)
            due = time.monotonic() + 4
        try:
            data = receive(sock)
        except TimeoutError:
            continue
        if data:
            gate.handle(data, load(), int(time.monotonic() * 1000))


if __name__ == "__main__":
    run()
