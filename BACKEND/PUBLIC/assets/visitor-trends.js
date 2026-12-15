'use strict';

// All dimensions except the vertical scale use the real card width, including on phones.
function visitorTrend(items, title, monthly = false) {
    if (!items.length) return '';
    const sum = key => items.reduce((total, item) => total + item[key], 0);
    const peak = items.reduce((best, item) => item.b >= best.b ? item : best);
    const max = Math.max(1, ...items.map(item => Math.max(item.a, item.b)));
    const unit = Math.pow(10, Math.floor(Math.log10(max)));
    const step = Math.max(1, Math.ceil(max / 4 / unit * 10) * unit / 10);
    const top = Math.ceil(step) * 4;
    const pct = value => (100 * value / top).toFixed(3);
    const n = items.length;
    const interval = Math.max(1, Math.ceil(n / (monthly ? 6 : 8)));
    const labels = [4,3,2,1,0].map(x => `<span style="top:${(4-x)*25}%">${top*x/4}</span>`).join('');
    const columns = items.map((item,i) => {
        const label = (i===0 || i===n-1 || (i%interval===0 && n-1-i >= interval)) ? item.label : '';
        const summary = `${item.title} · ${item.a} visits · ${item.b} arrivals`;
        return `<button class="vc-bar" data-key="${item.key}" aria-label="${summary}">
            <span class="plotPair"><i style="height:${pct(item.a)}%"></i><i style="height:${pct(item.b)}%"></i></span>
            <span class="tick">${label}</span></button>`;
    }).join('');
    const line = items.map((item,i) => `${i+0.5},${100-pct(item.a)}`).join(' ');
    const area = monthly || n<3 ? '' : `<svg aria-hidden="true" viewBox="0 0 ${n} 100" preserveAspectRatio="none">
        <polygon points="0.5,100 ${line} ${n-0.5},100" fill="#2676da" opacity=".10"/>
        <polyline points="${line}" stroke="#2369cd" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke" fill="none"/></svg>`;
    return `<section class="card trend ${area?'area':''}">
      <h3>${title}</h3>
      <div class="plotLegend"><span>Visits <b>${sum('a')}</b></span><span>Arrivals <b>${sum('b')}</b></span></div>
      <div class="plotScroll"><div class="plot" style="min-width:${Math.max(290,n*(monthly?35:17))}px">
        <div class="scale">${labels}</div>${area}${columns}
      </div></div>
      <output>${peak.b ? 'Peak arrivals · '+peak.title+' · '+peak.b : 'No arrivals recorded in this period'}</output>
      <div class="hint">Select a ${monthly?'month':'day'} to open visits by visit date.</div>
    </section>`;
}

function bindVisitorTrends(box) {
    box.querySelectorAll('.trend').forEach(card => {
        const output=card.querySelector('output');
        const original=output.textContent;
        const scroll=card.querySelector('.plotScroll');
        scroll.scrollLeft=scroll.scrollWidth;
        function detail(event) {
            const bar=event.target.closest('.vc-bar');
            if (bar) output.textContent=bar.getAttribute('aria-label');
        }
        card.addEventListener('pointerover',detail);
        card.addEventListener('focusin',detail);
        card.addEventListener('pointerleave',()=>{ output.textContent=original; });
        card.addEventListener('focusout',()=>{ output.textContent=original; });
    });
}
