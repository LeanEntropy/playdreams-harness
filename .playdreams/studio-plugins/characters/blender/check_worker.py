from pathlib import Path
import ctypes as ct
import os
import sys


def check_isolation(root):
    # Inspect the running process before the image decoder gets any bytes.
    token = ct.c_void_p()
    security_dll = ct.windll.advapi32
    if not security_dll.OpenProcessToken(ct.c_void_p(-1), 8, ct.byref(token)):
        raise RuntimeError("Token unavailable")
    try:
        for info, expected in ((29, 1), (30, 0)):  # IsAppContainer, Capabilities.GroupCount
            data = (ct.c_uint32 * 64)()
            used = ct.c_uint32()
            if not security_dll.GetTokenInformation(token, info, data, ct.sizeof(data), ct.byref(used)) or data[0] != expected:
                raise RuntimeError("Unexpected worker capabilities")
    finally:
        ct.windll.kernel32.CloseHandle(token)
    limits = (ct.c_uint32 * 36)()
    if not ct.windll.kernel32.QueryInformationJobObject(None, 9, limits, ct.sizeof(limits), None):
        raise RuntimeError("Worker job unavailable")
    if limits[4] & 0x2208 != 0x2208 or limits[10] != 1 or tuple(limits[30:32]) != (2147483648, 0):
        raise RuntimeError("Worker limits missing")
    if "PD_PARENT_ONLY" in os.environ:
        raise RuntimeError("Environment inherited")
    try:
        (root.parent / "parent-only.txt").read_bytes()
    except PermissionError:
        return
    raise RuntimeError("Parent file accessible")


check_isolation(Path(sys.argv[sys.argv.index("--") + 1]))
