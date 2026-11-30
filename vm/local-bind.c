// Loaded into `lume run` (DYLD_INSERT_LIBRARIES) so the VM's VNC server listens on this Mac only.
//
// lume 0.5.3 runs Apple's VNC server, which binds every interface (*:5907) and has no option to
// change that, so anyone on the local network could reach the VM's screen. This replaces bind():
// a bind to the "any" address on GLASS_HOUSE_LOCAL_PORT becomes a bind to loopback: 127.0.0.1
// for IPv4, ::1 for IPv6 (lume binds both; mapping both to 127.0.0.1 made them collide). The
// keeper connects to "localhost", which tries both.
// Every other bind is passed through untouched. lume is ad hoc signed without the hardened
// runtime, which is what lets dyld load this.
//
// Build: clang -dynamiclib -O2 -o local-bind.dylib local-bind.c   (vm/lume.mjs does it)
#include <arpa/inet.h>
#include <netinet/in.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>

static int local_bind(int fd, const struct sockaddr *addr, socklen_t len) {
    const char *want = getenv("GLASS_HOUSE_LOCAL_PORT");
    int port = want ? atoi(want) : 0;
    if (port > 0 && addr && addr->sa_family == AF_INET && len >= (socklen_t)sizeof(struct sockaddr_in)) {
        struct sockaddr_in a;
        memcpy(&a, addr, sizeof a);
        if (ntohs(a.sin_port) == port && a.sin_addr.s_addr == htonl(INADDR_ANY)) {
            a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
            return bind(fd, (struct sockaddr *)&a, sizeof a);
        }
    }
    if (port > 0 && addr && addr->sa_family == AF_INET6 && len >= (socklen_t)sizeof(struct sockaddr_in6)) {
        struct sockaddr_in6 a;
        memcpy(&a, addr, sizeof a);
        if (ntohs(a.sin6_port) == port && IN6_IS_ADDR_UNSPECIFIED(&a.sin6_addr)) {
            a.sin6_addr = in6addr_loopback;
            return bind(fd, (struct sockaddr *)&a, sizeof a);
        }
    }
    return bind(fd, addr, len);
}

// dyld's interpose table: calls to bind() from every other image go to local_bind()
__attribute__((used)) static struct { const void *replacement, *original; } interposers[]
    __attribute__((section("__DATA,__interpose"))) = {{(const void *)local_bind, (const void *)bind}};
