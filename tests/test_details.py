import csv
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile, ZIP_DEFLATED

import analyze_builds
import check_size
import collect_changes
import report_details
from report_details import DATA, archive_channels, bundle_index, measure_bundle, save_json


class TestReports(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(tmp.name)

    def test_platform_lifetimes_include_prereleases(self):
        for platform in ("arm64_sim-ios", "x86_64-android"):
            self.assertFalse(check_size.is_platform_supported_for_version(platform, "1.13.1"))
            self.assertTrue(check_size.is_platform_supported_for_version(platform, "1.13.2-alpha"))
        self.assertTrue(check_size.is_platform_supported_for_version("x86-win32", "1.13.2"))
        self.assertFalse(check_size.is_platform_supported_for_version("x86-win32", "1.14.0-alpha"))
        self.assertTrue(check_size.is_platform_supported_for_version("x86_64-win32", "1.14.0"))

    @patch.dict(os.environ, {}, clear=True)
    @patch("check_size.sys.platform", "darwin")
    @patch("check_size.shutil.which", return_value="/usr/bin/xcrun")
    @patch("check_size.subprocess.check_call")
    def test_strip_uses_temporary_apple_tools_and_respects_bob_environment(self, run, which):
        roots = []

        def verify_tool(args, cwd, env):
            root = Path(env["DM_BOB_ROOTFOLDER"])
            roots.append(root)
            tool = root / (check_size.host_platform.machine() + "-macos") / "strip"
            self.assertTrue(os.access(tool, os.X_OK))
            self.assertIn('xcrun strip "$@"', tool.read_text())

        run.side_effect = verify_tool
        check_size.run_bob_bundle(["java"], "arm64_sim-ios")
        self.assertFalse(roots[0].exists())
        run.side_effect = None
        check_size.run_bob_bundle(["java"], "arm64-android")
        run.assert_called_with(["java"], cwd="empty_project")
        os.environ["DM_BOB_ROOTFOLDER"] = "custom"
        check_size.run_bob_bundle(["java"], "arm64-macos")
        run.assert_called_with(["java"], cwd="empty_project")

    @patch("analyze_builds.run_bloaty_analysis")
    @patch("analyze_builds.download_engine_dsym")
    @patch("analyze_builds.download_engine", return_value=True)
    def test_apple_uses_debug_file_or_embedded_symbols(self, engine, dsym, bloaty):
        args = ("abc", "1.14.2", "arm64_sim-ios", "dmengine_release", Path("result.csv"))
        dsym.return_value = False
        bloaty.return_value = True
        self.assertTrue(analyze_builds.analyze_apple_engine(*args))
        self.assertEqual(bloaty.call_args.args[1:], ("result.csv", "arm64_sim-ios"))

        def archive(*args):
            with ZipFile(args[-1], "w") as data:
                data.writestr("src/dmengine_release.dSYM/Contents/Resources/DWARF/dmengine_release", b"debug")
            return True

        dsym.side_effect = archive
        def check_debug(binary, output, platform, debug):
            self.assertEqual(Path(debug).read_bytes(), b"debug")
            return True
        bloaty.side_effect = check_debug
        self.assertTrue(analyze_builds.analyze_apple_engine(*args))
        self.assertFalse(Path(bloaty.call_args.args[3]).exists())
        bloaty.side_effect = [False, True]
        self.assertTrue(analyze_builds.analyze_apple_engine(*args))
        self.assertEqual(len(bloaty.call_args.args), 3)
        engine.return_value = False
        self.assertFalse(analyze_builds.analyze_apple_engine(*args))

    def test_bundle_archive_and_directory(self):
        version = "1.12.4"
        with ZipFile("game.aab", "w", ZIP_DEFLATED) as z:
            z.writestr("lib/foo", b"sample" * 200)
            z.writestr("folder/", b"")
        size = measure_bundle("game.aab", "arm64-android", version, "abc")
        self.assertEqual(size, Path("game.aab").stat().st_size)
        with (DATA / "bundle-arm64-android/1.12.4.csv").open() as f:
            entries = list(csv.DictReader(f))
        self.assertEqual(len(entries), 1)
        self.assertEqual(int(entries[0]["uncompressed"]), 1200)
        self.assertLess(int(entries[0]["compressed"]), size)
        Path("bundle_report.csv").write_text(f"VERSION,arm64-android\n{version},{size}\n")
        self.assertEqual(bundle_index({version: "stale"}), {})
        self.assertEqual(bundle_index({version: "abc"})["bundle-arm64-android"][0]["size"], size)
        Path("game.app").mkdir()
        Path("game.app/bin").write_bytes(b"game")
        self.assertEqual(measure_bundle("game.app", "arm64-macos", version, "def"), 4)
        zipped = check_size.measure_zipped_bundle("game.app", "wasm-web", version, "xyz")
        self.assertGreater(zipped, 4)
        self.assertIn("game.app/bin", (DATA / "bundle-wasm-web/1.12.4.csv").read_text())

    def test_only_changed_channel_archived_once(self):
        alpha = {"version": "1.13.0-alpha", "sha1": "a" * 40}
        releases = {"releases": [alpha]}
        old = releases["releases"]
        same = {"version": "1.13.0", "sha1": alpha["sha1"]}
        self.assertEqual(check_size.update_releases_with_channels(releases, None, None, same), (False, set()))
        changed = {**same, "sha1": "b" * 40}
        self.assertEqual(check_size.update_releases_with_channels(releases, None, None, changed),
                         (True, {"1.13.0-alpha"}))
        Path("engine_report.csv").write_text("VERSION,arm64-ios\n1.13.0-alpha,555\n")
        save_json(DATA / "analysis_index.json", {"platforms": {
            "arm64-ios": {"versions": [{**alpha, "levels": ["sections"]}]},
            "arm64-macos": {"versions": [{**alpha, "sha1": "outdated"}]},
        }})
        platform = DATA / "arm64-ios"
        platform.mkdir()
        (platform / "1.13.0-alpha.csv").write_text("summary")
        (platform / "1.13.0-alpha.sections.csv").write_text("sections")
        archive_channels(old, releases["releases"])
        archive_channels(old, releases["releases"])
        history = json.loads((DATA / "history.json").read_text())
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["sizes"]["engine"]["arm64-ios"], 555)
        self.assertEqual(list(history[0]["details"]), ["arm64-ios"])
        self.assertEqual((DATA / "history" / alpha["sha1"] / "arm64-ios.sections.csv").read_text(), "sections")

    def test_automatic_pr_and_toolchain_index_for_moving_channel(self):
        source = Path("defold").resolve()
        source.mkdir()

        def git(*args):
            return subprocess.check_output(["git", "-C", str(source), *args], text=True).strip()

        def revision(title):
            git("add", ".")
            git("-c", "user.name=Test", "-c", "user.email=test@example.com",
                "commit", "--quiet", "--no-gpg-sign", "-m", title)
            return git("rev-parse", "HEAD")

        git("init", "--quiet")
        git("config", "uploadpack.allowFilter", "true")
        tools = source / "build_tools"
        tools.mkdir()
        (tools / "sdk.py").write_text("VERSION_XCODE = '15'\n")
        (tools / "waf_dynamo.py").write_text("flags = ['-O2']\n")
        stable = {"version": "2.0.0", "sha1": revision("Baseline")}
        engine = source / "engine"
        engine.mkdir()
        (engine / "feature.cpp").write_text("first\n")
        first = {"version": "2.1.0-alpha", "sha1": revision("Add a feature (#71)")}
        save_json(Path("releases.json"), {"releases": [stable, first]})
        output = DATA / "changes.json"

        # Exercise the same temporary, blobless clone as CI using a local Git server.
        with patch.object(collect_changes, "DEFOLD_REPO", source.as_uri()):
            collect_changes.collect()
            cached = json.loads(output.read_text())
            self.assertEqual(cached[first["sha1"]]["prs"], [[71, "Add a feature", {"engine": [["A", "feature.cpp"]]}]])
            (engine / "feature.cpp").write_text("second\n")
            (tools / "sdk.py").write_text("VERSION_XCODE = '16'\n")
            (tools / "waf_dynamo.py").write_text("flags = ['-O2', '-flto']\n")
            second = {**first, "sha1": revision("Change the feature (#72)")}
            save_json(DATA / "history.json", [first])
            save_json(Path("releases.json"), {"releases": [stable, second]})
            collect_changes.collect()
            updated = json.loads(output.read_text())
            self.assertEqual(updated[first["sha1"]], cached[first["sha1"]])
            record = updated[second["sha1"]]
            self.assertEqual(record["base"], first["sha1"])
            self.assertEqual(record["prs"], [[72, "Change the feature", {"engine": [["M", "feature.cpp"]]}]])
            self.assertEqual(record["tools"], {"Xcode": "16", "flags": ["-O2", "-flto"]})

        with patch("collect_changes.subprocess.run", side_effect=AssertionError("Unexpected Git call")):
            collect_changes.collect()
        self.assertEqual(json.loads(output.read_text()), updated)

    def test_missing_source_range_is_retried_without_blocking_later_builds(self):
        a, b, c = ("a" * 40, "b" * 40, "c" * 40)
        releases = [{"version": f"2.0.{i}", "sha1": sha} for i, sha in enumerate((a, b, c))]
        save_json(Path("releases.json"), {"releases": releases})
        output = DATA / "changes.json"
        with patch("collect_changes.configuration", return_value={}), patch("collect_changes.changes") as log:
            log.side_effect = [subprocess.CalledProcessError(1, "git"), []]
            with self.assertRaisesRegex(RuntimeError, b):
                collect_changes.collect("source")
            partial = json.loads(output.read_text())
            self.assertNotIn(b, partial)
            self.assertEqual(partial[c]["base"], b)
            log.reset_mock()
            log.side_effect = None
            log.return_value = []
            collect_changes.collect("source")
            log.assert_called_once_with("source", a, b)
        self.assertEqual(json.loads(output.read_text())[b]["base"], a)

    @patch("report_details.subprocess.run")
    def test_bloaty_details_and_no_debug_fallback(self, run):
        from subprocess import CompletedProcess
        command = ["bloaty", "-d", "shortsymbols", "game", "--csv"]
        raw = Path("raw.csv")
        raw.write_text("shortsymbols,vmsize,filesize\ndmGui::Draw(),12,10\n")
        sections = CompletedProcess(command, 0, "sections,vmsize,filesize\n.text,12,10\n", "")
        symbols = CompletedProcess(command, 0, "shortsymbols,compileunits,vmsize,filesize\n"
                                   "dmGui::Draw(),/build/engine/gui/gui.cpp,12,10\n", "")
        fallback = CompletedProcess(command, 1, "", "missing debug information")
        run.side_effect = [sections, symbols, sections, fallback]
        for name, expected in (("a", "engine/gui/gui.cpp"), ("b", "Source unavailable")):
            report_details.binary_details(command, raw, Path(name + ".csv"), lambda s: ("dmGui", True))
            self.assertIn(expected, Path(name + ".symbols.csv").read_text())
            self.assertIn(".text", Path(name + ".sections.csv").read_text())


if __name__ == "__main__":
    unittest.main()
