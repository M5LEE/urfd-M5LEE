// SPDX-License-Identifier: GPL-3.0-or-later
#pragma once
#include <nlohmann/json.hpp>

namespace YsfJournal {
// Optional and private. File and directory operations run off the protocol thread.
void Submit(const nlohmann::json &record) noexcept;
}
