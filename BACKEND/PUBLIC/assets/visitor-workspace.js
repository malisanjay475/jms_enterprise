'use strict';

function visitorWorkspace({ $, S, esc, api, openVisit, go, t12 }) {
    const pages = {
        mine: ['My visitors', 'Visits you booked or are hosting'],
        approvals: ['Approval queue', 'Review requests and confirm who can enter'],
        register: ['Visit register', 'Check entry times, departures and gate passes'],
        dashboard: ['Visitor dashboard', 'Track arrivals and occupancy across your sites'],
        all: ['All visitors', 'Search the directory and review visit history'],
        reports: ['Visitor reports', 'Compare traffic, waiting times and overstays'],
        settings: ['Visitor settings', 'Manage gate rules, staff access and approvers']
    };
    function heading(tab) {
        const [title, hint] = pages[tab];
        $('vm').dataset.page = tab;
        $('sub').textContent = hint;
        $('pageTitle').textContent = title;
        $('pageDate').textContent = new Date().toLocaleDateString('en-IN', {
            timeZone:'Asia/Kolkata', weekday:'long', day:'numeric', month:'long', year:'numeric'
        });
        document.title = title + ' · JMS Ocean';
    }
    function listShell(bar) {
        const approvals = S.tab === 'approvals';
        return `<div class="workGrid"><section class="queue">
            <div class="queueTop"><h2>${approvals?'Awaiting your decision':S.tab==='mine'?'Visit schedule':'Gate activity'} <span id="rowCount"></span></h2>
            <span id="updated"></span></div>
            ${bar}
            <div class="list" id="list"><div class="empty">Loading visits…</div></div>
            </section>${approvals?'<aside id="todayPanel"></aside>':''}</div>`;
    }
    function empty() {
        const approval = S.tab === 'approvals';
        const title = approval ? 'You’re all caught up' : 'No matching visits';
        const hint = approval ? 'No requests need your approval here. New requests appear automatically.' :
            'Try another date range or clear your search and filters.';
        return `<div class="zero"><div class="zeroArt"><i class="bi bi-${approval?'clipboard-check':'calendar3'}"></i></div>
            <h3>${title}</h3><p>${hint}</p>
            <button class="btn" id="retryList"><i class="bi bi-${approval?'arrow-clockwise':'arrow-counterclockwise'}"></i>
            ${approval?'Check again':'Reset filters'}</button></div>`;
    }
    async function todayPanel() {
        const box = $('todayPanel');
        if (!box) return;
        const factory = S.factory;
        const all = S.meta.me.sees_all && (!factory || S.meta.me.all_factories.includes(+factory));
        const today = new Date(Date.now()+19800000).toISOString().slice(0,10);
        const params = new URLSearchParams({view:all?'all':'mine', from:today, to:today});
        if (all) { params.set('page','1'); params.set('size','25'); }
        if (factory) params.set('factory',factory);
        const token = box.token = Symbol();
        try {
            const data = await api('/visits?' + params);
            if (!box.isConnected || token !== box.token) return;
            const rows = data.rows;
            const count = status => data.counts?.[status] ?? rows.filter(v=>v.status===status).length;
            const stats = [[data.counts?.total ?? rows.length,'Visits'],[count('inside'),'Inside'],[count('approved'),'Approved']];
            box.innerHTML = `<div class="todayHead"><i class="bi bi-calendar2-week"></i> ${all?'Today’s visits':'My visits today'}</div>
                <div class="dayMetrics">${stats.map(([n,label])=>`<div><b>${n}</b>${label}</div>`).join('')}</div>
                <div class="recent"><h3>Latest records</h3>
                ${rows.slice(0,5).map(v=>`<button data-open="${v.id}">
                  <span class="initial">${esc(v.visitor_name.charAt(0))}</span><span>${esc(v.visitor_name)}<small>${esc(v.company || v.department || v.visit_no)}</small></span>
                  <span class="badge s-${esc(v.status)}">${esc(v.status_label)}</span></button>`).join('') || '<p>No visits scheduled for today.</p>'}
                <button class="jump" id="jumpToday">View today’s visits <i class="bi bi-arrow-right"></i></button></div>`;
            box.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>openVisit(b.dataset.open));
            $('jumpToday').onclick=()=>{
                S.f={from:today,to:today,q:'',status:''};
                if (all) go('all',true); else go('mine');
            };
        } catch {
            if (box.isConnected && token===box.token) box.textContent='Today’s visits could not be loaded.';
        }
    }
    function update() {
        $('rowCount').textContent=S.rows.length+(S.rows.length===1000?'+':'');
        $('updated').textContent='Updated '+t12(Date.now())+' IST';
        if (S.tab==='approvals') todayPanel();
        if ($('retryList')) $('retryList').onclick=()=>{
            if (S.tab!=='approvals') {
                S.factory=null;
                S.f={from:S.meta.today,to:S.meta.today,status:'',q:''};
            }
            $('bRefresh').click();
        };
    }
    function sections(box) {
        const cards=[...box.querySelectorAll('.card')];
        if (cards.length<2) return;
        const nav=document.createElement('nav');
        nav.className='sectionLinks';
        nav.setAttribute('aria-label','Jump to section');
        cards.forEach(card=>{
            const heading=card.querySelector('h3');
            if (!heading) return;
            const button=document.createElement('button');
            button.textContent=heading.textContent;
            button.onclick=()=>{ heading.tabIndex=-1; heading.focus({preventScroll:true}); card.scrollIntoView({block:'start'}); };
            nav.append(button);
        });
        box.prepend(nav);
    }
    return {heading,listShell,empty,update,sections};
}
