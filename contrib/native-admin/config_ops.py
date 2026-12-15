# SPDX-License-Identifier: GPL-3.0-or-later
"""Only modify named fields already understood by URFD. No browser-specified paths."""

import hashlib, os, time, json, secrets, re, stat, tempfile, threading
from pathlib import Path

LOCK = threading.Lock()


def require(x):
    if not x:
        raise ValueError()


def data(p, private=True):
    require(p.resolve() == p)
    s = p.lstat()
    require(
        stat.S_ISREG(s.st_mode)
        and s.st_uid == os.geteuid()
        and s.st_nlink == 1
        and not s.st_mode & (0o077 if private else 0o022)
        and s.st_size < 1000000
    )
    return p.read_bytes().decode("utf8")


def atomic(p, s, mode=0o600):
    require(p.resolve() == p)
    fd, tmp = tempfile.mkstemp(dir=p.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(s.encode())
            f.flush()
            os.fchmod(f.fileno(), mode)
            os.fsync(f.fileno())
        os.replace(tmp, p)
        d = os.open(p.parent, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(d)
        finally:
            os.close(d)
    finally:
        Path(tmp).unlink(missing_ok=True)


def digest(ds):
    return hashlib.sha256(json.dumps(ds, sort_keys=True).encode()).hexdigest()


def letters(s):
    return re.fullmatch("[A-Z]{1,26}", s) and len(set(s)) == len(s)


class Ini:
    def __init__(self, text):
        self.lines = text.splitlines(True)
        self.index = {}
        self.sections = {}
        section = ""
        for i, row in enumerate(self.lines):
            m = re.match(r"^\s*\[([^\]]+)\]", row)
            if m:
                section = m[1].strip().lower()
                require(section not in self.sections)
                self.sections[section] = i
                continue
            m = re.match(
                r"^([ \t]*([a-zA-Z0-9_.-]+)[ \t]*=[ \t]*)([^#;\r\n]*?)([ \t]*(?:[#;].*)?\r?\n?)\Z",
                row,
            )
            if m:
                self.index.setdefault((section, m[2].lower()), []).append(
                    (i, m[1], m[3], m[4])
                )
        self.mods = self.get("modules", "modules")
        require(letters(self.mods))

    def get(self, s, k):
        x = self.index.get((s, k), [])
        require(len(x) <= 1)
        return x[0][2] if x else ""

    def put(self, s, k, v):
        x = self.index.get((s, k.lower()), [])
        require(len(x) <= 1)
        if x:
            i, p, _, e = x[0]
            self.lines[i] = p + v + e
        else:
            self.lines.insert(self.sections[s] + 1, k + " = " + v + "\n")

    def routes(self, peers):
        out = {}
        for sec, key in self.index:
            name = ""
            if sec in ("ysf", "nxdn", "p25") and key == "autolinkmodule":
                name = sec.upper()
            elif sec == "usrp" and key == "module":
                name = "USRP"
            elif (
                re.fullmatch(r"mmdvmclient(?:\.[a-z0-9_-]+)?", sec)
                or sec in ("openbridge", "svxreflector")
            ) and re.fullmatch("tg[0-9]+", key):
                name = sec + ":" + key
            if not name:
                continue
            v = self.get(sec, key)
            m = re.fullmatch(r"([A-Z])(\s*,\s*TS[12])?", v, re.I)
            if m:
                out[name] = (m[1], sec, key, v[1:])
        for i, row in enumerate(peers):
            m = re.fullmatch(
                r"(\s*((?:URF|XLX|DCS)[A-Z0-9]{3}|M17-[A-Z0-9]{3,4})\s+(?:[^\s#]+\s+)?)([A-Z]{1,26})([ \t]*(?:\d+)?[ \t]*(?:XLX)?[ \t]*(?:#.*)?\r?\n?)",
                row,
            )
            if m:
                require(m[2] not in out)
                out[m[2]] = (m[3], None, i, (m[1], m[4]))
        return out


def apply(a, root):
    cmd = a["cmd"]
    ini = root / "etc/urfd-ng/urfd.ini"
    text = data(ini)
    cfg = Ini(text)
    store = root / "var/backups/urfd-ops"
    require(store.resolve() == store)
    store.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(store.stat().st_uid == os.geteuid() and not store.stat().st_mode & 0o077)
    # Fixed paths only; never follow an INI value to another location.
    acl = root / "etc/urfd-ng/urfd.interlink"
    require(cfg.get("files", "interlinkpath") in ("", "/etc/urfd-ng/urfd.interlink"))
    files = {"ini": ini}
    old = {"ini": text}
    if acl.exists() or acl.is_symlink():
        files["peers"] = acl
        old["peers"] = data(acl, False)
    elif cfg.get("files", "interlinkpath"):
        raise ValueError()
    rev = digest(old)
    result = dict(status="ok", rev=rev)
    peers = old.get("peers", "").splitlines(True)

    def snapshots():
        return sorted(
            [
                p
                for p in store.glob("*.json")
                if re.fullmatch("[0-9]{19}-[0-9a-f]{8}", p.stem)
            ],
            reverse=True,
        )

    def backup():
        k = f"{time.time_ns()}-{secrets.token_hex(4)}"
        p = store / (k + ".json")
        atomic(p, json.dumps(dict(files=old, checksum=rev)))
        require(json.loads(data(p))["checksum"] == rev)
        for prior in snapshots()[32:]:
            prior.unlink()
        return k

    if cmd == "backup_list":
        return dict(
            result,
            backups=[
                dict(id=p.stem, ts=int(p.stem.split("-")[0]) // 1000000000)
                for p in snapshots()
            ],
        )
    if cmd == "backup_create":
        return dict(result, backup_id=backup(), message="Protected snapshot created.")
    if cmd == "module_get":
        return dict(
            result,
            modules=[
                dict(module=m, name=cfg.get("modules", "description" + m.lower()))
                for m in cfg.mods
            ],
        )
    if cmd == "bridge_get":
        return dict(
            result,
            modules=cfg.mods,
            bridges=[
                dict(
                    key=k,
                    name="AllStar / USRP" if k == "USRP" else k,
                    module=v[0],
                    multi=v[1] is None,
                )
                for k, v in cfg.routes(peers).items()
            ],
        )
    if a.get("rev") != rev:
        return dict(
            status="error",
            code="stale",
            message="Configuration changed. Refresh first.",
        )
    new = old.copy()
    if cmd == "module_save":
        mod = a["module"]
        name = a["name"]
        require(
            re.fullmatch("[A-Z]", mod)
            and re.fullmatch("[A-Za-z0-9][A-Za-z0-9 ._&()'/-]{0,39}", name)
        )
        if mod not in cfg.mods:
            cfg.put("modules", "Modules", "".join(sorted(cfg.mods + mod)))
        cfg.put("modules", "Description" + mod, name)
        new["ini"] = "".join(cfg.lines)
        check = Ini(new["ini"])
        require(
            mod in check.mods
            and check.get("modules", "description" + mod.lower()) == name
        )
    elif cmd == "bridge_save":
        k = a["key"]
        m = a["module"]
        require(letters(m) and set(m) <= set(cfg.mods))
        _, sec, index, suffix = cfg.routes(peers)[k]
        if sec:
            require(len(m) == 1)
            if k == "USRP":
                tc = cfg.get("transcoder", "modules")
                require(
                    m in (a.get("_observed_tc", "") if tc.lower() == "auto" else tc)
                )
            cfg.put(sec, index, m + suffix)
            new["ini"] = "".join(cfg.lines)
        else:
            peers[index] = suffix[0] + m + suffix[1]
            new["peers"] = "".join(peers)
        require(Ini(new["ini"]).routes(peers)[k][0] == m)
    elif cmd == "backup_restore":
        k = a["id"]
        require(re.fullmatch("[0-9]{19}-[0-9a-f]{8}", k))
        doc = json.loads(data(store / (k + ".json")))
        new = doc["files"]
        require(digest(new) == doc["checksum"] and set(new) == set(files))
        c = Ini(new["ini"])
        require(c.get("files", "interlinkpath") == cfg.get("files", "interlinkpath"))
    else:
        raise ValueError()
    if new == old:
        return dict(result, message="Already configured.")
    backup()
    require(all(data(p, k == "ini") == old[k] for k, p in files.items()))
    written = []
    try:
        for k, p in files.items():
            if new[k] != old[k]:
                mode = stat.S_IMODE(p.stat().st_mode)
                written.append((k, p, mode))
                atomic(p, new[k], mode)
                require(data(p, k == "ini") == new[k])
    except Exception:
        for k, p, mode in reversed(written):
            atomic(p, old[k], mode)
        raise
    return dict(
        status="ok",
        rev=digest(new),
        restart_required=new["ini"] != old["ini"],
        message="Configuration saved and verified. Peer changes may reload automatically.",
    )


# Flat files only. Never accept a path, pattern or whole file from the browser.
def acl_edit(a, root):
    d = root / "etc/urfd-ng"
    require(
        d.resolve() == d
        and d.is_dir()
        and d.stat().st_uid == os.geteuid()
        and not d.stat().st_mode & 0o022
    )
    paths = {k: d / ("urfd." + k) for k in ("whitelist", "blacklist")}

    def read():
        return {k: data(p, False) for k, p in paths.items()}

    def tokens(line):
        text = line.strip().lstrip(" ,\t")
        parts = re.split("[ ,\t]+", text, 1)
        if not text or text.startswith("#"):
            return "", ""
        return parts[0].upper(), (
            parts[1].removeprefix("#").strip() if len(parts) > 1 else ""
        )

    def rows(text):
        entries = []
        for line in text.split("\n"):
            call, note = tokens(line)
            if call:
                entries.append(dict(call=call, note=note))
        return entries

    def wide(t):
        return not t or any(e["call"].startswith("*") for e in t)

    old = read()
    rev = digest(old)
    lists = {k: rows(t) for k, t in old.items()}
    require(all(len(t.encode()) <= 65536 for t in old.values()))

    def fits(entries):
        response = dict(status="ok", rev=rev, **entries)
        return len(json.dumps(response, separators=(",", ":")).encode()) < 65536

    large = dict(
        status="error",
        message="Access lists too large for the private editor. Review manually; no changes made.",
    )
    if not fits(lists):
        return large
    if a["cmd"] == "acl_get":
        return dict(status="ok", rev=rev, **lists)
    if a["rev"] != rev:
        return dict(
            status="error", code="stale", message="Lists changed. Refresh and review."
        )
    k = a["which"]
    path = paths[k]
    raw = old[k]
    action = a["action"]
    call = a["call"]
    note = a.get("note", "")
    original = a.get("original") if action == "edit" else call

    def exact(c):
        return (
            isinstance(c, str)
            and re.fullmatch("[A-Z0-9]{3,8}", c)
            and re.search("[0-9]", c)
            and re.search("[A-Z]", c)
        )

    require(action in ("add", "edit", "remove") and exact(call) and exact(original))
    require(
        isinstance(note, str) and len(note) <= 80 and all(c.isprintable() for c in note)
    )
    note = note.strip()
    matching = [e for e in lists[k] if e["call"] == original]
    if len(matching) != int(action != "add"):
        return dict(
            status="error",
            message="Call already present, duplicated or no longer listed. Refresh before editing.",
        )
    if action == "edit" and len(matching[0]["note"]) > 80:
        return dict(
            status="error",
            message="This legacy note needs manual review. No change made.",
        )
    if action == "add" or (action == "edit" and call != original):
        if any(e["call"] == call for rows_ in lists.values() for e in rows_):
            return dict(
                status="error",
                message="Call already in an access list. No change made.",
            )
    item = call + (" # " + note if note else "")
    if action == "add":
        eol = "\r\n" if "\r\n" in raw else "\n"
        text = raw + ("" if not raw or raw.endswith("\n") else eol) + item + eol
    else:

        def update(line):
            if tokens(line)[0] != original:
                return line
            if action == "remove":
                return ""
            return item + line[len(line.rstrip("\r\n")) :]

        text = "".join(update(l) for l in re.findall("[^\n]*\n|[^\n]+$", raw))
    before = wide(lists[k])
    after = wide(rows(text))
    confirm = "change"
    if k == "whitelist" and before != after:
        confirm = "restrict" if before else "open"
    require(a["confirm"] == confirm and len(text.encode()) <= 65536)
    if not fits(dict(lists, **{k: rows(text)})):
        return large
    if raw == text:
        return dict(status="ok", message="Already configured.")
    save = root / "var/backups/urfd-ops/acl"
    require(save.resolve() == save)
    save.mkdir(parents=True, exist_ok=True, mode=0o700)
    require(save.stat().st_uid == os.geteuid() and not save.stat().st_mode & 0o077)
    snap = save / (str(time.time_ns()) + "-" + secrets.token_hex(4) + ".json")
    atomic(snap, json.dumps(dict(files=old, checksum=rev), sort_keys=True))
    require(json.loads(data(snap))["files"] == old)
    require(read() == old)
    mode = stat.S_IMODE(path.stat().st_mode)
    require(mode == 0o644 and path.stat().st_gid == os.getegid())
    atomic(path, text, mode)
    require(read() == dict(old, **{k: text}))
    for f in sorted(save.glob("*.json"), reverse=True)[32:]:
        if re.fullmatch("[0-9]{19}-[0-9a-f]{8}.json", f.name) and not f.is_symlink():
            f.unlink()
    return dict(
        status="ok",
        message="Saved and backed up. Gatekeeper checks for changes every 30 seconds. Refresh to verify.",
    )


def handle(cmd, root):
    with LOCK:
        if cmd.get("cmd") in ("acl_get", "acl_change"):
            try:
                return acl_edit(cmd, root)
            except Exception:
                return dict(
                    status="error",
                    message="Check exact callsign, list membership, confirmation and protected files. Refresh to verify.",
                )
        try:
            return apply(cmd, root)
        except Exception:
            return dict(
                status="error",
                message="Check the module, fixed transcoder assignment, protected files or snapshot. No restart issued.",
            )
