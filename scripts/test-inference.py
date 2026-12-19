"""Two-container regression test. Uses only generated text and public demo images."""
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def check(root):
    photos = root / "photos"
    charts = photos / "charts"
    samples = photos / "samples"
    data = root / "state"
    samples.mkdir(parents=True)
    data.mkdir()
    data.chmod(0o733)
    secret = root / "test-password"
    secret.write_text(secrets.token_hex(20))
    secret.chmod(0o444)
    subprocess.run([sys.executable, ROOT / "scripts/ocr-fixtures.py", charts], check=True)
    both = photos / "mixed-queue"
    both.mkdir()
    for lang in ("zh", "en", "mixed"):
        for variant in (1, 3):
            name = f"{lang}-{variant}.jpg"
            shutil.copyfile(charts / name, both / name)
    for chart in charts.glob("*.jpg"):
        shutil.copyfile(chart, samples / chart.name)
    for n in range(18):
        shutil.copyfile(ROOT / f"public/demo/{n}.webp", samples / f"{n}.webp")
    env = dict(os.environ, ONEPIC_IMAGE="onepic:0.12-nas", ONEPIC_AI_IMAGE="onepic:0.12-ai",
               ONEPIC_UID="1000", ONEPIC_GID="1000", ONEPIC_IP="127.0.0.1",
               ONEPIC_PHOTOS=str(photos), ONEPIC_STATE=str(data), ONEPIC_SECRET=str(secret))
    cmd = ["docker", "compose", "-p", "ai-test-" + secrets.token_hex(5),
           "-f", ROOT / "compose.yaml", "-f", ROOT / "compose.ai.yaml"]

    def compose(*args, **opts):
        return subprocess.run(cmd + list(args), env=env, check=True, **opts)

    try:
        compose("up", "-d", "--pull", "never")
        compose("exec", "-T", "onepic", "node", "--input-type=module", "-", input=b"""
import {localInference} from './server/inference.mjs'
import {setTimeout as sleep} from 'node:timers/promises'
const ai=localInference()
for(let i=0;i<50;i++){
  if(await ai.status()) process.exit(0)
  await sleep(250)
}
throw Error('Inference socket unavailable')
""")
        for suite, path in [("ocr-accuracy", "charts"), ("vision-accuracy", "samples"),
                            ("video-vision", "samples"), ("mixed-queue", "mixed-queue")]:
            result = compose("exec", "-T", "onepic", "node", "--input-type=module", "-", "/photos/" + path,
                             input=(ROOT / f"scripts/{suite}.mjs").read_bytes(),
                             stdout=subprocess.PIPE, timeout=300)
            for line in result.stdout.decode().splitlines():
                print(line)
                if " CER " in line or line.startswith(("Semantic search", "Inference meters", "Mixed queues")):
                    print("::notice title=One Pic AI::" + line)
        current = compose("ps", "-q", "onepic-ai", capture_output=True, text=True).stdout.strip()
        state = subprocess.check_output(["docker", "inspect", "--format",
                                         "{{.HostConfig.NetworkMode}} {{.RestartCount}} {{.HostConfig.Memory}}", current])
        assert state.strip() == b"none 0 939524096", state
        for service in ("onepic", "onepic-ai"):
            probe = compose("exec", "-T", service, "cat", "/sys/fs/cgroup/memory.events",
                            capture_output=True, text=True).stdout
            assert "oom 0\n" in probe and "oom_kill 0\n" in probe, probe
            peak = compose("exec", "-T", service, "cat", "/sys/fs/cgroup/memory.peak",
                           capture_output=True, text=True).stdout
            print(f"::notice title=One Pic AI::{service} cgroup peak {int(peak)/1024**2:.1f} MiB")
    except Exception:
        compose("logs", "--tail", "20")
        raise
    finally:
        compose("down", "--volumes", "--timeout", "4")


if __name__ == "__main__":
    os.umask(0o022)
    with tempfile.TemporaryDirectory(prefix="onepic-ml-test-") as private:
        check(Path(private))
