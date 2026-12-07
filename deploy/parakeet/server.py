#!/usr/bin/env python3
"""Parakeet speech-to-text server with an OpenAI-compatible API.

POST /v1/audio/transcriptions   (multipart: file, model, language, response_format)
GET  /v1/models
GET  /health

Works with Open WebUI (Settings > Audio > Speech-to-Text: OpenAI) and with
Saywell's client edition (SPEECH_SERVER_URL). Runs on Apple Silicon via MLX.
Audio is written to a temporary file for decoding and deleted straight after.
"""
import argparse, json, os, sys, tempfile, threading, time
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL_ID = os.environ.get("PARAKEET_MODEL", "mlx-community/parakeet-tdt-0.6b-v3")
MAX_UPLOAD = int(os.environ.get("PARAKEET_MAX_MB", "2048")) * 1024 * 1024
CHUNK_SECONDS = float(os.environ.get("PARAKEET_CHUNK_SECONDS", "120"))
OVERLAP_SECONDS = float(os.environ.get("PARAKEET_OVERLAP_SECONDS", "15"))

_model = None
_lock = threading.Lock()  # one transcription at a time keeps GPU memory sane


def load_model():
    global _model
    if _model is None:
        from parakeet_mlx import from_pretrained
        t = time.time()
        _model = from_pretrained(MODEL_ID)
        log(f"model loaded: {MODEL_ID} ({time.time() - t:.1f}s)")
    return _model


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def transcribe_file(path):
    model = load_model()
    try:
        result = model.transcribe(path, chunk_duration=CHUNK_SECONDS, overlap_duration=OVERLAP_SECONDS)
    except TypeError:  # older parakeet-mlx without chunking arguments
        result = model.transcribe(path)
    text = (getattr(result, "text", "") or "").strip()
    segments = []
    for i, s in enumerate(getattr(result, "sentences", None) or []):
        segments.append({"id": i, "start": round(float(getattr(s, "start", 0.0)), 2),
                         "end": round(float(getattr(s, "end", 0.0)), 2),
                         "text": (getattr(s, "text", "") or "").strip()})
    return text, segments


def stamp(seconds, sep):
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3600000)
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def as_srt(segments):
    return "\n".join(f"{i + 1}\n{stamp(s['start'], ',')} --> {stamp(s['end'], ',')}\n{s['text']}\n" for i, s in enumerate(segments))


def as_vtt(segments):
    return "WEBVTT\n\n" + "\n".join(f"{stamp(s['start'], '.')} --> {stamp(s['end'], '.')}\n{s['text']}\n" for s in segments)


def parse_multipart(content_type, body):
    """Return {field: (filename or None, bytes)} using only the standard library."""
    msg = BytesParser(policy=HTTP).parsebytes(b"Content-Type: " + content_type.encode() + b"\r\n\r\n" + body)
    fields = {}
    if not msg.is_multipart():
        return fields
    for part in msg.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if name:
            fields[name] = (part.get_filename(), part.get_payload(decode=True) or b"")
    return fields


class Handler(BaseHTTPRequestHandler):
    server_version = "parakeet-server/1.0"

    def log_message(self, fmt, *args):  # keep the console quiet; we log our own lines
        pass

    def send(self, status, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else (json.dumps(body) if ctype == "application/json" else body).encode()
        self.send_response(status)
        self.send_header("Content-Type", ctype + ("; charset=utf-8" if ctype.startswith("text/") else ""))
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def error(self, status, message):
        self.send(status, {"error": {"message": message, "type": "invalid_request_error"}})

    def do_GET(self):
        path = self.path.split("?")[0].rstrip("/")
        if path in ("/health", "/healthz", ""):
            return self.send(200, {"ok": True, "model": MODEL_ID, "loaded": _model is not None})
        if path in ("/v1/models", "/models"):
            return self.send(200, {"object": "list", "data": [{"id": MODEL_ID.split("/")[-1], "object": "model", "owned_by": "local"}]})
        self.error(404, "Not found")

    def do_POST(self):
        path = self.path.split("?")[0].rstrip("/")
        if path not in ("/v1/audio/transcriptions", "/audio/transcriptions"):
            return self.error(404, "Not found")
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return self.error(400, "Send the audio as multipart/form-data with a 'file' field.")
        if length > MAX_UPLOAD:
            return self.error(413, f"File is larger than {MAX_UPLOAD // (1024 * 1024)} MB.")
        ctype = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in ctype:
            return self.error(400, "Expected multipart/form-data.")
        fields = parse_multipart(ctype, self.rfile.read(length))
        if "file" not in fields or not fields["file"][1]:
            return self.error(400, "No 'file' field in the upload.")
        filename, audio = fields["file"]
        fmt = (fields.get("response_format", (None, b"json"))[1].decode() or "json").strip()
        suffix = os.path.splitext(filename or "")[1] or ".wav"
        tmp = tempfile.NamedTemporaryFile(prefix="parakeet-", suffix=suffix, delete=False)
        try:
            tmp.write(audio)
            tmp.close()
            started = time.time()
            with _lock:
                text, segments = transcribe_file(tmp.name)
            took = time.time() - started
            dur = segments[-1]["end"] if segments else 0
            log(f"transcribed {len(audio) / 1e6:.1f} MB ({dur / 60:.1f} min of audio) in {took:.1f}s")
        except Exception as e:  # report decode/model problems as JSON rather than a dropped connection
            log(f"failed: {e!r}")
            return self.error(500, f"Transcription failed: {e}")
        finally:
            try: os.unlink(tmp.name)
            except OSError: pass
        if fmt == "text":
            return self.send(200, text + "\n", "text/plain")
        if fmt == "srt":
            return self.send(200, as_srt(segments), "text/plain")
        if fmt == "vtt":
            return self.send(200, as_vtt(segments), "text/vtt")
        if fmt == "verbose_json":
            return self.send(200, {"task": "transcribe", "duration": dur, "text": text, "segments": segments})
        return self.send(200, {"text": text})


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--host", default=os.environ.get("PARAKEET_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(os.environ.get("PARAKEET_PORT", "8178")))
    ap.add_argument("--no-preload", action="store_true", help="load the model on the first request instead of at start")
    args = ap.parse_args()
    if not args.no_preload:
        load_model()
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    log(f"Parakeet listening on http://{args.host}:{args.port}/v1")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
