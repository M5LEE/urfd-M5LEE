# SPDX-License-Identifier: GPL-3.0-or-later
"""Offline Linux regression, standard library only. See README.md."""
import json
import os
from pathlib import Path
import select
import socket
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ADDR = ('127.0.0.1', 42000)
SOURCE = b'G1ABC/P   '
SYNC = bytes.fromhex('d471c9634d')


def run(root, command):
    for name in ('dmrid.dat', 'nxdnid.dat', 'ysfnode.dat', 'whitelist', 'blacklist', 'interlink', 'terminal'):
        (root / name).touch()
    journal = root / 'private'
    journal.mkdir(mode=0o700)
    env = dict(os.environ, URFD_YSF_METADATA_DIR=str(journal))
    peers = [socket.socket(socket.AF_INET, socket.SOCK_DGRAM) for _ in range(2)]
    for sock in peers:
        sock.bind(('127.0.0.1', 0))
    names = (b'N0GATE    ', b'N0RPT     ')
    last_poll, linked, received = 0.0, set(), []

    def pump(duration):
        nonlocal last_poll
        until = time.monotonic() + duration
        while time.monotonic() < until:
            if time.monotonic() - last_poll > 0.4:
                for sock, name in zip(peers, names):
                    sock.sendto(b'YSFP' + name, ADDR)
                last_poll = time.monotonic()
            for sock in select.select(peers, [], [], 0.004)[0]:
                wire, sender = sock.recvfrom(2048)
                if sender != ADDR:
                    continue
                if wire.startswith(b'YSFP'):
                    linked.add(sock)
                if wire.startswith(b'YSFD'):
                    assert sock is peers[1], 'packet returned to source'
                    received.append(wire)

    server = subprocess.Popen(command + [str(HERE / 'loopback.ini')], cwd=root, env=env,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(35):
            pump(0.2)
            assert server.poll() is None, 'check binary, shared libraries and test configuration'
            if len(linked) == 2:
                break
        assert len(linked) == 2, 'missing poll ACK'
        for case in json.loads((HERE / 'vectors.json').read_text()):
            ft = case['ft']
            head, *frames, tail = case['frames']
            assert len(frames) == ft + 1
            expected = [head] + frames * 2 + [tail]
            received.clear()
            for index, (ingress, _, payload) in enumerate(expected):
                counter = 2 * index + int(index == len(expected) - 1)
                wire = (b'YSFD' + names[0] + SOURCE + b'ALL       ' + bytes([counter]) + SYNC
                        + bytes.fromhex(ingress + payload))
                assert len(wire) == 155
                peers[0].sendto(wire, ADDR)
                pump(0.10)
            pump(0.80)
            assert len(received) == len(expected), (ft, 'packet loss', len(received))
            for i, (packet, (_, egress, payload)) in enumerate(zip(received, expected)):
                assert packet[14:24] == SOURCE, (ft, i, 'portable source lost')
                assert bool(packet[34] & 1) == (i == len(expected)-1), (ft, i, 'EOT')
                assert packet[35:65] == SYNC + bytes.fromhex(egress), (ft, i, 'FICH or module')
                assert packet[65:] == bytes.fromhex(payload), (ft, i, 'CSD, DCH or voice changed')
            rows = [json.loads(line) for f in journal.glob('ysf-*.jsonl') for line in f.read_text().splitlines()]
            assert any(row.get('model_code') == case['model'] and row.get('radio_id') == 'aB123'
                       and row.get('module') == 'A' for row in rows), 'missing private observation'
            print('FT', ft, 'passed:', len(received), 'packets, complete cycles, DG-ID 10, intact voice and data')
    finally:
        for sock in peers:
            sock.close()
        if server.poll() is None:
            server.terminate()
        try:
            server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill()
            server.wait()


if __name__ == '__main__':
    if not __debug__ or not os.getuid() or len(sys.argv) < 2:
        sys.exit('Run unprivileged, without -O, with an absolute urfd executable path')
    if [name for _, name in socket.if_nameindex()] != ['lo'] or subprocess.check_output(['ip', 'route']).strip():
        sys.exit('Requires a disposable loopback-only network namespace with no routes')
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp), sys.argv[1:])
