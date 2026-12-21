"""Publish a tested One Pic version and its static demo from one clean checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

REPO = "qqxx6661/one-pic"
BRANCH = "feat/gallery-prototype"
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
    # A retry after a partial release can reuse the successful build for this exact commit.
    for _ in range(24):
        runs = json.loads(output("gh", "run", "list", "-R", REPO, "--workflow", "test.yml",
                                 "--branch", BRANCH, "--event", "push", "--commit", sha,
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


if __name__ == "__main__":
    main()
