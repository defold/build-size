[![Build status](https://github.com/defold/build-size/actions/workflows/check_size.yaml/badge.svg)](https://github.com/defold/build-size/actions/workflows/check_size.yaml)

# Defold build size

[Release comparison](https://defold.com/build-size/) · [Size analyzer](https://defold.com/build-size/size-analyzer/)

## Preview locally

Run `python3 serve.py` from the repository root and open [the dashboard](http://127.0.0.1:8080/).
Use `--port` to choose another port. The preview needs Python 3.10+ and uses the existing reports.
It serves only the dashboard and report files on the loopback interface.

CI runs `python3 version_assets.py` on pushes and nightly. It adds a content hash to the URLs of stylesheets, the logo and JavaScript modules on both pages. Run the same command locally to preview a change to these URLs before pushing. Unchanged assets keep their cache keys. The browser revalidates the report indexes and summary CSVs on each visit.

The overview starts with the latest two stable versions in the local data. Select a row to inspect the main contributors. Choose **Analyze** for a searchable breakdown. Both pages preserve the comparison in the URL. [How to investigate a change](size-analyzer/README.md) explains the metrics, coverage and source links.

## Bundle size
The bundle size is measured as:

* Android - Size of .aab file containing one CPU architecture
* iOS (device and simulator) - Size of .ipa file
* macOS - Size of .app file
* Windows - Size of zip archive with engine, required library files and game archive
* Linux - Size of zip archive with engine, required library files and game archive
* HTML5 - Size of zip archive with either .wasm or .asm.js engine, required library files and game archive

![Bundle size per platform and version](./bundle_size.png)


## Engine size
This is the size of a release version of the Defold engine executable/library:

![Engine size per platform and version](./engine_size.png)

## Editor size
This is the size of the release versions of the Defold editor (including bob.jar):

![Editor size per platform and version](./editor_size.png)

## Bob size
This is the size of a release version of our command line build interface (bob.jar):

![bob.jar size per platform and version](./bob_size.png)

## Deprecated graphs
Graph of versions stripped of debug symbols:

![Size per platform and version](./legacy_engine_size_stripped.png)

History of versions:

![History of size per platform and version](./legacy_engine_size.png)

NOTE: In both of the deprecated graphs above the measurements show the size of the .apk file for Android and for all other platforms the size of the engine itself.

## Generate reports

The [collection workflow](.github/workflows/check_size.yaml) runs on pushes, on demand and nightly at 02:00 UTC. It uses Python 3.10, Matplotlib, Java 25, Bloaty, LLVM and Git. Running it locally downloads build artifacts, builds the empty project and updates the reports. Windows object attribution uses `llvm-pdbutil` on PATH. Windows sections remain available without it.

    python3 check_size.py
    python3 analyze_builds.py
    python3 collect_changes.py

The first command updates stable and prerelease channels, size reports, graphs and the contents of newly measured bundles. The second generates detailed CSVs and indexes measurements by version and commit.

On macOS, Apple bundles use Xcode's `xcrun strip` in a temporary Bob tools directory. An existing `DM_BOB_ROOTFOLDER` takes precedence.

The third reads Defold's Git history and build scripts for new or changed commit ranges, including archived channel snapshots. It reuses the saved index on unchanged nights. For new ranges it makes a temporary clone without checking out the source tree. You can also pass an existing Defold checkout as the first argument.

The dashboard derives PR matches from measured changes and the generated index. If source collection fails, CI can still publish the measurements and retries the missing ranges on the next run. Publication uses the existing `SERVICES_GITHUB_TOKEN` and skips unchanged reports.

## Tests

Use Python 3.10+ and Node.js 22.7+ for the offline tests.

    python3 -B -m unittest discover -s tests
    node --test tests/reports.test.mjs
