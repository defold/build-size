import {analyzerLink, components, formats} from './reports.js';

export const $ = id => document.getElementById(id);
export const escapeText = value => String(value).replace(/[&<>"']/g, c =>
    ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

const paths = {
    arrow: 'M4 12h16m-6-6 6 6-6 6', back: 'M20 12H4m6-6-6 6 6 6', external: 'M6 18 18 6M6 6h12v12',
    down: 'm6 9 6 6 6-6', right: 'm9 6 6 6-6 6', left: 'm15 6-6 6 6 6',
    link: 'M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.6 1.6M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.6-1.6',
    compare: 'M6 8a3 3 0 1 1 0-6 3 3 0 1 1 0 6Zm12 14a3 3 0 1 1 0-6 3 3 0 1 1 0 6ZM6 8v7q0 3 3 3h3m-3-3 3 3-3 3m9-5V9q0-3-3-3h-3m3-3-3 3 3 3',
    engine: 'M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
    bundle: 'M12 2 3 7v10l9 5 9-5V7L12 2Zm0 10L3 7m9 5 9-5m-9 5v10M7.5 4.5l9 5',
    bob: 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM7 8l4 4-4 4m6 0h4',
    editor: 'M3 4h18v16H3zM3 9h18M9 9v11',
    close: 'M6 6l12 12M6 18 18 6', search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
    history: 'M3 12a9 9 0 1 1 3 7M3 5v7h7m2-5v5l3 2',
    sort: 'M12 4v16m-6-6 6 6 6-6', check: 'm4 12 5 5L20 6',
    info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.5',
    chart: 'M4 19V9m6 10V4m6 15v-7m5 7H2',
    code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18'
};
export const icon = (name, size = 16) => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
export const badge = component => `<span class="glyph ${component}">${icon(component, 19)}</span>`;
export const tone = n => !n ? '' : n > 0 ? 'growth' : 'saving';
export const integer = n => n.toLocaleString('en-US');
export function bytes(n, signed = false, exact = false) {
    if (n == null) return '—';
    const abs = Math.abs(n);
    const i = exact || !abs ? 0 : Math.min(3, Math.floor(Math.log(abs) / Math.log(1024)));
    const value = i === 0 ? integer(abs) : (abs / 1024 ** i).toFixed(i === 1 ? 1 : 2);
    return (n < 0 ? '−' : n && signed ? '+' : '') + value + ' ' + ['B','KiB','MiB','GiB'][i];
}
export function percent(n) {
    if (n == null || !Number.isFinite(n)) return '—';
    const sign = n > 0 ? '+' : n < 0 ? '−' : '';
    return sign + (n && Math.abs(n) < .01 ? '<0.01' : Math.abs(n).toFixed(2)) + '%';
}
export const delta = (n, exact) => `<span class="number ${tone(n)}" title="${bytes(n,true,true)}">${bytes(n,true,exact)}</span>`;
export const outside = (url, label, cls = '') => `<a class="${cls}" target="_blank" rel="noopener noreferrer" href="${escapeText(url)}">${label} ${icon('external',14)}</a>`;

export function header(analyzer = false) {
    const home = analyzer ? '../' : './';
    $('nav').innerHTML = `<nav class="wrap"><a class="brand" href="${home}" aria-label="Defold build size">
        <img src="${document.querySelector('link[rel="icon"]').href}" width="32" height="32" alt="">
        Defold <span>Build Size</span></a>
        <div class="navlinks"><a id="overview-link" href="${home}" ${analyzer ? '' : 'aria-current="page"'}>Overview</a>
        <a id="detail-link" href="${home}size-analyzer/" ${analyzer ? 'aria-current="page"' : ''}>Size analyzer</a></div>
        ${outside('https://github.com/defold/build-size','GitHub','repo')}</nav>`;
    const copy = $('copy-link');
    copy.innerHTML = icon('link') + 'Copy link';
    let timer;
    copy.onclick = async () => {
        try {
            await navigator.clipboard.writeText(location.href);
            copy.innerHTML = icon('check') + 'Copied';
            clearTimeout(timer);
            timer = setTimeout(() => { copy.innerHTML = icon('link') + 'Copy link'; }, 1800);
        } catch { window.prompt('Copy this link', location.href); }
    };
}

export function options(select, values, active, label = x => x) {
    select.replaceChildren(...values.map(v => new Option(label(v), v, false, v === active)));
}

export function setVersions(db, state, update) {
    const {label, defaults} = db;
    if (!state.from && !state.to) [state.from, state.to] = defaults;
    state.from = db.resolve(state.from);
    state.to = db.resolve(state.to);
    const versions = db.versionsFor(state.from,state.to);
    if (!versions.includes(state.from) || !versions.includes(state.to) || versions.indexOf(state.from) >= versions.indexOf(state.to)) {
        throw Error('This release pair is unavailable. Select two measured releases in chronological order.');
    }
    const from = $('from'), to = $('to');
    function fill() {
        options(from, versions.slice(0,-1).reverse(), state.from, label);
        options(to, versions.slice(versions.indexOf(state.from)+1).reverse(), state.to, label);
        $('commits').innerHTML = outside(db.compareLink(state.from,state.to), icon('compare') + 'Compare commits','secondary');
    }
    from.onchange = () => {
        state.from = from.value;
        if (versions.indexOf(state.to) <= versions.indexOf(state.from)) state.to = versions[versions.indexOf(state.from)+1];
        fill();
        update();
    };
    to.onchange = () => { state.to = to.value; fill(); update(); };
    fill();
    $('direction').innerHTML = icon('arrow',18);
}

export function writeState(values) {
    const params = new URLSearchParams(Object.entries(values).filter(([,v]) => v !== '' && v != null && v !== false));
    history.replaceState(null, '', '?' + params);
}

export function evidenceHTML(matches) {
    if (!matches.length) return '';
    const render = ({pr, title, version, entry, file}) => {
        const link = outside('https://github.com/defold/defold/pull/' + pr, escapeText('#' + pr + ' · ' + title));
        const match = entry === file ? file : entry + ' ↔ ' + file;
        return `<div class="evidence">${icon('compare')}<div><div class="eyebrow">Matched by name · ${escapeText(version)}</div>
            ${link}<div class="muted">${escapeText(match)}</div></div></div>`;
    };
    return render(matches[0]) + (matches.length > 1 ? `<details><summary class="more">${matches.length-1} more ${matches.length===2?'match':'matches'}</summary>${matches.slice(1).map(render).join('')}</details>` : '');
}

function releaseSteps(db, row, from, to, exact) {
    const releases = db.versionsFor(from,to);
    const history = releases.slice(0,releases.indexOf(to)+1);
    const versions = history.slice(history.indexOf(from)).filter(v => db.size('engine',row.platform,v));
    const link = (a,b) => analyzerLink(row,db.ref(a),db.ref(b),{exact:exact || '0'});
    if (versions.length <= 2) {
        const [a,b] = history.filter(v => db.source(row.id,v)).slice(-2);
        if (!b) return '';
        return `<div class="release-steps"><a href="${link(a,b)}">Latest available breakdown · ${escapeText(db.label(a))} → ${escapeText(db.label(b))} ${icon('arrow')}</a></div>`;
    }
    const steps = versions.slice(1).map((b,i) => {
        const a = versions[i];
        return {a,b,difference:db.get('engine',row.platform,a,b).difference};
    }).sort((a,b) => Math.abs(b.difference)-Math.abs(a.difference)).slice(0,3);
    return `<div class="release-steps"><h3>Largest changes in this range</h3>${steps.map(({a,b,difference}) => {
        const action = db.source(row.id,a) && db.source(row.id,b)
            ? `<a href="${link(a,b)}">Analyze ${icon('arrow',14)}</a>` : outside(db.compareLink(a,b),'Commits');
        return `<div><span>${escapeText(db.label(a))} → ${escapeText(db.label(b))}</span>${delta(difference,exact)}${action}</div>`;
    }).join('')}</div>`;
}

export function unavailable(db, row, from, to, exact = false) {
    const missing = [from,to].filter(v => !db.source(row.id,v)).map(db.label);
    if (!missing.length) return '';
    const what = {engine: 'Binary breakdown', bundle: 'Bundle contents', editor: 'Editor contents', bob: 'JAR contents'}[row.component];
    const heading = row.component === 'engine' && row.difference != null ? 'Release totals only' : what + ' unavailable';
    return `<div class="empty">${icon('info',20)}<div><strong>${heading}</strong>
        <p>No detailed data for ${escapeText(row.name)} in ${escapeText(missing.join(' or '))}.</p></div></div>
        ${row.component === 'engine' ? releaseSteps(db,row,from,to,exact) : ''}`;
}

export function metricTitle(row, active) {
    if (row.component === 'engine') return active === 'vmsize' ? 'Virtual memory' : 'Unstripped file';
    if (active === 'filesize') return 'Directory contents';
    return formats[active] + ' entries';
}
export function errorView(error) {
    console.error(error);
    $('content').innerHTML = `<div class="panel empty" role="alert">${escapeText(error.message)} <a href="./">Reset selection</a></div>`;
}
export function pager(container, count, page, perPage, change, noun = 'items') {
    container.hidden = count <= perPage;
    if (container.hidden) return;
    container.innerHTML = `<span>${integer(page * perPage + 1)}–${integer(Math.min(count, (page + 1) * perPage))} of ${integer(count)} ${noun}</span>
        <div class="button-pair"><button aria-label="Previous page" ${page ? '' : 'disabled'}>${icon('left')}</button>
        <button aria-label="Next page" ${(page+1)*perPage >= count ? 'disabled' : ''}>${icon('right')}</button></div>`;
    container.querySelectorAll('button').forEach((button,i) => { button.onclick = () => change(page+(i ? 1 : -1)); });
}
