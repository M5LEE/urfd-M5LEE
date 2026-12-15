#pragma once
#include <nlohmann/json.hpp>
#include <map>
#include <string>
#include <chrono>
#include <mutex>
#include <memory>
#include <atomic>
#include <ctime>
#include <sys/stat.h>
#include <unistd.h>
#include <fcntl.h>
#include <cstdlib>
namespace opsradio {
using J=nlohmann::json;
using Clock=std::chrono::steady_clock;
struct Rule{std::string action;int64_t until;};
struct Policy{int rx=0,tx=0,timeout=0;uint64_t rev=0;std::map<std::string,Rule> rules;};
inline std::shared_ptr<const Policy> current;
inline std::mutex writer,shortLock;
inline std::map<std::string,Clock::time_point> inhibit;
inline std::atomic<unsigned> cutoffs{0};
inline constexpr const char *file="/var/lib/urfd-ysf-return/operator.json";
inline bool valid(const std::string&key){return key.size()>=3&&key.size()<=8&&key.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")==std::string::npos;}
inline bool active(const Rule&r){return !r.until || r.until>std::time(nullptr);}
inline int number(const J&j,const char*k,int lo,int hi){auto &v=j.at(k);if(!v.is_number_integer()||v<lo||v>hi)throw std::invalid_argument(k);return v.get<int>();}
inline void audio(Policy&p,const J&j){p.rx=number(j,"rx",-12,12);p.tx=number(j,"tx",-12,12);p.timeout=number(j,"timeout",0,3600);if(p.timeout&&p.timeout<5)throw std::invalid_argument("timeout");}
inline bool load(){
 auto p=std::make_shared<Policy>();auto env=std::getenv("URFD_OPS");
 if(env&&std::string(env)=="1"){
  int fd=open(file,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
  if(fd<0&&errno!=ENOENT)return false;
  if(fd>=0){char data[32768];struct stat s{};bool good=fstat(fd,&s)==0&&S_ISREG(s.st_mode)&&s.st_uid==geteuid()&&!(s.st_mode&077)&&s.st_size>0&&s.st_size<(off_t)sizeof data;
   ssize_t n=good?read(fd,data,sizeof data):-1;close(fd);if(n<1||n!=s.st_size)return false;
   try{auto j=J::parse(data,data+n);audio(*p,j);p->rev=j.at("rev").get<uint64_t>();if(!j.at("rules").is_array())return false;
    for(auto &r:j.at("rules")){std::string k=r.at("call"),a=r.at("action");auto until=r.at("until").get<int64_t>();if(!valid(k)||(a!="mute"&&a!="ban")||until<0||(!until&&a=="mute"))return false;p->rules[k]={a,until};}
   }catch(...){return false;}
  }
 }
 std::atomic_store(&current,std::shared_ptr<const Policy>(p));return true;
}
inline std::shared_ptr<const Policy> policy(){static bool ready=load();return ready?std::atomic_load(&current):nullptr;}
inline bool reject(const std::string&k,bool link=false){auto p=policy();if(!p)return true;auto it=p->rules.find(k);if(it!=p->rules.end()&&active(it->second)&&(!link||it->second.action=="ban"))return true;
 if(link)return false;
 std::lock_guard<std::mutex> lock(shortLock);auto i=inhibit.find(k);return i!=inhibit.end()&&Clock::now()<i->second;
}
inline void hold(const std::string &k){std::lock_guard<std::mutex> lock(shortLock);const auto now=Clock::now();for(auto i=inhibit.begin();i!=inhibit.end();){if(i->second<=now)i=inhibit.erase(i);else ++i;}if(inhibit.size()<256)inhibit[k]=now+std::chrono::seconds(3);}
inline bool stop(const std::string&k,double age){auto p=policy();if(!p||reject(k))return true;if(p->timeout&&age>=p->timeout){hold(k);++cutoffs;return true;}return false;}
inline int gain(bool input){auto p=policy();return p?(input?p->rx:p->tx):0;}
inline J serialize(const Policy&p){auto rules=J::array();for(const auto &kv:p.rules)if(active(kv.second))rules.push_back({{"call",kv.first},{"action",kv.second.action},{"until",kv.second.until}});return {{"rules",rules},{"rx",p.rx},{"tx",p.tx},{"timeout",p.timeout},{"rev",p.rev}};}
inline bool persist(const J&j){std::string data=j.dump();char tmp[]="/var/lib/urfd-ysf-return/.op-XXXXXX";int fd=mkstemp(tmp);if(fd<0)return false;bool ok=write(fd,data.data(),data.size())==(ssize_t)data.size()&&fsync(fd)==0;if(close(fd)||!ok||rename(tmp,file)){unlink(tmp);return false;}int d=open("/var/lib/urfd-ysf-return",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(d>=0){fsync(d);close(d);}return true;}
inline J command(const J&cmd){std::lock_guard<std::mutex> lock(writer);auto before=policy();if(!before)return {{"status","error"},{"message","Check protected operator policy"}};
 auto p=std::make_shared<Policy>(*before);auto op=cmd.at("cmd");bool save=false;
 try{
 if(op=="audio_set"){if(!cmd.contains("rev")||cmd.at("rev")!=p->rev)return {{"status","error"},{"message","Settings changed. Refresh first."}};audio(*p,cmd);save=true;}
 if(op=="station_set"){
  std::string k=cmd.at("call"),a=cmd.at("action");auto minutes=number(cmd,"minutes",0,1440);if(!valid(k))throw std::invalid_argument("call");
  for(auto i=p->rules.begin();i!=p->rules.end();){if(!active(i->second))i=p->rules.erase(i);else ++i;}
  if(a=="kick")hold(k);
  else if(a=="clear"){p->rules.erase(k);save=true;}
  else if(a=="ban"||(a=="mute"&&minutes)){if(a=="mute"&&p->rules.count(k)&&p->rules.at(k).action=="ban")return {{"status","error"},{"message","Clear the existing ban first."}};p->rules[k]={a,minutes?std::time(nullptr)+minutes*60:0};save=true;}
  else throw std::invalid_argument("action");
 }
 }catch(...){return {{"status","error"},{"message","Check callsign, duration, ±12 dB or timeout (0 or 5–3600 s)."}};}
 if(save){++p->rev;if(p->rules.size()>256||!persist(serialize(*p)))return {{"status","error"},{"message","Policy full or write failed"}};std::atomic_store(&current,std::shared_ptr<const Policy>(p));}
 auto result=serialize(*p);result["status"]="ok";if(op=="audio_get"||op=="audio_set"){result.erase("rules");result["cutoffs"]=cutoffs.load();}else{for(auto key:{"rx","tx","timeout"})result.erase(key);}return result;
}
}
