"""Live progress in the notch for downloads, file copies and installs.

Once a second, looks for:
- Explorer copy/move/delete windows ("43% complete" is in their title),
- installer windows (MSI, Inno Setup, NSIS, most setup programs) with a standard Windows progress
  bar, read with PBM_GETPOS / PBM_GETRANGE (a timeout, so a hung app can't stall us),
- downloads still being written in your Downloads folder (.crdownload, .part, ...). Browsers don't
  say how big the file will be, so these show the size so far and the speed, not a percent.

Sends {"kind": "progress", "items": [...]} to the notch while anything runs, and an empty list once
it is all over. Settings › Gizmo › "Show progress" (nectar-voice-progress) turns it off.
"""
import ctypes
import os
import re
import threading
import time
import winreg
from ctypes import wintypes

from common import log
import notch

user32 = ctypes.WinDLL("user32", use_last_error=True)
EnumProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.SendMessageTimeoutW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM,
                                       wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)]
PBM_GETRANGE, PBM_GETPOS = 0x0407, 0x0408
PBS_MARQUEE = 0x08
GWL_STYLE = -16
SMTO_ABORTIFHUNG = 0x0002
PROGRESS_CLASSES = re.compile(r"msctls_progress32|TNewProgressBar|ProgressBar", re.I)
PARTIAL = (".crdownload", ".part", ".partial", ".download", ".opdownload", ".!ut")
EVERY_S = 1.0


def _text(hwnd, fn):
    buf = ctypes.create_unicode_buffer(256)
    fn(hwnd, buf, 256)
    return buf.value


def _title(hwnd):
    return _text(hwnd, user32.GetWindowTextW)


def _cls(hwnd):
    return _text(hwnd, user32.GetClassNameW)


def _ask(hwnd, msg, wparam=0):
    out = ctypes.c_size_t(0)
    if not user32.SendMessageTimeoutW(hwnd, msg, wparam, 0, SMTO_ABORTIFHUNG, 150, ctypes.byref(out)):
        return None
    return ctypes.c_int32(out.value & 0xFFFFFFFF).value


def _own_pid():
    return os.getpid()


def _pid(hwnd):
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return pid.value


def _bar(top):
    """The first visible progress bar inside a window: (ratio or None for 'busy'), or False if none."""
    found = []

    def child(h, _):
        if user32.IsWindowVisible(h) and PROGRESS_CLASSES.search(_cls(h)):
            found.append(h)
            return False
        return True

    user32.EnumChildWindows(top, EnumProc(child), 0)
    if not found:
        return False
    h = found[0]
    if user32.GetWindowLongW(h, GWL_STYLE) & PBS_MARQUEE:
        return None
    lo, hi, pos = _ask(h, PBM_GETRANGE, 1), _ask(h, PBM_GETRANGE, 0), _ask(h, PBM_GETPOS)
    if None in (lo, hi, pos) or hi <= lo:
        return None
    return max(0.0, min(1.0, (pos - lo) / (hi - lo)))


def _windows():
    items = []
    mine = _own_pid()

    def top(h, _):
        if not user32.IsWindowVisible(h) or _pid(h) == mine:
            return True
        cls, title = _cls(h), _title(h)
        if cls == "OperationStatusWindow":  # Explorer copy / move / delete
            m = re.search(r"(\d{1,3})\s*%", title)
            items.append({"id": f"copy-{h}", "kind": "copy", "label": "Copying files",
                          "ratio": int(m.group(1)) / 100 if m else None, "detail": title})
        elif title and cls not in ("Shell_TrayWnd", "Progman", "WorkerW"):
            ratio = _bar(h)
            if ratio is not False and re.search(r"setup|install|update|wizard|uninstall|msidialog", f"{title} {cls}", re.I):
                items.append({"id": f"install-{h}", "kind": "install", "label": title[:60], "ratio": ratio,
                              "detail": "Installing"})
        return True

    user32.EnumWindows(EnumProc(top), 0)
    return items


def _downloads_dir():
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                            r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders") as k:
            return os.path.expandvars(winreg.QueryValueEx(k, "{374DE290-123F-4565-9164-39C4925E467B}")[0])
    except OSError:
        return os.path.join(os.environ.get("USERPROFILE", ""), "Downloads")


def _size(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit in ("B", "KB") else f"{n:.1f} {unit}"
        n /= 1024


_seen = {}  # path -> (size, time) from the last look, for the speed


def _downloads(folder):
    items, now = [], time.time()
    try:
        entries = list(os.scandir(folder))
    except OSError:
        return items
    for e in entries:
        low = e.name.lower()
        if not low.endswith(PARTIAL):
            continue
        try:
            st = os.stat(e.path)  # not e.stat(): the folder listing lags while a file is being written
        except OSError:
            continue
        if now - st.st_mtime > 20:  # a leftover from a download that stopped long ago
            continue
        before = _seen.get(e.path)
        speed = (st.st_size - before[0]) / max(0.5, now - before[1]) if before else 0
        _seen[e.path] = (st.st_size, now)
        name = e.name[: -len(next(s for s in PARTIAL if low.endswith(s)))]
        if name.lower().startswith("unconfirmed "):
            name = "Download"
        detail = _size(st.st_size) + (f" · {_size(speed)}/s" if speed > 0 else "")
        items.append({"id": f"dl-{e.name}", "kind": "download", "label": name[:60], "ratio": None, "detail": detail})
    for gone in [p for p in _seen if not os.path.exists(p)]:
        _seen.pop(gone, None)
    return items


def watch():
    from settings import nectar_setting
    folder, last, active = _downloads_dir(), None, False
    while True:
        try:
            if nectar_setting("nectar-voice-progress", "true") == "false":
                items = []
            else:
                items = _windows() + _downloads(folder)
            key = repr([(i["id"], round(i["ratio"] or -1, 2), i["detail"]) for i in items])
            if items or active:
                if key != last:
                    notch._send({"kind": "progress", "items": items})
                    last = key
                active = bool(items)
        except Exception as e:  # never let this take voice down
            log(f"progress: {e.__class__.__name__}: {e}")
        time.sleep(EVERY_S)


def start():
    threading.Thread(target=watch, daemon=True).start()
