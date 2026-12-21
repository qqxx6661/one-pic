"""Smoke test the local onepic:test-nas image. No NAS or private media required."""
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import base64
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
COUNT = 10001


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


def synthetic(size, *args):
    return subprocess.check_output([
        "docker", "run", "--network", "none", "--rm", "--pull=never", "onepic:test-nas",
        "ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i", f"testsrc2=size={size}:rate=10",
        "-threads", "1", *args, "pipe:1",
    ])


def check(root):
    photos = root / "photos"
    data = root / "state"
    photos.mkdir()
    data.mkdir()
    password = secrets.token_hex(20)
    # Only synthetic data under a private temporary parent. The container may
    # map uid 1000 to a subordinate uid when running in rootless Docker.
    data.chmod(0o733)
    photos.chmod(0o755)
    shutil.copyfile(SAMPLE, photos / "sample.mp4")
    (photos / "sample.mp4").chmod(0o444)
    # Generate fixtures outside the measured container, without a network or mounts.
    (photos / "large.jpg").write_bytes(synthetic("8000x6000", "-frames:v", "1", "-c:v", "mjpeg", "-f", "image2pipe"))
    (photos / "4k.mp4").write_bytes(synthetic(
        "3840x2160", "-frames:v", "8", "-c:v", "libx264", "-preset", "veryfast",
        "-movflags", "frag_keyframe+empty_moov", "-f", "mp4"))
    shutil.copyfile(ROOT / "public/demo/1.webp", photos / "small.webp")
    # Synthetic HEIF test pattern, with a matching (differently named) video.
    source = ROOT / "tests/fixtures/phone.heic"
    shutil.copyfile(source, photos / "phone.HEIC")
    targets = {f.name for f in photos.iterdir()}
    movie = synthetic("960x720", "-frames:v", "12", "-c:v", "libx264", "-preset", "veryfast",
                      "-metadata", "com.apple.quicktime.content.identifier=12121212-3434-4567-89ab-cdef01234567",
                      "-movflags", "frag_keyframe+empty_moov+use_metadata_tags", "-f", "mov")
    (photos / "clip.MOV").write_bytes(movie)
    for index in range(COUNT - len(targets)):
        (photos / f"sample-{index:05d}.jpg").touch()
    env = dict(os.environ, ONEPIC_IMAGE="onepic:test-nas", ONEPIC_IP="127.0.0.1", ONEPIC_UID="1000", ONEPIC_GID="1000",
               ONEPIC_PHOTOS=str(photos), ONEPIC_STATE=str(data))
    small = os.getenv("ONEPIC_TEST_SMALL") == "1"
    core_limit, memory_mib = (0.5, 256) if small else (2, 768)
    env.pop("ONEPIC_CPUS", None)
    env.pop("ONEPIC_MEMORY", None)
    if small:
        env.update(ONEPIC_CPUS="0.50", ONEPIC_MEMORY="256m")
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
        return request("/api/login", 204, data={"username": "owner", "password": password})[0]["Set-Cookie"].split(";")[0]

    def checked_peak():
        # A restart creates a new cgroup. Capture both peaks and check each
        # OOM counter before the corresponding container stops.
        events = dict(line.split() for line in inside("cat", "/sys/fs/cgroup/memory.events").splitlines())
        assert events["oom_kill"] == "0", events
        return round(int(inside("cat", "/sys/fs/cgroup/memory.peak"))/1024**2, 1)

    def catalog(cached):
        start = time.monotonic()
        headers, body = request("/api/media", cookie=cookie,
                       headers={"X-OnePic-Catalog": "cached"} if cached else {})
        elapsed = round(time.monotonic() - start, 2)
        return json.loads(body), elapsed, len(body), json.loads(headers["X-OnePic-Scan"])

    try:
        compose("config", "--quiet")
        compose("up", "-d", "--pull", "never")
        wait_ready()
        idle = memory()
        mounts = {f[1]: f[3].split(",") for line in inside("cat", "/proc/mounts").splitlines()
                  if len(f := line.split()) >= 4}
        for target in ["/", "/photos"]:
            assert "ro" in mounts[target], target
        inside("sh", "-ec", "test $(id -u) = 1000 && ! touch /photos/canary 2>/dev/null && "
               "test -e /data/library.sqlite && test ! -d /app/dist/demo && "
               "! grep -q colab.research.google.com /app/dist/assets/*.js")
        request("/api/media", 401)
        request("/", 403, headers={"Host": "other.invalid"})
        request("/api/login", 403, data={}, headers={"Origin": "https://other.invalid"})
        code = inside("cat", "/data/setup-code.txt")
        request("/api/setup", 204, data={"username": "owner", "password": password, "code": code})
        inside("sh", "-ec", "test ! -e /data/setup-code.txt")
        cookie = login()
        pages = "/api/v1/media/query"
        request(pages, 401, data={})
        request("/api/v1/resources", 401)
        mount = json.loads(request("/api/v1/folders", cookie=cookie)[1])["folders"][0]
        assert mount["mode"] is None and not mount["selection"]
        assert json.loads(request(pages, cookie=cookie, data={})[1])["total"] == 0
        folder = "/api/v1/folders/" + mount["id"]
        request(folder + "/browse", 401, data={})
        choice = json.loads(request(folder + "/browse", cookie=cookie, data={})[1])["current"]
        assert choice["relative"] == ""
        # The new client never downloads the legacy list. Fetch the latter
        # only as a reference for byte size and ordering on the same dataset.
        start = time.monotonic()
        request(folder, 204, cookie=cookie, data={"mode": "ro", "previous": None, "selection": [choice],
                                                  "revision": mount["revision"]})
        first_body = request(pages, cookie=cookie, data={})[1]
        cold = round(time.monotonic()-start, 2)
        first = json.loads(first_body)
        assert len(first["items"]) == 120 and first["total"] == COUNT and first["videos"] == 2
        rows, _, full_size, initial = catalog(True)
        assert initial["live"] == 1 and initial["added"] == COUNT + 1, initial
        assert len(first_body) < full_size / 50
        assert first["items"] == rows[:120]
        timeline = json.loads(request(pages, cookie=cookie, data={"timeline": True})[1])
        assert sum(m["count"] for m in timeline["months"]) == COUNT
        last_month = timeline["months"][-1]["month"]
        jumped = json.loads(request(pages, cookie=cookie, data={"timeline": True, "startMonth": last_month})[1])
        assert jumped["items"][0]["date"].startswith(last_month)
        assert json.loads(request(pages, cookie=cookie, data={"video": True})[1])["total"] == 2
        last = json.loads(request(pages, cookie=cookie, data={"query": rows[-1]["title"]})[1])
        assert last["items"] == [rows[-1]]
        cursor = first["nextCursor"]
        offset = 120
        while cursor:
            next_page = json.loads(request(pages, cookie=cookie, data={"cursor": cursor})[1])
            items = next_page["items"]
            assert items and items == rows[offset:offset+120]
            offset += len(items)
            cursor = next_page["nextCursor"]
        assert offset == COUNT
        assert len(rows) == COUNT and all(not row["writable"] for row in rows)
        assert len({r["id"] for r in rows}) == len(rows)
        samples = {r["title"]: r for r in rows if r["title"] in targets}
        clip = samples["sample.mp4"]
        api = "/api/v1/previews"

        def status():
            return json.loads(request(api, cookie=cookie)[1])

        def preview(row):
            headers, image = request(row["poster"], cookie=cookie)
            assert headers["Content-Type"] == "image/jpeg"
            assert image[:2] == bytes.fromhex("ffd8") and image[-2:] == bytes.fromhex("ffd9")
            start = image.index(bytes.fromhex("ffc0")) + 5
            width, height = int.from_bytes(image[start+2:start+4], "big"), int.from_bytes(image[start:start+2], "big")
            assert 1 <= max(width, height) <= 480, (width, height)
            if row["title"] == "sample.mp4":
                assert float(headers["X-OnePic-Duration"]) == 16
            return headers["X-OnePic-Cache"], image

        assert all(row["poster"].startswith(api + "/") for row in rows)
        assert not status()["count"] and not status()["running"] and not status()["queued"]
        request(clip["poster"], 401)
        started = time.monotonic()
        with ThreadPoolExecutor(max_workers=4) as pool:
            frames = list(pool.map(preview, samples.values()))
        generated = round(time.monotonic() - started, 2)
        assert all(flag == "miss" for flag, _ in frames)
        assert status()["count"] == len(targets) == 5
        phone = samples["phone.HEIC"]
        assert phone["date"] == "2024-02-29" and phone["camera"]["iso"] == 125
        assert phone["live"]["title"] == "clip.MOV"
        for route in [phone["display"], phone["live"]["fallback"], phone["live"]["url"]]:
            request(route, 401)
        assert request(phone["url"], cookie=cookie)[1] == source.read_bytes()
        assert request(phone["live"]["url"], cookie=cookie)[1] == movie
        headers, image = request(phone["display"], cookie=cookie)
        assert headers["X-OnePic-Cache"] == "transient" and b"Exif" not in image
        offset = image.index(bytes.fromhex("ffc0")) + 5
        assert image[offset:offset+4] == bytes.fromhex("05a00780")  # 1920 x 1440
        headers, playback = request(phone["live"]["fallback"], cookie=cookie)
        assert headers["Content-Type"] == "video/mp4" and playback[4:8] == b"ftyp" and b"mdat" in playback
        assert b"content.identifier" not in playback
        assert status()["count"] == 5
        for item, (_, image) in zip(samples.values(), frames):
            assert preview(item) == ("hit", image)
        assert (data / "previews.sqlite").is_file()
        assert len(list(photos.iterdir())) == COUNT + 1
        request(next(r for r in rows if r["title"].startswith("sample-"))["poster"], 422, cookie=cookie)
        part = request(clip["url"], 206, cookie=cookie, headers={"Range": "bytes=120-289"})[1]
        assert part == SAMPLE.read_bytes()[120:290]
        request("/api/v1/media/" + clip["id"] + "/trash", 403, cookie=cookie,
                data={"version": clip["version"], "confirm": "trash"})
        # A photograph with the same Chinese text as the video at 8 s.
        still = inside("sh", "-ec", "ffmpeg -loglevel error -ss 8 -i /photos/sample.mp4 "
                       "-threads 1 -frames:v 1 -f image2pipe -c:v png pipe:1 | base64")
        (photos / "later.png").write_bytes(base64.b64decode(still))
        start = time.monotonic()
        assert request(pages, cookie=cookie, data={})[1] == first_body
        warm = round(time.monotonic()-start, 4)
        rows, refreshed, _, stats = catalog(False)
        assert stats == {"added": 1, "updated": 0, "removed": 0, "reused": COUNT + 1, "live": 1}, stats
        request(pages, 409, cookie=cookie, data={"cursor": first["nextCursor"]})
        assert len(rows) == COUNT + 1
        assert (photos / "sample.mp4").read_bytes() == SAMPLE.read_bytes()
        assert (data / "library.sqlite").exists()
        assert not json.loads(request("/api/v1/ocr", cookie=cookie)[1])["engine"]
        # A second session should see one Live Photo after merging the old
        # MOV selection and the photo. No originals are written, even on delete.
        collections = "/api/v1/collections"
        request(collections, 401)
        session = login()
        merge = {"action": "merge", "confirm": "merge", "favorites": [phone["live"]["id"], phone["id"]],
                 "albums": [{"name": "Live", "ids": [phone["id"], clip["id"]]}]}
        imported = json.loads(request(collections, cookie=cookie, data=merge)[1])
        assert imported["stats"] == {"added": 3, "skipped": 0, "created": 1}
        assert json.loads(request(collections, cookie=session, data=merge)[1])["revision"] == imported["revision"]
        album = imported["albums"][0]["id"]
        selected = {"kind": "live", "collection": album, "from": "2024-02-29", "to": "2024-02-29"}
        visible = json.loads(request(pages, cookie=session, data=selected)[1])
        assert visible["total"] == 1 and visible["items"][0]["id"] == phone["id"]
        assert sorted(visible["items"][0]["collections"]) == sorted([album, "favorites"])
        mixed = json.loads(request(pages, cookie=session, data={"collection": album})[1])
        assert mixed["total"] == 2 and mixed["videos"] == 1
        assert {item["id"] for item in mixed["items"]} == {phone["id"], clip["id"]}

        install = "/api/v1/plugins/ocr/install"
        ocr = "/api/v1/ocr"
        search = "/api/v1/search/ocr"
        request(install, 401, data={"action": "install"})
        request(install, 400, cookie=cookie, data={"action": "install"})
        request(install, 403, cookie=cookie, data={"action": "install", "confirm": "install"},
                headers={"Origin": "https://other.invalid"})

        def configure(action):
            return json.loads(request(install, cookie=cookie, data={"action": action, "confirm": action})[1])

        enabled = configure("install")
        assert enabled["engine"] == enabled["bundled"] and enabled["photos"] and not enabled["jobs"]
        photo = next(item for item in rows if item["title"] == "later.png")
        started = time.monotonic()
        for item in (photo, clip):
            request(ocr + "/" + item["id"], cookie=cookie, data={})
        while True:
            jobs = json.loads(request(ocr, cookie=cookie)[1])["jobs"]
            assert len(jobs) == 2 and all(j["state"] != "failed" for j in jobs), jobs
            if all(j["state"] == "complete" for j in jobs):
                break
            assert time.monotonic() - started < 180, jobs
            time.sleep(.5)
        ocr_seconds = round(time.monotonic() - started, 2)
        hits = json.loads(request(search, cookie=session, data={"query": "海边"})[1])["hits"]
        assert {(photo["id"], 0), (clip["id"], 8000)} <= {(h["mediaId"], h["atMs"]) for h in hits}, hits
        request(hits[0]["preview"], cookie=session)
        # Exercise actual scene detection in both resource profiles, without the AI service.
        inference = "/api/v1/inference"
        details = "/api/v1/media/insights"
        scene_batch = "/api/v1/scenes/batch"
        selected_clip = {"id": clip["id"], "version": clip["version"], "timelineAt": 0}
        request(scene_batch, 401, data={"action": "start", "scope": "all"})
        request(details, 400, cookie=cookie, data=dict(selected_clip, timelineAt=-1))
        request(inference, cookie=cookie, data={"target": "scenes", "action": "install"})
        started = time.monotonic()
        admitted = json.loads(request(scene_batch, cookie=cookie, data={"action": "start", "scope": "all"})[1])
        assert admitted["added"] == 2, admitted
        while True:
            timeline = json.loads(request(details, cookie=cookie, data=selected_clip)[1])
            index = timeline["scenes"]
            if index["state"] == "complete":
                break
            assert index["state"] != "failed" and time.monotonic() - started < 120, index
            time.sleep(.5)
        assert [row["atMs"] for row in index["entries"]] == [0, 4000, 8000, 12000]
        assert index["entries"][-1]["endMs"] == 16000
        shot = index["entries"][2]["preview"]
        request(shot, 401)
        request(shot.replace("/8000.jpg", "/8010.jpg"), 404, cookie=cookie)
        assert request(shot, cookie=cookie)[1].startswith(bytes.fromhex("ffd8"))
        assert any(hit["atMs"] == 8000 for hit in timeline["text"]["entries"])
        peak = memory()
        memory_limit = inside("cat", "/sys/fs/cgroup/memory.max")
        cpu = inside("cat", "/sys/fs/cgroup/cpu.max")
        limits = memory_limit == str(memory_mib * 1024**2) and cpu.split() == [str(int(core_limit * 100000)), "100000"]
        if os.getenv("ONEPIC_REQUIRE_LIMITS") == "1":
            assert limits, (memory_limit, cpu)
        report = {"ocrSeconds": ocr_seconds, "files": COUNT + 1, "items": COUNT, "reused": stats["reused"], "idleMiB": idle["VmRSS"], "processPeakMiB": peak["VmHWM"],
                  "coldPageSeconds": cold, "cachedPageSeconds": warm, "refreshSeconds": refreshed,
                  "fullListBytes": full_size, "firstPageBytes": len(first_body),
                  "limitsVerified": limits, "previewSeconds": generated, "previews": len(frames),
                  "inputBytes": sum(r["bytes"] for r in samples.values()),
                  "previewBytes": sum(len(img) for _, img in frames)}
        metrics = json.loads(request("/api/v1/resources", cookie=cookie)[1])
        policy = metrics["workload"]
        assert policy["mode"] == "auto" and 1 <= policy["peak"] <= (1 if small else 2)
        report.update(cpuLimit=core_limit, memoryLimitMiB=memory_mib, peakJobs=policy["peak"])
        assert metrics["disk"]["total"] > 0 and metrics["libraryBytes"] > 0
        for worker in metrics["workers"].values():
            assert worker["startedAt"] and worker["busyMs"] > 0
        if limits:
            container = metrics["container"]
            assert container["isolated"] and container["cores"] == core_limit
            assert container["memory"]["total"] == memory_mib * 1024**2
            report["beforeRestartPeakMiB"] = checked_peak()
        request("/api/v1/resources", cookie=cookie, data={"mode": "eco"})
        compose("restart", "onepic")
        wait_ready()
        request("/api/media", 401, cookie=cookie)
        cookie = login()
        policy = json.loads(request("/api/v1/resources", cookie=cookie)[1])["workload"]
        assert policy["mode"] == "eco" and policy["slots"] == 1
        request("/api/v1/resources", cookie=cookie, data={"mode": "auto"})
        saved = json.loads(request("/api/v1/folders", cookie=cookie)[1])["folders"][0]
        assert saved["mode"] == "ro" and saved["selection"] == [choice]
        _, _, _, stats = catalog(True)
        assert stats["reused"] == COUNT + 2 and stats["live"] == 1
        assert len(json.loads(request(ocr, cookie=cookie)[1])["jobs"]) == 2
        assert json.loads(request(details, cookie=cookie, data=selected_clip)[1])["scenes"] == index
        request(inference, cookie=cookie, data={"target": "scenes", "action": "uninstall"})
        request(shot, 404, cookie=cookie)
        assert not configure("uninstall")["engine"]
        request(hits[0]["preview"], 404, cookie=cookie)
        request(search, 404, cookie=cookie, data={"query": "海边"})
        assert len(configure("install")["jobs"]) == 2
        assert json.loads(request(search, cookie=cookie, data={"query": "海边"})[1])["hits"] == hits
        assert preview(clip)[0] == "hit" and preview(phone)[0] == "hit"
        assert json.loads(request(pages, cookie=cookie, data=selected)[1]) == visible
        request(collections, cookie=cookie, data={"action": "delete", "album": album,
                                                 "revision": imported["revision"], "confirm": "delete"})
        assert json.loads(request(pages, cookie=cookie, data={"collection": "favorites"})[1])["total"] == 1
        assert (photos / "phone.HEIC").read_bytes() == source.read_bytes()
        assert (photos / "clip.MOV").read_bytes() == movie
        request(api, cookie=cookie, data={"action": "clear", "confirm": True})
        assert status()["count"] == 0 and (photos / "sample.mp4").read_bytes() == SAMPLE.read_bytes()
        # Bulk admission must not decode ten thousand synthetic originals.
        request("/api/v1/plugins/ocr", cookie=cookie, data={"suspended": True})
        batch = {"action": "start", "kind": "all", "scope": "all", "auto": False}
        started = time.monotonic()
        added = json.loads(request(ocr + "/batch", cookie=cookie, data=batch)[1])["added"]
        report["batchSeconds"] = round(time.monotonic()-started, 2)
        assert added == COUNT - 1
        assert json.loads(request(ocr + "/batch", cookie=cookie, data=batch)[1])["added"] == 0
        compact = request(ocr + "/status", cookie=cookie, data={"ids": [clip["id"]]})[1]
        assert len(compact) < 1024 and json.loads(compact)["counts"] == {"complete": 2, "queued": added}
        report["queued"] = added
        report["progressBytes"] = len(compact)
        if limits:
            report["afterRestartPeakMiB"] = checked_peak()
            report["cgroupPeakMiB"] = max(report["beforeRestartPeakMiB"], report["afterRestartPeakMiB"])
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
