import {parseCSV, compareVersions, dataset, compareEntries} from '../size-analyzer/js/csv-parser.js';

export const components = {engine: 'Engine', bundle: 'Bundle', editor: 'Editor', bob: 'Bob'};
export const formats = {filesize: 'File size', vmsize: 'VM size', compressed: 'Compressed', uncompressed: 'Uncompressed'};
export const platforms = {
    'arm64-ios': 'iOS ARM64', 'arm64_sim-ios': 'iOS Simulator ARM64',
    'arm64-android': 'Android ARM64', 'armv7-android': 'Android ARMv7', 'x86_64-android': 'Android x86_64',
    'arm64-macos': 'macOS ARM64', 'x86_64-macos': 'macOS x86_64', 'wasm-web': 'WASM Web',
    'x86_64-linux': 'Linux x86_64', 'x86_64-win32': 'Windows x86_64', 'x86-win32': 'Windows x86',
    'js-web': 'JS Web'
};
const root = new URL('../', import.meta.url);
const github = 'https://github.com/defold/defold';
const csvCache = new Map();

async function read(path, optional = false) {
    const url = new URL(path, root);
    // Revalidate moving reports. Detail CSVs already identify the exact build.
    const response = await fetch(url, {cache: url.searchParams.has('rev') ? 'default' : 'no-cache'});
    if (optional && response.status === 404) return null;
    if (!response.ok) throw Error(`Could not load ${path} (${response.status})`);
    return response.text();
}

async function loadDataset(url) {
    if (!csvCache.has(url)) {
        // Keep long timelines bounded, especially for the large JAR datasets.
        if (csvCache.size >= 12) csvCache.delete(csvCache.keys().next().value);
        csvCache.set(url, read(url).then(parseCSV).then(dataset).catch(error => {
            csvCache.delete(url);
            throw error;
        }));
    }
    return csvCache.get(url);
}

export function detailKey(component, platform) {
    if (component === 'bob') return 'bob.jar';
    if (component === 'editor') return 'editor-' + (platform === 'x86_64-win32' ? 'win32' : platform);
    if (component === 'bundle') return 'bundle-' + platform;
    return platform;
}

export function elementName(component, platform) {
    return component === 'bob' ? 'bob.jar' : platforms[platform] || platform;
}

export function artifactName(component, platform) {
    if (component === 'bob') return 'JAR download';
    if (component === 'editor') return platform.endsWith('macos') ? 'DMG download' : 'ZIP download';
    if (component === 'engine') return 'Release binary';
    if (platform.endsWith('android')) return 'Android App Bundle';
    if (platform.endsWith('ios')) return 'IPA archive';
    return platform.endsWith('macos') ? 'App directory' : 'Game ZIP';
}

export function measurement(component, platform, before, after) {
    const size1 = Number(before) > 0 ? Number(before) : null;
    const size2 = Number(after) > 0 ? Number(after) : null;
    const difference = size1 && size2 ? size2 - size1 : null;
    return {component, platform, id: detailKey(component, platform), name: elementName(component, platform),
        size1, size2, difference, percent: difference === null ? null : difference / size1 * 100};
}

const stem = name => name.split('.')[0].toLowerCase().replace(/[^a-z0-9]/g, '');

// Use measured entry names, never the display labels of their groups.
function contributorNames(component, entries) {
    const names = new Map();
    for (const entry of entries.slice(0, 5)) {
        const weight = Math.abs(entry.difference);
        if (!weight || weight < Math.abs(entries[0].difference) * .03) break;
        for (const item of entry.members?.slice(0, 3) || [entry]) {
            const [group, unit] = item.name.split(' ▸ ');
            const name = (unit && unit !== 'Source unavailable' ? unit : group).split('/').pop();
            const prefix = name.match(/^_(\w+)_\* \(library\)$/);
            const symbol = component === 'engine' ? name.replace(/^dm(?=[A-Z])/, '') : name;
            const key = stem(prefix?.[1] || symbol);
            if (key.length < (prefix ? 3 : 5) || names.has(key)) continue;
            // A newly packaged file must not match a PR that deleted or only edited it.
            const status = component === 'engine' ? null : {added:'A',removed:'D'}[item.status];
            names.set(key, {name, weight, status});
        }
    }
    return names;
}

export async function loadReports() {
    const [releases, index, snapshots, suggestions, ...tables] = await Promise.all([
        read('releases.json'), read('size-analyzer/analysis_index.json'),
        read('size-analyzer/history.json', true), read('size-analyzer/changes.json', true),
        ...Object.keys(components).map(component => read(component + '_report.csv'))
    ]);
    const builds = JSON.parse(releases).releases;
    const details = JSON.parse(index).platforms;
    const archive = JSON.parse(snapshots || '[]');
    const changes = JSON.parse(suggestions || '{}');
    const reports = {};
    for (const [i, component] of Object.keys(components).entries()) {
        const rows = parseCSV(tables[i]);
        reports[component] = new Map(rows.map(row => [row.VERSION, row]));
    }
    const releasesByVersion = new Map(builds.map(r => [r.version, r]));
    for (const snapshot of archive) {
        const id = snapshot.version + '+' + snapshot.sha1.slice(0, 10);
        releasesByVersion.set(id, snapshot);
        for (const [component, sizes] of Object.entries(snapshot.sizes)) reports[component].set(id, sizes);
    }
    const label = v => v.replace('+', ' · ');
    const allVersions = [...releasesByVersion.keys()].filter(v =>
        Object.values(reports).some(t => Object.values(t.get(v) || {}).some(value => Number(value) > 0)) ||
        Object.values(details).some(d => d.versions.some(r => r.version === v))
    ).sort((a, b) => compareVersions(releasesByVersion.get(a).version, releasesByVersion.get(b).version)
        || Number(a.includes('+') === false) - Number(b.includes('+') === false));
    // Keep one point per release. Only an explicit comparison can bring back a replaced build.
    function versionsFor(from, to) {
        return allVersions.filter(v => !v.includes('+') || v === from || v === to);
    }
    const versions = versionsFor();
    const stable = versions.filter(v => !v.includes('-'));
    const defaults = (stable.length >= 2 ? stable : versions).slice(-2);
    const sha = v => releasesByVersion.get(v)?.sha1;
    // A shared link to a moving channel must continue to identify that build.
    const ref = v => v && /-(alpha|beta)$/.test(v) ? v+'+'+sha(v).slice(0,10) : v;
    const resolve = value => allVersions.find(v => v===value || ref(v)===value);
    function compareLink(from, to) {
        return sha(from) && sha(to) ? `${github}/compare/${sha(from)}...${sha(to)}` : '';
    }
    function availablePlatforms(component) {
        if (component === 'bob') return ['x86_64-macos'];
        const columns = [...reports[component].values()][0] || {};
        return Object.keys(platforms).filter(key => key !== 'js-web' && key in columns);
    }
    function size(component, platform, version) {
        const n = Number(reports[component]?.get(version)?.[platform]);
        return n > 0 ? n : null;
    }
    function get(component, platform, from, to) {
        const row = measurement(component, platform, size(component, platform, from), size(component, platform, to));
        row.releaseBinary = component === 'engine' && [from,to].every(v => record(row.id,v)?.summary === 'sections');
        return row;
    }
    function all(from, to) {
        return Object.keys(components).flatMap(c => availablePlatforms(c).map(p => get(c, p, from, to)));
    }
    function record(id, version) {
        const release = releasesByVersion.get(version);
        if (!release) return null;
        const item = version.includes('+') ? release.details[id] : details[id]?.versions.find(r => (r.version || r) === version);
        if (!item || (item.sha1 && item.sha1 !== release.sha1)) return null;
        if (item.summary === 'sections' && item.size !== size('engine',id,version)) return null;
        return item;
    }
    function source(id, version, level = 'summary') {
        const item = record(id,version);
        if (!item || (level !== 'summary' && !item.levels?.includes(level))) return null;
        const archived = version.includes('+');
        const release = releasesByVersion.get(version);
        const suffix = level === 'summary' ? '.csv' : '.' + level + '.csv';
        const prefix = archived ? `history/${release.sha1}/${id}` : `${id}/${version}`;
        return `size-analyzer/${prefix}${suffix}?rev=${release.sha1}`;
    }
    async function data(id, v, level) {
        const path = source(id, v, level);
        if (!path) throw Error(`No breakdown available for ${label(v)}`);
        return loadDataset(path);
    }
    function levels(row, from, to) {
        const choices = row.releaseBinary
            ? {groups:'Symbol groups', objects:'Object files', summary:'Sections'}
            : {summary:'Symbol groups', sections:'Sections', symbols:'Symbols'};
        return Object.fromEntries(Object.entries(choices).filter(([key]) =>
            source(row.id,from,key) && source(row.id,to,key)));
    }
    async function analyze(row, from, to, metric, level) {
        level ||= Object.keys(levels(row,from,to))[0] || 'summary';
        const [a, b] = await Promise.all([data(row.id, from, level), data(row.id, to, level)]);
        const metrics = ['filesize', 'vmsize', 'compressed', 'uncompressed'].filter(m =>
            a.metrics.includes(m) && b.metrics.includes(m));
        if (!metrics.length) throw Error('These versions have no comparable metrics.');
        const active = metrics.includes(metric) ? metric : metrics[0];
        return {metrics, active, level, rows: compareEntries(a, b, active)};
    }
    function evidence(row, from, to, entries = [], level = 'summary') {
        if (level === 'sections' || (row.releaseBinary && level === 'summary')) return [];
        const names = contributorNames(row.component, entries);
        if (!names.size) return [];
        const matches = new Map();
        // The PR index records adjacent commit ranges, including archived nightlies.
        const selected = allVersions.slice(allVersions.indexOf(from), allVersions.indexOf(to)+1);
        for (let i=1; i<selected.length; i++) {
            const v = selected[i];
            const range = changes[sha(v)];
            if (!range || range.base !== sha(selected[i-1])) continue;
            for (const [pr, title, files] of range.prs) {
                for (const [status, file] of files[row.component] || []) {
                    const key = stem(file);
                    const match = names.get(key);
                    if (!match || (match.status && match.status !== status)) continue;
                    // A short library prefix alone is ambiguous. Require it in the title too.
                    const mentioned = title.toLowerCase().split(/[^a-z0-9]+/).includes(key);
                    if (key.length < 5 && !mentioned) continue;
                    const best = matches.get(pr);
                    if (best?.entry === match.name) {
                        best.count++;
                        if (file === match.name) best.file = file;
                    } else if (!best || match.weight > best.weight) {
                        matches.set(pr, {pr, title, version:label(v), entry:match.name, file,
                            weight:match.weight, mentioned, count:1});
                    }
                }
            }
        }
        return [...matches.values()].sort((a,b) =>
            b.weight-a.weight || b.mentioned-a.mentioned || b.count-a.count).slice(0,3);
    }

    function toolchain(row, from, to) {
        if (row.component !== 'engine') return null;
        const before = changes[sha(from)]?.tools, after = changes[sha(to)]?.tools;
        if (!before || !after) return null;
        const os = row.platform.split('-').at(-1);
        const tools = {android:['Android NDK'],ios:['Xcode','Apple Clang'],macos:['Xcode','Apple Clang'],
            web:['Emscripten'],win32:['MSVC'],linux:['Linux Clang']}[os] || [];
        const summary = tools.filter(k => before[k] && after[k]).map(k =>
            k + ' ' + before[k] + (before[k] !== after[k] ? ' → ' + after[k] : ''));
        const flags = before.flags && after.flags;
        if (!summary.length && !flags) return null;
        return {summary, added: flags ? after.flags.filter(f => !before.flags.includes(f)) : [],
            removed: flags ? before.flags.filter(f => !after.flags.includes(f)) : [],
            url: github + '/blob/' + sha(to) + '/build_tools/waf_dynamo.py'};
    }
    return {versions, versionsFor, defaults, label, sha, ref, resolve, compareLink, availablePlatforms, size, get, all,
        source, data, levels, analyze, evidence, toolchain};
}

// A difference between separate measurements is only meaningful for the same archive.
export function coverage(row, metric, total) {
    if (row.component === 'engine') return row.releaseBinary ? 'Release binary' : 'Unstripped binary';
    if (row.component === 'editor') return 'Extracted editor · grouped contents';
    if (metric === 'uncompressed') return 'Expanded contents';
    if (metric === 'filesize') return 'App directory';
    if (row.difference == null) return 'Archive entries';
    return row.difference - total;
}

export function analyzerLink(row, from, to, extra = {}) {
    const params = new URLSearchParams({component: row.component, platform: row.id, from, to, ...extra});
    return new URL('size-analyzer/?' + params, root).href;
}

export function overviewLink(row, from, to, exact) {
    return new URL('?' + new URLSearchParams({from, to, selected: row.id, exact: exact || '0'}), root).href;
}
