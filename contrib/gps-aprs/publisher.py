# SPDX-License-Identifier: GPL-3.0-or-later
"""Send only fresh URFD fixes. No packet history, backfill, identity or location logging."""

import hashlib
import json
import os
import re
import select
import socket
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import urf_aprs as u
from control import valid_login
from forward import endpoint, login, ms

BASE = u.PUBLISH


def report(call, mode, module, path="/run/urfd-ops/reports"):
    """Optional local submission notice; never send coordinates or retry."""
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as d:
            d.setblocking(False)
            info = dict(call=call + "-1", mode=mode, module=module)
            d.sendto(json.dumps(info).encode(), path)
    except OSError:
        pass


def emit(conn, raw, expected, gate, since):
    if expected.get("mode") != "live" or not re.fullmatch(
        rb"[A-Z0-9]{3,6} -?\d{1,2}\.\d{6} -?\d{1,3}\.\d{6} \d{1,16} (YSF|DSTAR|DMR|M17) [A-Z](?: (?:-|[A-Z0-9]{3,8}))?",
        raw,
    ):
        return False
    call, lat, lon, stamp, origin, module, *gw = raw.decode("ascii").split()
    if (
        int(stamp) <= since
        or not expected.get("enabled_modules")
        or gate.handle(raw, dict(expected, mode="monitor"), ms()) != "eligible"
    ):
        return False
    line = u.packet(
        call,
        float(lat),
        float(lon),
        u.comment(expected, origin, module, gw[0] if gw else ""),
        expected["symbol"],
    )
    if not re.fullmatch(r"[A-Z0-9]{3,6}-1>APRS,TCPIP\*:@[ -~]{1,120}", line):
        return False
    if u.load() != expected or not 0 <= ms() - int(stamp) <= 5000:
        return False
    conn.sendall((line + "\r\n").encode("ascii"))
    if os.getenv("URFD_REPORTS") == "1":
        report(call, origin, module)
    return True


def main():
    loginfile = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "aprs-login"
    obj = json.loads(loginfile.read_bytes())
    user = obj["gateway"]
    code = obj["passcode"]
    if not valid_login(user, code):
        raise ValueError("login")
    host = endpoint()
    if sys.argv[1:] == ["check"]:
        with socket.create_connection(host, timeout=4) as x:
            login(x, code, user)
        print("Verified saved APRS-IS login; zero positions submitted.")
        return
    assert sys.argv[1:] == ["serve"] and os.geteuid() != 0
    counts = dict.fromkeys(
        ("sent", "last_sent", "failed", "connections", "errors", "held"), 0
    )
    state = "idle"
    lastbeat = 0
    prior = None
    retry = 0
    backoff = 10
    up = None
    gate = u.Gate()
    since = ms()
    seen = 0

    def status(force=False):
        nonlocal lastbeat
        if not force and time.monotonic() - lastbeat < 3:
            return
        f = BASE / "status.new"
        f.write_text(
            json.dumps(
                dict(
                    counts,
                    state=state,
                    updated=int(time.time()),
                    key_id=hashlib.sha256(obj["login_rev"].encode()).hexdigest(),
                )
            )
        )
        f.chmod(0o644)
        f.replace(BASE / "status.json")
        lastbeat = time.monotonic()

    def drop(error):
        nonlocal state, up, retry, backoff
        if up is not None:
            up.close()
            up = None
        state = error
        counts["errors"] += 1
        retry = time.monotonic() + backoff
        backoff = min(180, backoff * 2)
        status(True)

    listen = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
    path = BASE / "input"
    path.unlink(missing_ok=True)
    listen.bind(str(path))
    listen.listen(8)
    path.chmod(0o666)
    while True:
        cfg = u.load()
        if cfg != prior:
            if up is not None:
                up.close()
                up = None
            prior = cfg
            since = ms()
            retry = 0
            backoff = 10
            state = "idle"
            status(True)
        if cfg["mode"] == "live" and up is None and time.monotonic() >= retry:
            state = "connecting"
            status(True)
            try:
                up = socket.create_connection(host, timeout=4)
                login(up, code, user)
                up.settimeout(0.25)
                seen = time.monotonic()
                state = "verified"
                counts["connections"] += 1
                backoff = 10
                status(True)
            except ValueError:
                drop("login rejected")
            except OSError:
                drop("disconnected")
            continue
        status()
        ready = select.select(
            [listen] + ([up] if up is not None else []), [], [], 0.45
        )[0]
        if up is not None:
            try:
                if up in ready:
                    if not up.recv(4096):
                        raise ConnectionError()
                    seen = time.monotonic()
                if time.monotonic() - seen > 150:
                    raise TimeoutError()
            except OSError:
                drop("disconnected")
        if listen not in ready:
            continue
        with listen.accept()[0] as incoming:
            try:
                incoming.settimeout(0.15)
                if not u.peer_ok(incoming, "urf-gps", u.STATUS.parent):
                    continue
                ok = False
                if up is not None and state == "verified":
                    try:
                        ok = emit(up, incoming.recv(129), cfg, gate, since)
                    except (ValueError, KeyError, TypeError):
                        ok = False
                    except OSError:
                        drop("disconnected")
                if ok:
                    counts["sent"] += 1
                    counts["last_sent"] = int(time.time())
                elif up is None:
                    counts["failed"] += 1
                else:
                    counts["held"] += 1
                status(True)
                incoming.sendall(b"1" if ok else b"0")
            except OSError:
                continue


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("APRS publisher stopped:", type(exc).__name__, flush=True)
        sys.exit(1)
