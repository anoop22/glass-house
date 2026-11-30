"""Measures the voice stack where it runs (VO-1): Qwen3-TTS speaking three lines in the chosen
voice, then Parakeet hearing what was spoken. Prints one JSON object with load times, real-time
factors, peak memory and the words heard, so the Mac and the VM can be compared on the same lines.

Run: voice/venv/bin/python voice/bench.py [OUT_DIR]
"""

import json
import os
import platform
import re
import resource
import sys
import time
import wave

import numpy as np

DEBUG = os.environ.get("GLASS_HOUSE_VOICE_DEBUG") == "1"
HERE = os.path.dirname(os.path.abspath(__file__))
TTS_MODEL = os.environ.get("GLASS_HOUSE_TTS_MODEL", "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-bf16")
STT_MODEL = os.environ.get("GLASS_HOUSE_STT_MODEL", "mlx-community/parakeet-tdt-0.6b-v3")
VOICE = os.environ.get("GLASS_HOUSE_VOICE", "lumen_warm")
LINES = [
    "Love that. I'll sketch three calmer openings and show you each one.",
    "The build finished in forty seconds, and every test passed except the one about the phone.",
    "I put the report in your Outbox. It has the numbers from Monday and a short note at the top.",
]


def rss_mb():
    # ru_maxrss is bytes on macOS
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1e6)


def words(text):
    return re.findall(r"[a-z0-9']+", text.lower())


def wer(ref, hyp):
    r, h = words(ref), words(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)] / max(len(r), 1)


def write_wav(path, audio, rate):
    samples = (np.clip(np.asarray(audio, dtype=np.float32), -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(int(rate))
        out.writeframes(samples.tobytes())


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "bench-out")
    os.makedirs(out_dir, exist_ok=True)
    import mlx.core as mx
    from mlx_audio.stt.utils import load_model as load_stt
    from mlx_audio.tts.utils import load_model as load_tts

    report = {"host": platform.node(), "machine": platform.machine(), "device": str(mx.default_device()),
              "voice": VOICE, "lines": []}
    ref = {"ref_audio": os.path.join(HERE, "voices", f"{VOICE}.wav"),
           "ref_text": open(os.path.join(HERE, "voices", f"{VOICE}.txt")).read().strip()}

    began = time.perf_counter()
    tts = load_tts(TTS_MODEL)
    report["tts_load_s"] = round(time.perf_counter() - began, 1)
    began = time.perf_counter()
    for _ in tts.generate(text="Ready.", lang_code="english", **ref):
        pass
    report["tts_warm_s"] = round(time.perf_counter() - began, 1)

    for index, text in enumerate(LINES):
        began, first, parts, rate = time.perf_counter(), None, [], 24000
        # The model's own sampling defaults: nothing but the text, language and clip is passed.
        for result in tts.generate(text=text, lang_code="english", stream=True, streaming_interval=0.32, **ref):
            first = first or time.perf_counter() - began
            parts.append(np.asarray(result.audio, dtype=np.float32))
            rate = result.sample_rate
        took = time.perf_counter() - began
        audio = np.concatenate(parts)
        path = os.path.join(out_dir, f"line-{index + 1}.wav")
        write_wav(path, audio, rate)
        report["lines"].append({"text": text, "wav": path, "audio_s": round(len(audio) / rate, 2),
                                "tts_s": round(took, 2), "first_sound_s": round(first, 2),
                                "tts_x_realtime": round(len(audio) / rate / took, 2)})
    report["tts_peak_gpu_mb"] = round(mx.get_peak_memory() / 1e6)
    report["rss_after_tts_mb"] = rss_mb()

    mx.reset_peak_memory()
    began = time.perf_counter()
    stt = load_stt(STT_MODEL)
    report["stt_load_s"] = round(time.perf_counter() - began, 1)
    stt.generate(report["lines"][0]["wav"])  # warm-up
    for line in report["lines"]:
        began = time.perf_counter()
        heard = stt.generate(line["wav"]).text.strip()
        took = time.perf_counter() - began
        line.update({"heard": heard, "stt_s": round(took, 2), "stt_x_realtime": round(line["audio_s"] / took, 1),
                     "wer": round(wer(line["text"], heard), 3)})
    report["stt_peak_gpu_mb"] = round(mx.get_peak_memory() / 1e6)
    report["rss_end_mb"] = rss_mb()
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
