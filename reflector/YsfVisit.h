#pragma once
#include "YsfReturn.h"
#include <chrono>
namespace yreturn {
using Clock=std::chrono::steady_clock;
struct Visit {
    char from;
    std::shared_ptr<const Rule> rule;
    Clock::time_point idle;
    Clock::time_point quiet=idle;
    bool sending=false;
    bool due(Clock::time_point now,int minutes,bool tx,bool busy) {
        if(tx || sending) idle=now;
        sending=tx;
        if(tx || busy) quiet=now;
        return !tx && !busy && now-idle>=std::chrono::minutes(minutes) && now-quiet>=std::chrono::seconds(2);
    }
};
}
