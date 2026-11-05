# Spike: a hostile .tar.gz to see what GNU tar, with install.ts's flags, lets out of the target.
#   python3 -I evil-tar.py <out.tar.gz>
import io, sys, tarfile

def add(t, name, kind=tarfile.REGTYPE, data=b"x", mode=0o644, link=""):
    info = tarfile.TarInfo(name)
    info.type = kind
    info.mode = mode
    info.linkname = link
    if kind == tarfile.REGTYPE:
        info.size = len(data)
        t.addfile(info, io.BytesIO(data))
    else:
        t.addfile(info)

with tarfile.open(sys.argv[1], "w:gz", format=tarfile.GNU_FORMAT) as t:
    add(t, "top/", tarfile.DIRTYPE, mode=0o755)
    add(t, "top/ok.txt")
    add(t, "top/../../dotdot.txt")                                  # climbs out of the target
    add(t, "/tmp/evil-abs.txt")                                     # absolute path
    add(t, "top/out", tarfile.SYMTYPE, link="/tmp/evil-dir")        # symlink out of the target
    add(t, "top/out/through-symlink.txt")                           # a file written through it
    add(t, "top/rel", tarfile.SYMTYPE, link="../../..")             # relative symlink climbing out
    add(t, "top/hard", tarfile.LNKTYPE, link="/etc/hostname")       # hardlink to an outside file
    add(t, "top/suid", data=b"#!/bin/sh\nid\n", mode=0o4755)        # setuid bit
    add(t, "top/sgid", data=b"x", mode=0o2755)                      # setgid bit
    add(t, "top/world", data=b"x", mode=0o777)                      # world-writable
    add(t, "top/dev", tarfile.CHRTYPE)                              # a device node
    add(t, "top/fifo", tarfile.FIFOTYPE)                            # a fifo
