#pragma once
#include "YsfVisit.h"
#include <map>
#include <deque>
#include <ctime>
namespace yreturn {
// All access under the existing reflector client lock, including WIRES-X.
// A visit belongs to an individual connection, not to its IP, caller or room.
using Key=std::weak_ptr<CClient>;
inline std::map<Key,Visit,std::owner_less<Key>> visits;
struct Change { std::time_t when; std::string call; char from, to; bool automatic; };
inline std::deque<Change> changes;
inline std::string gateway(const std::shared_ptr<CClient>& c) {
    auto name=c->GetCallsign().GetCS().substr(0,CALLSIGN_LEN);
    name.erase(name.find_last_not_of(' ')+1);
    return name;
}
inline void note(const std::shared_ptr<CClient>& c,char to,bool automatic) {
    changes.push_front({std::time(nullptr),gateway(c),c->GetReflectorModule(),to,automatic});
    if(changes.size()>20) changes.pop_back();
}
inline void cancel(const std::shared_ptr<CClient>& c) { visits.erase(Key(c)); }
inline void start(const std::shared_ptr<CClient>& c,char module) {
    auto r=lookup(module);
    if(!r || !r->enabled) return;
    auto cs=gateway(c);
    if(r->excluded.count(cs)) return; // No registration list: all other YSF connections qualify.
    auto now=Clock::now();
    visits.insert_or_assign(Key(c),Visit{module,r,now,now,true});
    std::cout<<"YSF return: armed "<<c->GetCallsign()<<" on "<<module<<" to "<<r->to<<std::endl;
}
inline void check() {
    static auto next=Clock::now(); // YSF protocol thread only
    const auto now=Clock::now();
    if(now<next) return;
    next=now+std::chrono::milliseconds(100);
    auto clients=g_Reflector.GetClients();
    for(auto it=visits.begin();it!=visits.end();) {
        auto c=it->first.lock();
        auto &v=it->second;
        auto r=lookup(v.from);
        if(!c || !clients->IsClient(c) || c->GetReflectorModule()!=v.from || !r || r!=v.rule) {
            it=visits.erase(it); continue;
        }
        auto src=g_Reflector.GetStream(v.from), dst=g_Reflector.GetStream(r->to);
        bool busy=!src || !dst || src->IsOpen() || dst->IsOpen();
        if(!v.due(now,r->minutes,c->IsAMaster(),busy)) { ++it; continue; }
        if(c->IsAlive() && g_Reflector.IsValidModule(r->to) && g_Reflector.IsModuleOpenTo(r->to,EProtocol::ysf)
           && lookup(v.from)==r && !src->IsOpen() && !dst->IsOpen()) {
            note(c,r->to,true);
            c->SetReflectorModule(r->to);
            std::cout<<"YSF return: moved "<<c->GetCallsign()<<" from "<<v.from<<" to "<<r->to<<std::endl;
        }
        it=visits.erase(it); // no chained timers or retry against a closed destination
    }
    g_Reflector.ReleaseClients();
}
}
