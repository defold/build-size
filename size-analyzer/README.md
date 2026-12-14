# Investigate a Defold build size change

Start the [local preview](../README.md#preview-locally). Open the [overview](http://127.0.0.1:8080/) and choose a release pair.

1. Rank the measurements by absolute bytes or percentage. The sparklines cover up to ten versions ending with the selected target. Missing measurements appear as gaps.
2. Select a row to inspect the reported change and its largest contributors. Expand a group to see the individual files. **Compare commits** opens the exact Defold GitHub range.
3. Choose **Analyze** for a full breakdown. Use **Exact bytes** to reconcile rounded values. The default table shows 20 rows per page. Select a column heading to sort, expand a group, or select an entry for its intermediate release history.
4. Use **Copy link** to share the selected component, versions, metric, filters and sort order. Links to moving channels include the build SHA. Localhost links work on the machine running the preview.

## Reading the numbers

The top measurement comes from the component report. The contributor totals use the selected analysis metric. Increases and decreases sum to the filtered net change. The all-entries total includes hidden debug sections and excluded rows. Min and max apply to the absolute change in each entry, inclusively, before grouping.

| Component | Reported measurement | Contributor scope |
| --- | --- | --- |
| Engine on Apple platforms and Android | Release binary from Bob or archive | Bloaty file or virtual memory sizes from the separately analyzed binary. The binary can contain symbols and debug information absent from the shipped file. |
| Engine on Linux, Windows and WASM | Release binary | Sections of the shipped file. Matching debug data also enables Linux symbol groups and Windows object file totals. Each breakdown must sum to the reported byte count. |
| Bundle | AAB, IPA, app directory or generated ZIP | Exact directory entries or compressed and uncompressed archive entries from the build that produced the measurement. |
| Bob | Complete JAR download | Each ZIP entry. The difference between the JAR and summed compressed entries includes archive structure and other bytes outside entries. |
| Editor | DMG or ZIP download | Extracted files plus grouped main JAR contents and JDK. Compression applies inside the JAR. The disk image and outer archive are separate measurements. |

New and removed entries are based on presence. A possible move requires a unique basename on both sides and similar sizes on all metrics. An absent entry in an available dataset counts as zero. An unavailable dataset remains a gap. Values use binary units (1 KiB = 1,024 bytes).

## Evidence and coverage

- Android x86_64 and the ARM64 iOS Simulator are tracked from 1.13.2, including prerelease builds. Windows x86 (32-bit) support ended with 1.14.0.
- When Apple builds lack a separate dSYM, the analyzer reads embedded symbols from the unstripped binary. File attribution requires debug information. The source file grouping appears only when the comparison contains source paths.
- **Matched by name** links a contributor to a file changed by a PR in the same component and commit range. The dashboard checks up to five leading changes and shows up to three matches. For new and removed files it checks the direction of the Git change. Short library prefixes also have to appear in the PR title. A match is a lead to investigate. It cannot establish how many bytes the PR contributed.
- Build configuration shows SDK and compiler defaults from Defold's source tree and changes to selected optimization flags in the shared build script. Flags can apply to other targets. The exact invocation requires the original build logs.
- The [nightly indexer](../collect_changes.py) reads non-merge commits with a PR number in the subject and tracks build defaults from 1.9.0 onward. If the index or a matching measurement is unavailable, the dashboard omits the suggestion. **Compare commits** still opens the exact GitHub range.
- [The analysis index](analysis_index.json) determines availability for each artifact and SHA. A detail view needs data for both endpoints. Historical measurements without a matching bundle manifest, symbol table or editor archive remain visible as totals.
- The [release binary collector](../release_details.py) checks the build SHA and byte count. It uses Linux debug files with a matching build ID. On Windows it checks the PDB identifier and age and counts only file-backed contributions. Objects with the same basename are combined. Unattributed bytes include padding and section data outside the PDB contributions. WebAssembly shows sections such as Code and Data. Function numbers can change across builds, so the analyzer avoids comparing them as names.
- The level selector offers only datasets available for both builds. Apple and Android analyses retain per-symbol source attribution when Bloaty can decode it. If an engine binary is missing, the overview highlights the largest measured steps in the selected range and links to available breakdowns or commits.
- Size history shows only the current build of each alpha and beta channel. When a channel advances, the collector saves the outgoing measurement and matching details in `history.json` and `history/<sha>/`. Shared comparisons pinned to a build SHA can still open that build. Existing history cannot recover builds that were overwritten before collection began.

## Files

The site uses native browser modules, SVG charts and the Fetch API. It has no client build step or external chart dependency. The overview and analyzer share [measurement lookup](../js/reports.js), [comparison logic](js/csv-parser.js) and [charts](../js/charts.js).
