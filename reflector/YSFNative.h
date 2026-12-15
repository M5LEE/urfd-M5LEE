// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <array>
#include <cstdint>
#include <memory>
#include <string>
#include "YSFFich.h"

class CBuffer;
class CCallsign;

// Attached to a *specific* admitted packet. No SID lookup on egress: a delayed
// transcoder reply must never acquire a subsequent over's DCH, even at wrap.
struct CYsfNative
{
	CYSFFICH fich;
	std::array<uint8_t, 30> outer{};
	std::array<uint8_t, 40> csd{};
	std::array<uint8_t, 10> dch{};
	bool valid = false;
	bool late = false;
	using Ptr = std::shared_ptr<const CYsfNative>;
	static Ptr Header(const CYSFFICH &, const CBuffer &, bool late);
	static void Begin(uint16_t id, char module, const Ptr &, const CCallsign &);
	static Ptr Frame(uint16_t id, char module, const CYSFFICH &, const CBuffer &);
	static void End(uint16_t id);
	static void Apply(CBuffer &, char module, uint8_t dgid, const Ptr &header, const Ptr &frame, uint8_t fi);
};
