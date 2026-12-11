import json
from pathlib import Path
import shutil
import tempfile
import unittest

from version_assets import IMPORT_MAP, update_assets, versioned_url


class AssetVersions(unittest.TestCase):
    def test_hashes_follow_only_changed_assets_on_both_pages(self):
        source = Path(__file__).resolve().parents[1]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for path in ("index.html", "size-analyzer/index.html", "defold.svg"):
                (root / path).parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source / path, root / path)
            for path in ("js", "css", "size-analyzer/js", "size-analyzer/css"):
                shutil.copytree(source / path, root / path)

            def pages():
                return [(root / path).read_text() for path in ("index.html", "size-analyzer/index.html")]

            original = pages()
            update_assets(root)
            self.assertEqual(pages(), original, "Run python3 version_assets.py to update the pages")
            (root / "css/dashboard.css").write_text("body { color: green }")
            update_assets(root)
            overview, analyzer = pages()
            self.assertNotEqual(overview, original[0])
            self.assertEqual(analyzer, original[1])

            (root / "size-analyzer/css/style.css").write_text("body { color: blue }")
            (root / "js/reports.js").write_text("export const updated = true")
            update_assets(root)
            updated = pages()
            for html, folder, css, js in (
                (updated[0], root, "size-analyzer/css/style.css", "./js/reports.js"),
                (updated[1], root / "size-analyzer", "css/style.css", "../js/reports.js"),
            ):
                self.assertIn(versioned_url(folder, css), html)
                self.assertLess(html.index('type="importmap"'), html.index('type="module"'))
                mapping = IMPORT_MAP.search(html)[1]
                self.assertEqual(json.loads(mapping)["imports"][js], versioned_url(folder, js))
            update_assets(root)
            self.assertEqual(pages(), updated)
