# SPDX-License-Identifier: GPL-3.0-or-later
"""URFD admin settings. Local sequenced socket only, write-only login, no network."""

import fcntl
import hashlib
import json
import os
import re
import secrets
import socket
import stat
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
    if not isinstance(d, dict) or d.get("mode") not in ("monitor", "off", "live"):
        raise ValueError()
    modules = d.get("enabled_modules", "A")
    if (
        not isinstance(modules, str)
        or not re.fullmatch("[A-Z]{0,26}", modules)
        or modules != "".join(sorted(set(modules)))
    ):
        raise ValueError()
    base = {"mode", "source"}
    text = base | {"description", "info"}
    labeled = text | {"labels"}
    if d.get("source") == "ysf" and set(d) in (base, text, labeled):
        return "1000"
    if d.get("source") != "multi" or set(d) - {
        "symbol",
        "enabled_modules",
    } != labeled | {"inputs"}:
        raise ValueError()
    if d.get("symbol", "/-") not in SYMBOLS:
        raise ValueError()
    mask = d["inputs"]
    if not isinstance(mask, str) or not re.fullmatch("[01]{4}", mask):
        raise ValueError()
    return mask


def gateway_id(value):
    if value in ("", "-", "N0CALL", "NOCALL", "UNKNOWN"):
        return ""
    if not re.fullmatch(r"(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{3,8}", value):
        raise ValueError()
    return value


def comment(d, origin="YSF", module="A", gateway=""):
    if not re.fullmatch("[A-Z]", module):
        raise ValueError()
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
    if not isinstance(mask, str) or not re.fullmatch("[01]{4,5}", mask):
        raise ValueError()
    if (
        len(mask) == 5
        and ("enabled_modules" not in d or d.get("source") != "multi")
        and "source" in d
    ):
        raise ValueError()
    parts.append(
        " ".join(
            value
            for bit, value in zip(mask, (REFLECTOR, module, mode, number))
            if bit == "1" and value
        )
    )
    text = " - ".join(p.strip(" ") for p in parts if p.strip(" "))
    if len(text) > 43 or re.search(
        r"^(?:\d{3}/\d{3}|(?:PHG|DFS|RNG)\d{4})|/A=", text, re.I
    ):
        raise ValueError()
    gw = gateway_id(gateway)
    if len(mask) == 5 and mask[4] == "1" and gw:
        via = "via " + gw
        full = " ".join(x for x in [text, via] if x)
        if len(full) <= 43:
            return full
        # Only shorten the on-air comment, never stored settings or the gateway.
        prefix = " ".join(x.strip() for x in parts[:2] if x.strip())
        suffix = " ".join(x for x in [parts[2], via] if x)
        if len(prefix + " " + suffix) > 43:
            prefix = re.sub(" Network$", "", prefix, flags=re.I)
        if len(prefix + " " + suffix) > 43:
            suffix = " ".join(x for x in [parts[2], gw] if x)
        prefix = prefix[: 42 - len(suffix)].rstrip()
        result = " ".join(x for x in [prefix, suffix] if x)
        if len(result) > 43 or re.search(
            r"^(?:\d{3}/\d{3}|(?:PHG|DFS|RNG)\d{4})|/A=", result, re.I
        ):
            return text
        return result
    return text


def previews(d):
    return {key: comment(d, key) for key in MODES}


def clean(mode, raw):
    if mode not in ("monitor", "off", "live") or not isinstance(raw, str):
        raise ValueError()
    cfg = {"mode": mode, "source": "ysf"}
    if raw:
        # Tagged comment, never a callsign list. Reuse the deployed string slot.
        if not re.match(r"^comment:v[1-5]:", raw):
            raise ValueError()
        version = int(raw[len("comment:v")])
        parts = json.loads(raw[len("comment:v1:") :])
        if not isinstance(parts, list) or len(parts) != version + 1:
            raise ValueError()
        if version >= 2:
            cfg["labels"] = parts[2]
        if version >= 3:
            cfg.update(source="multi", inputs=parts[3])
        if version >= 4:
            cfg["symbol"] = parts[4]
        if version == 5:
            cfg["enabled_modules"] = parts[5]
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


def valid_login(gateway, code):
    return (
        isinstance(gateway, str)
        and re.fullmatch(
            r"(?=[A-Z0-9]{3,6}(?:-|$))(?=[A-Z0-9]*[A-Z])[A-Z0-9]+[0-9][A-Z]+(?:-(?:[1-9]|1[0-5]))?",
            gateway,
        )
        and isinstance(code, str)
        and re.fullmatch("[0-9]{1,5}", code)
        and int(code) <= 32767
    )


def login_read():
    folder = DIR / ".private"
    try:
        st = folder.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
        raise ValueError()
    try:
        fd = os.open(folder / "aprs-login", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except FileNotFoundError:
        return None
    with os.fdopen(fd, "rb") as fp:
        st = os.fstat(fd)
        if (
            not stat.S_ISREG(st.st_mode)
            or st.st_uid != os.geteuid()
            or st.st_mode & 0o077
            or not 0 < st.st_size <= 512
        ):
            raise ValueError()
        data = json.load(fp)
    if not valid_login(data["gateway"], data["passcode"]) or not re.fullmatch(
        "[a-f0-9]{32}", data["login_rev"]
    ):
        raise ValueError()
    return data


def login_public():
    data = login_read()
    return dict(
        gateway=data["gateway"] if data else "",
        has_code=bool(data),
        login_rev=data["login_rev"] if data else "new",
    )


def save_login(m):
    if set(m) != {"cmd", "gateway", "passcode", "login_rev"}:
        raise ValueError()
    with os.fdopen(
        os.open(DIR / ".lock", os.O_CREAT | os.O_NOFOLLOW | os.O_WRONLY, 0o600), "w"
    ) as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if read()[0]["mode"] == "live":
            return dict(
                status="error",
                message="Switch to Monitor before changing the APRS login.",
            )
        prior = login_read()
        gate = m["gateway"]
        code = m["passcode"]
        if m["login_rev"] != (prior["login_rev"] if prior else "new"):
            return dict(
                status="error", message="Login changed elsewhere. Refresh first."
            )
        if code == "" and prior and gate == prior["gateway"]:
            return dict(status="ok", **login_public())
        if not valid_login(gate, code):
            return dict(
                status="error",
                message="Check the login callsign and enter its numeric APRS-IS passcode.",
            )
        folder = DIR / ".private"
        folder.mkdir(mode=0o700, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=folder)
        try:
            with os.fdopen(fd, "w") as out:
                os.fchmod(out.fileno(), 0o600)
                json.dump(
                    dict(gateway=gate, passcode=code, login_rev=secrets.token_hex(16)),
                    out,
                )
                out.flush()
                os.fsync(out.fileno())
            os.replace(tmp, folder / "aprs-login")
            dfd = os.open(folder, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
            try:
                os.fsync(dfd)
            finally:
                os.close(dfd)
        finally:
            P(tmp).unlink(missing_ok=True)
        return dict(status="ok", **login_public())


PUB = P("/run/urf-gps-publish/status.json")


def pub_status():
    try:
        s = json.loads(PUB.read_bytes())
        if 0 <= time.time() - s["updated"] < 16 and s["state"] in (
            "idle",
            "connecting",
            "verified",
            "login rejected",
            "disconnected",
            "credentials changed",
        ):
            return dict(
                state=s["state"],
                **{
                    k: int(s[k])
                    for k in (
                        "sent",
                        "last_sent",
                        "failed",
                        "connections",
                        "errors",
                        "held",
                    )
                },
            )
    except (OSError, ValueError, TypeError, KeyError):
        pass
    return dict(state="offline")


def handle(m):
    if m.get("cmd") == "aprs_login_save":
        return save_login(m)
    if m.get("cmd") == "aprs_save" and set(m) == {"cmd", "rev", "mode", "calls"}:
        try:
            cfg = clean(m["mode"], m["calls"])
        except ValueError:
            return {
                "status": "error",
                "message": "Use Live, Monitor or Off and up to 43 plain characters. Callsigns are automatic.",
            }
        fd = os.open(DIR / ".lock", os.O_CREAT | os.O_NOFOLLOW | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as lk:
            fcntl.flock(lk, fcntl.LOCK_EX | fcntl.LOCK_NB)
            prior, revision = read()
            if not m["calls"]:
                cfg = dict(prior, mode=cfg["mode"])
            if "enabled_modules" in prior and "enabled_modules" not in cfg:
                return {
                    "status": "error",
                    "message": "Refresh before editing module settings.",
                }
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
            if len(prior.get("labels", "")) == 5 and len(cfg.get("labels", "")) != 5:
                return dict(
                    status="error", message="Refresh to preserve gateway settings."
                )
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
            if cfg["mode"] == "live":
                if (
                    not cfg.get("enabled_modules")
                    or "1" not in inputs(cfg)
                    or not login_read()
                ):
                    return dict(
                        status="error",
                        message="Live needs a saved login, a module and an input.",
                    )
                try:
                    status = json.loads(PUB.read_bytes())
                    if (
                        not 0 <= time.time() - status["updated"] < 16
                        or status.get("key_id")
                        != hashlib.sha256(
                            login_read()["login_rev"].encode()
                        ).hexdigest()
                    ):
                        raise ValueError()
                except (OSError, ValueError, TypeError, KeyError):
                    return dict(
                        status="error",
                        message="Publisher not ready or reloading login. Refresh and retry.",
                    )
                if trial_status()["state"] in ("armed", "sending"):
                    return dict(status="error", message="Trial active.")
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
        if 0 <= time.time() - st["updated"] < 16 and st["mode"] in (
            "monitor",
            "off",
            "live",
        ):
            state = st
    except (OSError, KeyError, TypeError, ValueError):
        pass
    metrics = {
        k: int(state.get(k, 0))
        for k in (
            "eligible",
            "duplicate",
            "limited",
            "last_eligible",
            "sent",
            "failed",
            "invalid",
            "denied",
        )
    }
    cfg.setdefault("description", DEFAULT)
    cfg.setdefault("info", "")
    cfg.setdefault("labels", "0000")
    cfg.setdefault("inputs", "1000")
    cfg.setdefault("symbol", "/-")
    counts = state.get("by_mode", {})
    cfg.setdefault("enabled_modules", "A")
    by_module = {
        m: int(v)
        for m, v in state.get("by_module", {}).items()
        if re.fullmatch("[A-Z]", m)
    }
    return dict(
        **login_public(),
        reflector=REFLECTOR,
        ysf_number=YSF_NUMBER,
        by_module=by_module,
        trial=trial_status(),
        by_mode={k: int(counts.get(k, 0)) for k in MODES},
        previews=previews(cfg),
        preview=comment(cfg),
        status="ok",
        locked=cfg["mode"] != "live",
        publisher=pub_status(),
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
