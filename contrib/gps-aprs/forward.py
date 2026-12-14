# SPDX-License-Identifier: GPL-3.0-or-later
"""URFD one-shot APRS-IS test. Run only in the dedicated ephemeral sandbox."""

import json
import os
import re
import socket
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import urf_aprs as u


def endpoint():
    host = os.getenv("APRS_HOST", "")
    port = int(os.getenv("APRS_PORT", "14580"))
    if not re.fullmatch("[A-Za-z0-9.-]{1,253}", host) or not 1 <= port <= 65535:
        raise ValueError("endpoint")
    return host, port


def destination():
    host, port = endpoint()
    if not u.CALL.fullmatch(u.STATION):
        raise ValueError("test station required")
    return host, port


T = u.TRIAL


def ms():
    return time.monotonic_ns() // 1000000


def login(s, code, gateway=None):
    if gateway is None:
        gateway = os.getenv("APRS_LOGIN", "")
    if not re.fullmatch(r"[A-Z0-9]{3,6}(?:-(?:[1-9]|1[0-5]))?", gateway):
        raise ValueError("login")
    if not re.fullmatch("[0-9]{1,5}", code):
        raise ValueError("credential")
    s.settimeout(2)
    with s.makefile("rb") as r:
        if not r.readline(513).startswith(b"#"):
            raise ValueError("banner")
        s.sendall(f"user {gateway} pass {code} vers URFD 1.0\r\n".encode("ascii"))
        for _ in range(6):
            line = r.readline(513)
            if not line.startswith(b"#") or len(line) > 512:
                break
            if line.lower().startswith(b"# logresp "):
                if re.match(
                    rb"^# logresp "
                    + re.escape(gateway.encode("ascii"))
                    + rb" verified(?:,|\s)",
                    line,
                    re.IGNORECASE,
                ):
                    return
                break
    raise ValueError("login not verified")


def report(raw, cfg, end):
    if (
        not u.CALL.fullmatch(u.STATION)
        or ms() >= end
        or not re.fullmatch(
            re.escape(u.STATION.encode("ascii"))
            + rb" -?\d{1,2}\.\d{6} -?\d{1,3}\.\d{6} \d{1,16} YSF",
            raw,
        )
    ):
        raise ValueError("scope")
    if cfg.get("mode") != "monitor" or u.Gate().handle(raw, cfg, ms()) != "eligible":
        raise ValueError("gate")
    call, lat, lon, _, mode = raw.decode("ascii").split()
    line = u.packet(
        call, float(lat), float(lon), u.comment(cfg, mode), cfg.get("symbol", "/-")
    )
    if not re.fullmatch(re.escape(u.STATION) + r"-1>APRS,TCPIP\*:@[ -~]{1,100}", line):
        raise ValueError("packet")
    return (line + "\r\n").encode("ascii")


def transmit(s, code, raw, policy, end):
    login(s, code)
    line = report(raw, policy(), end)
    s.sendall(line)
    return True


def run(code):
    # Validate credentials without sending any station report. Clock starts AFTER validation.
    with socket.create_connection(destination(), timeout=3) as s:
        login(s, code)
    if sys.argv[1] == "check":
        print("verified APRS-IS login; no packet submitted")
        return
    if sys.argv[1] != "trial" or not T.is_dir():
        raise ValueError("mode")
    start = ms()
    end = start + 3600000
    expires = int(time.time()) + 3600

    def status(state):
        p = T / "current.new"
        p.write_text(
            json.dumps(
                {"state": state, "expires": expires, "updated": int(time.time())}
            )
        )
        p.chmod(0o644)
        p.replace(T / "current.json")

    base = u.load()
    if base["mode"] != "monitor" or u.inputs(base)[0] != "1":
        raise ValueError("policy")

    def current():
        cfg = u.load()
        if cfg != base:
            raise ValueError("policy changed")
        return cfg

    state = "armed"
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as listener:
        listener.bind(str(T / "input"))
        listener.listen(2)
        listener.settimeout(2)
        os.chmod(T / "input", 0o666)
        while ms() < end:
            if u.load() != base:
                state = "cancelled"
                break
            status(state)
            try:
                conn, _ = listener.accept()
            except TimeoutError:
                continue
            with conn:
                try:
                    if not u.peer_ok(conn, "urf-gps", u.STATUS.parent):
                        continue
                    conn.settimeout(0.25)
                    raw = conn.recv(129)
                    report(raw, current(), end)
                    if int(raw.split()[3]) <= start:
                        continue
                except (ValueError, OSError):
                    continue
            listener.close()
            (T / "input").unlink(missing_ok=True)
            state = "failed"
            status("sending")
            try:
                with socket.create_connection(destination(), timeout=2) as s:
                    transmit(s, code, raw, current, end)
                    state = "submitted"
                    s.shutdown(socket.SHUT_WR)
                    time.sleep(0.4)
            except (OSError, ValueError):
                pass
            finally:
                del raw
            break
    (T / "input").unlink(missing_ok=True)
    if state == "armed":
        state = "expired"
    status(state)
    print("URF GPS one-shot:", state, flush=True)
    # Status only. No further connections, no rearm.
    return state


if __name__ == "__main__":
    try:

        def main():
            code = (
                sys.stdin.readline(16).strip()
                if sys.argv[1] == "check"
                else (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "aprs")
                .read_text()
                .strip()
            )
            return run(code)

        result = main()
        if result:
            time.sleep(300)
    except (OSError, ValueError, KeyError, IndexError) as error:
        print("URF trial stopped:", type(error).__name__, flush=True)
        sys.exit(1)
