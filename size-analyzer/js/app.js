import {components, platforms, formats, analyzerLink, artifactName, coverage, detailKey, loadReports, overviewLink} from '../../js/reports.js';
import {$, badge, bytes, delta, escapeText as esc, evidenceHTML, icon, integer, header, metricTitle,
    options, outside, pager, percent, setVersions, tone, unavailable, writeState, errorView} from '../../js/ui.js';
import {lineChart} from '../../js/charts.js';
import {filterChanges, groupChanges, summarize} from './csv-parser.js';

header(true);
const state = Object.fromEntries(new URLSearchParams(location.search));
const pageSize = 20;
let db, row, entries, displayed, request = 0, page = 0, stopTimeline;
const expanded = new Set();

function save() {
    writeState({component:state.component,platform:row.id,from:db.ref(state.from),to:db.ref(state.to),
        metric:state.metric,level:state.level,exact:state.exact,debug:state.debug,
        query:state.query,type:state.type,min:state.min,max:state.max,group:state.group,
        sort:state.sort,dir:state.dir,page:page ? page+1 : ''});
}

function artifact(groups = []) {
    const {from,to,exact} = state;
    const desc = components[row.component] + ' · ' + artifactName(row.component,row.platform);
    const matches = db.evidence(row,from,to,groups,state.level);
    const config = db.toolchain(row,from,to);
    const build = config ? `<details class="build-settings"><summary>Build configuration</summary>
        <p>${esc(config.summary.join(' · '))}</p>
        ${config.added.length ? `<p>New flags in build script · ${esc(config.added.join(', '))}</p>` : ''}
        ${config.removed.length ? `<p>Removed flags · ${esc(config.removed.join(', '))}</p>` : ''}
        <p>${outside(config.url,'Repository defaults')} · Actual compiler invocations may differ by target.</p></details>` : '';
    $('overview-link').href = overviewLink(row,from,to,exact);
    $('artifact').innerHTML = `<div class="artifact-title">${badge(row.component)}<div>
        <h2>${esc(row.name)} <span class="muted"> · ${desc}</span></h2>
        <div class="measured">${delta(row.difference,exact)}<span class="${tone(row.difference)}">${percent(row.percent)}</span>
        <span class="muted">${bytes(row.size1,false,exact)} → ${bytes(row.size2,false,exact)}</span></div>
        ${row.difference == null ? '<p class="muted">Reported size unavailable for one or both builds.</p>' : ''}
        ${build}
        </div></div>
        <div>${evidenceHTML(matches) || `<a href="${$('overview-link').href}">Compare across platforms ${icon('arrow')}</a>`}</div>`;
}

function platformOptions() {
    const keys = db.availablePlatforms(state.component);
    const key = keys.find(p => state.platform === p || detailKey(state.component,p) === state.platform);
    if (!key && state.platform) throw Error('This component and platform combination is unavailable.');
    state.platform = key || (state.component === 'engine' ? 'arm64-android' : keys[0]);
    $('platform-label').hidden = state.component === 'bob';
    options($('platform'),keys,state.platform,p => platforms[p]);
}

async function load(resetPage = true) {
    const token = ++request;
    const {component,platform,from,to} = state;
    row = db.get(component,platform,from,to);
    entries = null;
    if (resetPage) page = 0;
    artifact();
    $('breakdown').hidden = true;
    const levels = db.levels(row,from,to);
    const available = Object.keys(levels);
    state.level = available.includes(state.level) ? state.level : available[0];
    options($('level'),available,state.level,k=>levels[k]);
    $('level').hidden = available.length < 2;
    // Keep reload and Copy link in sync even while the two CSVs are in flight.
    save();
    const message = unavailable(db,row,from,to,state.exact);
    if (message) {
        const alt = component === 'engine' ? 'bundle' : 'engine';
        const peer = db.get(alt,platform,from,to);
        const related = ['engine','bundle'].includes(component) && peer.difference!=null;
        $('status').innerHTML = message + (related ? `<p class="related-link"><a href="${analyzerLink(peer,from,to)}">View separate ${components[alt].toLowerCase()} measurement · ${bytes(peer.difference,true,state.exact)} ${icon('arrow')}</a></p>` : '');
        return;
    }
    $('status').textContent = 'Loading analysis…';
    try {
        const result = await db.analyze(row,from,to,state.metric,state.level);
        if (token !== request) return;
        entries = result.rows;
        state.metric = result.active;
        $('metric').innerHTML = result.metrics.map(m => `<button data-metric="${m}" aria-pressed="${m===state.metric}">${formats[m]}</button>`).join('');
        const grouping = {group:'Grouped',entry:'Individual entries'};
        const symbols = state.level === 'symbols';
        const hasSource = symbols && entries.some(e => {
            const unit = e.name.split(' ▸ ')[1];
            return unit && unit !== 'Source unavailable';
        });
        if (hasSource) grouping.path = 'Source files';
        else if (component !== 'engine') grouping.path = 'Directories';
        if (!Object.hasOwn(grouping,state.group)) state.group = 'group';
        options($('group'),Object.keys(grouping),state.group,g=>grouping[g]);
        $('debug-label').hidden = component !== 'engine' || !platform.includes('android');
        $('status').textContent = '';
        $('breakdown').hidden = false;
        const summary = summarize(entries);
        const info = coverage(row,state.metric,summary.difference);
        const context = typeof info === 'number' ? 'Outside compressed entries ' + bytes(info,true,state.exact) : info;
        if (row.releaseBinary) {
            const detail = state.level === 'objects' ? 'PDB contributions by object file' :
                state.level === 'groups' ? 'Symbol groups from the matching debug file' :
                platform === 'wasm-web' ? 'WebAssembly sections · Function names unavailable' : 'Binary sections';
            $('scope').textContent = 'Release binary · ' + detail;
        } else {
            $('scope').textContent = component==='engine'
                ? context + ' · ' + levels[state.level] + (symbols && !hasSource ? ' · Source files unavailable' : '') + ' · Separate from the release binary above'
                : component==='editor' ? context : typeof info==='number' ? metricTitle(row,state.metric)+' · '+context : context;
        }
        render(resetPage);
    } catch (error) {
        if (token === request) {
            $('status').textContent = error.message;
            save();
        }
    }
}

function render(resetPage = true) {
    if (!entries) return;
    if (resetPage) page=0;
    expanded.clear();
    const hideDebug = !$('debug-label').hidden && state.debug !== 'show';
    const filtered = filterChanges(entries,{...state,hideDebug,min:Number(state.min)||0,
        max:state.max === '' || !state.max ? Infinity : Number(state.max)});
    const summary = summarize(filtered);
    const all = summarize(entries);
    displayed = groupChanges(filtered,state.group);
    artifact(displayed);
    const label = (title, value) => `<div><div class="muted">${title}</div><strong>${value}</strong></div>`;
    $('totals').innerHTML = label('Filtered net change',delta(summary.difference,state.exact)) +
        label('Increases',delta(summary.growth,state.exact)) + label('Decreases',delta(summary.savings,state.exact)) +
        label('All entries · '+formats[state.metric],delta(all.difference,state.exact));
    $('context').textContent = `${integer(filtered.length)} of ${integer(entries.length)} entries · ${integer(displayed.length)} ${displayed.length===1?'row':'rows'}` +
        (hideDebug ? ' · Debug sections hidden' : '') +
        (all.difference !== summary.difference ? ' · Excluded net change '+bytes(all.difference-summary.difference,true,state.exact) : '');
    const key = state.sort;
    const factor = state.dir === 'asc' ? 1 : -1;
    const value = r => key === 'difference' ? Math.abs(r.difference) :
        key === 'percent' ? (r.size1 ? Math.abs(r.difference/r.size1) : -1) : r[key];
    displayed.sort((a,b) => factor*(key === 'name' ? a.name.localeCompare(b.name) : value(a)-value(b)));
    for (const btn of $('sort').querySelectorAll('button')) {
        btn.querySelector('svg')?.remove();
        btn.dataset.dir = state.dir;
        if (key === btn.dataset.sort) btn.insertAdjacentHTML('beforeend',icon('sort',13));
    }
    page = Math.max(0,Math.min(page, Math.ceil(displayed.length/pageSize)-1));
    table();
}

function entryHTML(entry, index, cap, nested = false) {
    const {name,old,status,difference,size1,size2,members} = entry;
    const label = status === 'moved' ? 'Possible move' : status;
    const opened = members && expanded.has(index);
    const tip = old ? 'Previously '+old : members ? integer(members.length)+' entries' : '';
    const display = nested && name.includes(' ▸ ') ? name.split(' ▸ ').slice(1).join(' ▸ ') : name;
    const pct = size1 ? percent(difference/size1*100) : status==='added' ? 'New' : '—';
    return `<div class="entry-line">
        <button class="plain filename" data-entry="${index}" ${members ? `aria-expanded="${opened}"` : ''}>
            ${icon(members ? 'right' : 'history',14)}<span>${esc(display)}${tip ? `<small>${esc(tip)}</small>` : ''}
            <small class="mobile-entry">${esc(label)} · ${bytes(size1)} → ${bytes(size2)}</small></span>
        </button>
        <span class="status ${status}">${label}</span>
        <span class="number" title="${bytes(size1,false,true)}">${bytes(size1,false,state.exact)}</span>
        <span class="number" title="${bytes(size2,false,true)}">${bytes(size2,false,state.exact)}</span>
        <span class="impact"><span class="bar"><i class="${difference < 0 ? 'minus' : ''}" style="width:${Math.abs(difference)/cap*50}%"></i></span>
            ${delta(difference,state.exact)}</span>
        <span class="${tone(difference)}">${pct}</span>
    </div>`;
}

function table() {
    const start = page * pageSize;
    const cap = displayed.reduce((n,r) => Math.max(n,Math.abs(r.difference)),1);
    $('entries').innerHTML = displayed.slice(start,start+pageSize).map((entry,i)=>{
        const idx = String(start+i);
        const line = entryHTML(entry,idx,cap);
        if (!expanded.has(idx) || !entry.members) return line;
        const limit = expanded.has('all-'+idx) ? entry.members.length : pageSize;
        const nestedCap = Math.max(1,Math.abs(entry.members[0].difference));
        return line + `<div class="nested">${entry.members.slice(0,limit).map((child,j) => entryHTML(child,idx+':'+j,nestedCap,true)).join('')}
            ${entry.members.length > limit ? `<button data-all="${idx}" class="plain more">Show all ${entry.members.length} entries</button>` : ''}</div>`;
    }).join('') || '<div class="empty">No entries match the current filters.</div>';
    pager($('pages'),displayed.length,page,pageSize,p => {
        page=p;
        expanded.clear();
        table();
        $('sort').scrollIntoView({block:'start'});
    },'rows');
    save();
}

async function timeline(entry) {
    $('timeline-title').textContent = entry.name;
    $('timeline-content').textContent = 'Loading release history…';
    $('timeline').showModal();
    const {from,to,level,metric} = state;
    const releases = db.versionsFor(from,to);
    const versions = releases.slice(releases.indexOf(from),releases.indexOf(to)+1);
    const values = [], missing = [];
    for (const version of versions) {
        if (!$('timeline').open) return;
        try {
            const {entries:map,metrics} = await db.data(row.id,version,level);
            if (!metrics.includes(metric)) throw Error('Metric unavailable');
            const item = map.get(entry.name) || map.get(entry.old);
            values.push(item ? item[metric] : 0);
        } catch {
            values.push(null);
            missing.push(db.label(version));
        }
    }
    if (!$('timeline').open) return;
    $('timeline-content').innerHTML = `<p>${formats[metric]} · ${esc(db.label(from))} → ${esc(db.label(to))} · ${delta(entry.difference,state.exact)}</p>
        <div id="timeline-plot" class="plot"></div>
        ${missing.length ? `<div class="muted">Missing measurements · ${esc(missing.join(', '))}</div>` : ''}`;
    stopTimeline = lineChart($('timeline-plot'),versions,[{name:entry.name,values}],{label:db.label,exact:state.exact});
}

function resetFilters() {
    state.debug = '';
    $('hide-debug').checked = true;
    for (const [id,value] of Object.entries({type:'changed',query:'',min:'',max:'',group:'group'})) {
        state[id] = value;
        $(id).value = value;
    }
    state.sort = 'difference';
    state.dir = 'desc';
}

async function init() {
    db = await loadReports();
    if (!state.component) state.component = state.platform === 'bob.jar' ? 'bob' :
        state.platform?.startsWith('editor-') ? 'editor' : state.platform?.startsWith('bundle-') ? 'bundle' : 'engine';
    if (!Object.hasOwn(components,state.component)) throw Error('Unknown component.');
    if (!['name','size1','size2','difference','percent'].includes(state.sort)) state.sort = 'difference';
    state.dir = state.dir === 'asc' ? 'asc' : 'desc';
    page = Math.max(0,(parseInt(state.page,10)||1)-1);
    state.exact = state.exact === '1' ? '1' : '';
    $('exact').checked = !!state.exact;
    $('hide-debug').checked = state.debug !== 'show';
    $('search-icon').innerHTML = icon('search',17);
    $('close').innerHTML = icon('close',17);
    options($('component'),Object.keys(components),state.component,c=>components[c]);
    platformOptions();
    setVersions(db,state,()=>load());
    $('component').onchange = () => {
        state.level = '';
        state.component = $('component').value;
        if (!db.availablePlatforms(state.component).includes(state.platform)) state.platform = '';
        platformOptions();
        resetFilters();
        load();
    };
    $('platform').onchange = () => { state.platform = $('platform').value; state.level = ''; load(); };
    $('exact').onchange = () => { state.exact = $('exact').checked ? '1' : ''; load(false); };
    $('hide-debug').onchange = () => { state.debug = $('hide-debug').checked ? '' : 'show'; render(); };
    $('metric').onclick = e => { if (e.target.dataset.metric) {state.metric=e.target.dataset.metric; load();} };
    $('level').onchange = () => { state.level = $('level').value; load(); };
    $('reset').onclick = () => { resetFilters(); render(); };
    $('group').onchange = () => { state.group = $('group').value; render(); };
    for (const id of ['query','min','max','type']) {
        const el = $(id);
        el.value = state[id] || (id==='type' ? 'changed' : '');
        if (id==='type' && !el.value) el.value = 'changed';
        state[id] = el.value;
        el.oninput = () => { state[id]=el.value; render(); };
    }
    $('sort').onclick = e => {
        const key = e.target.closest('button')?.dataset.sort;
        if (!key) return;
        state.dir = state.sort === key ? state.dir==='asc' ? 'desc' : 'asc' : key==='name' ? 'asc' : 'desc';
        state.sort = key;
        render();
    };
    $('entries').onclick = e => {
        const btn = e.target.closest('button');
        if (!btn) return;
        if (btn.dataset.all != null) {
            expanded.add('all-'+btn.dataset.all);
            table();
            return;
        }
        const [i,j] = btn.dataset.entry.split(':');
        const entry = j == null ? displayed[i] : displayed[i].members[j];
        if (!entry.members) return timeline(entry);
        if (expanded.has(i)) expanded.delete(i);
        else expanded.add(i);
        table();
        $('entries').querySelector(`[data-entry="${i}"]`).focus({preventScroll:true});
    };
    $('timeline').onclose = () => stopTimeline?.();
    await load(false);
}
init().catch(errorView);
