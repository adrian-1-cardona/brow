#!/usr/bin/env python3
"""Run GitHub main in an isolated cache, without changing this checkout."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import webbrowser
import zipfile


def run(args, cwd, capture=False):
    return subprocess.run(
        args, cwd=cwd, check=True, text=True,
        stdout=subprocess.PIPE if capture else None,
    )


def latest_commit(root):
    # Fetch updates the remote reference, never the user's branch or files.
    run(["git", "fetch", "--no-tags", "origin",
         "+refs/heads/main:refs/remotes/origin/main"], root)
    return run(["git", "rev-parse", "refs/remotes/origin/main^{commit}"], root, True).stdout.strip()


def snapshot(root, commit, cache):
    destination = cache / commit
    if destination.is_dir():
        return destination
    cache.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="export-", dir=cache) as temporary:
        temporary = Path(temporary)
        archive = temporary / "source.zip"
        with archive.open("wb") as output:
            subprocess.run(["git", "archive", "--format=zip", commit],
                           cwd=root, stdout=output, check=True)
        source = temporary / "source"
        source.mkdir()
        with zipfile.ZipFile(archive) as files:
            for entry in files.infolist():
                path = Path(entry.filename)
                if path.is_absolute() or ".." in path.parts:
                    raise RuntimeError("The source archive contains an invalid path.")
            files.extractall(source)
        source.rename(destination)
    return destination


def prepare(source, commit, node_version):
    marker = source / ".launcher-build.json"
    expected = {"commit": commit, "node": node_version, "format": 1}
    try:
        if json.loads(marker.read_text()) == expected and (source / ".next/BUILD_ID").is_file():
            print("Using the saved build of this exact commit.", flush=True)
            return
    except (OSError, ValueError):
        pass
    print("Preparing the latest version. The first run can take a few minutes.", flush=True)
    run(["npm", "ci", "--include=dev", "--no-audit", "--no-fund"], source)
    run(["npm", "run", "build"], source)
    marker.write_text(json.dumps(expected))


def free_port(preferred):
    for port in range(preferred, min(preferred + 100, 65536)):
        with socket.socket() as candidate:
            try:
                candidate.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError("No local port is available. Stop an older preview and try again.")


def stop_server(process):
    if process.poll() is not None:
        return
    # npm starts a child server; close the whole group owned by this launcher.
    if os.name == "posix":
        os.killpg(process.pid, signal.SIGTERM)
    else:
        process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        if os.name == "posix":
            os.killpg(process.pid, signal.SIGKILL)
        else:
            process.kill()
        process.wait()


def serve(source, commit, port, open_browser):
    port = free_port(port)
    url = "http://127.0.0.1:{}/?version={}".format(port, commit)
    process = subprocess.Popen(
        ["npm", "run", "start", "--", "--hostname", "127.0.0.1", "--port", str(port)],
        cwd=source, start_new_session=os.name == "posix",
    )
    try:
        deadline = time.monotonic() + 60
        while True:
            if process.poll() is not None:
                raise RuntimeError("The preview server could not start. See the message above.")
            try:
                with urllib.request.urlopen(url, timeout=1) as response:
                    if response.status == 200:
                        break
            except (urllib.error.URLError, TimeoutError, OSError):
                pass
            if time.monotonic() > deadline:
                raise RuntimeError("The preview took too long to start.")
            time.sleep(0.2)
        print("\nBrow Studio is ready: " + url, flush=True)
        print("Running main commit {}. Press Ctrl+C to stop.\n".format(commit[:12]), flush=True)
        if open_browser:
            try:
                webbrowser.open(url)
            except webbrowser.Error:
                print("Open the link above in your browser.", flush=True)
        process.wait()
        if process.returncode:
            raise RuntimeError("The preview server stopped unexpectedly.")
    finally:
        stop_server(process)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--no-browser", action="store_true", help="Print the preview URL without opening a browser")
    parser.add_argument("--port", type=int, default=3000, help="Preferred local port (default: 3000)")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")
    for tool in ("git", "node", "npm"):
        if not shutil.which(tool):
            raise RuntimeError("Install {} first. Brow Studio needs Node.js 22.20+ and npm 10+.".format(tool))
    root = Path(run(["git", "rev-parse", "--show-toplevel"], Path(__file__).resolve().parent, True).stdout.strip())
    node_version = run(["node", "-p", "process.versions.node"], root, True).stdout.strip()
    if tuple(map(int, node_version.split(".")[:2])) < (22, 20):
        raise RuntimeError("Install Node.js 22.20 or newer (Node 24 recommended).")
    if int(run(["npm", "--version"], root, True).stdout.strip().split(".")[0]) < 10:
        raise RuntimeError("Install npm 10 or newer.")
    key = hashlib.sha256(str(root).encode()).hexdigest()[:16]
    cache = Path(tempfile.gettempdir()) / ("brow-studio-" + key)
    cache.mkdir(parents=True, exist_ok=True)
    # One launcher per checkout; no hooks or branch changes are installed.
    import fcntl
    with (cache / "runner.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError("This launcher is already running. Stop it with Ctrl+C before starting again.")
        print("Checking GitHub for the latest main commit…", flush=True)
        commit = latest_commit(root)
        title = run(["git", "show", "-s", "--format=%s", commit], root, True).stdout.strip()
        print("Latest main: {} — {}".format(commit[:12], title), flush=True)
        source = snapshot(root, commit, cache)
        prepare(source, commit, node_version)
        serve(source, commit, args.port, not args.no_browser)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nBrow Studio stopped.")
    except (RuntimeError, OSError, subprocess.CalledProcessError) as error:
        print("\nCould not run the latest version: {}".format(error), file=sys.stderr)
        print("Check your connection and GitHub access, then try again. Your working files were not changed.", file=sys.stderr)
        sys.exit(1)
