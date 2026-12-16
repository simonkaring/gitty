"""Time Gitty remote actions against disposable local Git repositories."""

import argparse
import json
import os
from pathlib import Path
import queue
import subprocess
import tempfile
import threading
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cli", type=Path, default=Path("target/release/gitty-cli.exe"))
    cli = parser.parse_args().cli.resolve(strict=True)

    with tempfile.TemporaryDirectory(prefix="gitty-remote-bench-") as tmp:
        root = Path(tmp)
        env = {k: os.environ[k] for k in ("PATH", "SystemRoot", "WINDIR", "PATHEXT", "COMSPEC") if k in os.environ}
        env.update({
            "HOME": tmp, "USERPROFILE": tmp, "XDG_CONFIG_HOME": tmp,
            "APPDATA": tmp, "LOCALAPPDATA": tmp, "TEMP": tmp, "TMP": tmp,
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": str(root / "gitconfig"),
            "GIT_TERMINAL_PROMPT": "0", "GIT_ALLOW_PROTOCOL": "file",
        })

        def git(repo, *args):
            return subprocess.run(
                ["git", "-C", str(repo), *args], env=env, check=True,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60,
            ).stdout.strip()

        version = git(root, "--version")
        for key, value in {
            "user.name": "Benchmark", "user.email": "bench@example.invalid",
            "core.commitGraph": "false", "fetch.writeCommitGraph": "false",
            "gc.auto": "0", "maintenance.auto": "false", "commit.gpgSign": "false",
            "core.hooksPath": str(root / "no-hooks"),
        }.items():
            git(root, "config", "--global", key, value)
        bare, local, peer = (root / name for name in ("remote.git", "local", "peer"))
        git(root, "init", "--bare", "-b", "main", str(bare))
        git(root, "init", "-b", "main", str(local))
        git(local, "commit", "--allow-empty", "-m", "base")
        git(local, "remote", "add", "origin", str(bare))
        git(local, "push", "-u", "origin", "main")
        git(root, "clone", str(bare), str(peer))

        process = subprocess.Popen(
            [str(cli), "serve", "--stdio"], cwd=root, env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            text=True, encoding="utf-8",
        )
        lines = queue.Queue()
        def read_lines():
            for line in process.stdout:
                lines.put(line)
            lines.put(None)
        threading.Thread(target=read_lines, daemon=True).start()
        request_id = 0

        def request(method, params):
            nonlocal request_id
            request_id += 1
            process.stdin.write(json.dumps({"version": 1, "id": str(request_id), "method": method, "params": params}) + "\n")
            process.stdin.flush()
            while True:
                line = lines.get(timeout=90)
                if line is None:
                    raise RuntimeError("CLI exited before responding")
                response = json.loads(line)
                if response.get("id") != str(request_id):
                    continue
                if response.get("error") is not None:
                    raise RuntimeError(f"{method}: {response['error']}")
                return response["result"]

        try:
            handle = request("repository_open", {"location": {"kind": "native", "path": str(local)}})["session"]["handle"]
            timings = {"fetch_noop": [], "fetch_update": [], "push_update": []}

            def action(kind, expected, local_head):
                start = time.perf_counter()
                request("repository_remote_action", {"handle": handle, "action": {"kind": kind}})
                elapsed = (time.perf_counter() - start) * 1000
                if (git(bare, "rev-parse", "refs/heads/main") != expected
                        or git(local, "rev-parse", "refs/remotes/origin/main") != expected
                        or git(local, "rev-parse", "refs/heads/main") != local_head):
                    raise RuntimeError(f"{kind} returned unexpected refs")
                return elapsed

            for iteration in range(6):
                current = git(local, "rev-parse", "HEAD")
                noop = action("fetch", current, current)
                git(peer, "fetch", "origin")
                git(peer, "reset", "--hard", "origin/main")
                git(peer, "commit", "--allow-empty", "-m", f"peer {iteration}")
                expected = git(peer, "rev-parse", "HEAD")
                git(peer, "push", "origin", "main")
                fetch = action("fetch", expected, current)
                git(local, "reset", "--hard", "origin/main")
                git(local, "commit", "--allow-empty", "-m", f"local {iteration}")
                expected = git(local, "rev-parse", "HEAD")
                push = action("push", expected, expected)
                if iteration:
                    for name, value in zip(timings, (noop, fetch, push)):
                        timings[name].append(value)
            print(json.dumps({
                "git_version": version, "cli": str(cli), "commit_graph": "off",
                "transport": "local bare repository", "warmup": 1, "samples": 5,
                "scope": "persistent stdio request, excluding setup and verification",
                "milliseconds": timings,
            }, indent=2))
        finally:
            process.stdin.close()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main()
