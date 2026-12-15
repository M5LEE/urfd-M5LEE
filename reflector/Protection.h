#pragma once
#include <nlohmann/json.hpp>
#include <memory>
#include <string>
#include <cstdint>
namespace protection {
using J=nlohmann::json;
void init();
J command(const J&);
bool start(char,uint16_t,const std::string&,uint32_t,const std::string&,const std::string&,std::shared_ptr<void>,bool);
void voice(char,uint16_t);
void sample(char,uint16_t,const int16_t*,const uint8_t*,const uint8_t*,const uint8_t*);
void end(char,uint16_t);
bool cutoff(char,uint16_t);
bool rx(char,const std::string&,const std::string&);
bool link(const std::string&,const std::string&);
}
