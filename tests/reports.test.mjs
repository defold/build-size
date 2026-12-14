// Run from the repository root with node --test tests/reports.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadReports, analyzerLink, detailKey, coverage} from '../js/reports.js';
import {evidenceHTML, unavailable} from '../js/ui.js';
import {parseCSV, compareVersions, dataset, compareEntries, filterChanges, groupChanges, summarize} from '../size-analyzer/js/csv-parser.js';

globalThis.fetch = async url => new Response(await readFile(url));
const db = await loadReports();
const jar = rows => dataset(rows.map(([filename,n])=>({filename, compressed:String(n), uncompressed:String(n*2)})));

test('moving reports revalidate while per-build CSVs retain their revision cache', async t => {
    const requests = [];
    t.mock.method(globalThis,'fetch',async (url,options) => {
        requests.push({url,cache:options.cache});
        return new Response(await readFile(url));
    });
    const reports = await loadReports();
    assert.ok(requests.some(r=>r.url.pathname.endsWith('/analysis_index.json')));
    assert.ok(requests.some(r=>r.url.pathname.endsWith('/engine_report.csv')));
    assert.ok(requests.every(r=>r.cache==='no-cache'));
    await reports.data('wasm-web','1.12.0');
    const detail = requests.at(-1);
    assert.equal(detail.url.searchParams.get('rev'),reports.sha('1.12.0'));
    assert.equal(detail.cache,'default');
});

test('CSV names, path normalization, quotes and release order', () => {
    const rows = parseCSV('filename,compressed\r\n"../a,""b""",1\r\n"a,""b""",2\r\n');
    assert.equal(dataset(rows).entries.get('a,"b"').compressed, 3);
    assert.deepEqual(['1.12.0','1.9.9','1.12.0-beta','1.12.0-alpha'].sort(compareVersions),
        ['1.9.9','1.12.0-alpha','1.12.0-beta','1.12.0']);
    assert.throws(()=>parseCSV('filename,size\nbad'));
});

test('one-to-one moves, presence at zero, and inclusive thresholds', () => {
    const before = jar([['old/a',125],['a/b',5],['c/b',5],['stays',8],['lost',0]]);
    const after = jar([['new/a',125],['d/b',5],['stays',10],['found',0]]);
    const rows = compareEntries(before,after,'compressed');
    assert.deepEqual(rows.filter(r=>r.status==='moved').map(r=>r.old),['old/a']);
    assert.equal(rows.find(r=>r.name==='lost').status,'removed');
    assert.equal(rows.find(r=>r.name==='found').status,'added');
    assert.equal(summarize(rows).difference,-3);
    assert.equal(summarize(groupChanges(rows)).difference,-3);
    assert.equal(filterChanges(rows,{min:2,max:2})[0].name,'stays');
    assert.equal(filterChanges(rows,{type:'unchanged'}).length,0);
});

test('WASM code and data explain the binary change independently of the bundle', async () => {
    assert.equal(detailKey('editor','x86_64-win32'),'editor-win32');
    const engine = db.get('engine','wasm-web','1.12.3','1.12.4');
    const bundle = db.get('bundle','wasm-web','1.12.3','1.12.4');
    assert.equal(engine.difference,-265513);
    assert.equal(bundle.difference,-114721);
    assert.notEqual(analyzerLink(engine,'1.12.3','1.12.4'),analyzerLink(bundle,'1.12.3','1.12.4'));
    const result = await db.analyze(engine,'1.12.3','1.12.4');
    assert.deepEqual(result.metrics,['filesize']);
    assert.deepEqual(db.levels(engine,'1.12.3','1.12.4'),{summary:'Sections'});
    assert.equal(result.rows.find(r=>r.name==='Code').difference,-224233);
    assert.equal(result.rows.find(r=>r.name==='Data').difference,-40210);
    assert.equal(summarize(result.rows).difference,engine.difference);
    assert.deepEqual(db.evidence(engine,'1.12.3','1.12.4',result.rows),[]);
    assert.equal(db.source(bundle.id,'1.12.4'),null);
    assert.equal(db.size('engine','arm64-macos','1.2.38'),null);
    assert.match(db.compareLink('1.12.3','1.12.4'),/0ad9c86.*\.\.\.402218d/);
    await assert.rejects(db.analyze(bundle,'1.12.3','1.12.4'), /No breakdown/);
});

test('Linux and Windows offer the most detailed shared level and reconcile with the release file', async () => {
    const versions = ['1.12.3','1.12.4'];
    for (const [platform, expected] of [['x86_64-linux','groups'],['x86_64-win32','objects'],['x86-win32','objects']]) {
        const row = db.get('engine',platform,...versions);
        const result = await db.analyze(row,...versions);
        assert.equal(result.level,expected);
        assert.equal(coverage(row,result.active,0),'Release binary');
        const sections = await db.analyze(row,...versions,'filesize','summary');
        assert.ok(sections.rows.some(r=>r.name==='.text'));
        for (const data of [result,sections]) {
            const totals = summarize(data.rows);
            assert.equal(totals.size1,row.size1);
            assert.equal(totals.size2,row.size2);
        }
    }
    const linux = db.get('engine','x86_64-linux','1.9.0','1.12.4');
    assert.deepEqual(db.levels(linux,'1.9.0','1.12.4'),{summary:'Sections'});
});

test('missing or stale release detail falls back to actual release steps and compare links', async t => {
    t.mock.method(globalThis,'fetch',async url => {
        const bytes = await readFile(url);
        if (!url.pathname.endsWith('/analysis_index.json')) return new Response(bytes);
        const index = JSON.parse(bytes);
        index.platforms['wasm-web'].versions.find(r=>r.version==='1.12.4').size++;
        return Response.json(index);
    });
    const reports = await loadReports();
    const row = reports.get('engine','wasm-web','1.12.2','1.12.4');
    assert.equal(reports.source(row.id,'1.12.4'),null);
    const html = unavailable(reports,row,'1.12.2','1.12.4');
    assert.match(html,/Largest changes in this range/);
    assert.match(html,/from=1.12.2&to=1.12.3/);
    assert.ok(html.includes(reports.compareLink('1.12.3','1.12.4')));
    assert.match(unavailable(reports,row,'1.12.3','1.12.4'),/Latest available breakdown/);
});

test('Bob 1.12.4 groups platform binaries and reconciles compressed entries to JAR bytes', async () => {
    const versions = ['1.12.3','1.12.4'];
    const row = db.get('bob','x86_64-macos',...versions);
    const {active,rows} = await db.analyze(row,...versions);
    const groups = groupChanges(filterChanges(rows,{}));
    assert.equal(active,'compressed');
    assert.equal(row.difference,11477711);
    assert.ok(groups[0].members.every(m=>m.status==='added'));
    assert.equal(groups[0].members.length,5);
    assert.equal(groups[0].difference,11840435);
    assert.equal(groups[1].difference,-443917);
    assert.equal(groups[2].difference,158762);
    const total = summarize(rows);
    assert.equal(total.difference, total.growth+total.savings);
    assert.equal(total.difference, summarize(groups).difference);
    assert.equal(coverage(row,active,total.difference),1870);
    const matches = db.evidence(row,...versions,groups);
    // Only the PR that added the new binary qualifies. Two others edited or removed it.
    assert.deepEqual(matches.map(m => m.pr),[12023]);
    assert.equal(matches[0].entry,'gltf_validator');
    assert.equal(matches[0].file,matches[0].entry);
    assert.match(evidenceHTML(matches),/Matched by name/);
    const expanded = await db.analyze(row,...versions,'uncompressed');
    assert.equal(summarize(expanded.rows).difference,29039310);
});

test('PR matches need a measured contributor, the same component and a matching commit range', async t => {
    const versions = ['1.12.3','1.12.4'];
    const row = db.get('engine','x86_64-macos',...versions);
    const {rows} = await db.analyze(row,...versions);
    const groups = groupChanges(filterChanges(rows,{}));
    const matches = db.evidence(row,...versions,groups);
    assert.equal(matches[0].entry,'_zip_* (library)');
    assert.equal(matches[0].file,'zip.c');
    assert.equal(matches[0].pr,12114);
    assert.deepEqual(db.evidence(row,...versions,[]),[]);
    assert.deepEqual(db.evidence(row,...versions,[{name:'gltf_validator',difference:10}]),[]);

    // Changing only the Git index must change the suggestions without changing the report.
    let index = {[db.sha(versions[1])]:{base:db.sha(versions[0]),prs:[
        [100,'A different zip update',{engine:[['M','zip.h']]}],
        [200,'Unrelated mass edit',{engine:[['M','zip.h']]}]
    ]}};
    t.mock.method(globalThis,'fetch',async url => {
        if (url.pathname.endsWith('/changes.json')) return index ? Response.json(index) : new Response(null,{status:404});
        return new Response(await readFile(url));
    });
    const readMatches = async () => (await loadReports()).evidence(row,...versions,groups);
    assert.deepEqual((await readMatches()).map(m=>m.pr),[100]);
    index[db.sha(versions[1])].base = db.sha('1.12.2');
    assert.deepEqual(await readMatches(),[]);
    index = null;
    const without = await loadReports();
    assert.equal(evidenceHTML(without.evidence(row,...versions,groups)),'');
    assert.equal(without.toolchain(row,...versions),null);
    assert.equal(without.get('engine','x86_64-macos',...versions).difference,row.difference);
});

test('Android separates file bytes, debug sections, VM and reported binary', async () => {
    const versions = ['1.12.4','1.13.0'];
    const row = db.get('engine','arm64-android',...versions);
    const file = await db.analyze(row,...versions);
    const vm = await db.analyze(row,...versions,'vmsize');
    assert.equal(row.difference,-44720);
    assert.equal(file.active,'filesize');
    assert.equal(summarize(file.rows).difference,1750624);
    const hidden = filterChanges(file.rows,{hideDebug:true});
    assert.equal(summarize(hidden).difference,-114917);
    assert.ok(!hidden.some(r=>r.name.includes('[section .debug_')));
    assert.equal(summarize(vm.rows).difference,-61992);
});

test('defaults use stable versions and moving channels have shareable build references', () => {
    assert.deepEqual(db.defaults,db.versions.filter(v=>!v.includes('-')).slice(-2));
    for (const v of db.versions.filter(v=>/-(alpha|beta)(\+|$)/.test(v))) {
        assert.ok(db.ref(v).endsWith('+'+db.sha(v).slice(0,10)));
        assert.equal(db.resolve(db.ref(v)),v);
    }
});

test('release history skips replaced nightlies but preserves pinned builds and PR ranges', async t => {
    const stable = '1.0.0', beta = '1.0.1-beta', alpha = '1.0.2-alpha';
    const snapshot = (version, sha1, size) => ({
        version, sha1, sizes:{engine:{'wasm-web':size}}, details:{'wasm-web':{sha1}}
    });
    const history = [snapshot(beta,'bbbbbbbbbb',110), snapshot(alpha,'dddddddddd',130), snapshot(alpha,'eeeeeeeeee',140)];
    const releases = [{version:stable,sha1:'aaaaaaaaaa'}, {version:beta,sha1:'cccccccccc'}, {version:alpha,sha1:'ffffffffff'}];
    const changes = {
        dddddddddd:{base:'cccccccccc',prs:[[1,'Update physics',{engine:[['M','physics.cpp']]}]]},
        eeeeeeeeee:{base:'dddddddddd',prs:[]},
        ffffffffff:{base:'eeeeeeeeee',prs:[[2,'Optimize physics',{engine:[['M','physics.cpp']]}]]}
    };
    t.mock.method(globalThis,'fetch',async url => {
        if (url.pathname.endsWith('/releases.json')) return Response.json({releases});
        if (url.pathname.endsWith('/analysis_index.json')) return Response.json({platforms:{}});
        if (url.pathname.endsWith('/history.json')) return Response.json(history);
        if (url.pathname.endsWith('/changes.json')) return Response.json(changes);
        return new Response(`VERSION,wasm-web\n${stable},100\n${beta},120\n${alpha},150\n`);
    });
    const reports = await loadReports();
    assert.deepEqual(reports.versions, [stable,beta,alpha]);
    const row = reports.get('engine','wasm-web',...reports.versions.slice(-2));
    assert.equal(row.difference,30);
    const pinned = alpha+'+dddddddddd';
    assert.equal(reports.resolve(pinned),pinned);
    assert.equal(reports.resolve(alpha+'+ffffffffff'),alpha);
    assert.equal(reports.size('engine','wasm-web',pinned),130);
    assert.match(reports.source('wasm-web',pinned),/history\/dddddddddd\/wasm-web\.csv/);
    assert.deepEqual(reports.versionsFor(pinned,alpha),[stable,beta,pinned,alpha]);
    assert.deepEqual(reports.evidence(row,beta,alpha,[{name:'physics',difference:30}]).map(m=>m.pr),[1,2]);
});

test('Android x86_64 and iOS Simulator are selectable and have native breakdowns', async () => {
    const versions = ['1.14.0','1.14.1'];
    for (const platform of ['x86_64-android','arm64_sim-ios']) {
        for (const component of ['engine','bundle']) {
            assert.ok(db.availablePlatforms(component).includes(platform));
            assert.equal(db.size(component,platform,'1.13.1'),null);
            assert.ok(db.size(component,platform,'1.13.2')>0);
        }
        const row = db.get('engine',platform,...versions);
        const result = await db.analyze(row,...versions);
        assert.ok(result.rows.some(r=>r.name==='dmScript'));
    }
});
