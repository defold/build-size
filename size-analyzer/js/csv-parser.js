// Shared by the release overview and the detailed analyzer.
export function parseCSV(text) {
    const rows = [];
    let field = '', fields = [], quoted = false, headers;
    for (let i = 0; i <= text.length; i++) {
        const c = i === text.length ? '\n' : text[i];
        if (c === '"') {
            if (quoted && text[i + 1] === '"') {
                field += '"';
                i++;
            } else quoted = !quoted;
        } else if (!quoted && (c === ',' || c === '\n')) {
            fields.push(field.trim());
            field = '';
            if (c === ',') continue;
            if (fields.length > 1 || fields[0]) {
                if (!headers) headers = fields;
                else {
                    if (fields.length !== headers.length) throw Error('Invalid column count in CSV');
                    rows.push(Object.fromEntries(headers.map((h, j) => [h, fields[j]])));
                }
            }
            fields = [];
        } else field += c;
    }
    if (quoted) throw Error('Unclosed quote in CSV');
    return rows;
}

export function compareVersions(a, b) {
    const parse = v => {
        const [base, stage] = v.split('-');
        return [...base.split('.').map(Number), stage === 'alpha' ? 0 : stage === 'beta' ? 1 : 2];
    };
    const x = parse(a), y = parse(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
}

export const debugSection = name =>
    /^(?:\[section )?\.(?:z?debug(?:_|$)|symtab\b|strtab\b|shstrtab\b|comment\b)/i.test(name);

export function dataset(rows) {
    if (!rows.length) throw Error('Empty analysis file');
    const [identifier, ...metrics] = Object.keys(rows[0]);
    const entries = new Map();
    for (const row of rows) {
        const key = row[identifier].replace(/^(?:(?:\.\.?)?\/)+/, '');
        const entry = entries.get(key) || {};
        for (const metric of metrics) {
            const size = Number(row[metric]);
            if (!row[metric] || !Number.isSafeInteger(size) || size < 0) throw Error('Invalid entry size');
            entry[metric] = (entry[metric] || 0) + size;
        }
        entries.set(key, entry);
    }
    return {identifier, metrics, entries};
}

// A move is a hypothesis. Require a unique basename on both sides and
// similar sizes on every metric. Never merge unrelated symbol groups.
function possibleMoves(before, after) {
    function uniqueNames(left, right) {
        const names = new Map();
        for (const path of left.keys()) {
            if (right.has(path)) continue;
            const name = path.split('/').pop();
            names.set(name, names.has(name) ? null : path);
        }
        return names;
    }
    const moves = new Map();
    if (before.identifier !== 'filename') return moves;
    const added = uniqueNames(after.entries, before.entries);
    for (const [name, old] of uniqueNames(before.entries, after.entries)) {
        const path = added.get(name);
        if (!path || !old || name.includes('*')) continue;
        const a = before.entries.get(old), b = after.entries.get(path);
        if (before.metrics.every(m => Math.abs(a[m] - b[m]) <= (a[m] + b[m]) * 0.05)) {
            moves.set(path, old);
        }
    }
    return moves;
}

export function compareEntries(before, after, metric) {
    if (!before.metrics.includes(metric) || !after.metrics.includes(metric)) throw Error('Incompatible size metrics');
    const moves = possibleMoves(before, after);
    const names = new Set([...before.entries.keys(), ...after.entries.keys()]);
    for (const old of moves.values()) names.delete(old);
    const changes = [];
    for (const name of names) {
        const old = moves.get(name);
        const a = before.entries.get(old || name), b = after.entries.get(name);
        const size1 = a?.[metric] ?? 0, size2 = b?.[metric] ?? 0;
        const difference = size2 - size1;
        const status = old ? 'moved' : !a ? 'added' : !b ? 'removed' : difference ? 'modified' : 'unchanged';
        changes.push({name, old, size1, size2, difference, status});
    }
    return changes;
}

export function filterChanges(changes, {query = '', type = 'changed', min = 0, max = Infinity, hideDebug = false}) {
    const needle = query.trim().toLowerCase();
    return changes.filter(({name, old, difference, status}) => {
        if (hideDebug && debugSection(name)) return false;
        if (needle && !(name + ' ' + (old || '') + ' ' + groupName(name)).toLowerCase().includes(needle)) return false;
        if (Math.abs(difference) < min || Math.abs(difference) > max) return false;
        if (type === 'all') return true;
        if (type === 'changed') return status !== 'unchanged';
        if (type === 'increased') return difference > 0;
        if (type === 'decreased') return difference < 0;
        return status === type;
    });
}

export function summarize(rows) {
    const result = {size1: 0, size2: 0, growth: 0, savings: 0, difference: 0};
    for (const row of rows) {
        result.size1 += row.size1;
        result.size2 += row.size2;
        result.difference += row.difference;
        if (row.difference > 0) result.growth += row.difference;
        else result.savings += row.difference;
    }
    return result;
}

export function groupName(name) {
    if (debugSection(name)) return 'Debug sections and metadata';
    if (name.includes(' ▸ ')) return name.split(' ▸ ')[0];
    if (name.endsWith('/*.*')) return name;
    const parts = name.split('/');
    const file = parts.at(-1);
    if (/^(libexec|lib|_unpack)$/.test(parts[0]) && parts.length > 2) {
        if (/^dmengine.*\.wasm$/.test(file)) return 'WebAssembly engines';
        if (/^(lib)?dmengine([_.]|$)/.test(file)) return 'Engine binaries · ' + parts[1].split('-').at(-1);
        return file.replace(/\.(exe|dll|so|dylib)$/, '').replace(/^lib(?=.+_shared)/, '');
    }
    if (parts.length > 1 && !name.includes('(')) {
        if (file.endsWith('.class')) return parts.slice(0, -1).join('/') + '/';
        return parts[0] + '/';
    }
    return name;
}

export const byMagnitude = (a, b) => Math.abs(b.difference) - Math.abs(a.difference);

export function groupChanges(rows, mode = 'group') {
    if (mode === 'entry') return [...rows].sort(byMagnitude);
    const groups = new Map();
    for (const row of rows) {
        const name = mode === 'path' ? (row.name.includes(' ▸ ') ? row.name.split(' ▸ ')[1] : row.name.split('/')[0]) : groupName(row.name);
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(row);
    }
    return Array.from(groups, ([name, members]) => {
        if (members.length === 1) return members[0];
        const status = members.every(r => r.status === members[0].status) ? members[0].status : 'mixed';
        return {name, members: members.sort(byMagnitude), status, ...summarize(members)};
    }).sort(byMagnitude);
}
