# Native YSF data regression

The DN encoder normally synthesizes a V/D2 data channel when the source is another protocol. Doing this to a native V/D2 transmission discarded CSD and DCH and advertised FT=7 even when the input cycled through FN 0–6. FT is the last index, not the number of frames.

For native V/D2, the header and the first voice packet of each group now carry their own immutable data. The output uses the sender's FT, FN, CM and other FICH fields, except for local routing/squelch, frame type and the header/terminator index. The reflector still controls the routing envelope, DG-ID and voice path. The terminator reuses the admitted header's CSD. Only CRC-valid DCH is regenerated; an invalid identity/data block is not evidence of a radio. A blank embedded source can be filled from the incoming source. Late entry cannot recover a missing original header. V/D1, VW and cross-mode encoders are not changed. Define `URFD_NATIVE_DN_MODULE` to the integer character code of one module at build time to restrict the feature (otherwise all normal modules).

## Test

Use a disposable, loopback-only Linux network namespace and a non-root account. The runner refuses a non-isolated machine. It runs the specified local binary with a temporary working directory, no DHT, no calling home, no transcoder and a synthetic two-peer setup. Example from the repository root, on a system allowing unprivileged user namespaces and with the runtime libraries installed:

```sh
unshare --user --map-current-user --net sh -ec 'ip link set lo up; exec python3 -B tests/native-ysf/verify.py "$PWD/reflector/urfd"'
```

Alternatively, run `python3 -B tests/native-ysf/verify.py /absolute/path/to/urfd` **inside** an already isolated non-root test container with only loopback up. Additional loader arguments may precede the binary. Do not point this test at a live reflector.

`vectors.json` contains synthetic `[input FICH, expected output FICH, payload]` hex strings. The first and last rows are the header and terminator. The middle rows are sent twice. The fixture was encoded with the Python wire routines in `tests/e2e/lib/clients/ysf.py` using DG-IDs 0 and 10, CS=2, MR=0, CM=1 for FT6 and CM=0 for FT7. The long position test follows the public pYSFReflector3 `gps.py` example. Each AMBE input byte is `(i*11 + j*19 + k*27) % 256` for communication index i starting at 1, voice slot j and byte k starting at 0. No recorded speech or operator data. The test compares the entire payload including voice, source suffix, expected FICH and EOT, and checks the private model/ID observations. It does not test RF reception.

## Metadata and privacy

The station JSON may include the numeric `ysf_model_code` from checksummed data and `ysf_position_reported` when a position was observed in this over and a locator is available. A locator alone can be inherited from an earlier transmission; the flag is not a GPS timestamp. An app or link can generate device data. Treat it as transmitted information, not proof of hardware ownership. Do not identify a five-character radio ID as a manufacturer's serial number.

To opt into a local, best-effort private journal, set `URFD_YSF_METADATA_DIR` to an existing absolute directory owned by the service user with mode 0700. Alternatively, explicitly create `ysf-private` in the first systemd StateDirectory with those permissions. An empty environment override disables the journal. Keep the directory outside the web root. No directory is created by the daemon. The journal uses seven weekday slots, each capped at 8 MiB and rolled on reuse on another UTC date; inactive slots can persist until reused. The off-thread queue is limited to 64 records and the writer may discard records on saturation or I/O errors. This is not a guaranteed audit log. No audio or precise coordinates are written. Metadata includes admitted header fields, observed IDs where available (V/D2, V/D1, VW ID block), model code and grid when decoded. Known link identifiers and conflicting identities are not attributed as radio IDs. Raw IDs are not added to the public station events. Retention and access control are the operator's responsibility.
