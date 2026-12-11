"""Persist artifact details alongside the existing summary CSVs."""
import csv
import json
import shutil
import subprocess
import zipfile
from pathlib import Path

DATA = Path("size-analyzer")
LEVELS = ("sections", "symbols")


def save_csv(path, columns, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    with temp.open("w", newline="", encoding="utf-8") as output:
        writer = csv.writer(output, lineterminator="\n")
        writer.writerow(columns)
        writer.writerows(rows)
    temp.replace(path)


def save_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    temp.replace(path)


def measure_bundle(path, platform, version, sha1):
    """Use the exact archive from the size report. macOS reports directory bytes."""
    path = Path(path)
    output = DATA / f"bundle-{platform}" / f"{version}.csv"
    if path.is_dir():
        files = sorted(p for p in path.rglob("*") if p.is_file())
        rows = [(p.relative_to(path).as_posix(), p.stat().st_size) for p in files]
        size = sum(n for _, n in rows)
        save_csv(output, ["filename", "filesize"], rows)
    else:
        size = path.stat().st_size
        with zipfile.ZipFile(path) as archive:
            rows = ((i.filename, i.compress_size, i.file_size)
                    for i in archive.infolist() if not i.is_dir())
            save_csv(output, ["filename", "compressed", "uncompressed"], rows)
    save_json(output.with_suffix(".json"), {"version": version, "sha1": sha1, "size": size})
    return size


def bundle_index(shas):
    indexed = {}
    report = Path("bundle_report.csv")
    if not report.exists():
        return indexed
    with report.open(newline="") as source:
        totals = {row["VERSION"]: row for row in csv.DictReader(source)}
    for directory in sorted(DATA.glob("bundle-*")):
        platform = directory.name.removeprefix("bundle-")
        for path in sorted(directory.glob("*.json")):
            record = json.loads(path.read_text())
            version = record["version"]
            if (path.with_suffix(".csv").exists() and shas.get(version) == record["sha1"]
                    and str(record["size"]) == totals.get(version, {}).get(platform)):
                indexed.setdefault(directory.name, []).append(record)
    return indexed


def archive_channels(previous, releases):
    """Freeze replaced alpha/beta rows and their matching analysis before any overwrites."""
    active = {r["version"]: r["sha1"] for r in releases}
    history_path = DATA / "history.json"
    history = json.loads(history_path.read_text()) if history_path.exists() else []
    index_path = DATA / "analysis_index.json"
    index = json.loads(index_path.read_text())["platforms"] if index_path.exists() else {}
    for build in previous:
        version, sha = build["version"], build["sha1"]
        if not version.endswith(("-alpha", "-beta")) or active.get(version) == sha:
            continue
        if any(s["sha1"] == sha and s["version"] == version for s in history):
            continue
        sizes, details = {}, {}
        for component in ("bob", "engine", "bundle", "editor"):
            path = Path(f"{component}_report.csv")
            if not path.exists():
                continue
            with path.open(newline="") as source:
                found = next((r for r in csv.DictReader(source) if r["VERSION"] == version), None)
            if found:
                sizes[component] = {k: int(v) for k, v in found.items() if k != "VERSION" and v}
        for key, data in index.items():
            entry = next((e for e in data["versions"] if e["version"] == version and e["sha1"] == sha), None)
            source = DATA / key / f"{version}.csv"
            if not entry or not source.exists():
                continue
            target = DATA / "history" / sha
            target.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target / f"{key}.csv")
            for level in entry.get("levels", []):
                shutil.copyfile(source.with_suffix(f".{level}.csv"), target / f"{key}.{level}.csv")
            details[key] = entry
        if sizes or details:
            history.append({**build, "sizes": sizes, "details": details})
            save_json(history_path, history)


def binary_details(command, raw_csv, summary, group_symbol):
    """Keep the original short symbols even if no DWARF compilation units exist."""
    summary = Path(summary)
    for level in LEVELS:
        path = summary.with_suffix(f".{level}.csv")
        args = command.copy()
        args[args.index("-d") + 1] = "sections" if level == "sections" else "shortsymbols,compileunits"
        run = subprocess.run(args, text=True, capture_output=True)
        if level == "sections":
            if run.returncode:
                path.unlink(missing_ok=True)
                print("Section breakdown unavailable:", run.stderr)
            else:
                path.write_text(run.stdout, encoding="utf-8")
            continue
        # The grouping column is also saved for a source-to-function drill-down.
        def rows(records):
            for row in records:
                symbol = row["shortsymbols"]
                group = group_symbol(symbol)[0]
                unit = (row.get("compileunits") or "Source unavailable").replace("\\", "/")
                if "/engine/" in unit:
                    unit = "engine/" + unit.split("/engine/", 1)[1]
                elif unit.startswith("/") or ":/" in unit:
                    unit = unit.split("/")[-1]
                name = " ▸ ".join((group, unit, symbol))
                yield name, row["vmsize"], row["filesize"]
        columns = ["symbol_path", "vmsize", "filesize"]
        if run.returncode:
            print("Source attribution unavailable, retaining symbols:", run.stderr.strip())
            with open(raw_csv, newline="", encoding="utf-8") as source:
                save_csv(path, columns, rows(csv.DictReader(source)))
        else:
            save_csv(path, columns, rows(csv.DictReader(run.stdout.splitlines())))
