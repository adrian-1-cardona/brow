"""Loopback-only image repair for the continuously live brow preview."""

import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading
import urllib.request

MODEL_URL = "https://github.com/enesmsahin/simple-lama-inpainting/releases/download/v0.1.0/big-lama.pt"
MODEL_SHA256 = "7ba7aa7ac37a4d41fdbbeba3a2af7ead18058552997e3a3cd1a3b2210c9e6b4c"


def clean_skin_texture(prediction, mask):
    """Remove narrow dark structures hallucinated in the replacement skin."""
    import numpy as np
    from PIL import Image, ImageFilter

    image = Image.fromarray(prediction)
    size = max(3, min(25, (round(image.width * 0.035) // 2) * 2 + 1))
    closed = np.asarray(image.filter(ImageFilter.MaxFilter(size)).filter(ImageFilter.MinFilter(size)), dtype=np.float32)
    source = prediction.astype(np.float32)
    difference = closed - source
    darkness = difference @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    # Retain fine skin variation; only stronger dark ridges are replaced.
    alpha = np.clip((darkness - 6) / 14, 0, 1)
    alpha = (alpha * alpha * (3 - 2 * alpha) * (mask > 0.5))[..., None]
    return np.rint(source + difference * alpha).clip(0, 255).astype(np.uint8)


def ensure_model(path):
    path = Path(path)
    def digest(file):
        checksum = hashlib.sha256()
        with file.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                checksum.update(chunk)
        return checksum.hexdigest()
    if path.exists() and digest(path) == MODEL_SHA256:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".download")
    try:
        print("Downloading the local brow-repair model (197 MB, once)…", flush=True)
        urllib.request.urlretrieve(MODEL_URL, temporary)
        if digest(temporary) != MODEL_SHA256:
            raise RuntimeError("The preview model failed its integrity check.")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--model", required=True)
    args = parser.parse_args()
    token = os.environ.get("BROW_PREVIEW_TOKEN")
    if not token:
        raise RuntimeError("A private launcher token is required.")
    model_path = ensure_model(args.model)
    import numpy as np
    from PIL import Image
    import torch

    torch.set_num_threads(min(4, os.cpu_count() or 1))
    model = torch.jit.load(str(model_path), map_location="cpu").eval()
    # Warm the actual crop size before accepting camera requests.
    with torch.inference_mode():
        model(torch.zeros(1, 3, 128, 256), torch.zeros(1, 1, 128, 256))
    busy = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def reply(self, code, payload, content_type="application/json"):
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def authorized(self):
            import hmac
            return hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + token)

        def do_GET(self):
            self.reply(200 if self.authorized() and self.path == "/health" else 403, b'{"ready":true}')

        def do_POST(self):
            if not self.authorized() or self.path != "/repair":
                self.reply(403, b'{"error":"Forbidden"}')
                return
            if not busy.acquire(blocking=False):
                self.reply(409, b'{"error":"Busy"}')
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 600_000:
                    raise ValueError("Invalid request size")
                data = json.loads(self.rfile.read(length))
                image = Image.open(io.BytesIO(base64.b64decode(data["image"], validate=True)))
                mask = Image.open(io.BytesIO(base64.b64decode(data["mask"], validate=True)))
                w, h = image.size
                if not (64 <= w <= 512 and 64 <= h <= 256 and w % 8 == 0 and h % 8 == 0 and mask.size == image.size):
                    raise ValueError("Invalid crop dimensions")
                pixels = np.asarray(image.convert("RGB"), dtype=np.float32) / 255
                masked = (np.asarray(mask.convert("L")) > 127).astype(np.float32)
                image_tensor = torch.from_numpy(pixels.transpose(2, 0, 1).copy())[None]
                mask_tensor = torch.from_numpy(masked.copy())[None, None]
                with torch.inference_mode():
                    prediction = model(image_tensor, mask_tensor)[0].permute(1, 2, 0).numpy()
                prediction = (prediction * 255).clip(0, 255).astype(np.uint8)
                prediction = clean_skin_texture(prediction, masked)
                output = io.BytesIO()
                Image.fromarray(prediction).save(output, format="PNG")
                self.reply(200, output.getvalue(), "image/png")
            except (ValueError, KeyError, OSError):
                self.reply(400, b'{"error":"Invalid image request"}')
            except Exception:
                self.reply(500, b'{"error":"Image repair failed"}')
            finally:
                busy.release()

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print("Local live-preview repair is ready.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
