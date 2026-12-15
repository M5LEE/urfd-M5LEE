#pragma once
#include <nlohmann/json.hpp>
#include <memory>
#include <string>
class CClient;
class CIp;
namespace stationid {
void init();
void ysfHeader(const CIp&,const std::string&,const std::string&);
void ysfFrame(const CIp&,bool);
bool link(const CIp&);
bool admit(const std::shared_ptr<CClient>&,const std::string&,unsigned,char);
nlohmann::json admin(const nlohmann::json&,bool);
}
