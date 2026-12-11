"""Refresh the static pages' cache keys without changing any source modules."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re


ASSET = re.compile(r'\b(href|src)="([\w./-]+\.(?:css|js|svg))(?:\?v=[a-f0-9]+)?"')
IMPORT_MAP = re.compile(r'<script type="importmap">(.*?)</script>', re.DOTALL)


def versioned_url(folder, url):
    digest = sha256((folder / url).read_bytes()).hexdigest()[:12]
    return f"{url}?v={digest}"


def update_assets(root):
    folders = (root, root / "size-analyzer")
    pages = {folder: (folder / "index.html").read_text(encoding="utf-8") for folder in folders}
    modules = {path for folder in folders for path in (folder / "js").glob("*.js")}
    for folder, html in pages.items():
        for attr, url in ASSET.findall(html):
            if attr == "src":
                modules.discard(folder / url)
    for folder, original in pages.items():
        page = folder / "index.html"
        html = ASSET.sub(lambda m: f'{m[1]}="{versioned_url(folder, m[2])}"', original)

        # A query on the entry script doesn't carry over to its relative imports.
        imports = {}
        for module in sorted(modules):
            url = Path(os.path.relpath(module, folder)).as_posix()
            if not url.startswith("."):
                url = "./" + url
            imports[url] = versioned_url(folder, url)
        mapping = json.dumps({"imports": imports}, indent=2).replace("\n", "\n  ")
        html, count = IMPORT_MAP.subn(f'<script type="importmap">{mapping}</script>', html)
        if count != 1:
            raise ValueError(f"Expected one import map in {page}")
        if original != html:
            page.write_text(html, encoding="utf-8")
            print(f"Updated asset versions in {page}")


if __name__ == "__main__":
    update_assets(Path(__file__).resolve().parent)
