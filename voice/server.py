"""Glass House's voice, on this Mac (docs/voice.md says why here and not in its computer).

One small HTTP service on 127.0.0.1 only. The keeper serves it to the Mac app and, through the
phone's tokened door, to the phone, under /voice/. Nothing else reaches it.

  GET  /health   {"ready", "loaded", "voice", ...}; never loads a model
  POST /hear     body: a 16-bit PCM WAV (any rate, mono or not) -> {"text", "seconds", "took"}
                 header X-Glass-House-Source says where the audio came from ("mic", or
                 "file:<name>" when a test feeds a recorded clip); it is written to the log
  POST /speak    {"text", "voice"?, "for"?} -> audio/wav, 16-bit mono, in the chosen voice. With
                 "for": "talk" (voice mode in the apps) it is spoken in the talking voice,
                 GLASS_HOUSE_TALK_VOICE: VibeVoice (Emma) on the Mac Studio's inference gateway,
                 which reads a sentence in well under a second; without it (narration for videos,
                 vm/makes.mjs) in the cloned voice below. With "stream": true as well, the talking
                 voice comes back in HTTP chunks as it is made (a WAV header with placeholder
                 lengths, then 16-bit samples), its first sound in about 0.15 s
  POST /live?session=<id>[&final=1]
                 body: about a quarter second of 16 kHz mono 16-bit PCM, as the mic records it ->
                 {"committed", "partial", "text", "seconds", "final"}: the words so far, from the Mac
                 Studio's live transcription on its inference gateway (Parakeet, GLASS_HOUSE_LIVE_MODEL),
                 about 0.15 s an update; the page streams the mic here while he speaks (27 Nov)
  POST /warm     {"what": "talk" | "speak" | "hear"} -> loads that model now, answers at once; the
                 page sends "talk" when the speaker is switched on or a run starts, so the first
                 spoken word does not also wait for the load

The models are held only while they are used. They live in a worker process (this file run
with --worker), started on the first request and told to exit after GLASS_HOUSE_VOICE_IDLE
seconds (default 180) with nothing asked of it; its exit gives every byte back to macOS, which
dropping the models inside one long-lived process did not promise. The front holds no model.
Measured 23 Nov 2026: the voice held 5-8 GB while idle and pushed the Mac into swap.

Speech to text is Parakeet TDT 0.6B v3; the voice is Qwen3-TTS-12Hz-0.6B-Base cloning a short
clip in voice/voices/ (<name>.wav + <name>.txt). The voice is one setting, GLASS_HOUSE_VOICE.
model.generate is called directly, passing only the text, language and clip, so Qwen keeps its
own sampling settings; mlx_audio.server would override them (found in Pet and Lumen, from whose
voice code this is borrowed).

Run: voice/venv/bin/python voice/server.py   (the keeper starts it; port GLASS_HOUSE_VOICE_PORT)
"""

import base64
import io
import json
import os
import subprocess
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DEBUG = os.environ.get("GLASS_HOUSE_VOICE_DEBUG") == "1"
HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("GLASS_HOUSE_VOICE_PORT", "4874"))
TTS_MODEL = os.environ.get("GLASS_HOUSE_TTS_MODEL", "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16")
STT_MODEL = os.environ.get("GLASS_HOUSE_STT_MODEL", "mlx-community/parakeet-tdt-0.6b-v3")
VOICE = os.environ.get("GLASS_HOUSE_VOICE", "lumen_warm")
VOICES = os.environ.get("GLASS_HOUSE_VOICES", os.path.join(HERE, "voices"))
IDLE = float(os.environ.get("GLASS_HOUSE_VOICE_IDLE", "180"))
# Voice mode's voice: a preset voice of a speaking model on the shared inference gateway, as
# "<model>/<voice>" (the gateway's /v1/audio/voices lists them under "presets"). VibeVoice's Emma
# since 28 Nov (Anoop: "make it default in glasshouse"); Kokoro before, "kokoro/af_heart", still
# works. Empty, or a name in voices/, speaks voice mode in the cloned voice as before.
TALK_VOICE = os.environ.get("GLASS_HOUSE_TALK_VOICE", "vibevoice/en-Emma_woman")
GATEWAY = os.environ.get("GLASS_HOUSE_GATEWAY", "http://127.0.0.1:8800").rstrip("/")
GATEWAY_KEY = os.environ.get("GLASS_HOUSE_GATEWAY_KEY", os.path.expanduser("~/.inference-gateway/keys/glass-house.key"))
# The mic, heard as he speaks: the gateway's live transcription and its model (27 Nov, Anoop: "transcribe
# in realtime using parakeet ... feels responsive"). Measured on the Studio with a recorded clip in 0.25 s
# chunks: a median 143 ms an update, the words right.
LIVE_MODEL = os.environ.get("GLASS_HOUSE_LIVE_MODEL", "parakeet")
LOG = os.environ.get("GLASS_HOUSE_VOICE_LOG",
                     os.path.expanduser("~/Library/Application Support/Glass House/voice.log"))
HEAR_RATE = 16000
MAX_BODY = 64 * 1024 * 1024  # about 30 minutes of 16 kHz speech

os.environ.setdefault("HF_HUB_OFFLINE", "1")  # use the models already on this Mac; never fetch
log_lock = threading.Lock()


def log(event, **fields):
    line = json.dumps({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "event": event, **fields})
    with log_lock:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, "a") as out:
            out.write(line + "\n")
    if DEBUG:
        print("[voice]", line, file=sys.stderr, flush=True)


# ------------------------------------------------------------------------------- the worker
# One JSON object per line on stdin and stdout; one request at a time. MLX streams belong to the
# thread that made them (Lumen hit "There is no Stream(cpu, 0) in current thread"), so loading
# and generating all happen on the worker's one thread.

def worker():
    protocol = sys.stdout
    sys.stdout = sys.stderr  # whatever the libraries print stays off the protocol
    import mlx.core as mx
    import numpy as np

    # MLX keeps freed buffers for reuse; uncapped, that cache took the worker to 12-18 GB on the
    # first spoken reply (measured 23 Nov). A small cap costs little speed.
    mx.set_cache_limit(int(os.environ.get("GLASS_HOUSE_VOICE_CACHE_MB", "256")) * 1024 * 1024)
    models = {}

    def reference(name):
        clip, text = os.path.join(VOICES, f"{name}.wav"), os.path.join(VOICES, f"{name}.txt")
        if not (os.path.exists(clip) and os.path.exists(text)):
            return None
        return {"ref_audio": clip, "ref_text": open(text).read().strip()}

    def model(what):
        if what not in models:
            began = time.perf_counter()
            if what == "hear":
                from mlx_audio.stt.utils import load_model
                models["hear"] = load_model(STT_MODEL)
            else:
                from mlx_audio.tts.utils import load_model
                models["speak"] = load_model(TTS_MODEL)
                # the first reading compiles kernels and encodes the clip: spend that in the load
                for _ in models["speak"].generate(text="Ready.", lang_code="english", **reference(VOICE)):
                    pass
            log("loaded", what=what, load_s=round(time.perf_counter() - began, 1), pid=os.getpid())
        return models[what]

    def read_wav(data):
        with wave.open(io.BytesIO(data)) as clip:
            if clip.getsampwidth() != 2:
                raise ValueError("send 16-bit PCM WAV")
            rate, channels = clip.getframerate(), clip.getnchannels()
            pcm = np.frombuffer(clip.readframes(clip.getnframes()), dtype="<i2").astype(np.float32) / 32768
        if channels > 1:
            pcm = pcm.reshape(-1, channels).mean(axis=1)
        seconds = len(pcm) / rate if rate else 0
        if rate != HEAR_RATE and len(pcm):
            length = int(round(len(pcm) * HEAR_RATE / rate))
            pcm = np.interp(np.linspace(0, len(pcm) - 1, length), np.arange(len(pcm)), pcm).astype(np.float32)
        return pcm, seconds

    def hear(data):
        import mlx.core as mx
        pcm, seconds = read_wav(data)
        if len(pcm) < HEAR_RATE // 10:
            return {"text": "", "seconds": seconds}
        chunk = 120.0 if len(pcm) > 120 * HEAR_RATE else None  # long speech in overlapping pieces
        return {"text": model("hear").generate(mx.array(pcm), chunk_duration=chunk).text.strip(), "seconds": seconds}

    def speak(text, voice):
        ref = reference(voice)
        if ref is None:
            raise ValueError(f"no voice clip named {voice!r}")
        parts, rate = [], 24000
        for result in model("speak").generate(text=text, lang_code="english", **ref):
            parts.append(np.asarray(result.audio, dtype=np.float32))
            rate = result.sample_rate
        audio = np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(int(rate))
            out.writeframes((np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes())
        return {"wav": base64.b64encode(buffer.getvalue()).decode(), "seconds": len(audio) / rate}

    for line in sys.stdin:
        ask = json.loads(line)
        try:
            if ask["op"] == "hear":
                answer = hear(base64.b64decode(ask["wav"]))
            elif ask["op"] == "speak":
                answer = speak(ask["text"], ask.get("voice") or VOICE)
            else:
                model(ask["what"])
                answer = {}
        except Exception as error:  # a failed request must not end the worker
            answer = {"error": str(error)[:300]}
        protocol.write(json.dumps(answer) + "\n")
        protocol.flush()


# ------------------------------------------------------------------------------- the talking voice
# The talking voice runs in the gateway's own service, so nothing is loaded here for it and the worker
# (with its 5-8 GB) is not started for voice mode at all.

def whole_wav(data):
    """The gateway's WAV carries placeholder lengths (it is written as it streams) and an extra LIST
    chunk; it is written again as the plain 16-bit WAV the cloned voice sends, with its real length,
    so the apps' decoders (Safari's included) take both alike. Returns (wav, audio bytes)."""
    if data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise ValueError("the gateway did not send a WAV")
    at, fmt = 12, None
    while at + 8 <= len(data):
        chunk, size = data[at:at + 4], int.from_bytes(data[at + 4:at + 8], "little")
        if chunk == b"fmt ":
            fmt = data[at + 8:at + 8 + 16]
        elif chunk == b"data":
            if fmt is None or int.from_bytes(fmt[0:2], "little") != 1 or int.from_bytes(fmt[14:16], "little") != 16:
                raise ValueError("the gateway's WAV is not 16-bit PCM")
            channels, rate = int.from_bytes(fmt[2:4], "little"), int.from_bytes(fmt[4:8], "little")
            pcm = data[at + 8:]  # the length field is a placeholder: the audio runs to the end
            pcm = pcm[:len(pcm) - len(pcm) % (2 * channels)]
            buffer = io.BytesIO()
            with wave.open(buffer, "wb") as out:
                out.setnchannels(channels)
                out.setsampwidth(2)
                out.setframerate(rate)
                out.writeframes(pcm)
            return buffer.getvalue(), len(pcm)
        at += 8 + size + (size & 1)
    raise ValueError("the gateway's WAV has no audio")


def talk(text):
    """Speech in the talking voice from the gateway, as {"wav", "seconds"}. A busy gateway (429) is
    asked again after the wait it gives."""
    import urllib.error
    import urllib.request
    model, _, voice = TALK_VOICE.partition("/")
    with open(GATEWAY_KEY) as f:
        key = f.read().strip()
    body = json.dumps({"model": model, "input": text, "voice": voice, "response_format": "wav"}).encode()
    for attempt in range(3):
        request = urllib.request.Request(f"{GATEWAY}/v1/audio/speech", data=body, method="POST",
                                         headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                wav, audio = whole_wav(response.read())
            channels, rate = int.from_bytes(wav[22:24], "little"), int.from_bytes(wav[24:28], "little")
            return {"wav": wav, "seconds": audio / (2 * channels * rate)}
        except urllib.error.HTTPError as error:
            if error.code == 429 and attempt < 2:
                time.sleep(min(float(error.headers.get("Retry-After") or 1), 5))
                continue
            raise ValueError(f"the gateway said {error.code}: {error.read()[:200].decode(errors='replace')}")


def talk_stream(text):
    """The talking voice as it is made (28 Nov, Anoop: "build it", for Emma starting in about 0.1 s
    instead of after the whole sentence): the gateway's answer, read up to its audio, as
    (response, channels, rate); the caller reads the 16-bit samples from the response as they come.
    A busy gateway (429) is asked again after the wait it gives."""
    import urllib.error
    import urllib.request
    model, _, voice = TALK_VOICE.partition("/")
    with open(GATEWAY_KEY) as f:
        key = f.read().strip()
    body = json.dumps({"model": model, "input": text, "voice": voice, "response_format": "wav", "stream": True}).encode()
    for attempt in range(3):
        request = urllib.request.Request(f"{GATEWAY}/v1/audio/speech", data=body, method="POST",
                                         headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            response = urllib.request.urlopen(request, timeout=60)
        except urllib.error.HTTPError as error:
            if error.code == 429 and attempt < 2:
                time.sleep(min(float(error.headers.get("Retry-After") or 1), 5))
                continue
            raise ValueError(f"the gateway said {error.code}: {error.read()[:200].decode(errors='replace')}")
        try:
            if response.read(12)[8:12] != b"WAVE":
                raise ValueError("the gateway did not send a WAV")
            channels = rate = None
            while True:
                head = response.read(8)
                if len(head) < 8:
                    raise ValueError("the gateway's WAV has no audio")
                chunk, size = head[:4], int.from_bytes(head[4:8], "little")
                if chunk == b"data":  # its length is a placeholder: the audio runs to the end
                    if not rate:
                        raise ValueError("the gateway's WAV is not 16-bit PCM")
                    return response, channels, rate
                part = response.read(size + (size & 1))
                if chunk == b"fmt ":
                    if int.from_bytes(part[0:2], "little") != 1 or int.from_bytes(part[14:16], "little") != 16:
                        raise ValueError("the gateway's WAV is not 16-bit PCM")
                    channels, rate = int.from_bytes(part[2:4], "little"), int.from_bytes(part[4:8], "little")
        except Exception:
            response.close()
            raise


def wav_header(channels, rate):
    """A 16-bit WAV header with 0xFFFFFFFF lengths, the placeholder streaming readers take as "to the end"."""
    import struct
    return (b"RIFF" + struct.pack("<I", 0xFFFFFFFF) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, channels, rate, rate * 2 * channels, 2 * channels, 16)
            + b"data" + struct.pack("<I", 0xFFFFFFFF))


def live(session, final, pcm):
    """One piece of the mic's sound to the gateway's live transcription; the words so far come back."""
    import urllib.request
    import urllib.parse
    with open(GATEWAY_KEY) as f:
        key = f.read().strip()
    query = urllib.parse.urlencode({"session": session, "model": LIVE_MODEL, **({"final": "1"} if final else {})})
    request = urllib.request.Request(f"{GATEWAY}/v1/audio/live?{query}", data=pcm, method="POST",
                                     headers={"Authorization": f"Bearer {key}", "Content-Type": "application/octet-stream"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read())


def talks_through_gateway():
    return "/" in TALK_VOICE


# ------------------------------------------------------------------------------- the front

class Worker:
    """The worker process: started when asked for, ended after IDLE seconds unused."""

    def __init__(self):
        self.lock = threading.Lock()
        self.proc = None
        self.last = time.monotonic()
        self.loaded = set()
        threading.Thread(target=self.reaper, daemon=True).start()

    def ask(self, request):
        with self.lock:
            if self.proc is None or self.proc.poll() is not None:
                self.proc = subprocess.Popen([sys.executable, os.path.abspath(__file__), "--worker"],
                                             stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
                self.loaded = set()
                log("worker started", pid=self.proc.pid)
            self.proc.stdin.write(json.dumps(request) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
            self.last = time.monotonic()
            if not line:
                self.proc = None
                raise RuntimeError("the voice worker stopped")
            answer = json.loads(line)
            if "error" not in answer:
                self.loaded.add(request.get("what") or request["op"])
            return answer

    def reaper(self):
        while True:
            time.sleep(5)
            with self.lock:  # never while a request is being answered
                if self.proc and self.proc.poll() is None and time.monotonic() - self.last > IDLE:
                    pid = self.proc.pid
                    self.proc.stdin.close()  # its loop ends; the process exits and frees it all
                    try:
                        self.proc.wait(timeout=20)
                    except subprocess.TimeoutExpired:
                        self.proc.kill()
                    self.proc = None
                    self.loaded = set()
                    log("worker ended, idle", pid=pid, idle_s=IDLE)


work = Worker()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, status, body, kind="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        size = int(self.headers.get("Content-Length") or 0)
        if size > MAX_BODY:
            raise ValueError("too long")
        return self.rfile.read(size)

    def do_GET(self):
        if self.path.split("?")[0] == "/health":
            # "ready" means it answers; the models load on the first request that needs them
            return self.reply(200, {"ready": True, "error": None, "loaded": sorted(work.loaded), "idle_s": IDLE,
                                    "voice": VOICE, "hear": STT_MODEL, "speak": TTS_MODEL,
                                    "talk": TALK_VOICE if talks_through_gateway() else VOICE})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        path = self.path.split("?")[0]
        if path not in ("/hear", "/speak", "/warm", "/live"):
            return self.reply(404, {"error": "not found"})
        try:
            data = self.body()
        except Exception as error:
            return self.reply(400, {"error": str(error)[:200]})
        began = time.perf_counter()
        if path == "/live":
            import re
            import urllib.parse
            q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            session = (q.get("session") or [""])[0]
            final = (q.get("final") or ["0"])[0] == "1"
            if not re.fullmatch(r"[A-Za-z0-9_-]{6,48}", session):
                return self.reply(400, {"error": "a session id is needed"})
            try:
                answer = live(session, final, data)
            except Exception as error:
                log("live failed", error=str(error)[:200])
                return self.reply(502, {"error": str(error)[:200]})
            if final:
                text = answer.get("text") or ""
                log("heard", source=(self.headers.get("X-Glass-House-Source") or "mic")[:120], seconds=round(answer.get("seconds") or 0, 2),
                    took=round(time.perf_counter() - began, 3), words=len(text.split()), final=True, live=LIVE_MODEL)
            return self.reply(200, answer)
        if path == "/warm":
            what = json.loads(data or b"{}").get("what")
            if what == "talk" and talks_through_gateway():
                # the gateway loads its model on the first reading after a while (VibeVoice: about
                # 5 s); one short line spends that now
                threading.Thread(target=lambda: self.try_talk("Ready."), daemon=True).start()
                return self.reply(202, {"warming": "talk"})
            what = "speak" if what in ("speak", "talk") else "hear"
            if what not in work.loaded:
                # answered at once; the load runs behind (and holds the worker until it is done)
                threading.Thread(target=lambda: work.ask({"op": "warm", "what": what}), daemon=True).start()
                log("warming", what=what)
            return self.reply(202, {"warming": what})
        if path == "/hear":
            source = (self.headers.get("X-Glass-House-Source") or "unknown")[:120]
            try:
                answer = work.ask({"op": "hear", "wav": base64.b64encode(data).decode()})
                if "error" in answer:
                    raise ValueError(answer["error"])
            except Exception as error:
                log("hear failed", source=source, error=str(error)[:200])
                return self.reply(400, {"error": str(error)[:200]})
            took = round(time.perf_counter() - began, 3)
            text = answer["text"]
            log("heard", source=source, seconds=round(answer["seconds"], 2), took=took, words=len(text.split()),
                final=self.headers.get("X-Glass-House-Final") == "1")
            return self.reply(200, {"text": text, "seconds": round(answer["seconds"], 2), "took": took})
        try:
            request = json.loads(data or b"{}")
            text = str(request.get("text") or "").strip()[:4000]
            voice = str(request.get("voice") or VOICE)
            if not text:
                raise ValueError("no text")
            # voice mode speaks in the talking voice; if the gateway can't, in the cloned voice
            if request.get("for") == "talk" and talks_through_gateway() and request.get("stream") and self.stream_talk(text, began):
                return
            spoken = self.try_talk(text) if request.get("for") == "talk" and talks_through_gateway() else None
            if spoken:
                log("spoke", chars=len(text), seconds=round(spoken["seconds"], 2), took=round(time.perf_counter() - began, 3), voice=TALK_VOICE)
                return self.reply(200, spoken["wav"], "audio/wav")
            answer = work.ask({"op": "speak", "text": text, "voice": voice})
            if "error" in answer:
                raise ValueError(answer["error"])
        except Exception as error:
            log("speak failed", error=str(error)[:200])
            return self.reply(400, {"error": str(error)[:200]})
        log("spoke", chars=len(text), seconds=round(answer["seconds"], 2), took=round(time.perf_counter() - began, 3), voice=voice)
        self.reply(200, base64.b64decode(answer["wav"]), "audio/wav")

    def try_talk(self, text):
        try:
            return talk(text)
        except Exception as error:
            log("talk failed", voice=TALK_VOICE, error=str(error)[:200])
            return None

    def stream_talk(self, text, began):
        """The talking voice passed on in HTTP chunks as the gateway makes it: a WAV header with
        placeholder lengths, then 16-bit samples. False (nothing sent) if the gateway can't start,
        so the caller speaks in the cloned voice instead; once audio is going, a failure ends it."""
        try:
            response, channels, rate = talk_stream(text)
        except Exception as error:
            log("talk failed", voice=TALK_VOICE, error=str(error)[:200], streamed=True)
            return False
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        sent, first, ended = 0, None, "done"
        try:
            self.chunk(wav_header(channels, rate))
            while True:
                piece = response.read1(16384)
                if not piece:
                    break
                first = first if first is not None else time.perf_counter() - began
                sent += len(piece)
                self.chunk(piece)
            self.chunk(b"")
        except (BrokenPipeError, ConnectionResetError):
            ended, self.close_connection = "listener left", True  # the page hushed; closing the gateway stops it
        except Exception as error:
            ended, self.close_connection = f"failed: {str(error)[:160]}", True
        finally:
            response.close()
        log("spoke", chars=len(text), seconds=round(sent / (2 * channels * rate), 2), took=round(time.perf_counter() - began, 3),
            first_audio=None if first is None else round(first, 3), voice=TALK_VOICE, streamed=ended)
        return True

    def chunk(self, data):
        self.wfile.write(f"{len(data):X}\r\n".encode() + data + b"\r\n")
        self.wfile.flush()


def main():
    if "--worker" in sys.argv:
        return worker()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    log("front ready", pid=os.getpid(), idle_s=IDLE)
    print(f"Glass House voice on http://127.0.0.1:{PORT}/ (pid {os.getpid()})", file=sys.stderr, flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
