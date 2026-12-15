'use strict';

function VisitorDirectory({ $, esc, api, toast, S, t12, openVisit, exportXls }) {
    let filters, page = 1, size = 50, sort = 'date', dir = 'desc', cards = false;
    let generation = 0, timer, observer, busy = false;
    const photos = new Map();
    const metrics = [
        ['', 'Visits', '#334155'], ['inside', 'Inside', '#047857'], ['waiting', 'Waiting', '#a16207'],
        ['approved', 'Approved', '#2563eb'], ['left', 'Checked out', '#475569'],
        ['overdue', 'Overstay', '#be123c'], ['passes', 'Holding passes', '#6d28d9']
    ];
    const day = n => new Date(Date.parse(new Date(Date.now()+330*60000).toISOString().slice(0,10)) + n * 86400000).toISOString().slice(0,10);
    const options = (items, current) => items.map(([k,l]) =>
        `<option value="${esc(k)}" ${String(current) === String(k) ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const query = params => api('/visits?' + new URLSearchParams({ view:'all', ...params }));
    function stop() {
        generation++;
        busy = false;
        clearTimeout(timer);
        observer?.disconnect();
        photos.clear();
    }
    function reset() { filters = null; page = 1; }
    function controls() {
        clearTimeout(timer);
        const f = filters;
        const factories = S.meta.factories.filter(x => S.meta.me.all_factories.includes(x.id));
        $('view').innerHTML = `<section class="vd">
          <div id="metrics"></div>
          <div class="bar">
            <input class="inp" name="q" type="search" aria-label="Search visitors" placeholder="Name, mobile, VIS, vehicle or company" value="${esc(f.q)}">
            <select class="inp" name="factory" aria-label="Factory">${options([['','All factories'], ...factories.map(x=>[x.id,x.name])],f.factory)}</select>
            <select class="inp" name="status" aria-label="Status">${options([['','All statuses'], ...S.meta.statuses.map(x=>[x.code,x.label]), ...metrics.filter(([k])=>['waiting','overdue','passes'].includes(k)), ['upcoming','Upcoming']],f.status)}</select>
            <button class="btn" id="more">Filters</button>
            <button class="btn" id="clear">Reset</button>
          </div>
          <div class="bar" id="extra" hidden>
            ${['company','department','host','purpose','gate','pass'].map(k=>`<input class="inp" name="${k}" value="${esc(f[k])}" placeholder="${k==='pass'?'Pass number':k[0].toUpperCase()+k.slice(1)}" aria-label="${k}">`).join('')}
            <select name="kind" class="inp" aria-label="Visit type">${options([['','All types'],['walkin','Walk-in'],['booked','Booked']],f.kind)}</select>
            <select name="frequency" class="inp" aria-label="Visit frequency">${options([['','All visitors'],['first','First time'],['repeat','Repeat']],f.frequency)}</select>
          </div>
          <div class="bar">
            <select class="inp" id="range" aria-label="Period">${options([['today','Today'],['yesterday','Yesterday'],['week','Last 7 days'],['month','This month'],['30','Last 30 days'],['history','All history'],['custom','Custom dates']],f.history==='1'?'history':f.from===day(-29)&&f.to===day(0)?'30':'custom')}</select>
            <input class="inp" type="date" name="from" value="${esc(f.from)}" aria-label="From">
            <input class="inp" type="date" name="to" value="${esc(f.to)}" aria-label="To">
            <button class="btn" id="insideNow">Inside now</button>
            <button class="btn" id="upcoming">Upcoming</button>
            <button class="btn" id="muster">Print muster list</button>
            <button class="btn" id="excel">Excel</button>
            <button class="btn" id="layout">${cards?'Table':'Cards'}</button>
            <button class="btn" id="expand" aria-label="Toggle full screen"><i class="bi bi-arrows-fullscreen"></i></button>
          </div>
          <div id="notice" role="status"></div><div id="results"></div>
          <div class="bar footer"><span id="total"></span>
            <select class="inp" id="size" aria-label="Rows per page">${options([25,50,100,200].map(x=>[x,x+' rows']),size)}</select>
            <button class="btn" id="prev">Previous</button><button class="btn" id="next">Next</button>
          </div></section>`;
        const field = name => $('view').querySelector('[name="'+name+'"]');
        const refresh = () => { page=1; load(); };
        const active = () => {
            const n = [...$('extra').querySelectorAll('[name]')].filter(el => el.value).length;
            $('more').textContent = n ? 'Filters (' + n + ')' : 'Filters';
        };
        active();
        const dates = () => {
            for (const k of ['from','to']) {
                field(k).disabled = f.history==='1';
                field(k).value = f.history==='1' ? '' : f[k];
            }
        };
        dates();
        $('view').querySelectorAll('[name]').forEach(el => {
            const update = () => {
                f[el.name]=el.value; active();
                if (el.type==='date') $('range').value='custom';
                clearTimeout(timer);
                timer=setTimeout(refresh, el.tagName==='INPUT' && el.type!=='date' ? 300 : 0);
            };
            el.addEventListener(el.tagName==='INPUT' ? 'input':'change',update);
        });
        $('range').onchange = () => {
            const key=$('range').value;
            f.history=key==='history'?'1':'0';
            f.from=({today:day(0),yesterday:day(-1),week:day(-6),month:day(0).slice(0,8)+'01','30':day(-29)})[key] || f.from || day(-29);
            f.to=key==='yesterday'?day(-1):day(0);
            dates(); refresh();
        };
        $('more').onclick=()=>{ $('extra').hidden=!$('extra').hidden; };
        $('clear').onclick=()=>{ filters={from:day(-29),to:day(0),status:'',q:'',factory:''}; controls(); refresh(); };
        const quick = status => {
            filters={factory:f.factory,history:'1',status,q:'',from:day(-29),to:day(0)};
            controls(); refresh();
        };
        $('insideNow').onclick=()=>quick('inside');
        $('upcoming').onclick=()=>quick('upcoming');
        $('layout').onclick=()=>{ cards=!cards; $('layout').textContent=cards?'Table':'Cards'; render(); };
        $('expand').onclick=()=> document.fullscreenElement ? document.exitFullscreen() : document.body.requestFullscreen?.();
        $('size').onchange=()=>{ size=+$('size').value; refresh(); };
        $('prev').onclick=()=>{ page--; load(); };
        $('next').onclick=()=>{ page++; load(); };
        $('excel').onclick=()=>download(false);
        $('muster').onclick=()=>download(true);
        $('metrics').onclick=e=>{
            const button=e.target.closest('[data-filter]');
            if (button) { f.status=field('status').value=button.dataset.filter; refresh(); }
        };
        $('results').onclick=e=>{
            const button=e.target.closest('[data-sort]');
            if (button) {
                dir=sort===button.dataset.sort && dir==='asc'?'desc':'asc';
                sort=button.dataset.sort; refresh(); return;
            }
            if (e.target.closest('[data-a],[data-share]')) return;
            const row=e.target.closest('[data-visit]');
            if (row) openVisit(row.dataset.visit);
        };
    }

    async function load(quiet, initial = false) {
        if (quiet && busy) return;
        if (!filters) filters={...S.f,from:initial ? day(-29) : S.f.from,factory:S.factory || ''};
        if (!$('results')) controls();
        const id=++generation;
        busy=true;
        $('prev').disabled=$('next').disabled=true;
        $('excel').disabled=true;
        if (!quiet) $('notice').textContent='Loading visits…';
        try {
            if (filters.history !== '1' && (!filters.from || !filters.to)) throw Error('Select both dates or choose All history.');
            const r=await query({...filters,page,size,sort,dir});
            if (id!==generation) return;
            const c=r.counts;
            if (!c) throw Error('Update the visitor server to enable this view.');
            if (page>1 && !r.rows.length) { page=1; return load(); }
            S.rows=r.rows;
            Object.assign(S.names,r.names);
            const values=[c.visits,c.inside,c.waiting,c.approved,c.left_count,c.overdue_count,c.passes];
            const metricScroll=$('metrics').scrollLeft;
            $('metrics').innerHTML=metrics.map(([key,label,color],i)=>`<button style="--tone:${color}" data-filter="${key}" aria-pressed="${filters.status===key}"><span>${label}</span><strong>${values[i]}</strong></button>`).join('');
            $('metrics').scrollLeft=metricScroll;
            $('notice').textContent='Counts for selected dates and filters before status • Updated '+t12(Date.now())+' IST';
            $('total').textContent=(c.total ? ((page-1)*size+1)+'–'+((page-1)*size+r.rows.length) : '0')+' of '+c.total+' visits';
            $('prev').disabled=page<=1;
            $('next').disabled=page*size>=c.total;
            $('excel').disabled=!c.total || !!$('excel').dataset.running;
            render(quiet);
        } catch(e) {
            if (id===generation) {
                $('notice').textContent=e.message;
                $('results').innerHTML=$('metrics').innerHTML=$('total').textContent='';
                S.rows=[];
            }
        } finally { if (id===generation) busy=false; }
    }

    function duration(v) {
        if (!v.checkin_at) return '—';
        const minutes=Math.max(0,Math.floor(((v.checkout_at?Date.parse(v.checkout_at):Date.now())-Date.parse(v.checkin_at))/60000));
        return Math.floor(minutes/60)+'h '+minutes%60+'m';
    }
    function render(quiet) {
        observer?.disconnect();
        const box=$('results'), top=quiet?box.scrollTop:0, left=box.scrollLeft;
        box.classList.toggle('cards',cards || matchMedia('(max-width:760px)').matches);
        const columns=[['name','Visitor'],['company','Company / purpose'],['host','Meeting with'],['date','Visit / gate'],['','Pass'],['entry','In'],['exit','Out'],['','Duration'],['status','Status']];
        const heading=columns.map(([k,l])=>`<th>${k?`<button data-sort="${k}">${l} ${sort===k?(dir==='asc'?'↑':'↓'):'↕'}</button>`:l}</th>`).join('');
        box.innerHTML=S.rows.length?`<table><thead><tr>${heading}</tr></thead><tbody>${S.rows.map(v=>{
            const sub=x=>`<small>${esc(x)}</small>`;
            const cells=[
                `<button class="person"><span class="portrait" data-photo="${v.has_photo?v.id:''}">${esc(v.visitor_name?.[0]||'?')}</span><span>${esc(v.visitor_name)}${sub(v.mobile)}${sub(v.visit_no)}</span></button>`,
                esc(v.company||'—')+sub(v.purpose), esc(v.host_name||S.names[v.host_username]||v.host_username||'—')+sub(v.department),
                esc(v.visit_date)+sub([v.factory_name,v.gate_name].filter(Boolean).join(' · '))+sub(v.time_from),
                esc(v.passes.join(', ')||'—'),esc(t12(v.checkin_at)||'—'),esc(t12(v.checkout_at)||'—'),duration(v),
                `<span class="badge s-${esc(v.status)}">${esc(v.status_label)}</span>`+
                [v.blocked&&'Blocklist',v.overstay&&'Overstay',v.duplicate_inside&&'Duplicate inside'].filter(Boolean).map(x=>`<strong class="alertText">${x}</strong>`).join('')+(v.repeat_visit?sub('Repeat'):'')+
                (v.can.approve?`<div><button class="btn sm ok" data-a="approve" data-id="${v.id}">Approve</button> <button class="btn sm danger" data-a="reject" data-id="${v.id}">Reject</button></div>`:'')+
                (v.can.share && v.pass_path?`<div><button class="btn sm" data-share="${v.id}">Pass link</button></div>`:'')
            ];
            return `<tr data-visit="${v.id}">${cells.map((x,i)=>`<td data-label="${columns[i][1]}">${x}</td>`).join('')}</tr>`;
        }).join('')}</tbody></table>`:'<div class="empty">No visits match these filters.</div>';
        box.scrollTop=top; box.scrollLeft=left;
        observer=new IntersectionObserver(entries=>entries.forEach(async entry=>{
            if (!entry.isIntersecting) return;
            const el=entry.target, id=el.dataset.photo;
            observer.unobserve(el);
            try {
                const photo=photos.get(id)||(await api('/visits/'+id+'/photo')).photo;
                if (!photo || !el.isConnected) return;
                if (photos.size>=80) photos.delete(photos.keys().next().value);
                photos.set(id,photo);
                const img=new Image(); img.alt=''; img.src=photo; el.replaceChildren(img);
            } catch { el.title='Photo unavailable'; }
        }));
        box.querySelectorAll('[data-photo]:not([data-photo=""])').forEach(el=>observer.observe(el));
    }
    async function download(muster) {
        const button=$(muster?'muster':'excel'), label=button.textContent;
        const params=muster?{history:'1',status:'inside',factory:filters.factory}:{...filters};
        const win=muster?window.open('','_blank'):null;
        if (muster && !win) return toast('Allow pop-ups to print the muster list.');
        button.disabled=true; button.dataset.running='1';
        try {
            const rows=[], seen=new Set();
            let total;
            do {
                const r=await query({...params,page:1+Math.floor(rows.length/200),size:200,sort:'date',dir:'asc'});
                total ??= r.counts.total;
                if (total!==r.counts.total || r.rows.length!==Math.min(200,total-rows.length)) throw Error('Visits changed. Please retry.');
                for (const v of r.rows) {
                    if (seen.has(v.id)) throw Error('Visits changed. Please retry.');
                    seen.add(v.id); rows.push(v);
                }
                button.textContent=rows.length+' / '+total;
            } while (rows.length<total);
            if (!muster) return await exportXls(rows,params.history==='1'?'history':[params.from,params.to].join('_'));
            win.document.title='Visitor muster list';
            win.document.body.innerHTML=`<h2>Inside • ${esc(S.meta.factories.find(x=>x.id==params.factory)?.name||'All authorized factories')}</h2>
                <p>${esc(new Date().toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))} IST · ${rows.length} visits · ${rows.reduce((n,v)=>n+Number(v.people_count||1),0)} people</p>
                <table border="1" cellpadding="6"><tr><th>Present</th><th>Visitor</th><th>People</th><th>Factory / gate</th><th>Host</th><th>Pass</th></tr>
                ${rows.map(v=>`<tr><td>□</td><td>${esc(v.visitor_name)}</td><td>${v.people_count||1}</td><td>${esc(v.factory_name)} / ${esc(v.gate_name)}</td><td>${esc(v.host_name||v.host_username)}</td><td>${esc(v.passes.join(', '))}</td></tr>`).join('')}</table>`;
            win.print();
        } catch(e) { win?.close(); toast(e.message||'Export failed'); }
        finally { delete button.dataset.running; button.disabled=false; button.textContent=label; }
    }
    async function history(v) {
        const box=document.createElement('details');
        $('md').querySelector('.tl').before(box);
        box.innerHTML='<summary>History for this mobile number</summary>';
        box.ontoggle=async()=>{
            if (!box.open || box.dataset.loaded) return;
            box.dataset.loaded='1';
            try {
                const r=await query({history:'1',mobile:v.mobile,page:1,size:25});
                box.insertAdjacentHTML('beforeend',`<p>${r.counts.total} records including this visit · latest 25</p>`+
                    r.rows.filter(x=>x.id!==v.id).map(x=>`<button class="btn sm" data-ref="${x.id}">${esc(x.visit_date)} · ${esc(x.factory_name)} · ${esc(x.status_label)}</button>`).join(''));
                box.onclick=e=>{ if (e.target.dataset.ref) openVisit(e.target.dataset.ref); };
            } catch { box.append('History unavailable.'); }
        };
    }
    matchMedia('(max-width:760px)').addEventListener('change',()=>{ if ($('results')) render(true); });
    return {load,stop,reset,history};
}
