"""Preview the static build reports without serving the build workspace."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import argparse

ROOT = Path(__file__).resolve().parent
PUBLIC = {"index.html", "defold.svg", "releases.json",
          "bob_report.csv", "editor_report.csv", "engine_report.csv", "bundle_report.csv"}


class PreviewServer(ThreadingHTTPServer):
    # Both pages request the report indexes and four summary CSVs in parallel.
    request_queue_size = 32


class Preview(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def send_head(self):
        path = Path(self.translate_path(self.path)).resolve()
        if path.is_dir():
            path /= "index.html"
        if path.is_relative_to(ROOT):
            rel = path.relative_to(ROOT)
            if str(rel) in PUBLIC or (rel.parts[0] in {"css", "js", "size-analyzer"}
                                     and path.suffix in {".js", ".css", ".html", ".json", ".csv"}):
                return super().send_head()
        self.send_error(404)

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--port", type=int, default=8080)
    with PreviewServer(("127.0.0.1", args.parse_args().port), Preview) as server:
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        server.serve_forever()
