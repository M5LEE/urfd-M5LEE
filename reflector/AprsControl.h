// GPL-3.0-or-later. Only used after CAdminSocket has checked the session.
#pragma once
#include "Fix.h"
#include <sys/un.h>
static nlohmann::json AprsControl(const nlohmann::json &cmd)
{
    using json = nlohmann::json;
    const json unavailable = {{"status", "error"},
                              {"message", "GPS settings unavailable. Refresh before retrying."}};
    if (!aprsEnabled())
        return {{"status", "error"},
                {"code", "aprs_disabled"},
                {"message", "GPS add-on not enabled on this reflector."}};
    json args = {{"cmd", cmd.at("cmd")}};
    if (args["cmd"] == "aprs_save")
    {
        for (const char *key : {"calls", "mode", "rev"})
        {
            if (!cmd.contains(key) || !cmd.at(key).is_string())
                return unavailable;
            args[key] = cmd.at(key);
        }
    }
    if (args["cmd"] == "aprs_login_save")
    {
        for (const char *key : {"gateway", "passcode", "login_rev"})
        {
            if (!cmd.contains(key) || !cmd.at(key).is_string())
                return unavailable;
            args[key] = cmd.at(key);
        }
    }
    if (args["cmd"] == "aprs_save")
    {
        const auto s = args["calls"].get<std::string>();
        if (s.rfind("comment:v5:", 0) == 0)
        {
            auto v = json::parse(s.substr(11), nullptr, false);
            if (!v.is_array() || v.size() != 6 || !v[5].is_string())
                return unavailable;
            for (char m : v[5].get<std::string>())
                if (!g_Reflector.IsValidModule(m))
                    return unavailable;
        }
    }
    // Never send the URFD password or browser token to the settings service.
    auto data = args.dump();
    if (data.size() > 3072)
        return unavailable;
    struct channel
    {
        int fd;
        ~channel()
        {
            if (fd >= 0)
                close(fd);
        }
    } ch{socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC | SOCK_NONBLOCK, 0)};
    if (ch.fd < 0)
        return unavailable;
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    strcpy(addr.sun_path, "/run/urf-gps-control.sock");
    if (connect(ch.fd, (sockaddr *)&addr, sizeof(addr)) != 0)
        return unavailable;
    if (send(ch.fd, data.data(), data.size(), MSG_NOSIGNAL) != (ssize_t)data.size())
        return unavailable;
    pollfd pfd{ch.fd, POLLIN, 0};
    if (poll(&pfd, 1, 1200) <= 0)
        return unavailable;
    char buf[4096];
    auto n = recv(ch.fd, buf, sizeof(buf), MSG_TRUNC);
    if (n <= 0 || size_t(n) > sizeof(buf))
        return unavailable;
    auto r = json::parse(buf, buf + n, nullptr, false);
    if (!r.is_object() || r.contains("passcode"))
        return unavailable;
    if (r.value("status", "") == "ok" && args["cmd"] != "aprs_login_save")
    {
        for (char m : g_Reflector.GetModules())
            r["modules"][std::string(1, m)] = g_Configure.GetString(g_Keys.modules.descriptor[m - 'A']);
    }
    return r;
}
