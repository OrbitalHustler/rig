"""A real Codex TUI in a private terminal for questions 1, 3 and 4."""

import os
import pty
import subprocess
import termios
import threading
from contextlib import contextmanager

import pyte

from lab import until


class Terminal:
    def __init__(self, master):
        self.fd = master
        self.screen = pyte.Screen(130, 36)

    def read(self):
        parser = pyte.ByteStream(self.screen)
        try:
            while data := os.read(self.fd, 32768):
                if b"\x1b[6n" in data:  # Cursor position request.
                    os.write(self.fd, b"\x1b[1;1R")
                parser.feed(data)
        except OSError:  # Slave closed.
            return

    def text(self):
        return "\n".join(line.rstrip() for line in self.screen.display)

    def see(self, word):
        until(lambda: word in self.text())

    def type(self, text):
        os.write(self.fd, b"\x1b[200~" + text.encode() + b"\x1b[201~")
        self.see("› " + text)

    def enter(self):
        os.write(self.fd, b"\r")

    def submit(self, text):
        self.type(text)
        self.enter()


@contextmanager
def terminal(lab, thread):
    master, slave = pty.openpty()
    termios.tcsetwinsize(slave, (36, 130))
    proc = subprocess.Popen(
        [lab.codex, "--remote", lab.url, "resume", thread],
        env=lab.env,
        cwd=lab.cwd,
        stdin=slave,
        stdout=slave,
        stderr=slave,
        start_new_session=True,
    )
    os.close(slave)
    term = Terminal(master)
    reader = threading.Thread(target=term.read, daemon=True)
    reader.start()
    try:
        term.see("ACK")
        yield term
    except Exception:
        print(term.text())
        raise
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        reader.join(1)
        os.close(master)
