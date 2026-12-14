# Optional GPS / APRS for urfd-ng v4.46.3

**Off by default.** The reflector pairs fresh radio positions with the transmitting station on the same admitted stream. Monitor checks local fixes without internet access. Only the separate opt-in sender can continuously publish them. The older one-shot YSF trial remains a separate, manual option.

| Input | Supported position data |
| --- | --- |
| YSF V/D modes 1 and 2 | Embedded GPS fragments |
| D-Star | DPRS / GPS-A or valid RMC / GGA slow data |
| M17 | GNSS with frame CRC and matching identity |
| DMR MMDVM / DMR+ | Standard embedded GPS Info link control, not proprietary data calls |

No NXDN, P25, analogue or cross-mode position inference. Compatibility depends on the radio and gateway actually forwarding GPS. The local socket is bounded and nonblocking; missing helpers do not block radio traffic. Local monitoring does not change the upstream dashboard's independent location handling.

## Native admin

In **Admin → GPS / APRS**, choose the participating modules and inputs. These are independent filters: a fix must pass both. Select **Monitor** for local counts only (do not arm the separate trial). Saving a login or checking a module does not start Live. Choose **Enable Live APRS-IS** and confirm to make the eligible stations’ positions public. **Stop uploads** returns to Monitor. Off disables local processing. Keep credentials and settings on the host only.

- The station is the radio’s base call with `-1`, not the APRS-IS login. The optional **Gateway callsign** is the direct ingress client on that stream, not a claim about a distant repeater behind a bridge. Unknown or peer gateways are omitted. No lookup in historical traffic.
- The preview uses a sample gateway. A 43-character ASCII position comment can include description, extra information, reflector, actual module, mode and optional five-digit YSF number. To fit the gateway the renderer may remove separators, the trailing word “Network”, the word “via”, then shorten free text. Saved fields and the gateway are not truncated in storage. Keep the base comment within 43 characters without a gateway too.
- Map symbols: `/-` house, `/n` network node, `/[` person, `/>` car, `/b` bicycle, `/<` motorcycle. Text, icon and gateway changes do not bypass duplicate checks.
- A verified APRS-IS login is required for transmission. A fix must be fresh (at most five seconds); repeats are suppressed for 30 minutes and changed locations limited to one per minute per station. No on-disk position queue, replay or historical upload. Submitted is a socket write, not proof of map display. Logins and station identifiers serve different purposes and neither authenticates a radio operator.

## Installation notes for operators

This is a manual add-on, not an automatic change to `setup.sh`. Review first and use a maintenance window. The examples target Linux with Python 3.11+, systemd, unified cgroups and the stock `urfd.service` name in `system.slice`. Build the reflector normally from this branch and deploy its matching `dashboard/js/admin.js`. Keep the admin WebSocket behind authenticated HTTPS/WSS. Do not expose the local sockets or settings via a web server.

1. From this directory, create a system group `urf-aprs` for the reflector and a dedicated unprivileged system account `urf-aprs-ctl` with no shell for the control service. Install `control.py`, `urf_aprs.py`, `forward.py` and `publisher.py` as root-owned, non-writable by service accounts, in `/opt/urf-gps` (directory 0755, files 0644). The runtime uses only the Python standard library.
2. Create `/var/lib/urf-gps` owned by `urf-aprs-ctl`, mode 0755. For a **new** installation only, copy `settings.example.json` to `settings.json` there (owner `urf-aprs-ctl`, mode 0644). It starts **off**. Do not replace an existing policy. This file contains non-secret labels and switches only. The monitor and publisher see a read-only directory bind, not a stale bind of one file.
3. Create root-only `/etc/urf-gps` (0700). Copy `network.env.example` to `network.env` (0600). Set `APRS_REFLECTOR` to your `URF` plus three uppercase letters/digits, and `APRS_YSF_NUMBER` to your own five-digit YSF number, or leave blank to omit. Leave the trial fields empty for local monitoring. No passcode goes in the environment file.
4. Install `systemd/*.socket`, `systemd/*.path` and `systemd/*.service` to `/etc/systemd/system/` and `systemd/urfd-aprs.conf` to `/etc/systemd/system/urfd.service.d/aprs.conf`. The drop-in explicitly opts in via `URFD_APRS=1`. Review any existing sandboxing, runtime directories and unit overrides. The sender must have process name `urfd`, the UID of `/run/urfd-aprs-sender`, and the expected service cgroup. Nonstandard deployments must adapt these checks, **not** remove them.
5. Run `systemctl daemon-reload`, then `systemctl enable --now urf-gps.socket urf-gps-control.socket urf-gps.service urf-gps-control.service`. Restart `urfd.service` in the maintenance window. Check the monitor heartbeat in Admin and refresh the browser if necessary. After edits to `network.env`, restart the monitor, control and any active publisher with the trial stopped. No reflector restart is required just to change an icon.

## Optional continuous publication

**Privacy:** Live shares the precise fresh positions of all qualifying transmitting stations on the selected modules with a public network. Obtain permission, review local rules and avoid duplicate gateways. The APRS-IS connection is plain TCP, not TLS; use only a trusted endpoint and network. Do not publish settings files, logs, station data or credentials.

1. Stop any one-shot trial. Configure your authorised `APRS_HOST` and `APRS_PORT` in the protected environment file. Leave `APRS_LOGIN` and `APRS_STATION` blank for Live; they apply only to the separate trial. Restart the relevant helpers after changing the environment.
2. Enable `urf-gps-login.path` and `urf-gps-publish.service` with `systemctl enable --now`. The publisher is skipped until a credential exists. With GPS Off or Monitor, enter the login and numeric passcode in native Admin over HTTPS/WSS. The control service stores them in a private directory (0700) in `aprs-login` (0600), not in settings. The path unit refreshes the publisher’s systemd credential snapshot. The saved passcode is never returned by Admin. Wait for the publisher to be ready before selecting Live.
3. Review selected modules and inputs and confirm publication. Check the connection state, eligible counts and submissions separately. Return to Monitor before changing login. If the publisher is offline, check the endpoint, credential path, unit state and permissions; do not weaken peer checks.

Upgrade the daemon, UI and helpers together. Old settings select A and omit gateway text until edited. Do not copy example settings over existing policy. Older helpers do not understand the extended policy: keep a private matched backup before upgrading.

## Optional single-station test (YSF Module A only) — explicit consent required

A report can expose a precise station location publicly and may be retained by third parties. Verify the station operator's consent, the correct callsign, location-sharing rules and that no other gateway is reporting the same traffic. Callsigns in radio frames are not cryptographic proof of identity. APRS-IS on the example port is **plain TCP**, not TLS. Use only an endpoint you trust.

- Set `APRS_STATION` to the authorised uppercase base call, `APRS_LOGIN` to your authorised gateway login, and `APRS_HOST` / `APRS_PORT` to your server. Provide its APRS-IS passcode **only** through root-owned `/etc/urf-gps/passcode` (0600); systemd supplies it via `LoadCredential`. Never commit these files. Restart the GPS helpers as above.
- With Monitor, Module A and YSF enabled, manually start `systemctl start urf-gps-trial.service` for **one authorised test**. No boot activation or automatic restart. Cancel with `systemctl stop urf-gps-trial.service`. Setting Off or changing policy also invalidates the pending test. Do not add a timer.
- The publisher checks for a verified login, then waits up to one hour. A fresh fix must arrive after arming, be no older than five seconds at submission and match the selected station. Portable/radio suffixes are normalised and the reported callsign uses `-1`; the gateway login is not substituted. Identical positions are suppressed for 30 minutes and moved positions throttled to one per minute in the monitor. No packet queue, historical replay or retry.
- Refresh the panel for the trial state. `submitted` means the verified socket accepted the write, **not** that a map indexed it. The trial keeps status for five minutes after ending. Do not run the trial alongside Live. The monitor does not store a coordinate history or log packet bodies.

## Offline checks

In a disposable Python environment install `aprslib` for the independent packet parser, then run `python3 -B run_tests.py` here. Tests use synthetic stations, temporary policies and local socket pairs. Open `ui.html` locally to test a mock admin form; look for `PASS GPS Live` at phone and desktop widths. Do not deploy this fixture or the tests. To validate unit syntax run `systemd-analyze verify systemd/*.service systemd/*.socket systemd/*.path`.

To disable the add-on, switch Off, stop the trial, disable and stop `urf-gps-login.path` and `urf-gps-publish.service`, remove **only** the APRS drop-in, reload systemd, and restart the reflector in a maintenance window. Disable and stop the two GPS sockets and their monitor/control services. Preserve policy backups privately.
