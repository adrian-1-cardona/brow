import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "preview_server", Path(__file__).resolve().parents[2] / "scripts/preview_server.py"
)
preview = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(preview)


class PreviewModelTests(unittest.TestCase):
    def test_verified_model_is_reused_without_network(self):
        data = b"test model fixture"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.pt"
            path.write_bytes(data)
            with patch.object(preview, "MODEL_SHA256", hashlib.sha256(data).hexdigest()), patch.object(preview.urllib.request, "urlretrieve") as download:
                self.assertEqual(preview.ensure_model(path), path)
                download.assert_not_called()

    def test_bad_download_is_rejected_and_partial_file_is_removed(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.pt"
            with patch.object(preview.urllib.request, "urlretrieve", side_effect=lambda url, target: Path(target).write_bytes(b"wrong content")):
                with self.assertRaisesRegex(RuntimeError, "integrity"):
                    preview.ensure_model(path)
            self.assertFalse(path.exists())
            self.assertFalse(path.with_suffix(".download").exists())

    def test_verified_download_is_saved_atomically(self):
        data = b"verified test model"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "model.pt"
            with patch.object(preview, "MODEL_SHA256", hashlib.sha256(data).hexdigest()), patch.object(preview.urllib.request, "urlretrieve", side_effect=lambda url, target: Path(target).write_bytes(data)):
                preview.ensure_model(path)
            self.assertEqual(path.read_bytes(), data)
            self.assertFalse(path.with_suffix(".download").exists())
