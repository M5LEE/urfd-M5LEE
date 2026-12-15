// In-process, per-source protection. No disk or blocking RPC on voice threads.
#include "Protection.h"
#include <mutex>
#include <deque>
#include <set>
#include <algorithm>
#include <chrono>
#include <cstdlib>
#include <ctime>
#include <atomic>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <cmath>
#include <sys/socket.h>
#include <sys/un.h>
#include <cstring>
namespace protection {
namespace {
using namespace std;
using Ms=int64_t;
#ifdef GUARD_TEST
Ms fake=100000;
Ms now(){return fake;}
#else
Ms now(){return chrono::duration_cast<chrono::milliseconds>(chrono::steady_clock::now().time_since_epoch()).count();}
#endif
constexpr char store[]="/var/lib/urfd-ysf-return/protection.json";
struct Config {
 string mode="monitor";
 bool loops=true,quarantine=true;
 int loopWindow=15,loopCount=2,loopHold=60;
 set<string> bridges,exempt,denyTx,denyRx,denyLink;
 bool rapid=true,shorts=true,timeout=true,escalate=true;
 int maxTx=180,timeoutHold=60,forgetHours=24,second=300,third=1800,fourth=7200;
 int rapidCount=5,rapidWindow=10,rapidHold=300,shortCount=6,shortWindow=60,shortMs=1000,shortHold=300;
 NLOHMANN_DEFINE_TYPE_INTRUSIVE(Config,mode,loops,quarantine,loopWindow,loopCount,loopHold,bridges,exempt,denyTx,denyRx,denyLink,rapid,shorts,timeout,escalate,maxTx,timeoutHold,forgetHours,second,third,fourth,rapidCount,rapidWindow,rapidHold,shortCount,shortWindow,shortMs,shortHold)
};
void check(bool ok){if(!ok)throw invalid_argument("guard");}
Config validated(const J&j){
 Config c=j.get<Config>();check(J(c)==j);
 check(c.mode=="off"||c.mode=="monitor"||c.mode=="enforce");
 auto n=[&](const char*k,int l,int h){auto &x=j.at(k);check(x.is_number_integer()&&x>=l&&x<=h);};
 n("loopWindow",3,60);n("loopCount",2,6);n("loopHold",1,3600);
 auto token=[](const string&v){return !v.empty()&&v.size()<=32&&v!="UNKNOWN"&&v.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-")==string::npos;};
 auto path=[](const string&v){auto a=v.find(':'),b=v.rfind(':');check(v.size()>=5&&v.size()<=48&&a!=string::npos&&a>0&&b>a+1&&b+2==v.size()&&v.find(':',a+1)==b&&v.back()>='A'&&v.back()<='Z'&&v.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-_:")==string::npos&&v.find("UNKNOWN")==string::npos);}
 ;for(auto q:{&c.bridges,&c.denyTx,&c.denyLink,&c.denyRx,&c.exempt})check(q->size()<=32);
 for(auto&v:c.bridges)path(v);
 for(auto&v:c.denyLink)check(token(v));
 for(auto&v:c.denyRx){path(v);check(v.rfind("YSF:",0)==0);}
 for(auto q:{&c.exempt,&c.denyTx})for(auto&v:*q){auto a=v.find(':');check(a!=string::npos);string k=v.substr(0,a),x=v.substr(a+1);
  if(k=="PATH")path(x);
  else if(k=="ROOM")check(x.size()==1&&x[0]>='A'&&x[0]<='Z');
  else if(k=="ID")check(x.size()>=1&&x.size()<=8&&x[0]!='0'&&x.find_first_not_of("0123456789")==string::npos&&stoul(x)<=16777215);
  else check((k=="GW"||k=="CALL"||k=="PEER"||k=="MODE")&&token(x));
 }
 n("maxTx",5,3600);n("timeoutHold",1,86400);n("forgetHours",1,168);n("second",1,86400);n("third",1,86400);n("fourth",1,86400);check(c.second<=c.third&&c.third<=c.fourth);
 n("rapidCount",2,50);n("rapidWindow",2,120);n("rapidHold",1,86400);n("shortMs",100,3000);n("shortCount",2,50);n("shortWindow",2,300);n("shortHold",1,86400);
 return c;
}
// Retain only 64-bit hashes of short runs, never voice bytes. Overlapping
// shingles allow a late start; require distinct runs so silence cannot match.
struct Print {
 uint64_t rolling=0,last=0;int changes=0;std::set<uint64_t> parts;
 void push(uint64_t h){
  if(!h){changes=0;rolling=last=0;return;}
  if(h==last)return;
  last=h;rolling=(rolling<<8)^(h&255);if(++changes>=8&&parts.size()<128)parts.insert(rolling);
 }
 bool matches(const Print& x) const {
  if(parts.size()<8||x.parts.size()<8)return false;
  unsigned agree=0;for(auto h:parts)if(x.parts.count(h)&&++agree>=8)return true;return false;
 }
};
struct Tx {
 uint16_t sid=0;string call,path,source,who,proto,gw;uint32_t dmr=0;
 std::array<Print,4> fp;
 Ms begin=0,last=0;int frames=0;bool skip=false,trusted=false,peer=false,tripped=false,timed=false;
};
struct Lock {uint64_t id;string path,call,reason;Ms expiry;int strike;bool preview;};
struct Counter {deque<Ms> rapid,shorts;Ms seen=0;};
struct Link {weak_ptr<void> ptr;uint64_t id;};
vector<Link> clients;
uint64_t serial=0,revision=0;
Config cfg;
mutex mu,writer;
atomic<bool> enabled{false};bool healthy=true;
map<char,Tx> air;
map<string,Lock> holds;
map<string,Counter> windows;
struct Prior {string source,call,path;Ms at,duration;std::array<Print,4> fp;};
map<char,deque<Prior>> prior;
struct Repeat{string origin;int n=0;Ms at=0;};
map<string,Repeat> returns;
map<string,Ms> routes;
void trimHistory(Ms m){
 for(auto &room:prior){auto &v=room.second;while(!v.empty()&&m-v.front().at>cfg.loopWindow*1000LL)v.pop_front();}
 for(auto it=returns.begin();it!=returns.end();)if(m-it->second.at>cfg.loopWindow*1000LL)it=returns.erase(it);else ++it;
 for(auto it=routes.begin();it!=routes.end();)if(m-it->second>3600000)it=routes.erase(it);else ++it;
}
map<string,pair<int,Ms>> offences;
deque<J> events;
uint64_t observed=0,triggered=0;
string norm(string s){if(s=="Terminal/AP")return "G3";if(s.empty()||s.size()>32)return "UNKNOWN";for(auto&x:s){if(x>='a'&&x<='z')x-=32;if(!((x>='A'&&x<='Z')||(x>='0'&&x<='9')||x=='-'||x=='_'||x=='.'))return "UNKNOWN";}return s;}
bool applies(const set<string>&rules,const Tx&t){
 if(rules.empty())return false;
 bool dmr=t.proto=="DMR"||t.proto=="MMDVM"||t.proto=="MMDVMCLIENT"||t.proto=="DMRPLUS"||t.proto=="OPENBRIDGE";
 return rules.count("CALL:"+t.call)||rules.count("GW:"+t.gw)||rules.count("PATH:"+t.path)||rules.count("MODE:"+t.proto)||rules.count(string("ROOM:")+t.path.back())||(t.peer&&rules.count("PEER:"+t.gw))||(dmr&&t.dmr&&rules.count("ID:"+to_string(t.dmr)));
}
bool station(const Tx&t){return !t.peer&&t.call!=t.gw&&t.call.size()>=3&&t.call.size()<=8&&t.call!="N0CALL"&&t.call!="NOCALL"&&t.call!="UNKNOWN"&&t.call.find_first_of("0123456789")!=string::npos&&t.call.find_first_of("ABCDEFGHIJKLMNOPQRSTUVWXYZ")!=string::npos&&t.proto!="USRP";}
uint64_t session(const shared_ptr<void>&p){
 clients.erase(remove_if(clients.begin(),clients.end(),[](auto &x){return x.ptr.expired();}),clients.end());
 for(auto &x:clients)if(x.ptr.lock()==p)return x.id;
 if(clients.size()>=1024)return 0;
 clients.push_back({p,++serial});return serial;
}
void expire(Ms m){for(auto it=holds.begin();it!=holds.end();)if(it->second.expiry<=m)it=holds.erase(it);else ++it;}
// Private one-way receipt. Never wait on disk, broker or remote delivery.
uint64_t missed=0;
void receipt(const J& v){
#ifndef GUARD_TEST
 auto reason=v.at("reason").get<string>();
 string bytes=J{{"reason",reason},{"path",v.at("path")},{"call",v.at("call")},{"seconds",v.at("seconds")},{"result",v.at("advisory")==true?"advisory":v.at("preview")==true?"simulation":"enforced"}}.dump();
 int fd=socket(AF_UNIX,SOCK_DGRAM|SOCK_CLOEXEC|SOCK_NONBLOCK,0);
 if(fd<0){++missed;return;}
 sockaddr_un a{};a.sun_family=AF_UNIX;strcpy(a.sun_path,"/run/urfd-ops/reports");
 if(sendto(fd,bytes.data(),bytes.size(),MSG_DONTWAIT|MSG_NOSIGNAL,(sockaddr*)&a,sizeof a)!=(ssize_t)bytes.size())++missed;
 close(fd);
#else
 (void)v;
#endif
}
void trip(Tx&t,const string&reason,int seconds,const string&proof,bool route=false,bool advisory=false){
 auto at=now();auto key=route?t.source:t.who;
 if(holds.count(key)&&reason!="TX rule")return;
 if(advisory&&!events.empty()&&events.front()["reason"]==reason&&events.front()["path"]==t.path&&events.front()["time"]==time(nullptr))return;
 bool manual=reason=="TX rule";
 if(manual)advisory=false;
 bool preview=cfg.mode!="enforce"||advisory||(!manual&&holds.size()>=256);
 auto id=++serial;int strikes=1;
 if(!manual&&!advisory&&cfg.escalate){
  if(offences.size()>=2048)for(auto i=offences.begin();i!=offences.end();){if(i->second.second<=at)i=offences.erase(i);else ++i;}
  if(offences.size()<2048||offences.count(key)){
   auto &r=offences[key];if(r.second>at)strikes=min(999,r.first+1);
   r={strikes,at+cfg.forgetHours*3600000LL};
   seconds=max(seconds,strikes==1?0:strikes==2?cfg.second:strikes==3?cfg.third:cfg.fourth);
  }
 }
 if(!manual&&!advisory&&holds.size()<256)holds[key]={id,t.path,route?"":t.call,reason,at+seconds*1000LL,strikes,preview};
 ++triggered;events.push_front({{"id",id},{"time",time(nullptr)},{"call",t.call},{"path",t.path},{"reason",reason},{"proof",proof},{"preview",preview},{"advisory",advisory},{"seconds",seconds},{"strike",strikes}});
 receipt(events.front());
 if(events.size()>100)events.pop_back();
 if(!preview)t.tripped=true;
}
bool hit(deque<Ms>&v,Ms m,int count,int width){while(!v.empty()&&v.front()<=m-width*1000LL)v.pop_front();v.push_back(m);return int(v.size())>=count;}
bool detect(Tx&t,Ms m){
 auto &clips=prior[t.path.back()];const Ms duration=t.last-t.begin;
 const Prior* match=nullptr;const Prior* timing=nullptr;string codec;
 for(const auto &x:clips){
  // Ignore replays from the original source, even if another route echoed it.
  bool same=false;
  for(int n=0;n<4;++n)if(x.fp[n].matches(t.fp[n])){same=true;codec=array<string,4>{"PCM","AMBE+2","AMBE","IMBE"}[n];break;}
  if(same){if(x.source!=t.source)match=&x;break;}
  if(x.source!=t.source&&t.call==x.call&&duration>=600&&abs(duration-x.duration)<=100&&t.begin-x.at<1800)timing=&x;
 }
 auto count=[&](const Prior*x,const string&kind){
  if(returns.size()>=1024)return 0;
  auto&r=returns[t.source+kind];if(r.origin!=x->source||m-r.at>cfg.loopWindow*1000LL)r.n=0;
  r.origin=x->source;r.at=m;return ++r.n;
 };
 if(match){
  int n=count(match,"/audio");bool marked=cfg.bridges.count(t.path);
  if(n==cfg.loopCount){
   trip(t,"Audio loop",cfg.loopHold,to_string(n)+" matching "+codec+" returns from "+match->path,true,!marked||!cfg.quarantine);
   returns.erase(t.source+"/audio");
  }
  // Never teach the detector that a returning route originated this over.
  return true;
 }
 if(timing&&count(timing,"/timing")==3)trip(t,"Possible loop",0,"Matching caller and duration only; inspect route",true,true);
 clips.push_back({t.source,t.call,t.path,m,duration,std::move(t.fp)});if(clips.size()>16)clips.pop_front();
 return false;
}
void completed(Tx&t){
 if(!t.frames||t.tripped)return;
 ++observed;trimHistory(now());if(routes.size()<128)routes[t.path]=now();
 if(t.skip)return;
 if(cfg.loops&&detect(t,now()))return;
 if(!t.trusted||holds.count(t.who)||holds.count(t.source))return;
 auto m=now();if(windows.size()>=2048){for(auto i=windows.begin();i!=windows.end();)if(m-i->second.seen>300000)i=windows.erase(i);else ++i;}
 if(windows.size()>=2048&&!windows.count(t.who))return;
 auto &w=windows[t.who];w.seen=m;
 if(cfg.rapid&&hit(w.rapid,t.begin,cfg.rapidCount,cfg.rapidWindow))trip(t,"Rapid PTT",cfg.rapidHold,to_string(cfg.rapidCount)+" voice calls / "+to_string(cfg.rapidWindow)+" s");
 else if(cfg.shorts&&max<Ms>(t.last-t.begin,t.frames*20LL)<cfg.shortMs&&hit(w.shorts,t.begin,cfg.shortCount,cfg.shortWindow))trip(t,"Kerchunk",cfg.shortHold,to_string(cfg.shortCount)+" short calls / "+to_string(cfg.shortWindow)+" s");
 if(holds.count(t.who))windows.erase(t.who);
}
bool persist(const J&j){string bytes=j.dump();if(bytes.size()>7500)return false;
 char tmp[]="/var/lib/urfd-ysf-return/.guard-XXXXXX";int fd=mkstemp(tmp);if(fd==-1)return false;
 bool ok=write(fd,bytes.data(),bytes.size())==(ssize_t)bytes.size()&&fsync(fd)==0;
 if(close(fd)||!ok||rename(tmp,store)){unlink(tmp);return false;}
 int d=open("/var/lib/urfd-ysf-return",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(d>=0){fsync(d);close(d);}return true;
}
J err(const string&s){return {{"status","error"},{"message",s}};}
}
bool rx(char m,const std::string&proto,const std::string&gw){
 if(!enabled||proto!="YSF")return true;std::lock_guard<std::mutex> l(mu);
 return cfg.mode!="enforce"||cfg.denyRx.empty()||!cfg.denyRx.count("YSF:"+norm(gw)+":"+m);
}
bool link(const std::string&gw,const std::string&){
 if(!enabled)return true;std::lock_guard<std::mutex> l(mu);return cfg.mode!="enforce"||!cfg.denyLink.count(norm(gw));
}
void init(){
 const char* e=getenv("URFD_OPS");if(!e||string(e)!="1")return;
 serial=uint64_t(time(nullptr))*1000000ULL;
 int fd=open(store,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
 if(fd>=0){char data[8192];struct stat st{};bool ok=fstat(fd,&st)==0&&S_ISREG(st.st_mode)&&st.st_uid==geteuid()&&!(st.st_mode&077)&&st.st_size>0&&st.st_size<8192;
 auto n=ok?read(fd,data,sizeof data):-1;close(fd);
 try{check(n>0&&n==st.st_size);auto j=J::parse(data,data+n);cfg=validated(j.at("config"));revision=j.at("rev").get<uint64_t>();}catch(...){healthy=false;}}
 else if(errno!=ENOENT)healthy=false;
 if(!healthy)cfg.mode="off";
 enabled=cfg.mode!="off";
}
bool start(char mod,uint16_t sid,const std::string&cs,uint32_t id,const std::string&proto,const std::string&gateway,std::shared_ptr<void>p,bool peer){
 if(!enabled)return true;
 std::lock_guard<std::mutex> l(mu);if(!enabled)return true;
 Tx t;t.call=norm(cs);t.gw=norm(gateway);t.proto=norm(proto);t.path=t.proto+":"+t.gw+":"+mod;t.peer=peer;t.dmr=id;t.sid=sid;t.begin=t.last=now();expire(t.begin);
 t.skip=applies(cfg.exempt,t);
 auto cid=session(p);if(!cid)return cfg.mode!="enforce"||!applies(cfg.denyTx,t);t.source=t.path+"#"+to_string(cid);t.who=t.source+"/"+t.call;t.trusted=station(t)&&!cfg.bridges.count(t.path);
 if(applies(cfg.denyTx,t)){
  trip(t,"TX rule",0,"Manual transmit filter",false,true);
  if(cfg.mode=="enforce")return false;
 }
 if(!t.skip)for(const auto&key:{t.source,t.who}){auto it=holds.find(key);if(it!=holds.end()&&!it->second.preview)return false;}
 air[mod]=std::move(t);return true;
}
void voice(char m,uint16_t sid){if(!enabled)return;std::lock_guard<std::mutex> l(mu);auto i=air.find(m);if(i!=air.end()&&i->second.sid==sid){++i->second.frames;i->second.last=now();}}
void sample(char m,uint16_t sid,const int16_t*pcm,const uint8_t*dmr,const uint8_t*star,const uint8_t*p25){
 if(!enabled)return;
 std::lock_guard<std::mutex> l(mu);auto i=air.find(m);if(!cfg.loops||i==air.end()||i->second.sid!=sid)return;
 auto &fp=i->second.fp;
 if(pcm&&fp[0].parts.size()<128){
  // Relative energy across 8 subframes; invariant to a constant gain.
  int a[8]={},total=0;for(int j=0;j<160;++j){int level=abs(int(pcm[j]));a[j/20]+=level;total+=level;}
  unsigned code=0;for(int k:a)code=(code<<1)|(8*k>total);
  fp[0].push(total>160*55&&code?code:0);
 }
 auto digest=[](const uint8_t*p,int len){uint64_t h=1469598103934665603ULL;bool sound=false;for(int j=0;j<len;j++){h=(h^p[j])*1099511628211ULL;sound|=p[j]!=0;}return sound?h^(h>>32):0;};
 if(dmr)fp[1].push(digest(dmr,9));if(star)fp[2].push(digest(star,9));if(p25)fp[3].push(digest(p25,11));
}
void end(char m,uint16_t sid){if(!enabled)return;std::lock_guard<std::mutex> l(mu);auto i=air.find(m);if(i!=air.end()&&i->second.sid==sid){expire(now());completed(i->second);air.erase(i);}}
bool cutoff(char m,uint16_t sid){if(!enabled)return false;std::lock_guard<std::mutex> l(mu);auto i=air.find(m);if(i==air.end()||i->second.sid!=sid)return false;
 auto &t=i->second;
 if(!t.skip&&!t.timed&&cfg.timeout&&t.frames&&now()-t.begin>=cfg.maxTx*1000LL){
  t.timed=true;expire(now());trip(t,"Stuck TX",cfg.timeoutHold,to_string(cfg.maxTx)+" s continuous",false,!t.trusted);
 }
 return t.tripped;}
J command(const J&args){
 try{
 std::lock_guard<std::mutex>w(writer);std::unique_lock<std::mutex>l(mu);auto m=now();expire(m);
 if(!healthy)return err("Invalid protection policy. Protection is off; check file and permissions.");
 auto cmd=args.at("cmd");
 if(cmd=="guard_get"){
 trimHistory(m);J paths=J::array();for(const auto&r:routes)paths.push_back(r.first);
 J locks=J::array(),history=J::array();for(auto&it:holds){auto&v=it.second;if(locks.size()<32)locks.push_back({{"id",v.id},{"call",v.call},{"path",v.path},{"reason",v.reason},{"seconds",(v.expiry-m+999)/1000},{"preview",v.preview},{"strike",v.strike}});}
 for(auto&v:events)if(history.size()<24)history.push_back(v);
 return {{"status","ok"},{"config",cfg},{"rev",revision},{"paths",paths},{"locks",locks},{"active",holds.size()},{"events",history},{"observed",observed},{"triggered",triggered},{"missed",missed}};}
 if(!args.at("rev").is_number_integer()||args.at("rev")!=revision)return err("Protection changed. Refresh before saving.");
 if(cmd=="guard_save"){
 auto c=validated(args.at("config"));check(args.at("confirm")==c.mode);auto next=revision+1;
 l.unlock();if(!persist({{"config",c},{"rev",next}}))return err("Could not save protection policy.");l.lock();
 if(c.mode!=cfg.mode){holds.clear();offences.clear();}air.clear();windows.clear();prior.clear();returns.clear();cfg=std::move(c);revision=next;enabled=cfg.mode!="off";
 return {{"status","ok"},{"rev",revision},{"message","Protection settings applied."}};}
 if(cmd=="guard_action"){
  for(auto i=holds.begin();i!=holds.end();++i){auto &v=i->second;if(!args.at("lock").is_number_integer()||args.at("lock")!=v.id)continue;
   if(args.at("action")=="release"){windows.erase(i->first);holds.erase(i);}
   else if(args.at("action")=="extend"){check(args.at("seconds").is_number_integer()&&args.at("seconds")>=1&&args.at("seconds")<=86400);v.expiry=min<Ms>(m+86400000,v.expiry+args.at("seconds").get<int>()*1000LL);}
   else return err("Invalid lock action.");
   return {{"status","ok"},{"message","Restriction updated."}};
  }
  return err("Lock expired or already released.");
 }
 return err("Unknown protection command");
 }catch(...){return err("Check protection settings and confirmation.");}
}
}