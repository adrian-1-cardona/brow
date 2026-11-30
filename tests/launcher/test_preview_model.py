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


@unittest.skipUnless(importlib.util.find_spec("numpy") and importlib.util.find_spec("PIL"), "Local preview image libraries are not installed")
class SkinTextureTests(unittest.TestCase):
    def test_removes_generated_hair_without_touching_unmasked_eye_pixels(self):
        import numpy as np
        image = np.full((64, 64, 3), [180, 140, 110], dtype=np.uint8)
        image[30:32, 20:44] = [30, 20, 10]
        image[50:52, 20:44] = [30, 20, 10]
        mask = np.zeros((64, 64), dtype=np.float32)
        mask[10:45, 10:54] = 1
        result = preview.clean_skin_texture(image, mask)
        np.testing.assert_array_equal(result[30:32, 20:44], np.full((2, 24, 3), [180, 140, 110]))
        np.testing.assert_array_equal(result[mask == 0], image[mask == 0])

    def test_retains_fine_skin_variation_and_smooth_lighting(self):
        import numpy as np
        image = np.zeros((64, 64, 3), dtype=np.uint8)
        for y in range(64):
            image[y] = [130 + y, 90 + y, 65 + y]
        image[30, 30] -= 3
        mask = np.zeros((64, 64), dtype=np.float32)
        mask[10:54, 10:54] = 1
        np.testing.assert_array_equal(preview.clean_skin_texture(image, mask), image)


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
