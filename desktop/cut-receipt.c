// Disposable Core fixture only. Arm for a specific operation.
// Stop before the first receipt byte until the parent resumes or kills Core.
#define _GNU_SOURCE
#include <signal.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

ssize_t send(int fd, const void *data, size_t size, int flags) {
    const char *gate = getenv("CUT_RECEIPT");
    const char prefix[] = "{\"id\":\"";
    const char wake[] = "{\"Ok\":[";
    if (gate && ((size >= sizeof(prefix)-1 && !memcmp(data, prefix, sizeof(prefix)-1)) ||
                 (size >= sizeof(wake)-1 && !memcmp(data, wake, sizeof(wake)-1)))) {
        int file = open(gate, O_RDONLY);
        if (file >= 0) {
            char kind[128];
            ssize_t length = read(file, kind, sizeof(kind));
            close(file);
            if (length > 0 && memmem(data, size, kind, length) && !unlink(gate))
                raise(SIGSTOP);
        }
    }
    return sendto(fd, data, size, flags, NULL, 0);
}
