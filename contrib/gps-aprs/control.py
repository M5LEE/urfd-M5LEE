# SPDX-License-Identifier: GPL-3.0-or-later
"""URFD admin settings. Local sequenced socket only, no credentials or network."""

import fcntl
import hashlib
import json
import os
import re
import socket
import struct
import tempfile
import time
from pathlib import Path as P

DIR = P("/run/urf-gps-policy")
CFG = DIR / "settings.json"
STATUS = P("/run/urf-gps/status.json")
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


def clean(mode, raw):
    if mode not in ("monitor", "off") or not isinstance(raw, str):
        raise ValueError()
    cfg = {"mode": mode, "source": "ysf"}
    if raw:
        # Tagged comment, never a callsign list. Reuse the deployed string slot.
        if not re.match(r"^comment:v[1-4]:", raw):
            raise ValueError()
        version = int(raw[len("comment:v")])
        parts = json.loads(raw[len("comment:v1:") :])
        if not isinstance(parts, list) or len(parts) != version + 1:
            raise ValueError()
        if version >= 2:
            cfg["labels"] = parts[2]
        if version >= 3:
            cfg.update(source="multi", inputs=parts[3])
        if version == 4:
            cfg["symbol"] = parts[4]
        cfg.update(description=parts[0], info=parts[1])
        inputs(cfg)
        previews(cfg)
        cfg.update(description=parts[0].strip(" "), info=parts[1].strip(" "))
    return cfg


def read():
    b = CFG.read_bytes()
    d = json.loads(b)
    inputs(d)
    clean(d["mode"], "")
    comment(d)
    return d, hashlib.sha256(b).hexdigest()


TRIAL = P("/run/urf-gps-trial/current.json")


def trial_status():
    try:
        d = json.loads(TRIAL.read_bytes())
        now = time.time()
        s = d["state"]
        end = int(d["expires"])
        if (
            s in ("armed", "sending", "submitted", "failed", "cancelled", "expired")
            and 0 <= now - d["updated"] < (10 if s in ("armed", "sending") else 310)
            and (s != "armed" or now < end)
        ):
            return {"state": s, "expires": end, "station": STATION + "-1"}
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return {"state": "off", "expires": 0}


def handle(m):
    if m.get("cmd") == "aprs_save" and set(m) == {"cmd", "rev", "mode", "calls"}:
        try:
            cfg = clean(m["mode"], m["calls"])
        except ValueError:
            return {
                "status": "error",
                "message": "Use Monitor or Off and up to 43 plain characters. Callsigns are automatic.",
            }
        fd = os.open(DIR / ".lock", os.O_CREAT | os.O_NOFOLLOW | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as lk:
            fcntl.flock(lk, fcntl.LOCK_EX | fcntl.LOCK_NB)
            prior, revision = read()
            if not m["calls"]:
                cfg = dict(prior, mode=cfg["mode"])
            if "symbol" in prior and "symbol" not in cfg:
                return {
                    "status": "error",
                    "message": "Reload this page to edit the APRS map icon.",
                }
            if "inputs" in prior and "inputs" not in cfg:
                return {
                    "status": "error",
                    "message": "Reload this page to edit GPS sources.",
                }
            if "labels" in prior and "labels" not in cfg:
                return {
                    "status": "error",
                    "message": "Reload this page to edit reflector labels.",
                }
            if m["rev"] != revision:
                return {
                    "status": "error",
                    "message": "Settings changed. Refresh before editing.",
                }
            fd, tmp = tempfile.mkstemp(dir=DIR)
            try:
                with os.fdopen(fd, "w") as f:
                    json.dump(cfg, f)
                    f.flush()
                    os.fchmod(f.fileno(), 0o644)
                    os.fsync(f.fileno())
                os.replace(tmp, CFG)
            finally:
                P(tmp).unlink(missing_ok=True)
            print(
                "Native admin updated GPS policy:",
                cfg["mode"],
                "automatic station identity",
                flush=True,
            )
    elif m != {"cmd": "aprs_get"}:
        raise ValueError()
    cfg, rev = read()
    state = {}
    try:
        st = json.loads(STATUS.read_bytes())
        if 0 <= time.time() - st["updated"] < 16 and st["locked"] is True:
            state = st
    except (OSError, KeyError, TypeError, ValueError):
        pass
    metrics = {
        k: int(state.get(k, 0))
        for k in ("eligible", "duplicate", "limited", "last_eligible", "sent")
    }
    cfg.setdefault("description", DEFAULT)
    cfg.setdefault("info", "")
    cfg.setdefault("labels", "0000")
    cfg.setdefault("inputs", "1000")
    cfg.setdefault("symbol", "/-")
    counts = state.get("by_mode", {})
    return dict(
        reflector=REFLECTOR,
        ysf_number=YSF_NUMBER,
        trial=trial_status(),
        by_mode={k: int(counts.get(k, 0)) for k in MODES},
        previews=previews(cfg),
        preview=comment(cfg),
        status="ok",
        locked=True,
        online=bool(state),
        rev=rev,
        **cfg,
        **metrics,
    )


def serve(listener):
    while True:
        conn, _ = listener.accept()
        with conn:
            try:
                conn.settimeout(0.6)
                pid, uid, _ = struct.unpack(
                    "3i", conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12)
                )
                if (
                    uid != P("/run/urfd-aprs-sender").stat().st_uid
                    or P(f"/proc/{pid}/cgroup").read_text().strip()
                    != "0::/system.slice/urfd.service"
                    or P(f"/proc/{pid}/comm").read_text().strip() != "urfd"
                ):
                    continue
                raw = conn.recv(3073)
                if len(raw) > 3072:
                    continue
                conn.sendall(json.dumps(handle(json.loads(raw))).encode())
            except (ValueError, OSError, AttributeError, TypeError, KeyError):
                continue


if __name__ == "__main__":
    assert (
        os.getenv("LISTEN_PID") == str(os.getpid()) and os.getenv("LISTEN_FDS") == "1"
    )
    serve(socket.socket(fileno=3))
