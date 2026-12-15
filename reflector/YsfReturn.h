#pragma once
#include <array>
#include <atomic>
#include <memory>
#include <set>
#include <string>

namespace yreturn {
struct Rule {
    bool enabled = false;
    char to = ' ';
    int minutes = 10;
    std::set<std::string> excluded;
};
using Table = std::array<std::shared_ptr<const Rule>,26>;
inline std::shared_ptr<const Table> current;
inline std::shared_ptr<const Rule> lookup(char module) {
    auto p = std::atomic_load(&current);
    return p && module >= 'A' && module <= 'Z' ? (*p)[module-'A'] : nullptr;
}
void load();
}