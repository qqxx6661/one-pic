"""One isolated CPU model at a time, reachable only over a private Unix socket."""
import json
import multiprocessing as mp
import os
from pathlib import Path
import socketserver
import threading
import time

ROOT = Path(os.environ.get("ONEPIC_MODELS", "/models"))
SOCKET = Path(os.environ.get("ONEPIC_SOCKET", "/run/onepic-ai/worker.sock"))
TEMP = Path(os.environ.get("ONEPIC_SCRATCH", "/tmp/onepic"))
CLOCK = os.sysconf("SC_CLK_TCK")
IDLE = 45
LIMITS = {"video": 512 * 1024, "vision": 512 * 1024, "text": 1024, "ocr": 4 * 1024**2, "faces": 2 * 1024**2}
TIMEOUTS = {"video": 30, "vision": 30, "text": 30, "ocr": 90, "faces": 45}
STARTUP_TIMEOUT = 45
METERS = {k: dict(cpuMs=0, busyMs=0, peakRss=0, startedAt=None, calls=0, failures=0)
          for k in ("enhanced", "vision", "video", "faces")}


def encode(value):
    return json.dumps(value, allow_nan=False, separators=(",", ":")).encode()


def worker(pipe, kind, tmp):
    os.environ.update(TMPDIR=str(tmp), HOME=str(tmp), XDG_CACHE_HOME=str(tmp),
                      OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1", MKL_NUM_THREADS="1")
    os.nice(10)
    from model import load
    run = load(kind, ROOT)
    pipe.send_bytes(b"ready")
    while True:
        data = pipe.recv_bytes()
        try:
            result = encode(run(data))
        except Exception:
            result = b'null'
        pipe.send_bytes(result)


class Session:
    def __init__(self, kind, key):
        self.kind = kind
        self.key = key
        self.scratch = "enhanced" if kind == "ocr" else "faces" if kind == "faces" else "vision"
        ctx = mp.get_context("spawn")
        self.pipe, other = ctx.Pipe()
        self.process = ctx.Process(target=worker, args=(other, kind, TEMP / self.scratch), daemon=True)
        self.process.start()
        self.ready = False
        self.last_cpu = 0
        self.busy = None
        self.last = time.monotonic()
        METERS[self.key]["startedAt"] = int(time.time() * 1000)

    def sample(self):
        # Sample before transferring ownership of the shared visual process.
        proc = Path("/proc") / str(self.process.pid)
        meter = METERS[self.key]
        try:
            ticks = (proc / "stat").read_text().rsplit(")", 1)[1].split()
            cpu = (int(ticks[11]) + int(ticks[12])) * 1000 // CLOCK
            meter["cpuMs"] += max(0, cpu - self.last_cpu)
            self.last_cpu = cpu
            fields = {line.split(":")[0]: int(line.split()[1]) * 1024
                      for line in (proc / "status").read_text().splitlines()
                      if line.startswith(("VmRSS:", "VmHWM:"))}
            meter["peakRss"] = max(meter["peakRss"], fields.get("VmRSS", 0))
            return fields.get("VmRSS")
        except (OSError, ValueError, IndexError):
            return None

    def close(self):
        self.sample()
        self.process.kill()
        self.process.join()
        self.pipe.close()
        self.process.close()


# The dispatch lock serializes actual inference. Sampling stays responsive
# during model loading and recognition. No file paths or text are logged.
dispatch = threading.Lock()
stats = threading.Lock()
session = None


def snapshot():
    with stats:
        rss = session.sample() if session else None
        result = {}
        for key, meter in METERS.items():
            resident = session and session.key == key
            start = session.busy if resident else None
            # The shared model's resident memory and scratch files are charged
            # to its last caller only. Never sum them twice across tabs.
            visual_owner = session.key if session and session.key == "video" else "vision"
            directory = "vision" if key in ("vision", "video") else key
            scratch = []
            if directory != "vision" or key == visual_owner:
                scratch = [f.stat().st_size for f in (TEMP / directory).rglob("*")
                           if not f.is_symlink() and f.is_file()]
            result[key] = dict(meter, rss=rss if resident else 0, loaded=bool(resident),
                               running=start is not None, tempBytes=sum(scratch), tempFiles=len(scratch))
            if start is not None:
                result[key]["busyMs"] += int((time.monotonic() - start) * 1000)
        return encode(result)


def infer(kind, data):
    global session
    key = "enhanced" if kind == "ocr" else "faces" if kind == "faces" else "video" if kind == "video" else "vision"
    if kind == "video":
        kind = "vision"
    with dispatch:
        with stats:
            if session and (session.kind != kind or not session.process.is_alive()):
                session.close()
                session = None
            if not session:
                session = Session(kind, key)
            elif session.key != key:
                session.sample()
                session.key = key
                METERS[key]["startedAt"] = int(time.time() * 1000)
            session.busy = time.monotonic()
            meter = METERS[session.key]
            meter["calls"] += 1
        result = None
        timed_out = False
        try:
            if not session.ready:
                if not session.pipe.poll(STARTUP_TIMEOUT) or session.pipe.recv_bytes(16) != b"ready":
                    timed_out = True
                    raise TimeoutError("Worker startup timeout")
                session.ready = True
            session.pipe.send_bytes(data)
            if session.pipe.poll(TIMEOUTS.get(kind, 30)):
                result = session.pipe.recv_bytes(256 * 1024)
            else:
                timed_out = True
                raise TimeoutError("Inference timeout")
            if not result or result == b"null":
                raise ValueError("No result")
            return result
        finally:
            with stats:
                session.last = time.monotonic()
                meter["busyMs"] += int(1000 * (session.last - session.busy))
                session.busy = None
                session.sample()
                if not result or result == b"null":
                    meter["failures"] += 1
                if not result or timed_out:
                    session.close()
                    session = None


class Handler(socketserver.StreamRequestHandler):
    timeout = 10

    def handle(self):
        try:
            kind, size = self.rfile.readline(48).decode("ascii").split()
            n = int(size)
            if kind == "status" and not n:
                result = snapshot()
            elif 0 < n <= LIMITS.get(kind, 0):
                data = self.rfile.read(n)
                if len(data) != n:
                    return
                try:
                    result = infer(kind, data)
                except TimeoutError:
                    self.wfile.write(b'{"error":"timeout"}')
                    return
            else:
                return
            self.wfile.write(result)
        except Exception:
            # A failed request closes with an empty response.
            return


class Server(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True

    def service_actions(self):
        global session
        with stats:
            if session and session.busy is None and time.monotonic() - session.last >= IDLE:
                session.close()
                session = None


if __name__ == "__main__":
    for plugin in METERS:
        (TEMP / plugin).mkdir(parents=True, exist_ok=True)
    if SOCKET.is_socket():
        SOCKET.unlink()
    with Server(str(SOCKET), Handler) as server:
        # One dedicated volume shared with a read-only client of any NAS UID.
        SOCKET.chmod(0o666)
        server.serve_forever(poll_interval=2)
