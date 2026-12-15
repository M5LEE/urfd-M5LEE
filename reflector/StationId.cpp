// Private, manual station controls. No IPs go to the public notifier.
#include "StationId.h"
#include "Global.h"
#include "Client.h"
#include "Clients.h"
#include "OperatorRadio.h"
#include <arpa/inet.h>
#include <cstring>
#include <deque>
#include <set>
#include <vector>
#include <algorithm>
namespace stationid {
namespace {
using namespace std;
using J=nlohmann::json;
struct Rule {
 string kind,value,reason,family,radio,gateway,source,mode;
 int64_t until=0;
 bool active()const{return !until||until>time(nullptr);}
};
struct Policy {uint64_t rev=0;vector<Rule> rules;};
struct Seen {string call,gw,proto,ip,module,radio,result;int64_t ts=0;};
constexpr auto file="/var/lib/urfd-ysf-return/identity.json";
shared_ptr<const Policy> current;
mutex writer,history;
deque<Seen> recent;
bool enabled=false;
void require(bool v){if(!v)throw invalid_argument("invalid");}
string canonical(const string&s,bool banning=false){
 if(s.empty()||s.size()>=INET6_ADDRSTRLEN||s.find('\0')!=string::npos)return {};
 in_addr v4{};in6_addr v6{};char b[INET6_ADDRSTRLEN]{};
 if(inet_pton(AF_INET6,s.c_str(),&v6)==1){
  if(!IN6_IS_ADDR_V4MAPPED(&v6)){
   if(banning&&(IN6_IS_ADDR_UNSPECIFIED(&v6)||IN6_IS_ADDR_LOOPBACK(&v6)||IN6_IS_ADDR_LINKLOCAL(&v6)||IN6_IS_ADDR_MULTICAST(&v6)))return {};
   return inet_ntop(AF_INET6,&v6,b,sizeof b)?b:"";
  }
  memcpy(&v4,&v6.s6_addr[12],4);
 }else if(inet_pton(AF_INET,s.c_str(),&v4)!=1)return {};
 const auto n=ntohl(v4.s_addr);if(banning&&(!(n>>24)||(n>>24)==127||(n>>24)>=224||(n>>16)==0xa9fe))return {};
 return inet_ntop(AF_INET,&v4,b,sizeof b)?b:"";
}
// recvfrom populates sockaddr but not the constructor's IsSet bit. Never use cached text.
string address(const CIp&ip){
 char b[INET6_ADDRSTRLEN]{};auto s=ip.GetCPointer();
 if(s->sa_family==AF_INET&&inet_ntop(AF_INET,&reinterpret_cast<const sockaddr_in*>(s)->sin_addr,b,sizeof b))return canonical(b);
 if(s->sa_family==AF_INET6&&inet_ntop(AF_INET6,&reinterpret_cast<const sockaddr_in6*>(s)->sin6_addr,b,sizeof b))return canonical(b);
 return {};
}
string shown(const string&s,bool full){if(full||s.empty())return s;return s.find(':')==string::npos?"*.*.*."+s.substr(s.rfind('.')+1):"IPv6 · ****";}
bool direct(const CClient&c){return !c.IsPeer()&&!c.IsLink()&&c.GetProtocol()!=EProtocol::usrp;}
bool validRadio(const string&k,const string&r){
 if(k=="ysf")return r.size()==5&&r.find_first_not_of("0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ")==string::npos&&r!="G0gBJ"&&r!="00000";
 return k=="dmr"&&r.size()&&r.size()<=8&&r[0]!='0'&&r.find_first_not_of("0123456789")==string::npos&&stoul(r)<16777215;
}
J encode(const Rule&r){
 J j={{"kind",r.kind},{"value",r.value},{"until",r.until},{"reason",r.reason}};
 if(r.kind=="pin")j.update({{"family",r.family},{"radio",r.radio},{"gateway",r.gateway},{"source",r.source},{"mode",r.mode}});
 return j;
}
Rule parse(const J&j){
 Rule r;r.kind=j.at("kind");r.value=j.at("value");r.reason=j.at("reason");
 require(j.at("until").is_number_integer());r.until=j.at("until").get<int64_t>();require(r.until>=0);
 static const set<string> reasons={"Abuse","Interference","Impersonation","Loop","Operator request","Other"};require(reasons.count(r.reason));
 if(r.kind=="ip")r.value=canonical(r.value,true);
 else if(r.kind=="pin"){
  r.family=j.at("family");r.radio=j.at("radio");r.mode=j.at("mode");r.gateway=j.value("gateway","");r.source=j.value("source","");
  require(opsradio::valid(r.value)&&validRadio(r.family,r.radio)&&(r.gateway.empty()||opsradio::valid(r.gateway)));
  if(!r.source.empty()){r.source=canonical(r.source,true);require(!r.source.empty());}
  require(r.mode=="strict"||r.mode=="watch");
 }else require(validRadio(r.kind,r.value));
 require(!r.value.empty());return r;
}
void publish(const Policy&p){atomic_store(&current,make_shared<const Policy>(p));}
void readPolicy(){
 int fd=open(file,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
 if(fd<0){if(errno==ENOENT)publish(Policy{});return;}
 struct stat st{};char data[49152];bool safe=!fstat(fd,&st)&&S_ISREG(st.st_mode)&&st.st_nlink==1&&st.st_uid==geteuid()&&!(st.st_mode&077)&&st.st_size>0&&st.st_size<(off_t)sizeof data;
 ssize_t n=safe?read(fd,data,sizeof data):-1;close(fd);if(n<1||n!=st.st_size)return;
 try{auto j=J::parse(data,data+n);Policy p;require(j.at("rev").is_number_unsigned());p.rev=j.at("rev");require(j.at("rules").is_array()&&j.at("rules").size()<=128);for(auto &e:j.at("rules")){auto r=parse(e);if(r.active())p.rules.push_back(r);}publish(p);}catch(...){}
}
bool persist(const Policy&p){
 J v=J::array();for(auto&r:p.rules)v.push_back(encode(r));string raw=J{{"rev",p.rev},{"rules",v}}.dump();if(raw.size()>=49152)return false;
 char tmp[]="/var/lib/urfd-ysf-return/.identity-XXXXXX";int fd=mkstemp(tmp);if(fd<0)return false;
 bool ok=write(fd,raw.data(),raw.size())==(ssize_t)raw.size()&&!fsync(fd);if(close(fd)||!ok||rename(tmp,file)){unlink(tmp);return false;}
 int d=open("/var/lib/urfd-ysf-return",O_RDONLY|O_DIRECTORY|O_CLOEXEC);if(d>=0){fsync(d);close(d);}return true;
}
J error(const char*m){return {{"status","error"},{"message",m}};}
J report(const Policy&p,bool full){
 J rules=J::array(),links=J::array(),rows=J::array();
 for(auto&r:p.rules)if(r.active()&&(full||(r.kind=="ysf"||r.kind=="dmr")))rules.push_back(encode(r));
 vector<shared_ptr<CClient>> clients;
 auto xs=g_Reflector.GetClients();try{for(auto &x:*xs){if(clients.size()>=128)break;clients.push_back(x);}}catch(...){g_Reflector.ReleaseClients();throw;}g_Reflector.ReleaseClients();
 for(auto &c:clients){auto ip=address(c->GetIp());links.push_back({{"gateway",c->GetCallsign().GetBase()},{"proto",c->GetProtocolName()},{"ip",shown(ip,full)},{"direct",direct(*c)},{"blockable",full&&direct(*c)&&!canonical(ip,true).empty()}});}
 deque<Seen> copy;{lock_guard<mutex>lock(history);copy=recent;}
 for(auto&r:copy)if(r.ts>time(nullptr)-86400)rows.push_back({{"call",r.call},{"gateway",r.gw},{"proto",r.proto},{"module",r.module},{"ip",shown(r.ip,full)},{"radio",r.radio},{"ts",r.ts},{"result",r.result}});
 return {{"status","ok"},{"full",full},{"rev",p.rev},{"rules",rules},{"links",links},{"recent",rows}};
}
// A DN/VD header can carry a five-character claim, never an authenticated serial.
// Preserve it across late-entry retries of the SAME keyed transmission only.
struct Mark {string call,id;chrono::steady_clock::time_point stamp;};
thread_local map<string,Mark> marks;
string endpoint(const CIp&ip){return address(ip)+"/"+to_string(ip.GetPort());}
string claimed(const CIp&ip,const string&call){
 auto it=marks.find(endpoint(ip));if(it==marks.end()||it->second.call!=call||chrono::steady_clock::now()-it->second.stamp>chrono::seconds(2))return {};
 return it->second.id;
}
string family(const CClient&c){switch(c.GetProtocol()){
 case EProtocol::dmrmmdvm:case EProtocol::dmrplus:case EProtocol::openbridge:case EProtocol::mmdvmclient:return "dmr";
 case EProtocol::ysf:return "ysf";
 default:return "";}}
bool blocked(const Policy&p,const string&ip){for(const auto&r:p.rules)if(r.kind=="ip"&&r.value==ip&&r.active())return true;return false;}
} // anonymous
void init(){const char*v=getenv("URFD_OPS");enabled=v&&string(v)=="1";if(enabled)readPolicy();}
bool link(const CIp&ip){auto p=atomic_load(&current);return !p||p->rules.empty()||!blocked(*p,address(ip));}
void ysfHeader(const CIp&ip,const string&call,const string&id){
 if(!enabled)return;
 const auto now=chrono::steady_clock::now();auto key=endpoint(ip);marks.erase(key);
 if(!validRadio("ysf",id))return;
 if(marks.size()>=512){for(auto it=marks.begin();it!=marks.end();)if(now-it->second.stamp>chrono::seconds(2))it=marks.erase(it);else ++it;}
 if(marks.size()<512)marks[key]={call,id,now};
}
void ysfFrame(const CIp&ip,bool ended){
 if(!enabled||marks.empty())return;
 auto it=marks.find(endpoint(ip));if(it==marks.end())return;
 auto now=chrono::steady_clock::now();if(ended||now-it->second.stamp>chrono::seconds(2))marks.erase(it);else it->second.stamp=now;
}
// Evaluate manual bindings before any YSF room change. Multiple approved radios
// may share a call. A watch rule never relaxes a strict binding.
bool admit(const shared_ptr<CClient>&c,const string&call,unsigned id,char module){
 auto p=atomic_load(&current);if(!p||!c)return true;
 Seen row{call,c->GetCallsign().GetBase(),c->GetProtocolName(),address(c->GetIp()),string(1,module),"","Observed",time(nullptr)};
 bool deny=direct(*c)&&blocked(*p,row.ip);
 string k=family(*c);
 if(k=="ysf")row.radio=claimed(c->GetIp(),call);
 if(k=="dmr"&&id&&id<16777215)row.radio=to_string(id);
 bool strict=false,pinned=false,strictOK=false,watchedOK=false;
 for(auto&r:p->rules){
  if(!r.active())continue;
  if(r.kind==k&&r.value==row.radio)deny=true;
  if(r.kind!="pin"||r.family!=k||r.value!=call)continue;
  pinned=true;bool matches=r.radio==row.radio&&(r.gateway.empty()||r.gateway==row.gw)&&(r.source.empty()||r.source==row.ip);
  if(r.mode=="strict"){strict=true;strictOK|=matches;}else watchedOK|=matches;
 }
 if(deny)row.result="Denied";
 else if(strict&&!strictOK){deny=true;row.result="Identity mismatch · denied";}
 else if(pinned)row.result=(strictOK||watchedOK)?"Matches binding":"Identity mismatch · review";
 lock_guard<mutex> lock(history);
 if(!deny&&!pinned&&!row.radio.empty()){
  for(const auto&z:recent){
   if(z.ts+3600<row.ts||z.proto!=row.proto||z.radio.empty())continue;
   if(row.radio==z.radio&&z.call!=call){row.result="ID shared · review";break;}
   if(row.radio!=z.radio&&z.call==call)row.result="ID changed · review";
  }
 }
 for(auto it=recent.begin();it!=recent.end();++it)if(it->call==row.call&&it->gw==row.gw&&it->proto==row.proto&&it->ip==row.ip&&it->radio==row.radio&&it->module==row.module&&it->result==row.result){recent.erase(it);break;}
 recent.push_front(row);if(recent.size()>80)recent.pop_back();return !deny;
}
J admin(const J&args,bool full){
 lock_guard<mutex>l(writer);auto p=atomic_load(&current);if(!p)return error("Station identity policy unavailable. Check the private store.");
 if(args.at("cmd")=="identity_get")return report(*p,full);
 try{
  const string kind=args.at("kind"),op=args.at("op");if(!full&&kind!="ysf"&&kind!="dmr")return error("Owner only.");
  if(args.at("rev")!=p->rev)return error("Rules changed. Refresh first.");
  require(op=="add"||op=="remove");require(args.at("confirm")== (kind=="ip"?string("shared"):kind=="pin"?args.at("mode").get<string>():kind));
  int minutes=opsradio::number(args,"minutes",0,43200);auto j=args;j["until"]=minutes?int64_t(time(nullptr))+60LL*minutes:0;
  auto r=parse(j);Policy next;next.rev=p->rev+1;bool found=false;
  for(auto&old:p->rules)if(old.active()){
   if(old.kind==r.kind&&old.value==r.value&&old.radio==r.radio&&old.family==r.family&&old.gateway==r.gateway&&old.source==r.source&&old.mode==r.mode)found=true;else next.rules.push_back(old);
  }
  if(found!=(op=="remove"))return error("Rule already present or expired. Refresh first.");
  if(!found)next.rules.push_back(r);if(next.rules.size()>128||!persist(next))return error("Rule store full or unavailable.");publish(next);
  return {{"status","ok"},{"rev",next.rev},{"message","Saved. Applies to new transmissions."}};
 }catch(...){return error("Check the exact identifier, duration and confirmation.");}
}
} // stationid