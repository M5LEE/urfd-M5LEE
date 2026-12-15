// SPDX-License-Identifier: GPL-3.0-or-later
#include "YSFJournal.h"
#include <condition_variable>
#include <cstdlib>
#include <ctime>
#include <deque>
#include <fcntl.h>
#include <mutex>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

namespace {
std::string Directory()
{
	// The service must be opted in by the operator. Never create a directory,
	// fall back to the working directory or print ID-bearing records to stdout.
	const char *setting = std::getenv("URFD_YSF_METADATA_DIR");
	if (setting) return *setting == '/' ? setting : "";
	const char *state = std::getenv("STATE_DIRECTORY");
	if (!state || *state != '/') return {};
	const std::string paths(state);
	return paths.substr(0, paths.find(':')) + "/ysf-private";
}

struct FD {
	int fd;
	~FD() { if (fd >= 0) ::close(fd); }
};

class Sink {
	std::string path;
	std::mutex lock;
	std::condition_variable changed;
	std::deque<std::string> pending;
	bool done = false;
	std::thread writer;

	void Append(const std::string &line)
	{
		FD dir{open(path.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW)};
		struct stat st{};
		if (dir.fd < 0 || fstat(dir.fd, &st) || st.st_uid != geteuid() || (st.st_mode & 0077)) return;
		// Seven weekday slots, maximum 8 MiB each. Only replace an expired
		// regular private file. Never follow a symlink, block on a FIFO or
		// truncate a hard link. Old slots rotate on the next use of that slot.
		auto now = std::time(nullptr);
		std::tm today{}, prior{};
		if (!gmtime_r(&now, &today)) return;
		const std::string name = "ysf-" + std::to_string(today.tm_wday) + ".jsonl";
		FD out{openat(dir.fd, name.c_str(), O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK, 0600)};
		if (out.fd < 0 || fstat(out.fd, &st) || !S_ISREG(st.st_mode) || st.st_nlink != 1 ||
		    st.st_uid != geteuid() || (st.st_mode & 0077) || !gmtime_r(&st.st_mtime, &prior)) return;
		if (st.st_mtime < now && (today.tm_yday != prior.tm_yday || today.tm_year != prior.tm_year)) {
			if (ftruncate(out.fd, 0)) return;
			st.st_size = 0;
		}
		if (st.st_size + line.size() > 8 * 1024 * 1024) return;
		const auto n = write(out.fd, line.data(), line.size());
		if (n > 0 && size_t(n) != line.size()) (void)ftruncate(out.fd, st.st_size);
	}
	void Work()
	{
		std::unique_lock<std::mutex> guard(lock);
		for (;;) {
			changed.wait(guard, [&]{ return done || !pending.empty(); });
			if (pending.empty()) return;
			auto line = std::move(pending.front());
			pending.pop_front();
			guard.unlock();
			try { Append(line); } catch (...) { /* best effort, no caller details in logs */ }
			guard.lock();
		}
	}
public:
	explicit Sink(const std::string &dir) : path(dir), writer(&Sink::Work, this) {}
	~Sink()
	{
		{ std::lock_guard<std::mutex> guard(lock); done = true; }
		changed.notify_one();
		writer.join();
	}
	void Push(std::string line)
	{
		std::lock_guard<std::mutex> guard(lock);
		if (done || pending.size() >= 64 || line.size() > 4096) return;
		pending.emplace_back(std::move(line));
		changed.notify_one();
	}
};
}

void YsfJournal::Submit(const nlohmann::json &record) noexcept
{
	try {
		static const auto path = Directory();
		if (path.empty()) return;
		static Sink sink(path);
		sink.Push(record.dump() + "\n");
	} catch (...) { /* A disabled or unavailable journal cannot stop voice. */ }
}
