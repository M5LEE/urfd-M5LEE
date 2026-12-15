#pragma once
#include "FmPriority.h"
#include <sys/stat.h>
#include <mutex>
#include <stdexcept>
namespace fmpriority {
using Json=nlohmann::json;
static std::mutex guard;
static Json state;
static constexpr const char *path="/var/lib/urfd-ysf-return/fm-priority.json";
static void require(bool b) { if(!b) throw std::invalid_argument("FM priority settings"); }
static std::shared_ptr<const Policy> validate(const Json& j) {
    auto p=std::make_shared<Policy>();
    const auto& ms=j.at("ms");
    require(j.at("enabled").is_boolean() && ms.is_number_integer() && ms>=20 && ms<=500);
    p->enabled=j.at("enabled"); p->ms=ms.get<int>();
    require(!j.contains("calls")); // never interpret legacy selected targets as global consent
    return p;
}
void load() {
    std::lock_guard<std::mutex> lock(guard);
    try {
        Json doc;
        int fd=open(path,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
        if (fd<0) {
            require(errno==ENOENT);
            doc={{"enabled",false},{"ms",250},{"rev",0}};
        } else {
            struct stat st{};
            char buf[16384];
            bool safe=fstat(fd,&st)==0 && S_ISREG(st.st_mode) && st.st_uid==geteuid() && !(st.st_mode&077) && st.st_size>0 && st.st_size<(off_t)sizeof buf;
            ssize_t n=safe?read(fd,buf,sizeof buf):-1;
            close(fd); require(safe && n==st.st_size);
            doc=Json::parse(buf,buf+n);
            require(doc.size()==3 && doc.at("rev").is_number_unsigned() && doc.at("rev")<9007199254740991ULL);
        }
        auto p=validate(doc); state.swap(doc); std::atomic_store(&current,p);
    } catch(...) {
        state=nullptr; std::atomic_store(&current,std::shared_ptr<const Policy>{});
        std::cerr<<"FM priority disabled: invalid or inaccessible policy"<<std::endl;
    }
}
static bool persist(const std::string &data) {
    char tmp[]="/var/lib/urfd-ysf-return/.fm-XXXXXX";
    int fd=mkstemp(tmp); if(fd<0) return false;
    bool ok=write(fd,data.data(),data.size())==(ssize_t)data.size() && fsync(fd)==0;
    if(close(fd)!=0 || !ok || rename(tmp,path)!=0) { unlink(tmp); return false; }
    int dir=open("/var/lib/urfd-ysf-return",O_DIRECTORY|O_RDONLY|O_CLOEXEC);
    if(dir>=0) { if(fsync(dir)!=0) std::cerr<<"FM priority directory sync failed"<<std::endl; close(dir); }
    return true;
}
static Json admin(const Json& cmd,bool save) {
    std::lock_guard<std::mutex> lock(guard);
    if(!state.is_object()) return {{"status","error"},{"message","FM priority unavailable. Check USRP and the service log."}};
    if(save) {
        if(!cmd.contains("rev") || !cmd.at("rev").is_number_unsigned() || cmd.at("rev")!=state.at("rev"))
            return {{"status","error"},{"code","stale"},{"message","Settings changed. Reload first."}};
        try {
            auto p=validate(cmd);
            Json doc={{"rev",state.at("rev").get<uint64_t>()+1},{"enabled",p->enabled},{"ms",p->ms}};
            if(!persist(doc.dump()+"\n")) return {{"status","error"},{"message","Could not save. No changes applied."}};
            state.swap(doc); std::atomic_store(&current,p);
        } catch(...) {return {{"status","error"},{"message","Use a system-wide delay of 20–500 ms, without a gateway list."}};}
    }
    Json result=state; result["status"]="ok";
    result["queued"]=queued.load(); result["delayed"]=delayed.load();
    result["cancelled"]=cancelled.load(); result["lastMs"]=lastMs.load();
    return result;
}
}