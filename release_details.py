"""Measure shipped binaries when the regular Bloaty symbol analysis is unavailable."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import csv
from pathlib import Path
import re
import shutil
import struct
import subprocess
from tempfile import TemporaryDirectory
import urllib.error
import urllib.request
from uuid import UUID

from report_details import DATA, save_csv

# The archive still uses win32 for the 32-bit Windows engine.
TARGETS = {
    'x86_64-linux': ('x86_64-linux', 'dmengine_release', 'groups'),
    'x86_64-win32': ('x86_64-win32', 'dmengine_release.exe', 'objects'),
    'x86-win32': ('win32', 'dmengine_release.exe', 'objects'),
    'wasm-web': ('wasm-web', 'dmengine_release.wasm', None),
}


def download(build, platform, filename, dest):
    """Return False for unpublished artifacts. Propagate transient failures for retry."""
    channel = build['version'].partition('-')[2]
    prefixes = [channel + '/', ''] if channel in ('alpha', 'beta') else ['']
    for prefix in prefixes:
        url = f"https://d.defold.com/archive/{prefix}{build['sha1']}/engine/{platform}/{filename}"
        try:
            with urllib.request.urlopen(url, timeout=60) as source, dest.open('wb') as out:
                shutil.copyfileobj(source, out)
            return True
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
    return False


def bloaty(binary, dimension, debug=None):
    cmd = ['bloaty', '-d', dimension, '--csv', '-n', '0']
    if debug:
        cmd.extend(['--debug-file', str(debug)])
    run = subprocess.run([*cmd, str(binary)], capture_output=True, text=True, errors='replace')
    # Older Linux builds have no ID to validate the debug file. Keep their sections
    # without repeatedly downloading the same incompatible debug file every night.
    if debug and run.returncode and 'has no build ID' in run.stderr:
        return Counter()
    run.check_returncode()
    sizes = Counter()
    for row in csv.DictReader(run.stdout.splitlines()):
        sizes[row[dimension]] += int(row['filesize'])
    return sizes


def pe_sections(binary):
    """Use PE SizeOfRawData, excluding zero-filled virtual memory."""
    offset, = struct.unpack_from('<I', binary, 0x3c)
    if binary[:2] != b'MZ' or binary[offset:offset+4] != b'PE\0\0':
        raise ValueError('Expected a Windows executable')
    count, optional = struct.unpack_from('<H12xH', binary, offset+6)
    table = offset + 24 + optional
    sections = []
    for i in range(count):
        name, size, start = struct.unpack_from('<8s8xII', binary, table + 40*i)
        if start + size > len(binary):
            raise ValueError('PE section exceeds file size')
        sections.append((name.rstrip(b'\0').decode('ascii', 'replace'), size))
    return sections


def object_sizes(binary, sections, dump):
    """Attribute only file-backed, non-overlapping PDB section contributions."""
    modules, _, contributions = dump.partition('Section Contributions')
    guid = re.search(r'GUID:\s*\{([\da-fA-F-]+)\}', modules)
    age = re.search(r'Age:\s*(\d+)', modules)
    if not guid or not age:
        raise ValueError('Missing PDB signature')
    signature = b'RSDS' + UUID(guid[1]).bytes_le + struct.pack('<I', int(age[1]))
    if signature not in binary:
        raise ValueError('PDB does not match the executable')
    names = {}
    for number, path in re.findall(r'Mod (\d+) \| `([^`]+)`', modules):
        name = path.replace('\\', '/').split('/')[-1]
        names[int(number)] = re.sub(r'\.\d+\.o$', '', name)
    rows = re.findall(r'mod = (\d+), (\d+):(\d+), size = (\d+)', contributions)
    if not rows or not names:
        raise ValueError('Missing PDB object contributions')
    sizes = Counter()
    ends = Counter()
    attributed = Counter()
    for module, section, offset, length in rows:
        number = int(section)
        if not 1 <= number <= len(sections):
            continue
        _, raw_size = sections[number-1]
        start = int(offset)
        end = min(start + int(length), raw_size)
        if end <= start:
            continue
        if start < ends[number]:
            raise ValueError('Overlapping PDB contributions')
        ends[number] = end
        sizes[names.get(int(module), '[Unknown object]')] += end - start
        attributed[number] += end - start
    for i, (name, size) in enumerate(sections, 1):
        if size > attributed[i]:
            sizes[f'[Unattributed {name}]'] += size - attributed[i]
    return sizes


def write_sizes(path, dimension, sizes, expected):
    if not sizes or any(size < 0 for size in sizes.values()) or sum(sizes.values()) != expected:
        raise ValueError(f'{path} does not reconcile with the reported {expected} bytes')
    save_csv(path, [dimension, 'filesize'], sorted(sizes.items(), key=lambda pair: (-pair[1], pair[0])))


def analyze_release(build, target, expected, output, folder, group_symbol):
    platform, filename, level = TARGETS[target]
    binary = folder / filename
    linux = target == 'x86_64-linux'
    paths = ['stripped/' + filename, filename] if linux else [filename]
    for path in paths:
        if download(build, platform, path, binary) and binary.stat().st_size == expected:
            break
    else:
        raise ValueError(f'No archived binary matches the reported {expected} bytes')

    if level == 'objects':
        image = binary.read_bytes()
        sections = pe_sections(image)
        sizes = Counter()
        for name, size in sections:
            sizes[name] += size
        sizes['[Headers and other bytes]'] = expected - sum(sizes.values())
    else:
        sizes = bloaty(binary, 'sections')
    write_sizes(output, 'section', sizes, expected)
    record = {**build, 'size': expected, 'summary': 'sections'}
    if not level:
        return record

    # Section data remains useful when the debug companion is missing or incompatible.
    try:
        if linux:
            debug = folder / 'unstripped'
            if path == filename:
                debug = None
            elif not download(build, platform, filename, debug):
                return record
            symbols = bloaty(binary, 'shortsymbols', debug)
            if not any(not name.startswith('[') for name in symbols):
                return record
            sizes = Counter()
            for name, size in symbols.items():
                sizes[group_symbol(name)[0]] += size
        else:
            pdb = binary.with_suffix('.pdb')
            if not download(build, platform, pdb.name, pdb):
                return record
            dump = subprocess.check_output(['llvm-pdbutil', 'dump', '-summary', '-modules',
                                            '-section-contribs', str(pdb)], text=True, errors='replace')
            sizes = object_sizes(image, sections, dump)
            sizes['[Headers and other bytes]'] = expected - sum(size for _, size in sections)
        write_sizes(output.with_suffix(f'.{level}.csv'), level, sizes, expected)
        record['levels'] = [level]
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f'{target} {build["version"]} using sections only: {error}')
        record['retry'] = True
    return record


def release_index(builds, existing, group_symbol):
    with open('engine_report.csv', newline='') as source:
        totals = {row['VERSION']: row for row in csv.DictReader(source)}

    def collect(target):
        directory = DATA / target
        cached = {r['version']: r for r in existing.get(target, {}).get('versions', [])}
        records = []
        for build in builds:
            version = build['version']
            expected = int(totals.get(version, {}).get(target) or 0)
            if not expected:
                continue
            path = directory / f'{version}.csv'
            old = cached.get(version, {})
            if (old.get('sha1') == build['sha1'] and old.get('size') == expected
                    and old.get('summary') == 'sections' and not old.get('retry') and path.exists()
                    and all(path.with_suffix(f'.{k}.csv').exists() for k in old.get('levels', []))):
                records.append(old)
                continue
            try:
                with TemporaryDirectory() as temp:
                    record = analyze_release(build, target, expected, path, Path(temp), group_symbol)
                records.append(record)
                print(f"{target} {version}: {record.get('levels', [])} and sections", flush=True)
            except (OSError, ValueError, subprocess.CalledProcessError, struct.error) as error:
                print(f'{target} {version} unavailable: {error}', flush=True)
        return target, records

    with ThreadPoolExecutor(max_workers=len(TARGETS)) as pool:
        return dict(pool.map(collect, TARGETS))
