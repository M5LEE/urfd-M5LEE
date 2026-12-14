// GPL-3.0-or-later. Local, one-way, bounded; never block a radio thread.
#pragma once
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
inline bool aprsEnabled() noexcept
{
    static const bool enabled = []
    {
        const char *v = std::getenv("URFD_APRS");
        return v && std::strcmp(v, "1") == 0;
    }();
    return enabled;
}
static inline bool localFix(const char *raw, char module, bool match, double lat, double lon,
                            const char *mode, const char *gateway) noexcept
{
    if (!aprsEnabled() || module < 'A' || module > 'Z' || !match || !std::isfinite(lat) || !std::isfinite(lon) ||
        std::abs(lat) >= 90 || std::abs(lon) >= 180 || (lat == 0 && lon == 0))
        return false;
    size_t len = strnlen(raw, 11);
    if (len > 10)
        return false;
    while (len && raw[len - 1] == ' ')
        --len;
    // Match pYSFReflector3: remove the radio suffix before adding the APRS SSID.
    for (size_t i = 0; i < len; ++i)
    {
        if (raw[i] != '/' && raw[i] != '-')
            continue;
        if (i + 1 == len)
            return false;
        for (size_t j = i + 1; j < len; ++j)
            if (!((raw[j] >= 'A' && raw[j] <= 'Z') || (raw[j] >= '0' && raw[j] <= '9')))
                return false;
        len = i;
        break;
    }
    if (len < 3 || len > 6)
        return false;
    for (size_t i = 0; i < len; ++i)
        if (!((raw[i] >= 'A' && raw[i] <= 'Z') || (raw[i] >= '0' && raw[i] <= '9')))
            return false;
    char data[96];
    timespec ts{};
    if (clock_gettime(CLOCK_MONOTONIC, &ts))
        return false;
    int n = std::snprintf(data, sizeof(data), "%.*s %.6f %.6f %lld %s %c %s", int(len), raw, lat, lon,
                          (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000, mode, module, gateway);
    constexpr char path[] = "/run/urf-gps-fix.sock";
    sockaddr_un dest{};
    dest.sun_family = AF_UNIX;
    if (n <= 0 || size_t(n) >= sizeof(data) || strlen(path) >= sizeof(dest.sun_path))
        return false;
    strcpy(dest.sun_path, path);
    int fd = socket(AF_UNIX, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd < 0)
        return false;
    bool ok = sendto(fd, data, n, MSG_DONTWAIT | MSG_NOSIGNAL, reinterpret_cast<const sockaddr *>(&dest),
                     sizeof(dest)) == n;
    close(fd);
    return ok;
}
