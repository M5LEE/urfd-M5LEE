#pragma once
// Included only by AdminSocket.cpp, after Global.h. Never do disk I/O on radio threads.
#include "YsfReturn.h"
#include <sys/stat.h>
#include <mutex>
#include <stdexcept>
namespace yreturn {
using Json = nlohmann::json;
static std::mutex lock;
static Json state;
static constexpr const char *path = "/var/lib/urfd-ysf-return/rules.json";
static void require(bool ok) { if (!ok) throw std::invalid_argument("invalid return policy"); }
static bool usable(char m) {
    return g_Reflector.IsValidModule(m) && g_Reflector.IsModuleOpenTo(m,EProtocol::ysf);
}
static std::shared_ptr<const Table> validate(const Json &doc) {
    const auto &rules=doc.at("rules"), &except=doc.at("exclude");
    require(except.is_array() && except.size()<=64);
    std::set<std::string> excluded;
    for(const auto &v:except) {
        auto call=v.get<std::string>();
        require(call.size()>=3 && call.size()<=8 && call.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")==std::string::npos);
        require(excluded.insert(call).second);
    }
    const auto &modules = g_Reflector.GetModules();
    require(rules.is_object() && rules.size()==modules.size());
    auto table = std::make_shared<Table>();
    for (char m: modules) {
        const std::string k(1,m);
        const auto &j = rules.at(k);
        require(j.is_object() && j.size()==3 && j.at("enabled").is_boolean());
        const auto &n = j.at("minutes");
        require(n.is_number_integer() && n>=1 && n<=1440);
        const auto dest = j.at("to").get<std::string>();
        require(dest.size()==1 && dest[0]!=m && g_Reflector.IsValidModule(dest[0]));
        auto r=std::make_shared<Rule>();
        r->to=dest[0]; r->enabled=j.at("enabled"); r->minutes=n.get<int>();
        r->excluded=excluded;
        require(!r->enabled || (usable(m) && usable(r->to)));
        // An unrelated edit must not reset an existing countdown.
        (*table)[m-'A'] = state.is_object() && state.at("exclude")==except && state.at("rules").at(k)==j ? lookup(m) : r;
    }
    return table;
}
void load() {
    std::lock_guard<std::mutex> guard(lock);
    try {
        Json doc;
        int fd=open(path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
        if (fd<0) {
            require(errno==ENOENT);
            auto modules=g_Reflector.GetModules();
            require(modules.size()>=2);
            Json rules=Json::object();
            char preferred=g_Configure.GetAutolinkModule(g_Keys.ysf.autolinkmod);
            for (char m:modules) {
                char home=m!=preferred && g_Reflector.IsValidModule(preferred)?preferred:modules[modules[0]==m?1:0];
                rules[std::string(1,m)]={{"enabled",false},{"minutes",10},{"to",std::string(1,home)}};
            }
            doc={{"rev",0},{"exclude",Json::array()},{"rules",rules}};
        } else {
            struct stat st{};
            char buf[16384];
            bool safe=fstat(fd,&st)==0 && S_ISREG(st.st_mode) && st.st_uid==geteuid() && !(st.st_mode&077) && st.st_size>0 && st.st_size<(off_t)sizeof buf;
            ssize_t n=safe?read(fd,buf,sizeof buf):-1;
            close(fd); require(safe && n==st.st_size);
            doc=Json::parse(buf,buf+n);
            require(doc.size()==3 && doc.at("rev").is_number_unsigned() && doc.at("rev")<9007199254740991ULL);
        }
        auto table=validate(doc);
        state.swap(doc); std::atomic_store(&current,table);
    } catch (...) {
        state=nullptr; std::atomic_store(&current,std::shared_ptr<const Table>{});
        std::cerr<<"YSF auto-return disabled: invalid or inaccessible policy"<<std::endl;
    }
}
static bool persist(const std::string &data) {
    char tmp[]="/var/lib/urfd-ysf-return/.rules-XXXXXX";
    int fd=mkstemp(tmp); if(fd<0) return false;
    bool ok=write(fd,data.data(),data.size())==(ssize_t)data.size() && fsync(fd)==0;
    if(close(fd)!=0 || !ok || rename(tmp,path)!=0) { unlink(tmp); return false; }
    int dir=open("/var/lib/urfd-ysf-return",O_DIRECTORY|O_RDONLY|O_CLOEXEC);
    if(dir>=0) { if(fsync(dir)!=0) std::cerr<<"YSF return directory sync failed"<<std::endl; close(dir); }
    return true;
}
static Json admin(const Json &cmd,bool save) {
    std::lock_guard<std::mutex> guard(lock);
    if(!state.is_object()) return {{"status","error"},{"message","YSF return settings unavailable. Check the service log."}};
    if(save) {
        if(!cmd.contains("rev") || !cmd["rev"].is_number_unsigned() || cmd["rev"]!=state["rev"])
            return {{"status","error"},{"code","stale"},{"message","Settings changed elsewhere. Reload before editing."}};
        try {
            auto table=validate(cmd);
            Json next={{"rev",state.at("rev").get<uint64_t>()+1},{"rules",cmd.at("rules")},{"exclude",cmd.at("exclude")}};
            if(!persist(next.dump()+"\n")) return {{"status","error"},{"message","Could not save settings. No changes applied."}};
            state.swap(next); std::atomic_store(&current,table);
        } catch(...) { return {{"status","error"},{"message","Check modules, minutes (1–1440) and excluded callsigns (up to 64, no duplicates)."}}; }
    }
    Json result=state; result["status"]="ok";
    for(char m:g_Reflector.GetModules()) result["modules"][std::string(1,m)]=g_Configure.GetString(g_Keys.modules.descriptor[m-'A']);
    return result;
}
}