#pragma once
#include "YsfVisits.h"
#include <vector>
namespace yreturn {
// Snapshot existing state only. Do not call due(), refresh polls or touch activity timestamps here.
static Json status() {
    struct Row {std::string call; char module,to; bool tx; const char* mode; int left;};
    std::vector<Row> links;
    std::deque<Change> history;
    auto table=std::atomic_load(&current);
    if(!table) return {{"status","error"},{"message","Auto-return unavailable"}};
    {
        auto clients=g_Reflector.GetClients();
        struct Unlock { ~Unlock() { g_Reflector.ReleaseClients(); } } unlock;
        auto now=Clock::now();
        const auto &all=clients->OfProtocol(EProtocol::ysf);
        links.reserve(all.size());
        for(const auto &c:all) {
            char m=c->GetReflectorModule();
            Row x{gateway(c),m,' ',c->IsAMaster(),"off",-1};
            auto rule=m>='A' && m<='Z'?(*table)[m-'A']:nullptr;
            if(!rule) x.mode="unlinked";
            else if(rule->excluded.count(x.call)) x.mode="excluded";
            else if(rule->enabled) {
                x.to=rule->to; x.mode="ready";
                auto it=visits.find(Key(c));
                if(it!=visits.end() && it->second.rule==rule && it->second.from==m) {
                    const auto &visit=it->second;
                    if(x.tx || visit.sending) x.mode="transmitting";
                    else {
                        const auto elapsed=std::chrono::duration_cast<std::chrono::seconds>(now-visit.idle).count();
                        x.left=std::max(0,rule->minutes*60-static_cast<int>(elapsed));
                        x.mode=x.left?"counting":"waiting";
                    }
                }
            }
            links.emplace_back(std::move(x));
        }
        history=changes;
    }
    Json rows=Json::array(), recent=Json::array();
    auto letter=[](char m){return m>='A' && m<='Z'?std::string(1,m):std::string();};
    for(const auto &x:links) rows.push_back({{"call",x.call},{"module",letter(x.module)},{"to",letter(x.to)},
        {"tx",x.tx},{"state",x.mode},{"left",x.left}});
    for(const auto &e:history) recent.push_back({{"time",e.when},{"call",e.call},{"from",letter(e.from)},
        {"to",letter(e.to)},{"kind",e.automatic?"returned":"selected"}});
    return {{"status","ok"},{"links",std::move(rows)},{"recent",std::move(recent)}};
}
}
