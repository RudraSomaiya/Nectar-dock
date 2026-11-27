"""Make GizmoVoice.exe and GizmoSpeech.exe so Task Manager shows Gizmo's engines instead of "Python".

They are copies of the base pythonw.exe with their own name, description and icon, in .venv\\gizmo\\.
Python finds the venv through .venv\\pyvenv.cfg (one folder up), the same way the venv's own launcher does.
The DLLs Python needs are copied next to them (about 15 MB), because Windows looks for DLLs in the
exe's folder. start-voice.vbs uses GizmoVoice.exe when it exists, else the venv's pythonw.exe.

Run again after recreating the venv or updating Python:  .venv\\Scripts\\python.exe make_exe.py
"""
import glob
import os
import shutil
import struct
import sys

import win32api

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, ".venv", "gizmo")
ICON = os.path.join(HERE, "..", "src-tauri", "icons", "icon.ico")
# Libraries that Python's built-in modules (ssl, sqlite3, lzma, bz2, xml, ctypes) load from conda's Library\bin.
LIBRARY_DLLS = ["libssl*.dll", "libcrypto*.dll", "sqlite3*.dll", "liblzma*.dll", "libbz2*.dll", "libexpat*.dll",
                "ffi*.dll"]
EXES = {"GizmoVoice.exe": "Gizmo voice engine", "GizmoSpeech.exe": "Gizmo speech engine"}


def _node(key, value=b"", children=b"", text=False):
    """One VS_VERSIONINFO block: wLength, wValueLength, wType, key, padding, value, padding, children."""
    head = struct.pack("<3H", 0, 0, 0) + (key + "\0").encode("utf-16le")
    head += b"\0" * (-len(head) % 4)
    body = value + (b"\0" * (-len(value) % 4) if children else b"")
    data = head + body + children
    vlen = len(value) // 2 if text else len(value)
    return struct.pack("<3H", len(data), vlen, 1 if text else 0) + data[6:]


def _pad(b):
    return b + b"\0" * (-len(b) % 4)


def version_info(description):
    ver = (1, 0, 0, 0)
    ms, ls = (ver[0] << 16) | ver[1], (ver[2] << 16) | ver[3]
    fixed = struct.pack("<13I", 0xFEEF04BD, 0x00010000, ms, ls, ms, ls, 0x3F, 0, 0x40004, 1, 0, 0, 0)
    strings = {"CompanyName": "Gizmo", "FileDescription": description, "ProductName": "Gizmo",
               "FileVersion": "1.0.0", "ProductVersion": "1.0.0", "InternalName": "Gizmo",
               "OriginalFilename": "GizmoVoice.exe"}
    entries = b"".join(_pad(_node(k, (v + "\0").encode("utf-16le"), text=True)) for k, v in strings.items())
    table = _node("StringFileInfo", children=_pad(_node("040904B0", children=entries, text=True)), text=True)
    var = _node("VarFileInfo", children=_pad(_node("Translation", struct.pack("<2H", 0x0409, 0x04B0))), text=True)
    return _node("VS_VERSION_INFO", fixed, _pad(table) + var)


def icon_resources(path):
    """(RT_GROUP_ICON data, [(id, RT_ICON data)]) from a .ico file."""
    data = open(path, "rb").read()
    _, _, count = struct.unpack_from("<3H", data, 0)
    group, icons = struct.pack("<3H", 0, 1, count), []
    for i in range(count):
        w, h, colors, _, planes, bits, size, offset = struct.unpack_from("<4B2H2I", data, 6 + i * 16)
        group += struct.pack("<4B2HIH", w, h, colors, 0, planes, bits, size, i + 1)
        icons.append((i + 1, data[offset:offset + size]))
    return group, icons


def make(name, description):
    exe = os.path.join(OUT, name)
    shutil.copy2(os.path.join(sys.base_prefix, "pythonw.exe"), exe)
    old = win32api.LoadLibraryEx(exe, 0, 2)  # LOAD_LIBRARY_AS_DATAFILE: just to list what's there
    try:
        old_icons = {t: [(n, win32api.EnumResourceLanguages(old, t, n)) for n in win32api.EnumResourceNames(old, t)]
                     for t in (3, 14, 16)}
    finally:
        win32api.FreeLibrary(old)
    h = win32api.BeginUpdateResource(exe, False)
    for t, names in old_icons.items():  # remove Python's icons and version info
        for n, langs in names:
            for lang in langs:
                win32api.UpdateResource(h, t, n, None, lang)
    group, icons = icon_resources(ICON)
    for i, d in icons:
        win32api.UpdateResource(h, 3, i, d, 1033)
    win32api.UpdateResource(h, 14, 1, group, 1033)
    win32api.UpdateResource(h, 16, 1, version_info(description), 1033)
    win32api.EndUpdateResource(h, False)
    print("made", exe)


def main():
    os.makedirs(OUT, exist_ok=True)
    dlls = glob.glob(os.path.join(sys.base_prefix, "*.dll"))
    for pattern in LIBRARY_DLLS:
        dlls += glob.glob(os.path.join(sys.base_prefix, "Library", "bin", pattern))
    for d in dlls:
        shutil.copy2(d, OUT)
    for name, description in EXES.items():
        make(name, description)


if __name__ == "__main__":
    main()
