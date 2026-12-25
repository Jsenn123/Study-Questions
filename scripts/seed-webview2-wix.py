#!/usr/bin/env python3
"""Stage the cached WebView2 runtime while Tauri prepares its WiX directory.

Tauri 2 removes target/release/wix/<arch> before it starts an offline-WebView2
MSI bundle. When the machine is offline or the download is slow, this watcher
waits for the fresh staging directory and atomically links the verified local
payload into the exact path the generated WiX source expects.
"""

from __future__ import annotations

import argparse
import os
import shutil
import stat
import sys
import time
from pathlib import Path

RUNTIME_NAME = "MicrosoftEdgeWebView2RuntimeInstallerX64.exe"
MIN_RUNTIME_BYTES = 200 * 1024 * 1024


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wix-root", required=True, type=Path)
    parser.add_argument("--payload", required=True, type=Path)
    parser.add_argument("--guid", required=True)
    parser.add_argument("--timeout", type=float, default=900.0)
    return parser.parse_args()


def wait_until(predicate, deadline: float, message: str) -> None:
    while not predicate():
        if time.monotonic() >= deadline:
            raise TimeoutError(message)
        time.sleep(0.0002)


def directory_identity(path: Path) -> tuple[int, int, int] | None:
    """Return an identity that changes when Tauri recreates its staging dir.

    Tauri deletes ``wix/<arch>`` and recreates it immediately afterwards. The
    missing window is too short for polling to observe reliably, so compare the
    directory's volume/file id and birth time against the pre-build directory
    instead of waiting for ``not path.exists()``.
    """
    try:
        info = path.stat()
    except FileNotFoundError:
        return None
    if not stat.S_ISDIR(info.st_mode):
        return None
    birth = getattr(info, "st_birthtime_ns", None)
    if birth is None:
        birth = info.st_ctime_ns
    return (info.st_dev, info.st_ino, birth)


def main() -> int:
    args = parse_args()
    wix_root = args.wix_root.resolve()
    payload = args.payload.resolve()
    if not payload.is_file():
        print(f"WebView2 payload is missing: {payload}", file=sys.stderr)
        return 2
    size = payload.stat().st_size
    if size < MIN_RUNTIME_BYTES:
        print(f"WebView2 payload is unexpectedly small ({size} bytes): {payload}", file=sys.stderr)
        return 2

    deadline = time.monotonic() + args.timeout
    # Record the pre-build directory, then wait until Tauri has recreated it
    # with a new identity. Busy polling keeps the detection window small; the
    # sleep only avoids monopolising a core for the entire compile phase.
    initial_identity = directory_identity(wix_root)

    def is_fresh_staging_directory() -> bool:
        current = directory_identity(wix_root)
        return current is not None and current != initial_identity

    wait_until(
        is_fresh_staging_directory,
        deadline,
        f"timed out waiting for Tauri to recreate staging directory: {wix_root}",
    )

    target = wix_root / "x64" / args.guid / RUNTIME_NAME
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + f".seeding-{os.getpid()}")
    try:
        os.link(payload, temporary)
    except OSError:
        # The payload and target may be on different volumes. Copy under a
        # temporary name first so the bundler never observes a partial file.
        shutil.copyfile(payload, temporary)
    os.replace(temporary, target)
    print(f"seeded {target} ({size} bytes)", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
