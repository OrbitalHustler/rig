// Disposable Core fixture only. Arm for a specific operation.
// Stop before the first receipt byte until the parent resumes or kills Core.
#define _GNU_SOURCE
#include <signal.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <unistd.h>

static void pause_receipt(const void *data, size_t size) {
    const char *gate = getenv("CUT_RECEIPT");
    const char prefix[] = "{\"id\":";
    size_t n = sizeof(prefix)-1;
    if (gate && size >= n && !memcmp(data, prefix, n)) {
        int file = open(gate, O_RDONLY);
        if (file >= 0) {
            char kind[128];
            ssize_t length = read(file, kind, sizeof(kind));
            close(file);
            if (length > 0 && memmem(data, size, kind, length) && !unlink(gate))
                raise(SIGSTOP);
        }
    }
}

ssize_t send(int fd, const void *data, size_t size, int flags) {
    pause_receipt(data, size);
    return sendto(fd, data, size, flags, NULL, 0);
}

// The editor uses length-prefixed frames through Tokio's vectored writer.
ssize_t writev(int fd, const struct iovec *iov, int count) {
    if (count && iov[0].iov_len > 4)
        pause_receipt((const char *)iov[0].iov_base + 4, iov[0].iov_len - 4);
    return syscall(SYS_writev, fd, iov, count);
}
