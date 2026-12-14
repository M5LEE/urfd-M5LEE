// GPL-3.0-or-later. Receive only; one bounded collector per admitted stream.
#pragma once
#include "DMREmbeddedLC.h"
#include "Fix.h"
#include <chrono>
class CDmrGps
{
    CDmrEmbeddedLC lc;
    uint8_t next = 0, sequence = 0;
    uint32_t wire = 0;
    std::chrono::steady_clock::time_point start;

  public:
    void Reset()
    {
        next = 0;
        lc = CDmrEmbeddedLC{};
    }
    void Feed(const char *call, char module, bool admitted, uint32_t rawId, uint8_t seq, unsigned n, const uint8_t *sync,
              const char *gateway)
    {
        if (!admitted || n < 1 || n > 4)
        {
            Reset();
            return;
        }
        const auto now = std::chrono::steady_clock::now();
        if (n == 1)
        {
            Reset();
            next = 1;
            sequence = seq;
            wire = rawId;
            start = now;
        }
        if (n != next || rawId != wire || sequence != seq || now - start > std::chrono::milliseconds(600))
        {
            Reset();
            return;
        }
        ++next;
        ++sequence;
        uint8_t w[9] = {};
        if (!lc.Collect(sync, w) || n != 4)
            return;
        // ETSI TS 102 361-2 GPS Info: unprotected standard LC, zero reserved bits.
        // Collect already verified row Hamming, column parity and 5-bit checksum.
        if (w[0] != 0x08 || w[1] != 0 || (w[2] & 0xf0) != 0)
            return;
        int32_t x = ((w[2] & 1) << 24) | (w[3] << 16) | (w[4] << 8) | w[5];
        int32_t y = (w[6] << 16) | (w[7] << 8) | w[8];
        if (x & 0x1000000)
            x -= 0x2000000;
        if (y & 0x800000)
            y -= 0x1000000;
        localFix(call, module, true, 180.0 * y / 16777216.0, 360.0 * x / 33554432.0, "DMR", gateway);
    }
};
