// SPDX-License-Identifier: GPL-3.0-or-later
#include "YSFNative.h"
#include "YSFDefines.h"
#include "YSFPayload.h"
#include "YSFGps.h"
#include "Global.h"
#include "YSFJournal.h"
#include "YSFVW.h"
#include <algorithm>
#include <cstring>
#include <map>

namespace {
// Keep admission, module selection, voice and cross-mode synthesis in their
// existing paths. Sites may restrict this change to selected modules at build time.
bool enabled(char mod)
{
#ifdef URFD_NATIVE_DN_MODULE
	return mod == URFD_NATIVE_DN_MODULE;
#else
	return mod >= 'A' && mod <= 'Z';
#endif
}

std::string field(const uint8_t *p, size_t n = 10)
{
	std::string s;
	for (size_t i = 0; i < n; ++i) {
		if (p[i] < 32 || p[i] > 126) return {};
		s += char(p[i]);
	}
	while (!s.empty() && s.back() == ' ') s.pop_back();
	return s;
}

struct Over {
	char module;
	CYsfNative::Ptr header;
	CCallsign speaker;
	std::array<uint8_t, 100> parts{};
	unsigned expectedFn = 0, expectedFt = 0;
	int next = -1;
	unsigned model = 0;
	bool position = false, link = false, conflict = false;
	nlohmann::json audit;

	void remember(const char *key, const std::string &value)
	{
		if (value.empty() || value == "*****") return;
		if (audit.contains(key) && audit[key] != value) conflict = true;
		else audit[key] = value;
	}

	void part(unsigned fn, unsigned ft, unsigned counter, const uint8_t *data)
	{
		const bool complete = fn == 7 && ft == 7 && next == int(counter);
		next = -1;
		if (fn == 4 || fn == 5) {
			const auto a = field(data, 5), b = field(data+5, 5);
			if (fn == 4) {
				remember("downlink_id", a); remember("uplink_id", b);
			} else {
				remember("station_id", a);
				if (b == "G0gBJ" || b == "E0C4W" || b == "F5ZFW") {
					link = true; audit["link_id"] = b;
				} else if (b.size() == 5 && b.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") == std::string::npos) {
					remember("radio_id", b);
				}
			}
			return;
		}
		if (fn == 6 && (ft == 6 || ft == 7)) {
			std::copy_n(data, 10, parts.begin());
			static constexpr uint8_t filler[] = {0x52,0x22,0x61,0x5f,0x27,0x03,0x5e,0x20,0x20,0x20};
			if (!memcmp(data, filler, 10)) { link = true; return; }
			if (ft == 7) { next = (counter + 2) & 255; return; }
		} else if (complete) {
			std::copy_n(data, 10, parts.begin()+10);
		} else return;

		// The short model message is valid without a position. Never use a
		// second half from another cycle or a model byte from a failed checksum.
		decode(complete ? 20 : 10);
	}

	void vd1(unsigned fn, unsigned ft, unsigned counter, const uint8_t *data)
	{
		const bool adjacent = next == int(counter) && expectedFn == fn && expectedFt == ft;
		next = -1;
		if (fn == 0 && !field(data+10).empty() && field(data+10) != field(header->csd.data()+10)) conflict = true;
		if (fn == 2) { part(4, ft, counter, data); part(5, ft, counter, data+10); }
		if (fn < 3 || fn > 7 || (fn != 3 && !adjacent)) return;
		std::copy_n(data, 20, parts.begin() + 20*(fn-3));
		if (fn == ft) decode(20*(fn-2));
		else { expectedFn = fn + 1; expectedFt = ft; next = (counter + 2) & 255; }
	}

	void decode(unsigned size)
	{
		unsigned end = size - 2;
		while (end > 5 && parts[end] != 3) --end;
		if (parts[end] != 3) return;
		uint8_t sum = 0;
		for (unsigned i = 0; i <= end; ++i) sum += parts[i];
		if (sum != parts[end+1]) return;
		if (model && parts[4] && model != parts[4]) conflict = true;
		if (parts[4]) model = parts[4];
		double lat, lon;
		if (end >= 14 && CYsfGps::Decode(parts.data(), size, lat, lon) &&
		    (lat != 0 || lon != 0) && lat >= -90 && lat < 90 && lon >= -180 && lon < 180) {
			position = true;
			audit["grid"] = CUser::Locator(lat, lon);
		}
	}
};

// All three hooks execute on the YSF input thread. Only successful OpenStream
// calls create entries, at most one per active module. No packet archive.
thread_local std::map<uint16_t, Over> active;
}

CYsfNative::Ptr CYsfNative::Header(const CYSFFICH &f, const CBuffer &buffer, bool late)
{
	if (buffer.size() != 155 || f.getDT() == YSF_DT_DATA_FR_MODE) return {};
	auto result = std::make_shared<CYsfNative>();
	result->fich = f;
	result->late = late;
	const auto *p = buffer.data();
	std::copy_n(p + 4, 30, result->outer.begin());
	auto *csd = result->csd.data();
	CYSFPayload payload;
	if (late) {
		result->csd.fill(' ');
		std::fill_n(csd, 10, '*');
		std::copy_n(p+4, 10, csd+20);
	} else {
		if (!payload.readDataFRModeData1(p+35, csd)) return {};
		if (!payload.readDataFRModeData2(p+35, csd+20)) std::fill_n(csd+20, 20, ' ');
	}
	// A blank embedded field may be repaired from the admitted envelope, not
	// vice versa. Do not replace a valid portable callsign with its base.
	if (field(csd+10).empty() && !field(p+14).empty()) std::copy_n(p+14, 10, csd+10);
	result->valid = true;
	return result;
}

void CYsfNative::Begin(uint16_t id, char module, const Ptr &header, const CCallsign &my)
{
	active.erase(id);
	if (!enabled(module) || !header) return;
	auto &o = active[id];
	o.module = module;
	o.header = header;
	o.speaker = my;
	const auto *csd = header->csd.data();
	const auto *env = header->outer.data();
	const auto &f = header->fich;
	o.conflict = field(env+10).empty() || field(csd+10) != field(env+10);
	o.audit = {{"start", std::time(nullptr)}, {"module", std::string(1,module)}, {"stream", id},
		{"gateway",field(env)}, {"caller",field(env+10)}, {"target",field(env+20)},
		{"src",field(csd+10)}, {"dst",field(csd)}, {"downlink",field(csd+20)}, {"uplink",field(csd+30)},
		{"late_entry",header->late}, {"cs",f.getCS()}, {"cm",f.getCM()}, {"ft",f.getFT()},
		{"bn",f.getBN()}, {"bt",f.getBT()}, {"mr",f.getMR()}, {"dev",f.getDev()}, {"dt",f.getDT()}, {"sql",f.getSQL()}, {"dgid",f.getSQ()}};
}

CYsfNative::Ptr CYsfNative::Frame(uint16_t id, char module, const CYSFFICH &f, const CBuffer &buffer)
{
	const auto it = active.find(id);
	if (it == active.end() || it->second.module != module) return {};
	auto &o = it->second;
	const auto *p = buffer.data();
	if (buffer.size() != 155 || f.getDT() != o.header->fich.getDT() || f.getFN() > f.getFT() ||
	    !std::equal(o.header->outer.begin(), o.header->outer.end(), p+4) || f.getSQ() != o.header->fich.getSQ()) {
		o.next = -1;
		return {};
	}
	const auto before = o.model;
	const bool previous = o.position, blocked = o.link || o.conflict;
	CYSFPayload payload;
	std::shared_ptr<CYsfNative> frame;
	// V/D1 and VW keep their existing encoders. Observe only their own
	// validated data blocks; never apply V/D1 data to a V/D2 transmission.
	if (f.getDT() == YSF_DT_VOICE_FR_MODE) {
		uint8_t ids[20];
		if (f.getFN() == 0 && f.getFT() == 1 && CYsfVW::DecodeData(p+65, ids)) {
			o.part(4, 1, p[34], ids);
			o.part(5, 1, p[34], ids+10);
		}
	} else if (f.getDT() == YSF_DT_VD_MODE1) {
		uint8_t data[20];
		if (payload.readVDMode1Data(p+35, data)) o.vd1(f.getFN(), f.getFT(), p[34], data);
		else o.next = -1;
	} else {
		frame = std::make_shared<CYsfNative>();
		frame->fich = f;
		frame->outer = o.header->outer;
		auto *data = frame->dch.data();
		frame->valid = payload.readVDMode2Data(p+35, data);
		if (!frame->valid) { o.next = -1; return frame; }
		if (f.getFN() == 1) {
			const auto *source = o.header->csd.data()+10;
			if (field(data).empty()) std::copy_n(source, 10, data);
			else if (field(data) != field(source)) o.conflict = true;
		}
		o.part(f.getFN(), f.getFT(), p[34], data);
	}
	if (before != o.model || previous != o.position || blocked != (o.link || o.conflict)) {
		g_Reflector.GetUsers()->YsfData(module, id, o.speaker, (o.link || o.conflict) ? 0 : o.model, !o.conflict && !o.link && o.position);
		g_Reflector.ReleaseUsers();
	}
	return frame;
}

void CYsfNative::End(uint16_t id)
{
	auto it = active.find(id);
	if (it == active.end()) return;
	auto &o = it->second;
	o.audit["end"] = std::time(nullptr);
	if (o.conflict || o.link) {
		o.audit.erase("radio_id");
		o.audit.erase("station_id");
		o.audit.erase("grid");
		if (o.conflict) { o.audit.erase("downlink_id"); o.audit.erase("uplink_id"); }
	}
	else if (o.model) o.audit["model_code"] = o.model;
	if (o.conflict) o.audit["conflict"] = true;
	YsfJournal::Submit(o.audit);
	active.erase(it);
}

void CYsfNative::Apply(CBuffer &out, char module, uint8_t dgid, const Ptr &header, const Ptr &frame, uint8_t fi)
{
	if (!enabled(module) || !header || header->fich.getDT() != YSF_DT_VD_MODE2 || out.size() != 155) return;
	auto *p = out.data();
	const bool voice = fi == YSF_FI_COMMUNICATIONS;
	if (voice && (!frame || frame->outer != header->outer)) return;
	auto fich = voice ? frame->fich : header->fich;
	fich.setFI(fi);
	if (!voice) fich.setFN(0);
	// The reflector owns the outbound module tag and squelch policy.
	fich.setSQL(false);
	fich.setSQ(dgid);
	fich.encode(p+40);
	if (!field(header->outer.data()+10).empty()) std::copy_n(header->outer.data()+10, 10, p+14);
	CYSFPayload payload;
	if (voice) {
		// Only the 25 DCH bytes. Never overwrite AMBE, gain or the network counter.
		if (frame->valid) payload.writeVDMode2Data(p+35, frame->dch.data());
		else if (fich.getFN() >= 4) payload.writeVDMode2Data(p+35, reinterpret_cast<const uint8_t *>("          "));
	} else {
		payload.writeHeader(p+35, header->csd.data(), header->csd.data()+20);
	}
}
