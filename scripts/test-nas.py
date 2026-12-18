"""Smoke test the local onepic:0.2-nas image. No NAS or private media required."""
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1:4183"
SAMPLE = ROOT / "public/demo/2.mp4"
COUNT = 10000


def request(path, expected=200, *, cookie="", data=None, headers=None):
    conn = HTTPConnection(HOST, timeout=120)
    try:
        options = {"Cookie": cookie, "Content-Type": "application/json", **(headers or {})}
        conn.request("POST" if data is not None else "GET", path,
                     json.dumps(data) if data is not None else None, options)
        res = conn.getresponse()
        body = res.read()
        assert res.status == expected, (path, expected, res.status)
        return res.headers, body
    finally:
        conn.close()


def check(root):
    photos = root / "photos"
    data = root / "state"
    secret = root / "test-password"
    photos.mkdir()
    data.mkdir()
    password = secrets.token_hex(20)
    secret.write_text(password + "\n")
    # Only synthetic data under a private temporary parent. The container may
    # map uid 1000 to a subordinate uid when running in rootless Docker.
    secret.chmod(0o444)
    data.chmod(0o733)
    photos.chmod(0o755)
    shutil.copyfile(SAMPLE, photos / "sample.mp4")
    (photos / "sample.mp4").chmod(0o444)
    for index in range(COUNT):
        (photos / f"sample-{index:05d}.jpg").touch()
    env = dict(os.environ, ONEPIC_IP="127.0.0.1", ONEPIC_UID="1000", ONEPIC_GID="1000",
               ONEPIC_SECRET=str(secret), ONEPIC_PHOTOS=str(photos), ONEPIC_STATE=str(data))
    cmd = ["docker", "compose", "--project-name", "onepic-test-" + secrets.token_hex(5),
           "--file", str(ROOT / "compose.yaml")]

    def compose(*args):
        return subprocess.check_output([*cmd, *args], env=env, text=True, cwd=ROOT).strip()

    def inside(*args):
        return compose("exec", "-T", "onepic", *args)

    def wait_ready():
        for _ in range(80):
            try:
                if request("/healthz")[1] == b"ok":
                    return
            except OSError:
                pass
            time.sleep(.25)
        raise RuntimeError("Container did not become ready")

    def memory():
        rows = inside("cat", "/proc/1/status").splitlines()
        return {r.split(":")[0]: round(int(r.split()[1])/1024, 1)
                for r in rows if r.startswith(("VmHWM:", "VmRSS:"))}

    def login():
        return request("/api/login", 204, data={"password": password})[0]["Set-Cookie"].split(";")[0]

    def catalog(cached):
        start = time.monotonic()
        body = request("/api/media", cookie=cookie,
                       headers={"X-OnePic-Catalog": "cached"} if cached else {})[1]
        elapsed = round(time.monotonic() - start, 2)
        return json.loads(body), elapsed

    try:
        compose("config", "--quiet")
        compose("up", "-d", "--pull", "never")
        wait_ready()
        idle = memory()
        mounts = {f[1]: f[3].split(",") for line in inside("cat", "/proc/mounts").splitlines()
                  if len(f := line.split()) >= 4}
        for target in ["/", "/photos", "/run/secrets/onepic"]:
            assert "ro" in mounts[target], target
        inside("sh", "-ec", "test $(id -u) = 1000 && ! touch /photos/canary 2>/dev/null && "
               "test -e /data/library.sqlite && test ! -d /app/dist/demo && "
               "! grep -q colab.research.google.com /app/dist/assets/*.js")
        request("/api/media", 401)
        request("/", 403, headers={"Host": "other.invalid"})
        request("/api/login", 403, data={}, headers={"Origin": "https://other.invalid"})
        cookie = login()
        rows, cold = catalog(True)
        assert len(rows) == COUNT + 1 and all(not row["writable"] for row in rows)
        assert len({r["id"] for r in rows}) == len(rows)
        clip = next(r for r in rows if r["video"])
        part = request(clip["url"], 206, cookie=cookie, headers={"Range": "bytes=120-289"})[1]
        assert part == SAMPLE.read_bytes()[120:290]
        request("/api/v1/media/" + clip["id"] + "/trash", 403, cookie=cookie,
                data={"version": clip["version"], "confirm": "trash"})
        (photos / "later.jpg").touch()
        rows, warm = catalog(True)
        assert len(rows) == COUNT + 1
        rows, refreshed = catalog(False)
        assert len(rows) == COUNT + 2
        assert (photos / "sample.mp4").read_bytes() == SAMPLE.read_bytes()
        assert (data / "library.sqlite").exists()
        assert not json.loads(request("/api/v1/ocr", cookie=cookie)[1])["engine"]
        peak = memory()
        memory_limit = inside("cat", "/sys/fs/cgroup/memory.max")
        cpu = inside("cat", "/sys/fs/cgroup/cpu.max")
        limits = memory_limit == str(256 * 1024**2) and cpu.split() == ["50000", "100000"]
        if os.getenv("ONEPIC_REQUIRE_LIMITS") == "1":
            assert limits, (memory_limit, cpu)
        report = {"files": COUNT + 1, "idleMiB": idle["VmRSS"], "processPeakMiB": peak["VmHWM"],
                  "firstSeconds": cold, "cachedSeconds": warm, "refreshSeconds": refreshed,
                  "limitsVerified": limits}
        if limits:
            report["cgroupPeakMiB"] = round(int(inside("cat", "/sys/fs/cgroup/memory.peak"))/1024**2, 1)
        compose("restart", "onepic")
        wait_ready()
        request("/api/media", 401, cookie=cookie)
        assert json.loads(request("/api/v1/folders", cookie=login())[1])["folders"][0]["mode"] == "ro"
        print("One Pic NAS", json.dumps(report))
        if os.environ.get("GITHUB_ACTIONS") == "true":
            print("::notice title=One Pic NAS::" + json.dumps(report))
    except Exception:
        print(compose("logs", "--tail", "15"))
        raise
    finally:
        compose("down", "--timeout", "5")


if __name__ == "__main__":
    os.umask(0o022)
    with tempfile.TemporaryDirectory(prefix="onepic-test-") as private:
        check(Path(private))
