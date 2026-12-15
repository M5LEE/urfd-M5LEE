#pragma once
#include <atomic>
#include <memory>
#include <string>
namespace fmpriority {
struct Policy {
    bool enabled=false;
    int ms=250;
};
inline std::shared_ptr<const Policy> current;
inline std::atomic<unsigned> queued{0},delayed{0},cancelled{0},lastMs{0};
void load();
}