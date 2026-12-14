# Optional GPS / APRS for urfd-ng v4.46.3

The reflector extracts **fresh radio positions**, not gateway coordinates or a cached dashboard grid. A local monitor checks the source, age and policy. It runs without network access. A separate, optional service can send **one** report from a single authorised YSF station. It is **not** an always-on IGate.

| Module A input | Local monitor | One-shot APRS-IS test |
| --- | --- | --- |
| YSF V/D modes 1 and 2 | GPS fragments from an admitted stream | Yes, one configured base callsign |
| D-Star | DPRS / GPS-A or valid RMC / GGA slow data | No |
| M17 | GNSS with frame CRC and matching identity | No |
| DMR MMDVM / DMR+ | Standard embedded GPS Info link control, not proprietary data calls | No |

No NXDN, P25, analogue or cross-mode position inference. Compatibility depends on the radio and gateway actually forwarding GPS. The local socket is bounded and nonblocking; missing helpers do not block radio traffic. Local monitoring does not change the upstream dashboard's independent location handling.

## Native admin

Open **Admin → GPS / APRS**. Admin authentication, revision checks and input validation apply. Choose Off or Monitor, enable the desired inputs, edit the description and extra information and select automatic labels. Each mode gets a preview with a 43-character limit. The optional five-digit network number is for YSF only. One map symbol applies to all station reports: `/-` house (default), `/n` network node, `/[` person, `/>` car, `/b` bicycle or `/<` motorcycle. Artwork is illustrative. Saving does not publish a position. Older clients cannot overwrite saved icon settings.

## Installation notes for operators

This is a manual add-on, not an automatic change to `setup.sh`. Review first and use a maintenance window. The examples target Linux with Python 3.11+, systemd, unified cgroups and the stock `urfd.service` name in `system.slice`. Build the reflector normally from this branch and deploy its matching `dashboard/js/admin.js`. Keep the admin WebSocket behind authenticated HTTPS/WSS. Do not expose the local sockets or settings via a web server.

1. From this directory, create a system group `urf-aprs` for the reflector and a dedicated unprivileged system account `urf-aprs-ctl` with no shell for the control service. Install `control.py`, `urf_aprs.py` and `forward.py` as root-owned, non-writable by service accounts, in `/opt/urf-gps` (directory 0755, files 0644). The runtime uses only the Python standard library.
2. Create `/var/lib/urf-gps` owned by `urf-aprs-ctl`, mode 0755. For a **new** installation only, copy `settings.example.json` to `settings.json` there (owner `urf-aprs-ctl`, mode 0644). It starts **off**. Do not replace an existing policy. This file contains non-secret labels and switches only. The monitor and publisher see a read-only directory bind, not a stale bind of one file.
3. Create root-only `/etc/urf-gps` (0700). Copy `network.env.example` to `network.env` (0600). Set `APRS_REFLECTOR` to your `URF` plus three uppercase letters/digits, and `APRS_YSF_NUMBER` to your own five-digit YSF number, or leave blank to omit. Leave the trial fields empty for local monitoring. No passcode goes in the environment file.
4. Install `systemd/*.socket` and `systemd/*.service` to `/etc/systemd/system/` and `systemd/urfd-aprs.conf` to `/etc/systemd/system/urfd.service.d/aprs.conf`. The drop-in explicitly opts in via `URFD_APRS=1`. Review any existing sandboxing, runtime directories and unit overrides. The sender must have process name `urfd`, the UID of `/run/urfd-aprs-sender`, and the expected service cgroup. Nonstandard deployments must adapt these checks, **not** remove them.
5. Run `systemctl daemon-reload`, then `systemctl enable --now urf-gps.socket urf-gps-control.socket urf-gps.service urf-gps-control.service`. Restart `urfd.service` in the maintenance window. Check the monitor heartbeat in Admin and refresh the browser if necessary. After edits to `network.env`, restart both GPS helpers with the trial stopped. No reflector restart is required just to change an icon.

## Optional public test — explicit consent required

A report can expose a precise station location publicly and may be retained by third parties. Verify the station operator's consent, the correct callsign, location-sharing rules and that no other gateway is reporting the same traffic. Callsigns in radio frames are not cryptographic proof of identity. APRS-IS on the example port is **plain TCP**, not TLS. Use only an endpoint you trust.

- Set `APRS_STATION` to the authorised uppercase base call, `APRS_LOGIN` to your authorised gateway login, and `APRS_HOST` / `APRS_PORT` to your server. Provide its APRS-IS passcode **only** through root-owned `/etc/urf-gps/passcode` (0600); systemd supplies it via `LoadCredential`. Never commit these files. Restart the GPS helpers as above.
- With Monitor and YSF enabled, manually start `systemctl start urf-gps-trial.service` for **one authorised test**. No boot activation or automatic restart. Cancel with `systemctl stop urf-gps-trial.service`. Setting Off or changing policy also invalidates the pending test. Do not add a timer.
- The publisher checks for a verified login, then waits up to one hour. A fresh fix must arrive after arming, be no older than five seconds at submission and match the selected station. Portable/radio suffixes are normalised and the reported callsign uses `-1`; the gateway login is not substituted. Identical positions are suppressed for 30 minutes and moved positions throttled to one per minute in the monitor. No packet queue, historical replay or retry.
- Refresh the panel for the trial state. `submitted` means the verified socket accepted the write, **not** that a map indexed it. The trial keeps status for five minutes after ending. General uploads stay locked. The monitor does not store a coordinate history or log packet bodies.

## Offline checks

In a disposable Python environment install `aprslib` for the independent packet parser, then run `python3 -B run_tests.py` here. Tests use synthetic stations, temporary policies and local socket pairs. Open `ui.html` locally to test a mock admin form; look for `PASS native form` at phone and desktop widths. Do not deploy this fixture or the tests. To validate unit syntax run `systemd-analyze verify systemd/*.service systemd/*.socket`.

To disable the add-on, stop the trial, remove **only** the APRS drop-in, reload systemd, and restart the reflector in a maintenance window. Disable and stop the two GPS sockets and their monitor/control services. Preserve policy backups privately.
