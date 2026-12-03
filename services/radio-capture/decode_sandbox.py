"""Exec a pipe-only FFmpeg with an inherited Linux socket deny filter."""
import ctypes
import errno
import os
import sys

lib=ctypes.CDLL("libseccomp.so.2")
lib.seccomp_init.argtypes=(ctypes.c_uint32,)
lib.seccomp_init.restype=ctypes.c_void_p
lib.seccomp_syscall_resolve_name.argtypes=(ctypes.c_char_p,)
lib.seccomp_syscall_resolve_name.restype=ctypes.c_int
lib.seccomp_rule_add.argtypes=(ctypes.c_void_p,ctypes.c_uint32,ctypes.c_int,ctypes.c_uint)
lib.seccomp_load.argtypes=(ctypes.c_void_p,)
lib.seccomp_release.argtypes=(ctypes.c_void_p,)
context=lib.seccomp_init(0x7fff0000)
if not context: raise RuntimeError("decoder_filter_init")
try:
    for name in (b"socket",b"socketpair",b"socketcall",b"connect",b"bind",b"accept",b"accept4",b"listen",
                 b"sendto",b"sendmsg",b"sendmmsg",b"recvfrom",b"recvmsg",b"recvmmsg",
                 b"io_uring_setup",b"io_uring_enter",b"io_uring_register"):
        syscall=lib.seccomp_syscall_resolve_name(name)
        if syscall!=-1 and lib.seccomp_rule_add(context,0x00050000|errno.EPERM,syscall,0)!=0:
            raise RuntimeError("decoder_filter_rule")
    if lib.seccomp_load(context)!=0: raise RuntimeError("decoder_filter_load")
finally:
    lib.seccomp_release(context)
os.execv("/usr/bin/ffmpeg",["ffmpeg",*sys.argv[1:]])
