#pragma once
#include <sys/un.h>
#include <cstdlib>
#include <memory>
namespace opsbridge {
using json=nlohmann::json;
inline bool active(){static const bool enabled=[](){auto v=std::getenv("URFD_OPS");return v && std::string(v)=="1";}();return enabled;}
inline json rpc(const json &msg){
 const json fail={{"status","error"},{"code","unavailable"},{"message","Operations service unavailable — refresh before retrying."}};
 int fd=socket(AF_UNIX,SOCK_SEQPACKET|SOCK_CLOEXEC|SOCK_NONBLOCK,0);if(fd<0)return fail;
 struct Guard{int f;~Guard(){close(f);}} guard{fd};
 sockaddr_un addr{}; addr.sun_family=AF_UNIX;std::strcpy(addr.sun_path,"/run/urfd-ops.sock");
 if(connect(fd,(sockaddr*)&addr,sizeof(addr)))return fail;
 struct ucred peer{};socklen_t sz=sizeof(peer);
 if(getsockopt(fd,SOL_SOCKET,SO_PEERCRED,&peer,&sz)||peer.uid!=0)return fail;
 auto str=msg.dump();if(str.size()>16384||send(fd,str.data(),str.size(),MSG_NOSIGNAL)!=(ssize_t)str.size())return fail;
 pollfd p{fd,POLLIN,0};if(poll(&p,1,2500)<=0)return fail;
 std::vector<char> buf(65536);ssize_t n=recv(fd,buf.data(),buf.size(),MSG_TRUNC);
 if(n<=0||size_t(n)>=buf.size())return fail;
 auto r=json::parse(buf.begin(),buf.begin()+n,nullptr,false);return r.is_object()?r:fail;
}
}
