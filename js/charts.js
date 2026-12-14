import {bytes, percent, escapeText} from './ui.js';

export const palette = ['#255fdb','#00997f','#8a59ce','#d47920','#358fae','#c7467c','#6f8525','#926846','#445373','#cd524a','#6151a8'];

function path(values, x, y) {
    return values.map((v, i) => v == null ? '' :
        (values[i-1] == null ? 'M' : 'L') + x(i).toFixed(2) + ',' + y(v).toFixed(2)).join('');
}

export function sparkline(values, difference) {
    const valid = values.filter(v => v != null);
    if (valid.length < 2) return '';
    const min = Math.min(...valid), range = Math.max(...valid) - min;
    const x = i => 2 + i * 92 / (values.length-1);
    const y = v => range ? 27 - (v-min) * 22 / range : 16;
    const d = path(values,x,y);
    const last = values.at(-1);
    return `<svg aria-hidden="true" viewBox="0 0 98 32" width="98" height="32" class="${toneClass(difference)}">
        <path d="${d}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
        ${last == null ? '' : `<circle cx="94" cy="${y(last)}" r="2.6" fill="currentColor"/>`}
    </svg>`;
}
const toneClass = n => !n ? '' : n > 0 ? 'up' : 'down';

// Render in CSS pixels, recalculating the tick density when the container resizes.
export function lineChart(container, versions, series, {mode = 'size', label = v => v, select, exact = false, heightScale = 1} = {}) {
    function draw() {
        const width = container.clientWidth;
        if (!width) return;
        const height = (width < 550 ? 235 : 298) * heightScale;
        const left = width < 550 ? 72 : 98, right = 32, top = 23, bottom = 43;
        const w = width - left - right, h = height - top - bottom;
        const data = series.map(s => ({...s, points: s.values.map((n,i) => {
            const previous = i ? s.values[i-1] : s.previous;
            const change = n == null || previous == null ? null : n-previous;
            return {n, change, previous, value: mode === 'delta' ? change : n};
        })}));
        const nums = data.flatMap(s => s.points.map(p => p.value)).filter(v => v != null);
        if (!nums.length) {
            container.innerHTML = '<div class="empty">No measurements in this range.</div>';
            return;
        }
        let lo = Math.min(...nums), hi = Math.max(...nums);
        if (mode === 'delta') { lo = Math.min(lo,0); hi = Math.max(hi,0); }
        const pad = (hi-lo || hi || 1) * .09;
        lo = Math.floor(mode === 'size' ? Math.max(0,lo-pad) : lo-pad);
        hi = Math.ceil(hi+pad);
        const x = i => left + w * (versions.length === 1 ? .5 : i/(versions.length-1));
        const y = n => top + (hi-n)*h/(hi-lo);
        const tick = (n, px, py, anchor) => `<text x="${px}" y="${py}" fill="#68778e" font-size="11" text-anchor="${anchor}">${escapeText(n)}</text>`;
        let svg = '';
        const ySteps = Math.max(4, Math.round(h / 65));
        for (let i=0; i<=ySteps; i++) {
            const n = Math.round(lo + (hi-lo)*i/ySteps);
            svg += `<path d="M${left} ${y(n)}h${w}" stroke="#e5ebf2"/>` + tick(bytes(n,mode==='delta'),left-12,y(n)+4,'end');
        }
        if (mode === 'delta') svg += `<path d="M${left} ${y(0)}h${w}" stroke="#97a6bc"/>`;
        const steps = Math.min(versions.length-1, Math.max(1,Math.floor(w/87)));
        const ticks = Array.from({length:steps+1},(_,i) => {
            const index = Math.round(i*(versions.length-1)/(steps||1));
            const [version, channel] = versions[index].split('+')[0].split('-');
            return {px:x(index), version, channel};
        });
        const versionY = height - (ticks.some(t => t.channel) ? 22 : 14);
        for (const {px, version, channel} of ticks) {
            svg += tick(version, px, versionY, 'middle');
            if (channel) svg += tick(channel, px, versionY+14, 'middle');
        }
        const points = [];
        data.forEach((s,j) => {
            const color = s.color || palette[j%palette.length];
            svg += `<path d="${path(s.points.map(p => p.value),x,y)}" stroke="${color}" stroke-width="2.2" fill="none" stroke-linejoin="round"/>`;
            s.points.forEach((p,i) => {
                if (p.value == null) return;
                const change = p.change == null ? '' : `${bytes(p.change,true,exact)}${p.previous ? ' ('+percent(p.change/p.previous*100)+')' : ''}`;
                const text = `${s.name} · ${label(versions[i])}`;
                const index = points.push({s,i,x:x(i),y:y(p.value), text,
                    body: [bytes(p.n,false,exact), change].filter(Boolean)}) - 1;
                svg += `<circle data-point="${index}" cx="${x(i)}" cy="${y(p.value)}" r="${versions.length>50 ? 2.8 : 4}"
                    fill="${color}" tabindex="0" role="${select ? 'button' : 'img'}" aria-label="${escapeText(text+' '+bytes(p.n)+' '+change)}"/>`;
            });
        });
        container.innerHTML = `<svg width="${width}" height="${height}" aria-label="Size by release">${svg}</svg><div class="tip" hidden></div>`;
        const tip = container.querySelector('.tip');
        const point = e => points[e.target.dataset.point];
        function show(e) {
            const p = point(e);
            if (!p) return;
            tip.innerHTML = `<strong>${escapeText(p.text)}</strong><br>${p.body.map(escapeText).join('<br>')}`;
            tip.hidden = false;
            tip.style.left = Math.max(0,Math.min(width-tip.offsetWidth,p.x-tip.offsetWidth/2))+'px';
            tip.style.top = (p.y > tip.offsetHeight+12 ? p.y-tip.offsetHeight-10 : p.y+12)+'px';
        }
        container.onpointerover = container.onfocusin = show;
        container.onpointerout = container.onfocusout = () => {tip.hidden=true;};
        container.onclick = e => {
            const p = point(e);
            if (p && select) select(p.s, p.i);
        };
        container.onkeydown = e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); container.onclick(e); }
        };
    }
    const observer = new ResizeObserver(draw);
    observer.observe(container);
    draw();
    return () => observer.disconnect();
}
