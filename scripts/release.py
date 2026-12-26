"""Publish a tested One Pic version and its static demo from one clean checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import zipfile
from urllib.error import HTTPError
from urllib.request import Request, urlopen

REPO = "qqxx6661/one-pic"
BRANCH = "feat/gallery-prototype"
ASSETS_BRANCH = "ci/release-assets"
SITE = "https://qqxx6661.github.io/one-pic/"
ACCEPT = ", ".join(["application/vnd.oci.image.manifest.v1+json",
                    "application/vnd.docker.distribution.manifest.v2+json"])


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def remote_head():
    return output("git", "ls-remote", "--exit-code", "origin", "refs/heads/" + BRANCH).split()[0]


def clean(sha):
    require(output("git", "rev-parse", "HEAD") == sha and not output("git", "status", "--porcelain"),
            "Release checkout changed. Commit or set aside local changes before publishing.")


def get(url, token=None):
    request = Request(url, headers={"Cache-Control": "no-cache"})
    if token:
        request.add_header("Accept", ACCEPT)
        # A blob can redirect to a CDN. Only GHCR needs the anonymous pull token.
        request.add_unredirected_header("Authorization", "Bearer " + token)
    with urlopen(request, timeout=30) as response:
        return response.read()


def registry():
    token = json.loads(get(f"https://ghcr.io/token?service=ghcr.io&scope=repository:{REPO}:pull"))["token"]
    return lambda path: get(f"https://ghcr.io/v2/{REPO}/{path}", token)


def check_images(version, sha):
    read = registry()
    main = read("manifests/" + version)
    for tag in ("latest", "sha-" + sha[:12]):
        require(read("manifests/" + tag) == main, f"{tag} does not point to {version}")
    for tag, raw in [(version, main), ("ai-" + version, read("manifests/ai-" + version))]:
        digest = json.loads(raw)["config"]["digest"]
        config = read("blobs/" + digest)
        require("sha256:" + hashlib.sha256(config).hexdigest() == digest, f"Invalid config for {tag}")
        labels = json.loads(config)["config"]["Labels"]
        require(labels["org.opencontainers.image.version"] == version and
                labels["org.opencontainers.image.revision"] == sha, f"Unexpected image for {tag}")
        print(f"Verified anonymous GHCR access to {tag} at {sha[:12]}", flush=True)


def publish_images(version, sha):
    if remote_head() != sha:
        read = registry()
        for tag in (version, "ai-" + version):
            try:
                read("manifests/" + tag)
            except HTTPError as error:
                if error.code != 404:
                    raise
            else:
                raise SystemExit(f"{tag} already exists. Use a new release version.")
        clean(sha)
        subprocess.run(["git", "push", "origin", sha + ":refs/heads/" + BRANCH], check=True)
    wait_workflow("test.yml", BRANCH, sha)


def wait_workflow(workflow, branch, sha):
    # A retry after a partial release can reuse the successful build for this exact commit.
    for _ in range(24):
        runs = json.loads(output("gh", "run", "list", "-R", REPO, "--workflow", workflow,
                                 "--branch", branch, "--event", "push", "--commit", sha,
                                 "--json", "databaseId,status,conclusion", "--limit", "1"))
        if runs:
            run = runs[0]
            if run["status"] != "completed":
                subprocess.run(["gh", "run", "watch", "-R", REPO, str(run["databaseId"]),
                                "--interval", "15", "--exit-status"], check=True)
            else:
                require(run["conclusion"] == "success", f"Build {run['databaseId']} did not succeed.")
            return
        time.sleep(5)
    raise SystemExit("No release workflow found for " + sha)


def check_pages(version):
    root = Path("dist-demo")
    files = [root / "index.html", *sorted((root / "assets").glob("index-*"))]
    require(any(f.suffix == ".js" for f in files), "Missing demo application")
    for _ in range(36):
        try:
            if all(get(SITE + ("" if f.name == "index.html" else str(f.relative_to(root))) +
                       "?v=" + version) == f.read_bytes() for f in files):
                print(f"Verified Pages HTML, JS and CSS at {SITE}?v={version}")
                return
        except OSError:
            pass  # New assets may not be available at all CDN edges yet.
        time.sleep(10)
    raise SystemExit("Pages does not match this demo build. Check the gh-pages deployment.")


# Build artifacts are collected only from the same tested commit as the images.
DESKTOP = {
    "mac.yml": {"OnePic-Mac-ARM64": "OnePic-Mac-arm64.zip", "OnePic-Mac-X64": "OnePic-Mac-x64.zip"},
    "windows.yml": {"OnePic-Windows-X64": "OnePic-Windows-x64-Setup.exe"},
}
SOURCE = "ffmpeg-7.1.5.tar.xz"


def github(path):
    return json.loads(output("gh", "api", "repos/" + REPO + "/" + path))


def desktop_runs(sha):
    for _ in range(120):
        runs = github("actions/runs?head_sha=" + sha + "&branch=" + BRANCH + "&event=push")["workflow_runs"]
        builds = {r["path"].split("/")[-1]: r for r in runs if r["head_sha"] == sha}
        for job in DESKTOP:
            if job in builds and builds[job]["status"] == "completed":
                require(builds[job]["conclusion"] == "success", "Check " + builds[job]["html_url"])
        if all(builds.get(job, {}).get("conclusion") == "success" for job in DESKTOP):
            return builds
        time.sleep(15)
    raise SystemExit("Desktop builds still pending for " + sha)


def release_assets(version, sha, check):
    tag = "v" + version
    expected = {name for artifacts in DESKTOP.values() for name in artifacts.values()}
    expected.update({SOURCE, "SHA256SUMS.txt"})
    ref = "refs/tags/" + tag
    head = output("git", "ls-remote", "--refs", "origin", ref)
    if not head and not check:
        runs = desktop_runs(sha)
        with tempfile.TemporaryDirectory(prefix="onepic-release-") as folder:
            root = Path(folder)
            for job, artifacts in DESKTOP.items():
                for label, name in artifacts.items():
                    subprocess.run(["gh", "run", "download", str(runs[job]["id"]), "-R", REPO,
                                    "-n", label, "-D", folder], check=True)
                    path = root / name
                    require(path.is_file() and path.stat().st_size > 10_000_000, "Missing " + name)
                    if name.endswith(".zip"):
                        with zipfile.ZipFile(path) as z:
                            require(z.testzip() is None and "One Pic.app/Contents/MacOS/OnePic" in z.namelist(),
                                    "Bad Mac package")
                    else:
                        with path.open("rb") as f:
                            require(f.read(2) == b"MZ", "Bad Windows package")
            # Offer corresponding unmodified LGPL decoder source alongside binaries.
            source = get("https://ffmpeg.org/releases/" + SOURCE)
            require(hashlib.sha256(source).hexdigest() ==
                    "de668509caf9e35e3cd162473441fdb29538c6d96ed080292b3cf9e6fc5d558f", "Wrong FFmpeg source")
            (root / SOURCE).write_bytes(source)
            sums = {name: hashlib.sha256((root / name).read_bytes()).hexdigest()
                    for name in sorted(expected - {"SHA256SUMS.txt"})}
            (root / "SHA256SUMS.txt").write_text("".join(h + "  " + n + "\n" for n, h in sums.items()))
            notes = root / "notes.md"
            notes.write_text(f"""[在线演示]({SITE}?v={version}#plugins) · [升级与权限](https://github.com/{REPO}/blob/{tag}/docs/nas.md) · [整理指南](https://github.com/{REPO}/blob/{tag}/docs/filing.md)

- **上传识别历史图库**：上传完成与预检（`preflight`）现复用历史扫描图库的文件 SHA-256 摘要，按账号权限与空间严格隔离；跨相册上传保留归档意图，原件变更或同名不同内容不会误跳过，并修复并发同内容上传竞态。文件摘要持久化已与视觉解码分离，解码失败也会保留摘要。
- **查重覆盖与实况完整性**：插件中心显式展示已检测 / 可处理总数、未加入、排队中与失败数，明确区分「尚未检测历史照片」与「已比对无匹配」。查重分组区分实况照片「整套一致」「配套视频不同」「部分缺少实况视频」，保留实况回收保护。
- **更准确的相似候选与画面一致层**：修复低对比度判定的参数顺序依赖（完全对称）；按亮度区间联合索引与更高候选预算解决 16 位分桶拥挤截断，并在相似分组中标注「画面完全一致（仅元数据或编码不同）」。
- **共享目录保护（仅标记）**：在「文件夹管理 → 扫描范围与系统授权」可按来源开启共享目录保护（亦支持 `ONEPIC_MOUNTS` 的 `shared: true`），与 Immich 等外部图库共用目录时禁止物理移动与移入回收站，仅保留浏览与查重标记。
- NAS 和 Linux x86-64 使用 `ghcr.io/{REPO}:{version}`。已启用本地推理时同步更新 `ghcr.io/{REPO}:ai-{version}`。保留原配置、媒体挂载和数据目录。
- macOS 14 起，Apple 芯片选 arm64，Intel 选 x64。Windows 10 2004 起选 x64 安装包，需 WebView2。
- 桌面构建尚未公证或使用商业证书签名，系统可能拦截。建议先用测试目录验收，并核对 SHA256SUMS.txt。
""")
            clean(sha)
            require(remote_head() == sha, "Release branch changed")
            subprocess.run(["gh", "release", "create", tag, "-R", REPO, "--target", sha,
                            "--title", "One Pic " + version, "--notes-file", str(notes),
                            *[str(root / name) for name in sorted(expected)]], check=True)
            for asset in github("releases/tags/" + tag)["assets"]:
                name = asset["name"]
                if name in expected and asset.get("digest"):
                    digest = hashlib.sha256((root / name).read_bytes()).hexdigest()
                    require(asset["digest"] == "sha256:" + digest, "Upload mismatch " + name)
    require(output("git", "ls-remote", "--refs", "origin", ref).split()[:1] == [sha], "Wrong release tag")
    release = github("releases/tags/" + tag)
    require(not release["draft"] and not release["prerelease"] and
            {a["name"] for a in release["assets"] if a["state"] == "uploaded"} >= expected,
            "Incomplete release " + tag)
    print("Verified release", release["html_url"])


def publish_desktop(version, sha):
    # Keep attachment uploads on GitHub. Some authenticated environments support
    # git and api.github.com but cannot authenticate against uploads.github.com.
    if output("git", "ls-remote", "--refs", "origin", "refs/tags/v" + version):
        return  # Always validate existing tags and assets in the caller.
    desktop_runs(sha)
    clean(sha)
    require(remote_head() == sha, "Release branch changed")
    ref = "refs/heads/" + ASSETS_BRANCH
    if output("git", "ls-remote", "--refs", "origin", ref).split()[:1] != [sha]:
        subprocess.run(["git", "push", "origin", sha + ":" + ref], check=True)
    wait_workflow("release.yml", ASSETS_BRANCH, sha)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Verify an existing release without pushing")
    check = parser.parse_args().check
    version = json.loads(Path("package.json").read_text())["version"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version), "Expected a stable package version")
    sha = remote_head() if check else output("git", "rev-parse", "HEAD")
    if not check:
        origin = output("git", "remote", "get-url", "--push", "origin").removesuffix(".git")
        require(origin in (f"https://github.com/{REPO}", f"git@github.com:{REPO}", f"ssh://git@github.com/{REPO}"),
                f"Expected origin to point to {REPO}")
        clean(sha)
        subprocess.run(["gh", "api", "--silent", "repos/" + REPO], check=True)
    subprocess.run(["npm", "run", "build:demo"], check=True)
    if not check:
        publish_images(version, sha)
    check_images(version, sha)
    if not check:
        clean(sha)
        require(remote_head() == sha, "A newer release has superseded this one.")
        # The branch-based Pages build needs the maintainer's git push, not GITHUB_TOKEN.
        subprocess.run(["npm", "run", "publish:demo"], check=True,
                       env={**os.environ, "ONEPIC_RELEASE_SHA": sha,
                            "GIT_AUTHOR_NAME": "qqxx6661", "GIT_COMMITTER_NAME": "qqxx6661",
                            "GIT_AUTHOR_EMAIL": "qqxx6661@users.noreply.github.com",
                            "GIT_COMMITTER_EMAIL": "qqxx6661@users.noreply.github.com"})
    check_pages(version)
    if not check:
        publish_desktop(version, sha)
    release_assets(version, sha, True)


if __name__ == "__main__":
    main()
