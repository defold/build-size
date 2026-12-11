"""Index PRs and toolchain defaults for newly measured Defold revisions."""
import argparse
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from analyze_builds import parse_version
from report_details import DATA

DEFOLD_REPO = 'https://github.com/defold/defold.git'
TOOLCHAINS = {
    'VERSION_XCODE': 'Xcode', 'VERSION_XCODE_CLANG': 'Apple Clang', 'ANDROID_NDK_VERSION': 'Android NDK',
    'VERSION_WINDOWS_MSVC_2022': 'MSVC', 'VERSION_LINUX_CLANG': 'Linux Clang', 'EMSCRIPTEN_VERSION_STR': 'Emscripten',
}
FLAG = re.compile(r"""['"](-(?:f(?:no-)?(?:lto|data-sections|function-sections|visibility-inlines-hidden)|dead_strip|Wl,(?:--gc-sections|-dead_strip_dylibs)|O[0-3sz]))['"]""")


def git(repo, *args):
    return subprocess.check_output(['git', '-C', str(repo), *args], text=True, errors='replace')


def configuration(repo, sha):
    result = {}
    paths = git(repo, 'ls-tree', '--name-only', sha, '--', 'build_tools/sdk.py', 'build_tools/waf_dynamo.py')
    for path in paths.splitlines():
        content = git(repo, 'show', f'{sha}:{path}')
        if path == 'build_tools/sdk.py':
            for key, name in TOOLCHAINS.items():
                found = re.search(rf'''^{key}\s*=\s*['"]([^'"\n]+)''', content, re.M)
                if found:
                    result[name] = found[1]
        else:
            result['flags'] = sorted(set(FLAG.findall(content)))
    return result


def changes(repo, base, sha):
    # Rename detection would download file contents in a blobless clone.
    log = git(repo, 'log', '--no-merges', '--no-renames', '--format=%x1e%s', '--name-status', f'{base}..{sha}')
    prs = []
    for commit in log.split('\x1e'):
        if not commit.strip():
            continue
        subject, *files = commit.strip().splitlines()
        pr = re.search(r'\(#(\d+)\)\s*$', subject)
        if not pr or subject.startswith('Revert '):
            continue
        names = {}
        for line in files:
            status, _, path = line.partition('\t')
            if status not in ('A', 'D', 'M') or '/test' in path:
                continue
            component = next((name for prefix, name in (
                ('engine/', 'engine'), ('editor/', 'editor'), ('com.dynamo.cr/com.dynamo.cr.bob/', 'bob')
            ) if path.startswith(prefix)), None)
            if not component:
                continue
            filename = Path(path).name
            stem = filename.split('.')[0]
            key = re.sub('[^a-z0-9]', '', stem.lower())
            if 3 <= len(key) <= 68 and key not in ('wscript', 'build', 'index', 'project', 'config', 'dmengine'):
                names.setdefault(component, set()).add((status, filename))
        if names:
            prs.append([int(pr[1]), subject[:pr.start()].strip(),
                        {k: sorted(v) for k, v in names.items()}])
    return prs


def collect(repo=None, refresh=False):
    releases = json.loads(Path("releases.json").read_text())["releases"]
    # Keep replaced alpha/beta snapshots before the current build of the same version,
    # in the same order used by the dashboard.
    history = DATA / 'history.json'
    snapshots = json.loads(history.read_text()) if history.exists() else []
    builds = sorted((r for r in snapshots + releases if parse_version(r['version']) >= parse_version('1.9.0')),
                    key=lambda r: parse_version(r['version']))
    output = DATA / 'changes.json'
    cached = json.loads(output.read_text(encoding='utf-8')) if output.exists() and not refresh else {}
    result = {}
    missing = []
    previous = None
    with TemporaryDirectory() as temp:
        for build in builds:
            sha = build['sha1']
            if not re.fullmatch('[a-f0-9]{40}', sha):
                raise ValueError(f'Invalid SHA for {build["version"]}')
            if sha == previous:
                continue
            if sha in cached and cached[sha]['base'] == previous:
                result[sha] = cached[sha]
            else:
                if repo is None:
                    repo = Path(temp) / 'defold'
                    subprocess.run(['git', 'clone', '--filter=blob:none', '--no-checkout',
                                    DEFOLD_REPO, str(repo)], check=True)
                try:
                    prs = changes(repo, previous, sha) if previous else []
                    result[sha] = {'base': previous, 'prs': prs, 'tools': configuration(repo, sha)}
                except subprocess.CalledProcessError:
                    # Leave a gap to retry next run. Do not bridge over a missing build.
                    missing.append(sha)
            previous = sha
    data = '{\n' + ',\n'.join(
        '  ' + json.dumps(sha) + ': ' + json.dumps(record, ensure_ascii=False)
        for sha, record in result.items()
    ) + '\n}\n'
    output.parent.mkdir(parents=True, exist_ok=True)
    if not output.exists() or output.read_text(encoding='utf-8') != data:
        output.write_text(data, encoding='utf-8')
    print(f'Indexed {len(result)} builds in {output}')
    if missing:
        raise RuntimeError('Missing source ranges ending at ' + ', '.join(missing))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repo', nargs='?', type=Path, help='Use an existing Defold checkout instead of a temporary clone')
    parser.add_argument('--refresh', action='store_true', help='Rebuild the index from scratch')
    args = parser.parse_args()
    collect(args.repo, args.refresh)
