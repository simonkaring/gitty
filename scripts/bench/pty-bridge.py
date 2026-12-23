#!/usr/bin/env python3
"""Runs a command in a pseudo terminal and relays it over stdin/stdout.

    python3 pty-bridge.py <columns> <rows> <command> [args...]

`script` needs its own stdin to be a terminal, which a benchmark pipe is not.
This bridge gives the app a real terminal and just copies bytes both ways, so a
caller can feed keys and read the screen with a terminal parser.
"""
import fcntl
import os
import pty
import select
import struct
import sys
import termios

columns, rows, command = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]

master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, columns, 0, 0))
pid = os.fork()
if pid == 0:
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    for fd in (0, 1, 2):
        os.dup2(slave, fd)
    os.close(master)
    if slave > 2:
        os.close(slave)
    os.environ['TERM'] = os.environ.get('TERM', 'xterm-256color')
    try:
        os.execvp(command[0], command)
    finally:
        os._exit(127)
os.close(slave)

while True:
    readable, _, _ = select.select([master, 0], [], [])
    if master in readable:
        try:
            data = os.read(master, 65536)
        except OSError:
            data = b''
        if not data:
            break
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
    if 0 in readable:
        try:
            data = os.read(0, 4096)
        except OSError:
            data = b''
        if data:
            os.write(master, data)
os.close(master)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else 0)
