import {loadReports, components, elementName, artifactName, analyzerLink, coverage} from './reports.js';
import {byMagnitude, filterChanges, groupChanges, summarize} from '../size-analyzer/js/csv-parser.js';
import {$, header, icon, badge, bytes, delta, tone, percent, setVersions, writeState, options, pager,
    evidenceHTML, metricTitle, unavailable, escapeText as esc, errorView} from './ui.js';
import {sparkline, lineChart, palette} from './charts.js';

header();
const state = Object.fromEntries(new URLSearchParams(location.search));
const pageSize = 6;
let db, rows, current, page = 0, request = 0, stopPlot;
const hidden = new Set();

function save() {
    writeState({from:db.ref(state.from), to:db.ref(state.to), selected:current?.id, filter:state.filter, sort:state.sort,
        exact:state.exact, chart:state.chart, mode:state.mode, start:state.start, hidden:[...hidden].join(',')});
}

function pills(id, items, selected, change) {
    $(id).innerHTML = Object.entries(items).map(([key,title]) =>
        `<button data-key="${key}" aria-pressed="${key === selected}">${title}</button>`).join('');
    $(id).onclick = e => {
        if (e.target.dataset.key) change(e.target.dataset.key);
    };
}

function measurementGap(row, versions) {
    const measured = v => db.size(row.component,row.platform,v) != null;
    const first = versions.findIndex(measured);
    const last = versions.findLastIndex(measured);
    if (first > versions.indexOf(state.to)) return 'first measured in ' + db.label(versions[first]);
    if (last >= 0 && last < versions.indexOf(state.from)) return 'last measured in ' + db.label(versions[last]);
    return 'missing ' + [!row.size1 && state.from,!row.size2 && state.to].filter(Boolean).map(db.label).join(', ');
}

function update(reset = false) {
    const all = db.all(state.from,state.to).filter(r => state.filter === 'all' || r.component === state.filter);
    const missing = all.filter(r => r.difference === null);
    const byPercent = state.sort === 'percent';
    rows = all.filter(r => r.difference !== null).sort((a,b) =>
        byPercent ? Math.abs(b.percent)-Math.abs(a.percent) : byMagnitude(a,b));
    current = (reset ? null : rows.find(r => r.id === state.selected)) || rows[0] || missing[0];
    state.selected = current?.id;
    page = Math.max(0, Math.floor(rows.indexOf(current)/pageSize));
    $('count').textContent = rows.length + ' measurements';
    pills('filters',{all:'All',...components},state.filter,key => { state.filter=key; update(true); });
    for (const button of document.querySelectorAll('[data-sort]')) {
        const key = button.dataset.sort;
        button.innerHTML = (key === 'difference' ? 'Change' : '%') + (state.sort === key ? icon('sort',13) : '');
        button.setAttribute('aria-label','Rank by absolute '+(key==='difference' ? 'size change' : 'percentage change'));
        button.onclick = () => { state.sort=key; update(true); };
    }
    const versions = db.versionsFor(state.from,state.to);
    $('gaps').hidden = !missing.length || !rows.length;
    $('gaps').innerHTML = `<summary>${missing.length} unavailable · ${[...new Set(missing.map(r=>components[r.component]))].join(', ')}</summary>` +
        missing.map(r => `<div>${esc(r.name)} · ${components[r.component]} — ${esc(measurementGap(r,versions))}</div>`).join('');
    drawList();
    showDetail();
    save();
}

function drawList() {
    const releases = db.versionsFor(state.from,state.to);
    const end = releases.indexOf(state.to)+1;
    const versions = releases.slice(Math.max(0,end-10),end);
    $('ranked').innerHTML = rows.slice(page*pageSize,(page+1)*pageSize).map((r,i) => {
        const series = versions.map(v => db.size(r.component,r.platform,v));
        return `<button class="rank-line row" data-index="${page*pageSize+i}" aria-pressed="${r===current}">
            <span class="rank-name">${badge(r.component)}<span><strong>${esc(r.name)}</strong><small>${r.component==='bob'?'Build tool':components[r.component]}</small></span></span>
            <span class="spark" title="Last ${versions.length} releases through ${esc(db.label(state.to))}">${sparkline(series,r.difference)}</span>
            ${delta(r.difference,state.exact)}<span class="${tone(r.difference)}">${percent(r.percent)}</span>${icon('right',15)}
        </button>`;
    }).join('') || `<div class="empty">${icon('info',20)}<div><strong>No comparable sizes</strong>No ${esc(components[state.filter] || 'release')} totals for both selected versions. Choose another range or component.</div></div>`;
    $('ranked').onclick = e => {
        const button = e.target.closest('button');
        if (!button) return;
        current = rows[button.dataset.index];
        state.selected = current.id;
        $('ranked').querySelectorAll('button').forEach(el => el.setAttribute('aria-pressed',el===button));
        showDetail();
        save();
        if (window.innerWidth < 860) $('detail').scrollIntoView({block:'start'});
    };
    pager($('pages'), rows.length, page, pageSize, p => {
        page=p;
        current = rows[page*pageSize];
        state.selected = current.id;
        drawList();
        showDetail();
        save();
    },'measurements');
}

function contributionList(groups, total, residual, exact) {
    const top = groups.slice(0,3);
    const cap = Math.max(1,...top.map(g => Math.abs(g.difference)));
    const remaining = groups.slice(3);
    const other = summarize(remaining);
    const count = remaining.reduce((n,g) => n + (g.members?.length || 1),0);
    const list = top.map(g => {
        const width = Math.abs(g.difference)/cap*100;
        const more = g.members ? `<small>${g.members.length} ${g.status==='added' ? 'new ' : ''}entries</small>` : '';
        const name = `<span class="contributor-name">${esc(g.name)}${more}</span>`;
        const line = `<div class="amount">${name}${delta(g.difference,exact)}</div>
            <div class="track"><i class="${tone(g.difference)}" style="width:${width}%"></i></div>`;
        if (!g.members) return `<div class="contribution">${line}</div>`;
        return `<details class="contribution"><summary>${line}</summary><div class="members">${g.members.slice(0,8).map(m =>
            `<div class="amount"><span>${esc(m.name)}</span>${delta(m.difference,exact)}</div>`).join('')}
            ${g.members.length>8 ? `<a href="${$('detail-link').href}">View all ${g.members.length} entries in analyzer</a>` : ''}</div></details>`;
    }).join('');
    return list +
        (remaining.length ? `<div class="amount small"><span>Other ${count} changes</span>${delta(other.difference,exact)}</div>` : '') +
        (typeof residual === 'number' && residual !== 0 ? `<div class="amount small"><span>Outside compressed entries</span>${delta(residual,exact)}</div>` : '') +
        (!groups.length ? '<p class="muted">No entry changes for this metric.</p>' : '') +
        (typeof residual === 'string' ? `<div class="amount small"><span>Analyzed total</span>${delta(total,exact)}</div>` : '');
}

async function showDetail() {
    const token = ++request;
    const row = current;
    if (!row) return;
    const {from,to,exact} = state;
    const url = analyzerLink(row,from,to,{exact:exact || '0'});
    $('detail-link').href = url;
    $('detail').innerHTML = `<div class="detail-heading"><div class="artifact-title">${badge(row.component)}
        <div><h2>${esc(row.name)}</h2><p class="muted">${row.component==='bob'?'Build tool':components[row.component]} · ${artifactName(row.component,row.platform)}</p></div></div>
        <a class="primary" href="${url}">Analyze ${icon('arrow')}</a></div>
        <div class="headline">${delta(row.difference,exact)}${row.difference == null ? '' : `<span class="percent ${tone(row.difference)}">${percent(row.percent)}</span>`}</div>
        <div class="before-after">${bytes(row.size1,false,exact)} ${icon('arrow')} ${bytes(row.size2,false,exact)}</div>
        <div class="divider"></div>
        <div id="contributors"></div><div id="evidence"></div>`;
    const missing = unavailable(db,row,from,to,exact);
    if (missing) {
        const related = row.component === 'bundle' ? 'engine' : 'bundle';
        const peer = db.get(related,row.platform,from,to);
        const context = ['engine','bundle'].includes(row.component) && peer.difference !== null;
        $('contributors').innerHTML = missing + (context ? `<div class="related"><span class="eyebrow">Related measurement</span>
            <div class="amount"><a href="${analyzerLink(peer,from,to)}">${esc(peer.name)} · ${components[related]} ${icon('arrow')}</a>${delta(peer.difference,exact)}</div>
            <p class="muted">Bundle and binary sizes are measured separately.</p></div>` : '');
        return;
    }
    $('contributors').innerHTML = '<div class="muted">Loading contributors…</div>';
    try {
        const {rows:entries,active,level} = await db.analyze(row,from,to);
        if (token !== request) return;
        const hideDebug = row.component === 'engine' && row.platform.includes('android');
        const groups = groupChanges(filterChanges(entries,{hideDebug}));
        const total = summarize(groups).difference;
        const residual = coverage(row,active,total);
        const scope = row.releaseBinary ? db.levels(row,from,to)[level] : metricTitle(row,active);
        $('contributors').innerHTML = `<div class="amount"><h3>Top contributors</h3><span class="muted">${scope}</span></div>
            ${hideDebug ? '<div class="muted">Debug sections hidden</div>' : ''}
            ${contributionList(groups,total,residual,exact)}`;
        $('evidence').innerHTML = evidenceHTML(db.evidence(row,from,to,groups,level));
    } catch (error) {
        if (token === request) {
            $('contributors').innerHTML = `<div class="empty">${esc(error.message)}</div>`;
        }
    }
}

function historyVersions() {
    const keys = db.availablePlatforms(state.chart);
    const available = db.versions.filter(v=>keys.some(p=>db.size(state.chart,p,v)));
    if (!available.length) return [];
    return db.versions.slice(db.versions.indexOf(available[0]),db.versions.indexOf(available.at(-1))+1);
}

function historyPlot() {
    const c = state.chart;
    const all = historyVersions();
    if (!all.includes(state.start) || state.start===all.at(-1)) state.start = all.slice(-20)[0];
    options($('start'),all.slice(0,-1).reverse(),state.start,db.label);
    $('start').onchange = () => { state.start = $('start').value; historyPlot(); };
    $('download').href = c+'_report.csv';
    const start = all.indexOf(state.start);
    const versions = all.slice(start);
    pills('history-tabs',components,c,key=>{
        state.chart=key;
        hidden.clear();
        historyPlot();
    });
    for (const btn of $('mode').querySelectorAll('button')) {
        btn.setAttribute('aria-pressed',btn.dataset.mode===state.mode);
        btn.onclick = () => { state.mode=btn.dataset.mode; historyPlot(); };
    }
    const series = db.availablePlatforms(c).map((platform,i) => ({
        name:elementName(c,platform),platform,color:palette[i],
        values:versions.map(v => db.size(c,platform,v)), previous:db.size(c,platform,all[start-1])
    })).filter(s => s.values.some(n=>n!=null));
    if (series.every(s=>hidden.has(s.platform))) hidden.clear();
    $('legend').innerHTML = series.map(s=>`<button aria-pressed="${!hidden.has(s.platform)}" data-platform="${s.platform}"><i style="background:${s.color}"></i>${s.name}</button>`).join('');
    $('legend').onclick = e => {
        const p = e.target.closest('button')?.dataset.platform;
        if (!p) return;
        if (e.altKey) {
            const isolated = hidden.size === series.length-1 && !hidden.has(p);
            hidden.clear();
            if (!isolated) series.forEach(s=>{if(s.platform!==p)hidden.add(s.platform);});
        } else if (hidden.has(p)) hidden.delete(p);
        else hidden.add(p);
        historyPlot();
    };
    const visible = series.filter(s=>!hidden.has(s.platform));
    stopPlot?.();
    stopPlot = lineChart($('plot'),versions,visible,{heightScale:2, mode:state.mode, exact:state.exact, label:db.label, select:(s,i)=>{
        const to = versions[i];
        const from = all.slice(0,start+i).reverse().find(v=>db.size(c,s.platform,v));
        if (from) location.href = analyzerLink(db.get(c,s.platform,from,to),from,to,{exact:state.exact || '0'});
        else {
            const tip = $('plot').querySelector('.tip');
            tip.textContent = 'First measurement for this platform';
            tip.hidden = false;
        }
    }});
    save();
}

async function init() {
    db = await loadReports();
    if (!Object.hasOwn(components,state.chart)) state.chart = 'engine';
    if (!Object.hasOwn(components,state.filter)) state.filter = 'all';
    if (state.sort !== 'percent') state.sort = 'difference';
    if (state.mode !== 'delta') state.mode = 'size';
    for (const platform of (state.hidden || '').split(',')) if (db.availablePlatforms(state.chart).includes(platform)) hidden.add(platform);
    state.exact = state.exact === '1' ? '1' : '';
    $('exact').checked = !!state.exact;
    $('exact').onchange = () => { state.exact = $('exact').checked ? '1' : ''; update(); historyPlot(); };
    setVersions(db,state,()=>update(true));
    update();
    historyPlot();
}
init().catch(errorView);
